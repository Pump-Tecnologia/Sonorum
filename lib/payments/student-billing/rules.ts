// Regras puras da cobrança dos alunos pelo Asaas (sem rede e sem banco).

export type AccountStatus = 'none' | 'pending' | 'active' | 'rejected'

/** O que um pagamento do Asaas significa para a nossa cobrança. */
export type PaymentOutcome = 'paid' | 'open' | 'refunded' | 'deleted'

export interface GatewayPayment {
  id: string
  status: string
  value: number | null
  originalValue: number | null
  billingType: string | null
  externalReference: string | null
  invoiceUrl: string | null
  clientPaymentDate: string | null
  deleted: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID.test(value)
}

// ── Documentos ───────────────────────────────────────────────────────────────

/** Tira pontuação e deixa em maiúsculas (o CNPJ pode ter letras desde julho de 2026). */
export function normalizeDocument(value: string): string {
  return value.replace(/[^0-9a-z]/gi, '').toUpperCase()
}

function checkDigit(values: number[], weights: number[]): number {
  const sum = values.reduce((total, value, i) => total + value * weights[i], 0)
  const rest = sum % 11
  return rest < 2 ? 0 : 11 - rest
}

export function isValidCpf(doc: string): boolean {
  if (!/^\d{11}$/.test(doc) || /^(\d)\1{10}$/.test(doc)) return false
  const d = [...doc].map(Number)
  const first = checkDigit(d.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2])
  const second = checkDigit(d.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2])
  return d[9] === first && d[10] === second
}

export function isValidCnpj(doc: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(doc) || /^(.)\1{13}$/.test(doc)) return false
  // Regra da Receita: cada caractere vale o código ASCII menos 48 (0 a 9 não mudam).
  const d = [...doc].map((char) => char.charCodeAt(0) - 48)
  const first = checkDigit(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const second = checkDigit(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return d[12] === first && d[13] === second
}

export function isValidDocument(doc: string): boolean {
  return doc.length === 11 ? isValidCpf(doc) : isValidCnpj(doc)
}

/** Parte do documento que guardamos para a escola conferir. */
export function documentHint(doc: string): string {
  return doc.slice(-3)
}

// ── Cobrança enviada ao Asaas ────────────────────────────────────────────────

export interface ChargeForGateway {
  id: string
  amount: number
  earlyPayAmount: number | null
  dueDate: string // YYYY-MM-DD
  description: string
}

export interface PaymentDraft {
  customer: string
  billingType: 'UNDEFINED'
  value: number
  dueDate: string
  description: string
  externalReference: string
  discount?: { value: number; dueDateLimitDays: 0; type: 'FIXED' }
}

function cents(value: number): number {
  return Math.round(value * 100)
}

/**
 * Monta a cobrança. `UNDEFINED` deixa o aluno escolher entre Pix, boleto e cartão.
 * O desconto de pontualidade vira desconto do Asaas, válido até o vencimento. Uma
 * cobrança já vencida vai com vencimento hoje e sem o desconto.
 */
export function paymentDraft(charge: ChargeForGateway, customerId: string, today: string): PaymentDraft {
  const isLate = charge.dueDate < today
  const discountCents = charge.earlyPayAmount == null ? 0 : cents(charge.amount) - cents(charge.earlyPayAmount)
  const draft: PaymentDraft = {
    customer: customerId,
    billingType: 'UNDEFINED',
    value: cents(charge.amount) / 100,
    dueDate: isLate ? today : charge.dueDate,
    description: charge.description.slice(0, 500),
    externalReference: charge.id,
  }
  if (isLate || discountCents <= 0) return draft
  return { ...draft, discount: { value: discountCents / 100, dueDateLimitDays: 0, type: 'FIXED' } }
}

// ── Leitura do que o Asaas devolve ───────────────────────────────────────────

const PAID = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'DUNNING_RECEIVED'])

export function paymentOutcome(payment: Pick<GatewayPayment, 'status' | 'deleted'>): PaymentOutcome {
  if (PAID.has(payment.status)) return 'paid'
  if (payment.status === 'REFUNDED') return 'refunded'
  if (payment.deleted) return 'deleted'
  return 'open'
}

/** Nosso marcador em charges.asaas_status: baixada à mão e também paga no Asaas. */
export const DUPLICATED = 'DUPLICATED'

/** O dinheiro desta cobrança entrou (ou foi registrado) no Asaas. */
export function isPaidAtGateway(status: string | null | undefined): boolean {
  return status != null && PAID.has(status)
}

// Mesmos nomes de PAYMENT_METHODS (lib/finance).
const METHOD: Record<string, string> = {
  PIX: 'Pix',
  BOLETO: 'Boleto',
  CREDIT_CARD: 'Cartão',
  DEBIT_CARD: 'Cartão',
  TRANSFER: 'Transferência',
  DEPOSIT: 'Transferência',
}

export function methodLabel(billingType: string | null): string | null {
  return billingType ? METHOD[billingType] ?? null : null
}

export function accountStatusFrom(general: string | null | undefined): AccountStatus {
  if (general === 'APPROVED') return 'active'
  if (general === 'REJECTED') return 'rejected'
  return 'pending'
}

/** Estados em que o pagamento ainda pode ser feito no Asaas. */
export function isOpenAtGateway(status: string | null | undefined): boolean {
  return status === 'PENDING' || status === 'OVERDUE'
}

interface ChargeAmounts {
  amount: number
  earlyPayAmount: number | null
  dueDate: string
}

/**
 * Quanto a escola recebeu. O Asaas informa `value`, e `originalValue` quando o
 * valor pago mudou (desconto ou juros). Se vier só o valor cheio e o pagamento
 * foi feito até o vencimento, o desconto de pontualidade foi aplicado.
 */
export function receivedAmount(
  payment: Pick<GatewayPayment, 'value' | 'originalValue' | 'clientPaymentDate'>,
  charge: ChargeAmounts,
  today: string,
): number {
  const paidOn = payment.clientPaymentDate ?? today
  const expected = charge.earlyPayAmount != null && paidOn <= charge.dueDate ? charge.earlyPayAmount : charge.amount
  if (payment.value == null) return expected
  if (payment.originalValue != null) return payment.value
  return cents(payment.value) === cents(charge.amount) ? expected : payment.value
}

/** Só aceita link https do próprio Asaas, para nunca mandar ninguém a outro site. */
export function safeAsaasUrl(value: string | null | undefined): string | null {
  const url = httpsUrl(value)
  if (!url) return null
  const { hostname } = new URL(url)
  return hostname === 'asaas.com' || hostname.endsWith('.asaas.com') ? url : null
}

/** O envio de documentos abre num domínio parceiro do Asaas: exige só https. */
export function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

// ── Documentos da conta (BaaS) ───────────────────────────────────────────────

/** Formatos que a escola pode enviar quando o Asaas não manda link. */
export const ACCOUNT_DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const

/** Grupos que ainda esperam um arquivo da escola. */
export function needsDocument(status: string): boolean {
  return status === 'NOT_SENT' || status === 'REJECTED' || status === 'EXPIRED'
}

// ── Saque ────────────────────────────────────────────────────────────────────

/**
 * Tipo da chave Pix do próprio titular. O saque só vai para o CPF/CNPJ dono da
 * conta: assim, quem entrar no painel da escola não consegue mandar o dinheiro
 * para outra pessoa. Null quando o documento não é um CPF ou CNPJ válido.
 */
export function holderPixKey(cpfCnpj: string): { key: string; type: 'CPF' | 'CNPJ' } | null {
  const doc = normalizeDocument(cpfCnpj)
  if (doc.length === 11 && isValidCpf(doc)) return { key: doc, type: 'CPF' }
  if (doc.length === 14 && isValidCnpj(doc)) return { key: doc, type: 'CNPJ' }
  return null
}

/** CPF ou CNPJ com o meio escondido, para a escola reconhecer para onde vai o saque. */
export function maskedDocument(cpfCnpj: string): string {
  const doc = normalizeDocument(cpfCnpj)
  if (doc.length === 11) return `***.${doc.slice(3, 6)}.${doc.slice(6, 9)}-**`
  if (doc.length === 14) return `${doc.slice(0, 2)}.***.***/${doc.slice(8, 12)}-${doc.slice(12)}`
  return `final ${doc.slice(-3)}`
}

const WITH_THOUSANDS = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/
const PLAIN_AMOUNT = /^\d+([.,]\d{1,2})?$/

/**
 * Valor digitado pela escola ("1.234,56", "1234,56" ou "1234.56") em reais.
 * Null quando não é um valor positivo com até dois centavos.
 */
export function parseAmount(text: string): number | null {
  const raw = text.trim().replace(/^R\$\s*/i, '')
  let normalized: string
  if (WITH_THOUSANDS.test(raw)) normalized = raw.replace(/\./g, '').replace(',', '.')
  else if (PLAIN_AMOUNT.test(raw)) normalized = raw.replace(',', '.')
  else return null
  const value = Number(normalized)
  return Number.isFinite(value) && value > 0 ? cents(value) / 100 : null
}

