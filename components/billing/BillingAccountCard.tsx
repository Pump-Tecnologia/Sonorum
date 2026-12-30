import { LinkButton } from '@/components/ds/Button'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'
import { ACCOUNT_STATUS_META } from '@/lib/constants/student-billing'
import type { AccountStatus } from '@/lib/payments/student-billing/rules'

const ACTION_LABEL: Record<AccountStatus, string> = {
  none: 'Ativar',
  pending: 'Ver documentos',
  active: 'Ver conta',
  rejected: 'Ver conta',
}

/** Card de Configurações que leva ao recebimento automático. */
export function BillingAccountCard({ status }: { status: AccountStatus }) {
  const meta = ACCOUNT_STATUS_META[status]
  return (
    <Card>
      <div className="mb-4 flex items-center gap-1">
        <h2 className="sn-card-title">Recebimento automático</h2>
        <InfoButton label="Sobre o recebimento automático" align="end">
          O aluno paga por Pix, boleto ou cartão e a cobrança muda para paga sozinha. O dinheiro fica no saldo da escola, aqui no Sonorum, até o saque. A instituição de pagamento desconta uma tarifa por pagamento recebido.
        </InfoButton>
      </div>
      <div className="sn-subpanel flex flex-wrap items-center justify-between gap-2">
        <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
        <LinkButton href="/admin/settings/recebimentos" variant="soft" size="sm">{ACTION_LABEL[status]}</LinkButton>
      </div>
    </Card>
  )
}
