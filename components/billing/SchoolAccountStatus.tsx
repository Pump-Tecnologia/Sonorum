'use client'

import { useActionState, useState } from 'react'

import { SubmitButton } from '@/components/ds/Button'
import { buttonClass } from '@/components/ds/buttonClass'
import { ExternalLink } from '@/components/ds/ExternalLink'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'
import { refreshBillingAccount, sendBillingDocument, type BillingActionState } from '@/lib/actions/student-billing'
import { ACCOUNT_STATUS_META, SUPPORT_EMAIL } from '@/lib/constants/student-billing'
import { RESOURCE_FILE_MAX_MB } from '@/lib/constants/uploads'
import { ACCOUNT_DOCUMENT_TYPES, needsDocument, type AccountStatus } from '@/lib/payments/student-billing/rules'

export interface PendingDocument {
  id: string
  title: string
  status: string
  /** Link do Asaas (documento e selfie). Null quando o arquivo vai por aqui. */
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
          <h2 className="sn-card-title">Conta de recebimento</h2>
          <InfoButton label="Sobre a conta de recebimento">
            A conta fica numa instituição de pagamento parceira do Sonorum, que recebe dos alunos e guarda o dinheiro da escola até o saque. Os documentos vão direto para a análise dela, e a situação muda aqui quando ela responde.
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
          A instituição de pagamento não aprovou a conta. Escreva para{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium underline underline-offset-2">{SUPPORT_EMAIL}</a>.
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
    return <p className="m-0 text-[15px] text-(--sn-text-muted)">Nenhum documento pendente agora. Se a conta acabou de ser aberta, atualize em alguns segundos.</p>
  }
  return (
    <ul className="m-0 list-none space-y-3 p-0">
      {documents.map((doc) => (
        <li key={doc.id} className="sn-subpanel flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 text-[15px] font-medium text-(--sn-ink)">{doc.title}</p>
            <p className="m-0 mt-0.5 text-sm text-(--sn-text-muted)">{DOCUMENT_LABEL[doc.status] ?? 'Em análise'}</p>
          </div>
          {doc.url && doc.status !== 'PENDING' && (
            <ExternalLink href={doc.url} className={buttonClass('primary', 'sm')}>Enviar documento</ExternalLink>
          )}
          {!doc.url && needsDocument(doc.status) && <DocumentUpload documentId={doc.id} title={doc.title} />}
        </li>
      ))}
    </ul>
  )
}

function DocumentUpload({ documentId, title }: { documentId: string; title: string }) {
  const [state, action] = useActionState(sendBillingDocument, initial)
  const [fileName, setFileName] = useState<string | null>(null)
  const inputId = `document-${documentId}`
  return (
    <form action={action} className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
      <input type="hidden" name="documentId" value={documentId} />
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        <input
          id={inputId}
          name="file"
          type="file"
          accept={ACCOUNT_DOCUMENT_TYPES.join(',')}
          className="peer sr-only"
          onChange={(event) => setFileName(event.target.files?.[0]?.name ?? null)}
        />
        {fileName && <span className="max-w-48 truncate text-sm text-(--sn-text-muted)" title={fileName}>{fileName}</span>}
        <label
          htmlFor={inputId}
          className={buttonClass(fileName ? 'ghost' : 'soft', 'sm', 'cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-(--sn-ink)')}
        >
          {fileName ? 'Trocar' : 'Escolher arquivo'}
          <span className="sr-only">{` de ${title}`}</span>
        </label>
        {fileName && <SubmitButton size="sm" pendingLabel="Enviando…">Enviar</SubmitButton>}
        <InfoButton label={`Sobre o envio de ${title}`} align="end">
          {`PDF, JPG ou PNG de até ${RESOURCE_FILE_MAX_MB} MB. O arquivo vai direto para a instituição de pagamento e não fica guardado no Sonorum.`}
        </InfoButton>
      </div>
      {state.error && <p className="sn-alert" role="alert">{state.error}</p>}
      {state.ok && <p className="sn-notice-ok" role="status">Arquivo enviado. Ele aparece como em análise.</p>}
    </form>
  )
}
