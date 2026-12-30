'use client'

import { useActionState } from 'react'

import { SubmitButton } from '@/components/ds/Button'
import { buttonClass } from '@/components/ds/buttonClass'
import { ExternalLink } from '@/components/ds/ExternalLink'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'
import { refreshBillingAccount, type BillingActionState } from '@/lib/actions/student-billing'
import { ACCOUNT_STATUS_META } from '@/lib/constants/student-billing'
import type { AccountStatus } from '@/lib/payments/student-billing/rules'

export interface PendingDocument {
  id: string
  title: string
  status: string
  /** Link do Asaas para enviar. Null quando o envio é pelo e-mail que ele manda. */
  url: string | null
}

interface SchoolAccountStatusProps {
  status: Exclude<AccountStatus, 'none'>
  /** Null quando não deu para consultar o Asaas. */
  documents: PendingDocument[] | null
}

const DOCUMENT_LABEL: Record<string, string> = {
  NOT_SENT: 'Falta enviar',
  PENDING: 'Em análise',
  REJECTED: 'Recusado, envie de novo',
  EXPIRED: 'Vencido, envie de novo',
}

const initial: BillingActionState = { ok: false }

export function SchoolAccountStatus({ status, documents }: SchoolAccountStatusProps) {
  const [state, action] = useActionState(refreshBillingAccount, initial)
  const meta = ACCOUNT_STATUS_META[status]

  return (
    <Card className="flex max-w-3xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <h2 className="sn-card-title">Conta no Asaas</h2>
          <InfoButton label="Sobre a conta no Asaas">
            O Asaas é a instituição de pagamento que recebe dos alunos e repassa para a escola. A análise dos documentos leva até 48 horas.
          </InfoButton>
        </div>
        <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
      </div>

      {state.error && <p className="sn-alert" role="alert">{state.error}</p>}

      {status === 'active' && (
        <p className="sn-notice-ok">As próximas cobranças já saem com Pix, boleto e cartão.</p>
      )}
      {status === 'rejected' && (
        <p className="sn-alert">
          O Asaas não aprovou a conta. Escreva para{' '}
          <a href="mailto:suporte@sonorum.com.br" className="font-medium underline underline-offset-2">suporte@sonorum.com.br</a>.
        </p>
      )}
      {status === 'pending' && <DocumentList documents={documents} />}

      {status !== 'active' && (
        <form action={action}>
          <SubmitButton variant="soft" size="sm" pendingLabel="Consultando…">Atualizar situação</SubmitButton>
        </form>
      )}
    </Card>
  )
}

function DocumentList({ documents }: { documents: PendingDocument[] | null }) {
  if (documents === null) {
    return <p className="m-0 text-[15px] text-(--sn-text-muted)">Não foi possível buscar os documentos. Atualize em alguns segundos.</p>
  }
  if (documents.length === 0) {
    return <p className="m-0 text-[15px] text-(--sn-text-muted)">Nenhum documento pendente. A conta está em análise.</p>
  }
  return (
    <ul className="m-0 list-none space-y-3 p-0">
      {documents.map((doc) => (
        <li key={doc.id} className="sn-subpanel flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 text-[15px] font-medium text-(--sn-ink)">{doc.title}</p>
            <p className="m-0 mt-0.5 text-sm text-(--sn-text-muted)">
              {doc.status === 'NOT_SENT' && !doc.url ? 'Envie pelo link que o Asaas mandou por e-mail' : DOCUMENT_LABEL[doc.status] ?? 'Em análise'}
            </p>
          </div>
          {doc.url && doc.status !== 'PENDING' && (
            <ExternalLink href={doc.url} className={buttonClass('primary', 'sm')}>Enviar documento</ExternalLink>
          )}
        </li>
      ))}
    </ul>
  )
}
