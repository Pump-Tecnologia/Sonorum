import type { StatusTone } from '@/lib/constants/lessons'
import type { AccountStatus } from '@/lib/payments/student-billing/rules'

/** Como a situação da conta da escola no Asaas aparece na tela. */
export const ACCOUNT_STATUS_META: Record<AccountStatus, { label: string; tone: StatusTone }> = {
  none: { label: 'Não ativado', tone: 'neutral' },
  pending: { label: 'Em análise', tone: 'warning' },
  active: { label: 'Ativa', tone: 'success' },
  rejected: { label: 'Não aprovada', tone: 'danger' },
}

/** Como cada situação de saque aparece na tela. Status novo do Asaas cai em "Em processamento". */
export const TRANSFER_STATUS_META: Record<string, { label: string; tone: StatusTone }> = {
  PENDING: { label: 'Em processamento', tone: 'warning' },
  SCHEDULED: { label: 'Agendado', tone: 'warning' },
  BANK_PROCESSING: { label: 'Em processamento', tone: 'warning' },
  BLOCKED: { label: 'Em análise', tone: 'warning' },
  DONE: { label: 'Concluído', tone: 'success' },
  CANCELLED: { label: 'Cancelado', tone: 'neutral' },
  FAILED: { label: 'Não concluído', tone: 'danger' },
}

export function transferStatus(status: string): { label: string; tone: StatusTone } {
  return TRANSFER_STATUS_META[status] ?? { label: 'Em processamento', tone: 'warning' }
}

/** Para onde a escola escreve quando algo do recebimento precisa de nós (estorno, conta recusada). */
export const SUPPORT_EMAIL = 'suporte@sonorum.com.br'
