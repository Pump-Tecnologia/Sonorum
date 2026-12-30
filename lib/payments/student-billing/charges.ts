import 'server-only'

import { notify } from '@/lib/notifications/notify'
import { AsaasError } from '@/lib/payments/asaas-client'
import { getBillingAccount, getSchoolApiKey } from '@/lib/payments/student-billing/accounts'
import { isStudentBillingEnabled } from '@/lib/payments/student-billing/config'
import { createPayment, deletePayment, findPayment, getPayment } from '@/lib/payments/student-billing/gateway'
import {
  DUPLICATED, isOpenAtGateway, isPaidAtGateway, isUuid, methodLabel, paymentDraft, paymentOutcome, receivedAmount,
  safeAsaasUrl, type GatewayPayment, type PaymentOutcome,
} from '@/lib/payments/student-billing/rules'
import { createAdminClient } from '@/lib/supabase/server'
import { dateInBR } from '@/lib/timezone'

type Admin = Awaited<ReturnType<typeof createAdminClient>>

// charges.asaas_status guarda o estado do Asaas e, antes de existir um pagamento
// lá, um destes dois marcadores.
const SENDING = 'SENDING' // envio em andamento
const UNCONFIRMED = 'UNCONFIRMED' // sem resposta: pode ou não ter sido criada

const STALE_SEND_MS = 10 * 60 * 1000
const PARALLEL_CALLS = 5
// O que ainda pode ser pago ou ter sido criado no Asaas.
const OPEN_MARKS = ['PENDING', 'OVERDUE', SENDING, UNCONFIRMED]

const SEND_BATCH = 100
const SYNC_BUDGET_MS = 4 * 60 * 1000 // a rota da conferência tem 5 minutos

const CHARGE_FIELDS =
  'id, school_id, amount, early_pay_amount, due_date, status, description, student_id, asaas_charge_id, asaas_status, enrollment:enrollments(student_id, plan:plans(name))' as const

interface ChargeRow {
  id: string
  school_id: string | null
  amount: number
  early_pay_amount: number | null
  due_date: string
  status: string
  description: string | null
  student_id: string | null
  asaas_charge_id: string | null
  asaas_status: string | null
  enrollment: { student_id: string; plan: { name: string } | null } | null
}

export interface SendSummary {
  sent: number
  /** Alunos sem o cadastro de quem paga: a cobrança segue no Pix da escola. */
  withoutPayer: number
  failed: number
  /** Motivo da primeira recusa do Asaas, para mostrar ao admin. */
  error: string | null
}

const EMPTY_SUMMARY: SendSummary = { sent: 0, withoutPayer: 0, failed: 0, error: null }

function studentOf(charge: Pick<ChargeRow, 'student_id' | 'enrollment'>): string | null {
  return charge.student_id ?? charge.enrollment?.student_id ?? null
}

async function inParallel<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += PARALLEL_CALLS) {
    results.push(...(await Promise.all(items.slice(i, i + PARALLEL_CALLS).map(run))))
  }
  return results
}

// ── Envio ────────────────────────────────────────────────────────────────────

/**
 * Reserva a cobrança para envio. Só vale se ela ainda estiver no estado que foi lido:
 * assim dois envios ao mesmo tempo não criam dois pagamentos, e quem reserva sabe se
 * um envio anterior ficou sem resposta.
 */
async function claimCharge(admin: Admin, charge: ChargeRow): Promise<boolean> {
  const previous = charge.asaas_status
  let query = admin
    .from('charges')
    .update({ asaas_status: SENDING })
    .eq('id', charge.id)
    .is('asaas_charge_id', null)
    .in('status', ['pending', 'overdue'])
  query = previous === null ? query.is('asaas_status', null) : query.eq('asaas_status', previous)
  if (previous === SENDING) query = query.lt('updated_at', new Date(Date.now() - STALE_SEND_MS).toISOString())
  const { data, error } = await query.select('id')
  if (error) throw error
  return (data?.length ?? 0) > 0
}

async function sendCharge(admin: Admin, apiKey: string, charge: ChargeRow, customerId: string): Promise<SendSummary> {
  if (!(await claimCharge(admin, charge))) return EMPTY_SUMMARY

  let payment: GatewayPayment
  try {
    const draft = paymentDraft(
      {
        id: charge.id,
        amount: Number(charge.amount),
        earlyPayAmount: charge.early_pay_amount == null ? null : Number(charge.early_pay_amount),
        dueDate: charge.due_date,
        description: charge.description ?? charge.enrollment?.plan?.name ?? 'Mensalidade',
      },
      customerId,
      dateInBR(),
    )
    // Só procura antes quando um envio anterior ficou sem resposta.
    const existing = charge.asaas_status ? await findPayment(apiKey, charge.id) : null
    payment = existing ?? (await createPayment(apiKey, draft))
  } catch (error) {
    const refused = error instanceof AsaasError && error.status >= 400 && error.status < 500
    await admin
      .from('charges')
      .update({ asaas_status: refused ? null : UNCONFIRMED })
      .eq('id', charge.id)
      .eq('asaas_status', SENDING)
    console.error('[cobranca] falha ao emitir', charge.id, error instanceof Error ? error.message : 'erro')
    const reason = error instanceof AsaasError && error.status === 400 ? error.description : null
    return { ...EMPTY_SUMMARY, failed: 1, error: reason ?? 'A instituição de pagamento não respondeu. Tente de novo em alguns minutos.' }
  }

  // Se esta gravação falhar, o marcador SENDING fica e o próximo envio reencontra
  // o pagamento pela referência, sem criar outro.
  const { error } = await admin
    .from('charges')
    .update({
      asaas_charge_id: payment.id,
      asaas_status: payment.status,
      asaas_invoice_url: safeAsaasUrl(payment.invoiceUrl),
    })
    .eq('id', charge.id)
    .is('asaas_charge_id', null)
  if (error) throw error
  return { ...EMPTY_SUMMARY, sent: 1 }
}

/**
 * Emite no Asaas as cobranças em aberto que ainda não estão lá. Não faz nada se a
 * função estiver desligada, a escola não estiver liberada ou a conta dela não
 * estiver aprovada: nesses casos
 * a cobrança continua com o Pix da própria escola. Quem chama já validou a escola.
 */
export async function sendCharges(schoolId: string, chargeIds: string[]): Promise<SendSummary> {
  if (!isStudentBillingEnabled() || chargeIds.length === 0) return EMPTY_SUMMARY
  const account = await getBillingAccount(schoolId)
  if (!account.enabled || account.status !== 'active') return EMPTY_SUMMARY
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return EMPTY_SUMMARY

  const admin = await createAdminClient()
  let summary = EMPTY_SUMMARY
  for (let i = 0; i < chargeIds.length; i += SEND_BATCH) {
    summary = addSummaries(summary, await sendBatch(admin, apiKey, schoolId, chargeIds.slice(i, i + SEND_BATCH)))
  }
  return summary
}

function addSummaries(a: SendSummary, b: SendSummary): SendSummary {
  return {
    sent: a.sent + b.sent,
    withoutPayer: a.withoutPayer + b.withoutPayer,
    failed: a.failed + b.failed,
    error: a.error ?? b.error,
  }
}

async function sendBatch(admin: Admin, apiKey: string, schoolId: string, chargeIds: string[]): Promise<SendSummary> {
  const { data, error } = await admin
    .from('charges')
    .select(CHARGE_FIELDS)
    .eq('school_id', schoolId)
    .in('id', chargeIds)
    .in('status', ['pending', 'overdue'])
    .is('asaas_charge_id', null)
  if (error) throw error
  const charges = (data ?? []) as unknown as ChargeRow[]
  const studentIds = [...new Set(charges.map(studentOf).filter((id): id is string => id !== null))]

  const { data: payers, error: payersError } = await admin
    .from('student_payers')
    .select('student_id, asaas_customer_id')
    .eq('school_id', schoolId)
    .in('student_id', studentIds)
  if (payersError) throw payersError
  const customerByStudent = new Map((payers ?? []).map((p) => [p.student_id, p.asaas_customer_id]))

  const results = await inParallel(charges, async (charge): Promise<SendSummary> => {
    const customerId = customerByStudent.get(studentOf(charge) ?? '')
    if (!customerId) return { ...EMPTY_SUMMARY, withoutPayer: 1 }
    try {
      return await sendCharge(admin, apiKey, charge, customerId)
    } catch (cause) {
      console.error('[cobranca] falha ao gravar a emissão', charge.id, cause instanceof Error ? cause.message : 'erro')
      return { ...EMPTY_SUMMARY, failed: 1, error: 'Não foi possível concluir agora. Tente de novo em alguns minutos.' }
    }
  })
  return results.reduce(addSummaries, EMPTY_SUMMARY)
}

// ── Baixa automática ─────────────────────────────────────────────────────────

/** O Asaas confirma o pagamento de uma cobrança que aqui já está paga. */
async function recordRepeatedPayment(admin: Admin, charge: ChargeRow, payment: GatewayPayment): Promise<void> {
  if (charge.asaas_charge_id && charge.asaas_charge_id !== payment.id) {
    console.error('[cobranca] dois pagamentos no Asaas para a mesma cobrança', charge.id, charge.asaas_charge_id, payment.id)
    return
  }
  // Baixada à mão e paga no Asaas: entrou dinheiro duas vezes e o Financeiro avisa.
  const isDuplicated = charge.status === 'paid' && !isPaidAtGateway(charge.asaas_status)
  if (isDuplicated) console.error('[cobranca] cobrança baixada à mão também foi paga no Asaas', charge.id, payment.id)
  const { error } = await admin
    .from('charges')
    .update({ asaas_charge_id: payment.id, asaas_status: isDuplicated ? DUPLICATED : payment.status })
    .eq('id', charge.id)
  if (error) throw error
}

async function markPaid(admin: Admin, charge: ChargeRow, payment: GatewayPayment): Promise<void> {
  const today = dateInBR()
  const amount = receivedAmount(
    payment,
    {
      amount: Number(charge.amount),
      earlyPayAmount: charge.early_pay_amount == null ? null : Number(charge.early_pay_amount),
      dueDate: charge.due_date,
    },
    today,
  )
  const paidOn = payment.clientPaymentDate ?? today
  const method = payment.status === 'RECEIVED_IN_CASH' ? 'Dinheiro' : methodLabel(payment.billingType)

  // O filtro por status faz só um aviso repetido do Asaas dar a baixa e notificar.
  const { data, error } = await admin
    .from('charges')
    .update({
      status: 'paid',
      paid_at: paidOn === today ? new Date().toISOString() : `${paidOn}T12:00:00-03:00`,
      paid_amount: amount,
      payment_method: method,
      asaas_charge_id: payment.id,
      asaas_status: payment.status,
    })
    .eq('id', charge.id)
    .neq('status', 'paid')
    .select('id')
  if (error) throw error

  if (!data?.length) {
    await recordRepeatedPayment(admin, charge, payment)
    return
  }

  const studentId = studentOf(charge)
  if (!studentId || !charge.school_id) return
  await notify('charge.paid', studentId, { amount, paymentMethod: method }, {
    schoolId: charge.school_id,
    relatedId: charge.id,
  }).catch((cause: unknown) => {
    // A baixa já está gravada; o aviso ao aluno não pode fazer o Asaas repetir tudo.
    console.error('[cobranca] falha ao avisar o pagamento', charge.id, cause instanceof Error ? cause.message : 'erro')
  })
}

async function clearGatewayFields(admin: Admin, chargeId: string, paymentId: string): Promise<void> {
  const { error } = await admin
    .from('charges')
    .update({ asaas_charge_id: null, asaas_status: null, asaas_invoice_url: null })
    .eq('id', chargeId)
    .eq('asaas_charge_id', paymentId)
  if (error) throw error
}

/** Leva para a nossa cobrança o estado atual do pagamento no Asaas. */
async function applyPayment(admin: Admin, charge: ChargeRow, payment: GatewayPayment): Promise<PaymentOutcome> {
  const outcome = paymentOutcome(payment)
  if (outcome === 'paid') {
    await markPaid(admin, charge, payment)
    return outcome
  }
  // Fora o pagamento em si, só vale o que veio da emissão atual da cobrança.
  if (charge.asaas_charge_id !== payment.id) return outcome

  // Devolvido o pagamento em dobro, sobra a baixa feita à mão.
  if (outcome === 'deleted' || (outcome === 'refunded' && charge.asaas_status === DUPLICATED)) {
    await clearGatewayFields(admin, charge.id, payment.id)
    return outcome
  }
  const update =
    outcome === 'refunded'
      ? { asaas_status: payment.status, status: 'cancelled' }
      : { asaas_status: payment.status, asaas_invoice_url: safeAsaasUrl(payment.invoiceUrl) }
  const { error } = await admin.from('charges').update(update).eq('id', charge.id).eq('asaas_charge_id', payment.id)
  if (error) throw error
  return outcome
}

async function findCharge(admin: Admin, schoolId: string, payment: GatewayPayment): Promise<ChargeRow | null> {
  const { data: linked, error } = await admin
    .from('charges')
    .select(CHARGE_FIELDS)
    .eq('school_id', schoolId)
    .eq('asaas_charge_id', payment.id)
    .maybeSingle()
  if (error) throw error
  if (linked) return linked as unknown as ChargeRow
  if (!isUuid(payment.externalReference)) return null

  const { data: referenced, error: referenceError } = await admin
    .from('charges')
    .select(CHARGE_FIELDS)
    .eq('school_id', schoolId)
    .eq('id', payment.externalReference)
    .maybeSingle()
  if (referenceError) throw referenceError
  return referenced as unknown as ChargeRow | null
}

/**
 * Aviso do Asaas sobre um pagamento: consulta de novo com a chave da escola e
 * aplica. Erros sobem, para o Asaas tentar outra vez.
 */
export async function syncPayment(schoolId: string, paymentId: string): Promise<PaymentOutcome | 'ignored'> {
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return 'ignored'
  const payment = await getPayment(apiKey, paymentId)
  if (!payment) return 'ignored'
  const admin = await createAdminClient()
  const charge = await findCharge(admin, schoolId, payment)
  if (!charge) return 'ignored'
  return applyPayment(admin, charge, payment)
}

// ── Baixa ou cancelamento feitos à mão ───────────────────────────────────────

/**
 * Tira do Asaas uma cobrança que a escola baixou ou cancelou aqui, para ninguém
 * pagar de novo. Sem `paymentId`, procura pela referência o que um envio sem resposta
 * possa ter criado. `paid`: já tinha sido paga lá, e a baixa foi feita agora.
 * `failed`: continua aberta no Asaas.
 */
export async function closeGatewayPayment(
  schoolId: string,
  chargeId: string,
  paymentId: string | null,
): Promise<'closed' | 'paid' | 'failed'> {
  try {
    const apiKey = await getSchoolApiKey(schoolId)
    if (!apiKey) return 'failed'
    const admin = await createAdminClient()
    const payment = paymentId ? await getPayment(apiKey, paymentId) : await findPayment(apiKey, chargeId)
    if (payment && paymentOutcome(payment) === 'paid') {
      const charge = await findCharge(admin, schoolId, payment)
      if (charge) await applyPayment(admin, charge, payment)
      return 'paid'
    }
    if (payment && isOpenAtGateway(payment.status) && !payment.deleted) await deletePayment(apiKey, payment.id)
    if (paymentId) {
      await clearGatewayFields(admin, chargeId, paymentId)
    } else {
      const { error } = await admin.from('charges').update({ asaas_status: null }).eq('id', chargeId).is('asaas_charge_id', null)
      if (error) throw error
    }
    return 'closed'
  } catch (error) {
    console.error('[cobranca] falha ao encerrar no Asaas', chargeId, error instanceof Error ? error.message : 'erro')
    return 'failed'
  }
}

/**
 * Antes de apagar um aluno: encerra no Asaas o que ele tem em aberto, porque a
 * cobrança some junto com ele. Uma falha aqui não impede a exclusão.
 */
export async function closeStudentPayments(studentId: string): Promise<void> {
  try {
    const admin = await createAdminClient()
    const { data: enrollments, error } = await admin.from('enrollments').select('id').eq('student_id', studentId)
    if (error) throw error
    const owners = [
      `student_id.eq.${studentId}`,
      ...(enrollments?.length ? [`enrollment_id.in.(${enrollments.map((row) => row.id).join(',')})`] : []),
    ]
    const { data: charges, error: chargesError } = await admin
      .from('charges')
      .select('id, school_id, asaas_charge_id')
      .in('asaas_status', OPEN_MARKS)
      .or(owners.join(','))
    if (chargesError) throw chargesError
    await inParallel(charges ?? [], async (charge) => {
      if (charge.school_id) await closeGatewayPayment(charge.school_id, charge.id, charge.asaas_charge_id)
    })
  } catch (error) {
    console.error('[cobranca] falha ao encerrar as cobranças do aluno', studentId, error instanceof Error ? error.message : 'erro')
  }
}

// ── Conferência diária ───────────────────────────────────────────────────────

export interface SyncSummary {
  checked: number
  paid: number
  closed: number
  resent: number
  failed: number
}

type SyncStep = 'paid' | 'closed' | 'resent' | 'failed' | 'same'

/**
 * Rede de segurança para avisos perdidos: confere o que está aberto no Asaas,
 * encerra lá o que já foi resolvido aqui e refaz envios que ficaram sem resposta.
 * Vai da conferida há mais tempo para a mais recente; o que não couber no tempo da
 * rota fica na frente da fila do dia seguinte.
 */
export async function syncOpenCharges(): Promise<SyncSummary> {
  const admin = await createAdminClient()
  const startedAt = Date.now()
  const steps: SyncStep[] = []
  while (Date.now() - startedAt < SYNC_BUDGET_MS) {
    const { data, error } = await admin
      .from('charges')
      .select(CHARGE_FIELDS)
      .in('asaas_status', OPEN_MARKS)
      .lt('updated_at', new Date(startedAt).toISOString())
      .order('updated_at')
      .limit(PARALLEL_CALLS)
    if (error) throw error
    const rows = (data ?? []) as unknown as ChargeRow[]
    if (rows.length === 0) break
    steps.push(...(await Promise.all(rows.map((charge) => syncOne(charge)))))
    await sendToBackOfQueue(admin, rows.map((charge) => charge.id))
  }
  const count = (kind: SyncStep): number => steps.filter((step) => step === kind).length
  return {
    checked: steps.length,
    paid: count('paid'),
    closed: count('closed'),
    resent: count('resent'),
    failed: count('failed'),
  }
}

/** Marca como conferida, mesmo a que falhou: uma cobrança presa não trava as outras. */
async function sendToBackOfQueue(admin: Admin, chargeIds: string[]): Promise<void> {
  const { error } = await admin.from('charges').update({ updated_at: new Date().toISOString() }).in('id', chargeIds)
  if (error) throw error
}

async function syncOne(charge: ChargeRow): Promise<SyncStep> {
  const schoolId = charge.school_id
  if (!schoolId) return 'same'
  try {
    if (charge.status === 'paid' || charge.status === 'cancelled') {
      return await closeGatewayPayment(schoolId, charge.id, charge.asaas_charge_id)
    }
    if (!charge.asaas_charge_id) {
      const summary = await sendCharges(schoolId, [charge.id])
      return summary.failed ? 'failed' : summary.sent ? 'resent' : 'same'
    }
    const outcome = await syncPayment(schoolId, charge.asaas_charge_id)
    return outcome === 'paid' ? 'paid' : 'same'
  } catch (cause) {
    console.error('[cobranca] falha na conferência', charge.id, cause instanceof Error ? cause.message : 'erro')
    return 'failed'
  }
}
