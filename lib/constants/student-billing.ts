import type { StatusTone } from '@/lib/constants/lessons'
import type { AccountStatus } from '@/lib/payments/student-billing/rules'

/** Como a situação da conta da escola no Asaas aparece na tela. */
export const ACCOUNT_STATUS_META: Record<AccountStatus, { label: string; tone: StatusTone }> = {
  none: { label: 'Não ativado', tone: 'neutral' },
  pending: { label: 'Em análise', tone: 'warning' },
  active: { label: 'Ativa', tone: 'success' },
  rejected: { label: 'Não aprovada', tone: 'danger' },
}
