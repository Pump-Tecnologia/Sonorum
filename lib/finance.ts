import type { ChargeStatus } from '@/lib/types/app'
import { dateInBR } from '@/lib/timezone'

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral'

// Rótulo único do status da cobrança (feminino: "a cobrança"). Vale para a etiqueta,
// para o seletor do Financeiro e para a tela do aluno.
export const CHARGE_STATUS_META: Record<ChargeStatus, { label: string; tone: StatusTone }> = {
  pending: { label: 'Pendente', tone: 'warning' },
  paid: { label: 'Paga', tone: 'success' },
  overdue: { label: 'Atrasada', tone: 'danger' },
  cancelled: { label: 'Cancelada', tone: 'neutral' },
}

export const CHARGE_STATUSES = Object.keys(CHARGE_STATUS_META) as ChargeStatus[]

export function isChargeStatus(value: string): value is ChargeStatus {
  return (CHARGE_STATUSES as string[]).includes(value)
}

// Status EFETIVO: uma cobrança pendente com vencimento já passado conta como
// atrasada, sem precisar de write/cron. Comparação por string ISO (YYYY-MM-DD).
export function effectiveChargeStatus(
  status: string,
  dueDate: string | null,
  today: Date = new Date(),
): ChargeStatus {
  if (status === 'pending' && dueDate && dueDate < dateInBR(today)) {
    return 'overdue'
  }
  return status as ChargeStatus
}

export function chargeStatusMeta(status: string): { label: string; tone: StatusTone } {
  return CHARGE_STATUS_META[status as ChargeStatus] ?? { label: status, tone: 'neutral' }
}

export const PAYMENT_METHODS = ['Pix', 'Dinheiro', 'Cartão', 'Transferência', 'Boleto'] as const

export function isPaymentMethod(value: string): value is (typeof PAYMENT_METHODS)[number] {
  return (PAYMENT_METHODS as readonly string[]).includes(value)
}

// Como o pagamento entra numa frase ("Paga pelo Pix em 08/10/2026"). Vazio sem forma de pagamento.
const PAID_VIA: Record<string, string> = {
  Pix: 'pelo Pix',
  Dinheiro: 'em dinheiro',
  Cartão: 'no cartão',
  Transferência: 'por transferência',
  Boleto: 'no boleto',
}
export function paidVia(method: string | null | undefined): string {
  if (!method) return ''
  return `${PAID_VIA[method] ?? `via ${method}`} `
}

// ── Tipo de cobrança do plano ────────────────────────────────────────────────
export type BillingType = 'monthly' | 'per_class'

export const BILLING_TYPES: { value: BillingType; label: string; hint: string }[] = [
  { value: 'monthly', label: 'Mensalidade', hint: 'Valor fixo todo mês' },
  { value: 'per_class', label: 'Por aula', hint: 'Preço por aula realizada no mês' },
]

export function billingTypeLabel(t: string): string {
  return t === 'per_class' ? 'Por aula' : 'Mensalidade'
}

// Valor a receber numa cobrança considerando o desconto de pontualidade:
// se há valor com desconto e o pagamento ocorre até o vencimento → valor com
// desconto; senão, valor cheio. Comparação por string ISO (YYYY-MM-DD).
export function amountForPayment(
  amount: number,
  earlyPayAmount: number | null,
  dueDate: string,
  paidOn: string,
): number {
  if (earlyPayAmount != null && paidOn <= dueDate) return earlyPayAmount
  return amount
}

// ── "Gerar o mês inteiro": quem recebe cobrança e quem fica de fora ──────────
export interface MonthEnrollment {
  id: string
  studentId: string
  studentName: string
  dueDay: number
  customAmount: number | null
  plan: { amount: number; billingType: string; earlyPayAmount: number | null } | null
}

export interface MonthExistingCharge {
  enrollmentId: string
  dueDate: string
  status: string
}

export interface MonthChargeDraft {
  enrollmentId: string
  studentId: string
  amount: number
  earlyPayAmount: number | null
  dueDate: string
}

// exists: já tem cobrança no mês; cancelled: a deste vencimento foi cancelada;
// no_lessons: plano por aula sem aula dada no mês; zero_amount: valor zerado.
export type MonthSkipReason = 'exists' | 'cancelled' | 'no_lessons' | 'zero_amount'

export interface MonthChargePlan {
  drafts: MonthChargeDraft[]
  skipped: Array<{ studentName: string; reason: MonthSkipReason }>
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * Cobranças a criar no mês, uma por matrícula ativa. Não cria de novo a de quem já
 * tem cobrança no mês nem reabre a cancelada (cancelar pode ter sido de propósito).
 */
export function planMonthCharges(input: {
  year: number
  month: number
  enrollments: MonthEnrollment[]
  attendedByStudent: Record<string, number>
  existing: MonthExistingCharge[]
}): MonthChargePlan {
  const { year, month } = input
  const monthPrefix = `${String(year).padStart(4, '0')}-${pad2(month)}-`
  // Último dia do mês: vencimento no dia 29 a 31 não passa para o mês seguinte.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()

  const existingByEnrollment = new Map<string, MonthExistingCharge[]>()
  for (const charge of input.existing) {
    if (!charge.dueDate.startsWith(monthPrefix)) continue
    existingByEnrollment.set(charge.enrollmentId, [...(existingByEnrollment.get(charge.enrollmentId) ?? []), charge])
  }

  const drafts: MonthChargeDraft[] = []
  const skipped: MonthChargePlan['skipped'] = []

  for (const e of input.enrollments) {
    const dueDate = `${monthPrefix}${pad2(Math.min(Math.max(e.dueDay, 1), lastDay))}`
    const charges = existingByEnrollment.get(e.id) ?? []
    if (charges.some((c) => c.status !== 'cancelled')) {
      skipped.push({ studentName: e.studentName, reason: 'exists' })
      continue
    }
    if (charges.some((c) => c.dueDate === dueDate)) {
      skipped.push({ studentName: e.studentName, reason: 'cancelled' })
      continue
    }

    const unit = e.customAmount != null ? Number(e.customAmount) : Number(e.plan?.amount ?? 0)
    let amount = unit
    let earlyPayAmount: number | null = null
    if (e.plan?.billingType === 'per_class') {
      const count = input.attendedByStudent[e.studentId] ?? 0
      if (count === 0) {
        skipped.push({ studentName: e.studentName, reason: 'no_lessons' })
        continue
      }
      amount = unit * count
    } else if (e.customAmount == null && e.plan?.earlyPayAmount != null) {
      // O desconto de pontualidade só vale quando o valor não foi trocado na matrícula.
      earlyPayAmount = Number(e.plan.earlyPayAmount)
    }

    if (!(amount > 0)) {
      skipped.push({ studentName: e.studentName, reason: 'zero_amount' })
      continue
    }
    drafts.push({ enrollmentId: e.id, studentId: e.studentId, amount, earlyPayAmount, dueDate })
  }

  return { drafts, skipped }
}

const MAX_NAMES = 4

// "Ana", "Ana e Bruno", "Ana, Bruno e Carla", "Ana, Bruno, Carla, Davi e mais 2".
export function joinNames(names: string[], max = MAX_NAMES): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length > max) return `${names.slice(0, max).join(', ')} e mais ${names.length - max}`
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

const SKIP_SENTENCE: Record<Exclude<MonthSkipReason, 'exists'>, (who: string, many: boolean) => string> = {
  no_lessons: (who, many) => `${who} ${many ? 'ficaram' : 'ficou'} de fora porque o plano é por aula e não ${many ? 'tiveram' : 'teve'} aula dada no mês.`,
  cancelled: (who, many) => `${who} ${many ? 'ficaram' : 'ficou'} de fora porque a cobrança deste vencimento foi cancelada. Para cobrar, use Nova cobrança.`,
  zero_amount: (who, many) => `${who} ${many ? 'ficaram' : 'ficou'} de fora porque o valor da mensalidade está zerado.`,
}

/** Resumo de "Gerar o mês inteiro": quantas criou, quantas já existiam e quem ficou de fora, com o motivo. */
export function describeMonthGeneration(input: {
  created: number
  existing: number
  skipped: Array<{ studentName: string; reason: MonthSkipReason }>
  withoutPlan: number
}): { message: string; details: string[] } {
  const { created, existing } = input
  let message: string
  if (created > 0) {
    message = created === 1 ? '1 cobrança criada.' : `${created} cobranças criadas.`
    if (existing > 0) message += existing === 1 ? ' 1 já existia.' : ` ${existing} já existiam.`
  } else if (existing > 0) {
    message = existing === 1 ? 'Nenhuma cobrança nova: a deste mês já existia.' : `Nenhuma cobrança nova: as ${existing} deste mês já existiam.`
  } else {
    message = 'Nenhuma cobrança nova.'
  }

  const details: string[] = []
  for (const reason of ['no_lessons', 'cancelled', 'zero_amount'] as const) {
    const names = input.skipped.filter((s) => s.reason === reason).map((s) => s.studentName)
    if (names.length > 0) details.push(SKIP_SENTENCE[reason](joinNames(names), names.length > 1))
  }
  if (input.withoutPlan > 0) {
    details.push(input.withoutPlan === 1 ? '1 aluno sem plano ficou de fora.' : `${input.withoutPlan} alunos sem plano ficaram de fora.`)
  }
  return { message, details }
}
