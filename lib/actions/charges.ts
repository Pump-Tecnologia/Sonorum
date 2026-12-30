'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth/session'
import { getPlanContext } from '@/lib/auth/plan'
import { notify } from '@/lib/notifications/notify'
import {
  amountForPayment,
  describeMonthGeneration,
  isChargeStatus,
  isPaymentMethod,
  planMonthCharges,
  type MonthEnrollment,
} from '@/lib/finance'
import { SUPPORT_EMAIL } from '@/lib/constants/student-billing'
import { appBaseUrl } from '@/lib/payments'
import { closeGatewayPayment, sendCharges } from '@/lib/payments/student-billing/charges'
import { DUPLICATED, isPaidAtGateway } from '@/lib/payments/student-billing/rules'
import { brMonthBounds, dateInBR, isValidCalendarDate } from '@/lib/timezone'

// Status de aula que contam como "aula dada" para planos por-aula.
const ATTENDED_STATUSES = ['completed', 'late']

// ── Cobrança de um aluno (plano-primeiro; avulsa só via checkbox) ────────────
// Exige o módulo financeiro do plano. A cobrança padrão vem do PLANO/matrícula
// ativa do aluno; "avulsa" é uma exceção marcada.
export type CreateChargeState = {
  ok: boolean
  error?: string
  message?: string
  fieldErrors?: Record<string, string>
  chargeId?: string
}

type SupabaseServer = Awaited<ReturnType<typeof createClient>>

// Emite no Asaas quando a escola recebe por lá. Uma falha não desfaz a cobrança: ela
// segue valendo com o Pix da escola e pode ser emitida depois, no Financeiro.
async function emitCharges(schoolId: string, chargeIds: string[]): Promise<void> {
  try {
    await sendCharges(schoolId, chargeIds)
  } catch (error) {
    console.error('[cobranca] falha ao emitir', schoolId, error instanceof Error ? error.message : 'erro')
  }
}

// Grava a cobrança. Só existe uma cobrança de plano por matrícula e vencimento:
// se a deste vencimento foi cancelada, ela volta a valer com os dados novos.
async function saveCharge(
  supabase: SupabaseServer,
  row: ChargeInsert,
): Promise<{ id: string } | { error: string }> {
  if (row.enrollment_id) {
    const { data: current } = await supabase
      .from('charges')
      .select('id, status, asaas_charge_id')
      .eq('school_id', row.school_id)
      .eq('enrollment_id', row.enrollment_id)
      .eq('due_date', row.due_date)
      .maybeSingle()
    if (current && current.status !== 'cancelled') {
      return { error: 'Já existe uma cobrança para esse aluno nesse vencimento.' }
    }
    // Estornada no Asaas: a cobrança guarda o pagamento devolvido e não volta a valer.
    if (current?.asaas_charge_id) {
      return { error: 'A cobrança desse vencimento foi estornada. Escolha outro vencimento.' }
    }
    if (current) {
      const { data: revived, error } = await supabase
        .from('charges')
        .update({
          amount: row.amount,
          early_pay_amount: row.early_pay_amount,
          status: 'pending',
          description: row.description,
          paid_at: null,
          paid_amount: null,
          payment_method: null,
        })
        .eq('id', current.id)
        .eq('status', 'cancelled')
        .select('id')
        .maybeSingle()
      if (error || !revived) return { error: 'Não foi possível criar a cobrança. Tente de novo.' }
      return { id: revived.id }
    }
  }

  const { data: inserted, error } = await supabase.from('charges').insert(row).select('id').single()
  if (error?.code === '23505') return { error: 'Já existe uma cobrança para esse aluno nesse vencimento.' }
  if (error || !inserted) return { error: 'Não foi possível criar a cobrança. Tente de novo.' }
  return { id: inserted.id }
}

type ChargeInsert = {
  school_id: string
  student_id: string | null
  enrollment_id: string | null
  amount: number
  early_pay_amount: number | null
  due_date: string
  status: 'pending'
  description: string | null
}

// Deriva a cobrança a partir da matrícula ativa do aluno (mensalidade = valor
// cheio + snapshot do desconto; por-aula = preço × aulas realizadas no mês).
async function resolvePlanCharge(
  supabase: SupabaseServer,
  schoolId: string,
  studentId: string,
  dueDate: string,
): Promise<{ enrollmentId: string; amount: number; earlyPay: number | null; planName: string | null } | { error: string }> {
  const { data: enr } = await supabase
    .from('enrollments')
    .select('id, custom_amount, plan:plans(name, amount, billing_type, early_pay_amount)')
    .eq('school_id', schoolId)
    .eq('student_id', studentId)
    .eq('status', 'active')
    .maybeSingle()
  if (!enr) {
    return { error: 'Aluno sem matrícula ativa. Marque "Cobrança avulsa" ou matricule o aluno em um plano.' }
  }
  const plan = enr.plan as { name: string; amount: number; billing_type: string; early_pay_amount: number | null } | null
  const unit = enr.custom_amount != null ? Number(enr.custom_amount) : Number(plan?.amount ?? 0)

  if (plan?.billing_type === 'per_class') {
    const [y, m] = dueDate.split('-').map(Number)
    const bounds = brMonthBounds(y, m)
    if (!bounds) return { error: 'Data de vencimento inválida.' }
    const { data: lessons } = await supabase
      .from('lessons')
      .select('id')
      .eq('school_id', schoolId)
      .eq('student_id', studentId)
      .gte('start_datetime', bounds.startISO)
      .lt('start_datetime', bounds.endISO)
      .in('status', ATTENDED_STATUSES)
    const count = lessons?.length ?? 0
    if (count === 0) return { error: 'Sem aulas realizadas no mês do vencimento para cobrar por aula.' }
    return { enrollmentId: enr.id, amount: unit * count, earlyPay: null, planName: plan?.name ?? null }
  }

  const earlyPay = enr.custom_amount == null && plan?.early_pay_amount != null ? Number(plan.early_pay_amount) : null
  return { enrollmentId: enr.id, amount: unit, earlyPay, planName: plan?.name ?? null }
}

export async function createCharge(
  _prev: CreateChargeState,
  formData: FormData,
): Promise<CreateChargeState> {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { ok: false, error: 'Acesso negado.' }
  const { features } = await getPlanContext()
  if (!features.financial) return { ok: false, error: 'Financeiro indisponível no seu plano.' }

  const avulsa = formData.get('avulsa') === 'on'
  const studentId = String(formData.get('studentId') ?? '')
  const dueDate = String(formData.get('dueDate') ?? '')
  if (!/^[0-9a-f-]{32,36}$/i.test(studentId)) return { ok: false, fieldErrors: { studentId: 'Selecione o aluno.' } }
  if (!isValidCalendarDate(dueDate)) return { ok: false, fieldErrors: { dueDate: 'Data inválida.' } }

  const supabase = await createClient()

  // O aluno tem que ser da escola do admin (defesa em profundidade além da RLS).
  const { data: student } = await supabase
    .from('users')
    .select('id')
    .eq('id', studentId)
    .eq('school_id', me.schoolId)
    .eq('role', 'student')
    .maybeSingle()
  if (!student) return { ok: false, fieldErrors: { studentId: 'Aluno não encontrado nesta escola.' } }

  let row: ChargeInsert
  let planName: string | null = null

  if (avulsa) {
    const amount = Number(formData.get('amount'))
    const description = String(formData.get('description') ?? '').trim()
    if (!(amount > 0)) return { ok: false, fieldErrors: { amount: 'Informe um valor maior que zero.' } }
    if (amount > 1_000_000) return { ok: false, fieldErrors: { amount: 'Valor muito alto.' } }
    row = { school_id: me.schoolId, student_id: studentId, enrollment_id: null, amount, early_pay_amount: null, due_date: dueDate, status: 'pending', description: description || null }
    planName = description || null
  } else {
    const resolved = await resolvePlanCharge(supabase, me.schoolId, studentId, dueDate)
    if ('error' in resolved) return { ok: false, fieldErrors: { studentId: resolved.error } }
    row = { school_id: me.schoolId, student_id: null, enrollment_id: resolved.enrollmentId, amount: resolved.amount, early_pay_amount: resolved.earlyPay, due_date: dueDate, status: 'pending', description: null }
    planName = resolved.planName
  }

  const saved = await saveCharge(supabase, row)
  if ('error' in saved) return { ok: false, error: saved.error }

  await emitCharges(me.schoolId, [saved.id])

  // Notifica o aluno com o link de pagamento (Pix). Não bloqueia a criação.
  const dueLabel = new Date(dueDate + 'T12:00:00').toLocaleDateString('pt-BR')
  await notify('charge.created', studentId, {
    amount: row.amount,
    dueDate: dueLabel,
    planName,
    payUrl: `${appBaseUrl()}/pagar/${saved.id}`,
  }, { schoolId: me.schoolId, relatedId: saved.id }).catch((err: unknown) => {
    console.error('[charges] aviso de cobrança nova não enviado', err instanceof Error ? err.message : err)
  })

  revalidatePath('/financial')
  return { ok: true, chargeId: saved.id, message: `Cobrança criada com vencimento em ${dueLabel}.` }
}

export type ChargeStatusState = { ok: boolean; error?: string; message?: string }

export async function updateChargeStatus(
  _prev: ChargeStatusState,
  formData: FormData,
): Promise<ChargeStatusState> {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { ok: false, error: 'Acesso negado.' }

  const chargeId = String(formData.get('chargeId') ?? '')
  const status = String(formData.get('status') ?? '')
  const method = String(formData.get('paymentMethod') ?? '')
  if (!chargeId || !isChargeStatus(status)) return { ok: false, error: 'Escolha um status da lista.' }
  if (status === 'paid' && method && !isPaymentMethod(method)) return { ok: false, error: 'Escolha a forma de pagamento.' }
  const paymentMethod = status === 'paid' ? method || null : null

  const supabase = await createClient()

  // Lê a cobrança antes de baixar — precisamos do valor cheio, do desconto e do
  // vencimento para decidir quanto foi efetivamente pago. student_id direto cobre
  // a cobrança avulsa (sem matrícula).
  const { data: charge } = await supabase
    .from('charges')
    .select('status, amount, early_pay_amount, due_date, enrollment_id, student_id, asaas_charge_id, asaas_status, enrollment:enrollments(student_id)')
    .eq('id', chargeId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (!charge) return { ok: false, error: 'Cobrança não encontrada.' }

  // Cobrança de matrícula (plano mensal) exige o módulo financeiro.
  if (charge.enrollment_id != null) {
    const { features } = await getPlanContext()
    if (!features.financial) return { ok: false, error: 'Financeiro indisponível no seu plano.' }
  }

  // Cancelada não volta a valer (o link de pagamento já foi dado como encerrado).
  // Para cobrar de novo, "Nova cobrança" reaproveita o mesmo vencimento.
  if (charge.status === 'cancelled' && status !== 'cancelled') {
    return { ok: false, error: 'Cobrança cancelada não pode ser reaberta. Para cobrar de novo, crie a cobrança em Nova cobrança.' }
  }

  // "Pendente" com o vencimento já passado continua aparecendo como atrasada.
  const today = dateInBR()
  const stillOverdue = status === 'pending' && charge.due_date < today
  const overdueNote = stillOverdue ? 'A cobrança continua atrasada porque o vencimento já passou.' : undefined
  if (charge.status === status) return { ok: true, message: overdueNote }

  // Paga pelo Asaas: só um estorno feito lá muda o status daqui.
  if (isPaidAtGateway(charge.asaas_status)) {
    return { ok: false, error: `Paga pelo recebimento automático. Para devolver o pagamento (estorno), escreva para ${SUPPORT_EMAIL}.` }
  }
  if (charge.asaas_status === DUPLICATED) {
    return { ok: false, error: `Também foi paga pelo recebimento automático. Devolva um dos pagamentos escrevendo para ${SUPPORT_EMAIL}.` }
  }

  // Baixa ou cancelamento à mão: antes encerra no Asaas, para ninguém pagar de novo.
  // Se já tinha sido paga lá, a baixa certa acabou de ser feita.
  if ((status === 'paid' || status === 'cancelled') && charge.asaas_status) {
    const closing = await closeGatewayPayment(me.schoolId, chargeId, charge.asaas_charge_id)
    if (closing === 'failed') {
      return { ok: false, error: 'A instituição de pagamento não respondeu e a cobrança continua aberta no link do aluno. Tente de novo em alguns minutos.' }
    }
    if (closing === 'paid') {
      revalidatePath('/financial')
      return { ok: true, message: 'O aluno já tinha pagado pelo recebimento automático. A baixa foi feita com o valor recebido.' }
    }
  }

  type ChargeUpdate = {
    status: string
    paid_at?: string | null
    payment_method?: string | null
    paid_amount?: number | null
  }
  const update: ChargeUpdate = { status }
  let paidAmount: number | null = null

  if (status === 'paid') {
    paidAmount = amountForPayment(
      Number(charge.amount),
      charge.early_pay_amount != null ? Number(charge.early_pay_amount) : null,
      charge.due_date,
      today,
    )
    update.paid_at = new Date().toISOString()
    update.payment_method = paymentMethod
    update.paid_amount = paidAmount
  } else if (status === 'pending') {
    update.paid_at = null
    update.payment_method = null
    update.paid_amount = null
  }

  const { error } = await supabase.from('charges').update(update).eq('id', chargeId).eq('school_id', me.schoolId)
  if (error) return { ok: false, error: 'Não foi possível mudar o status. Tente de novo.' }

  // Pagamento confirmado → avisa o aluno com o valor realmente recebido. O aviso
  // não desfaz a baixa se falhar.
  if (status === 'paid') {
    const enr = charge.enrollment as { student_id: string } | null
    const studentId = enr?.student_id ?? charge.student_id ?? null
    if (studentId) {
      await notify('charge.paid', studentId, {
        amount: paidAmount ?? Number(charge.amount),
        paymentMethod,
      }, { schoolId: me.schoolId, relatedId: chargeId }).catch((err: unknown) => {
        console.error('[charges] aviso de pagamento não enviado', err instanceof Error ? err.message : err)
      })
    }
  }

  revalidatePath('/financial')
  return { ok: true, message: overdueNote }
}

export type GenerateMonthState = { ok: boolean; error?: string; message?: string; details?: string[] }

type MonthEnrollmentRow = {
  id: string
  student_id: string
  due_day: number
  custom_amount: number | null
  student: { name: string } | null
  plan: { name: string; amount: number; billing_type: string; early_pay_amount: number | null } | null
}

// Gera as cobranças do mês para as matrículas ativas da escola e conta o que fez.
// Mensal → valor cheio do plano/custom + snapshot do desconto de pontualidade.
// Por aula → preço por aula × nº de aulas realizadas (completed/late) no mês.
export async function generateMonthlyCharges(
  _prev: GenerateMonthState,
  formData: FormData,
): Promise<GenerateMonthState> {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { ok: false, error: 'Acesso negado.' }
  const schoolId = me.schoolId
  const { features } = await getPlanContext()
  if (!features.financial) return { ok: false, error: 'Financeiro indisponível no seu plano.' }

  const monthStr = String(formData.get('month') ?? '') // YYYY-MM
  const [year, month] = monthStr.split('-').map(Number)
  const bounds = /^\d{4}-\d{2}$/.test(monthStr) ? brMonthBounds(year, month) : null
  if (!bounds) return { ok: false, error: 'Mês inválido.' }
  const monthStart = `${monthStr}-01`
  const monthEnd = `${monthStr}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`

  const supabase = await createClient()
  const [{ data: enrollData, error: enrollError }, { data: activeStudents }] = await Promise.all([
    supabase
      .from('enrollments')
      .select('id, student_id, due_day, custom_amount, student:users(name), plan:plans(name, amount, billing_type, early_pay_amount)')
      .eq('school_id', schoolId)
      .eq('status', 'active'),
    supabase.from('users').select('id').eq('school_id', schoolId).eq('role', 'student').eq('status', 'active'),
  ])
  if (enrollError) return { ok: false, error: 'Não foi possível ler as matrículas. Tente de novo.' }
  const enrollRows = (enrollData ?? []) as unknown as MonthEnrollmentRow[]
  if (enrollRows.length === 0) {
    return { ok: false, error: 'Nenhum aluno com plano ativo. Matricule os alunos em um plano para gerar o mês.' }
  }

  const [{ data: lessons, error: lessonsError }, { data: existing, error: existingError }] = await Promise.all([
    // Aulas realizadas no mês por aluno (só pesa nos planos por aula).
    supabase
      .from('lessons')
      .select('student_id')
      .eq('school_id', schoolId)
      .gte('start_datetime', bounds.startISO)
      .lt('start_datetime', bounds.endISO)
      .in('status', ATTENDED_STATUSES),
    // O que já existe no mês, inclusive as canceladas.
    supabase
      .from('charges')
      .select('enrollment_id, due_date, status')
      .eq('school_id', schoolId)
      .in('enrollment_id', enrollRows.map((e) => e.id))
      .gte('due_date', monthStart)
      .lte('due_date', monthEnd),
  ])
  if (lessonsError || existingError) return { ok: false, error: 'Não foi possível ler as cobranças do mês. Tente de novo.' }

  const attendedByStudent: Record<string, number> = {}
  for (const l of lessons ?? []) attendedByStudent[l.student_id] = (attendedByStudent[l.student_id] ?? 0) + 1

  const enrollments: MonthEnrollment[] = enrollRows.map((e) => ({
    id: e.id,
    studentId: e.student_id,
    studentName: e.student?.name ?? 'Aluno sem nome',
    dueDay: e.due_day,
    customAmount: e.custom_amount,
    plan: e.plan ? { amount: e.plan.amount, billingType: e.plan.billing_type, earlyPayAmount: e.plan.early_pay_amount } : null,
  }))
  const plan = planMonthCharges({
    year,
    month,
    enrollments,
    attendedByStudent,
    existing: (existing ?? []).flatMap((c) => (c.enrollment_id ? [{ enrollmentId: c.enrollment_id, dueDate: c.due_date, status: c.status }] : [])),
  })

  let created: Array<{ id: string; amount: number; due_date: string; enrollment_id: string | null }> = []
  if (plan.drafts.length > 0) {
    // ignoreDuplicates: se outra aba gerou o mesmo mês agora, não duplica nem falha.
    const { data: inserted, error } = await supabase
      .from('charges')
      .upsert(
        plan.drafts.map((d) => ({
          school_id: schoolId,
          enrollment_id: d.enrollmentId,
          amount: d.amount,
          early_pay_amount: d.earlyPayAmount,
          due_date: d.dueDate,
          status: 'pending',
        })),
        { onConflict: 'enrollment_id,due_date', ignoreDuplicates: true },
      )
      .select('id, amount, due_date, enrollment_id')
    if (error) return { ok: false, error: 'Não foi possível gerar as cobranças. Tente de novo.' }
    created = inserted ?? []
  }

  // Emite no Asaas as do mês que ainda não estão lá, inclusive as que já existiam
  // (por exemplo, quando faltava informar quem paga).
  const { data: unsent } = await supabase
    .from('charges')
    .select('id')
    .eq('school_id', schoolId)
    .in('status', ['pending', 'overdue'])
    .is('asaas_charge_id', null)
    .gte('due_date', monthStart)
    .lte('due_date', monthEnd)
  await emitCharges(schoolId, (unsent ?? []).map((c) => c.id))

  // Avisa cada aluno da cobrança nova, com o link de pagamento.
  const byEnrollment = new Map(enrollRows.map((e) => [e.id, e]))
  await Promise.all(created.map((c) => {
    const enr = c.enrollment_id ? byEnrollment.get(c.enrollment_id) : undefined
    if (!enr) return Promise.resolve()
    return notify('charge.created', enr.student_id, {
      amount: Number(c.amount),
      dueDate: new Date(c.due_date + 'T12:00:00').toLocaleDateString('pt-BR'),
      planName: enr.plan?.name ?? null,
      payUrl: `${appBaseUrl()}/pagar/${c.id}`,
    }, { schoolId, relatedId: c.id }).catch((err: unknown) => {
      console.error('[charges] aviso de cobrança nova não enviado', err instanceof Error ? err.message : err)
    })
  }))

  const enrolledStudents = new Set(enrollRows.map((e) => e.student_id))
  const withoutPlan = (activeStudents ?? []).filter((s) => !enrolledStudents.has(s.id)).length
  const existingCount = plan.skipped.filter((s) => s.reason === 'exists').length + (plan.drafts.length - created.length)
  const summary = describeMonthGeneration({
    created: created.length,
    existing: existingCount,
    skipped: plan.skipped.filter((s) => s.reason !== 'exists'),
    withoutPlan,
  })

  revalidatePath('/financial')
  return { ok: true, ...summary }
}
