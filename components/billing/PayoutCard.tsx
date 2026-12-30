'use client'

import { useActionState, useState } from 'react'

import { Button, SubmitButton } from '@/components/ds/Button'
import styles from '@/components/ds/ds.module.css'
import { Input } from '@/components/ds/Field'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'
import { requestBillingPayout, type BillingActionState } from '@/lib/actions/student-billing'
import { transferStatus } from '@/lib/constants/student-billing'
import { cn } from '@/lib/cn'
import { formatBRL } from '@/lib/format'
import { parseAmount } from '@/lib/payments/student-billing/rules'

export interface PayoutTransfer {
  id: string
  status: string
  value: number
  dateCreated: string | null
  failReason: string | null
}

interface PayoutCardProps {
  /** Null quando o Asaas não respondeu. */
  summary: { balance: number; destination: string; transfers: PayoutTransfer[] } | null
}

const initial: BillingActionState = { ok: false }

const amountText = (value: number): string => value.toFixed(2).replace('.', ',')
const dateText = (iso: string | null): string => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '')

export function PayoutCard({ summary }: PayoutCardProps) {
  return (
    <Card className="mt-6 flex max-w-3xl flex-col gap-5">
      <div className="flex items-center gap-1">
        <h2 className="sn-card-title">Saldo</h2>
        <InfoButton label="Sobre o saldo e o saque">
          {summary
            ? `O que os alunos pagam fica aqui até o saque. O saque vai por Pix para a chave ${summary.destination}, que é o CPF ou CNPJ do titular da conta, e essa chave precisa estar cadastrada em algum banco. Se houver tarifa de saque, ela sai do saldo.`
            : 'O que os alunos pagam fica aqui até o saque, que vai por Pix para o CPF ou CNPJ do titular da conta.'}
        </InfoButton>
      </div>
      {summary ? <PayoutBody summary={summary} /> : (
        <p className="m-0 text-[15px] text-(--sn-text-muted)">Não foi possível consultar o saldo agora. Atualize a página em alguns minutos.</p>
      )}
    </Card>
  )
}

function PayoutBody({ summary }: { summary: NonNullable<PayoutCardProps['summary']> }) {
  const [armed, setArmed] = useState(false)
  const [value, setValue] = useState(amountText(summary.balance))
  const [localError, setLocalError] = useState<string | null>(null)
  const [state, action] = useActionState(async (prev: BillingActionState, formData: FormData) => {
    const result = await requestBillingPayout(prev, formData)
    setArmed(false)
    if (result.ok) setValue('')
    return result
  }, initial)
  const parsed = parseAmount(value)
  const canWithdraw = summary.balance > 0
  const fieldError = localError ?? state.fieldErrors?.value

  // Primeiro clique confere o valor e pergunta; o segundo pede o saque.
  function arm() {
    const error = parsed === null
      ? 'Informe um valor, por exemplo 150,00.'
      : parsed > summary.balance ? `O saldo disponível é ${formatBRL(summary.balance)}.` : null
    setLocalError(error)
    setArmed(error === null)
  }

  return (
    <>
      <p className="m-0 text-[32px] font-semibold tracking-tight text-(--sn-ink)">{formatBRL(summary.balance)}</p>

      {canWithdraw && (
        <form action={action} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className={cn(styles.field, 'w-full sm:w-56')}>
              <label htmlFor="payout-value" className={styles.label}>Valor do saque (R$)</label>
              <Input
                id="payout-value"
                name="value"
                inputMode="decimal"
                autoComplete="off"
                value={value}
                readOnly={armed}
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? 'payout-value-error' : undefined}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
            {!armed && <Button onClick={arm}>Sacar</Button>}
          </div>
          {fieldError && <p id="payout-value-error" className={styles.error} role="alert">{fieldError}</p>}
          {armed && parsed !== null && (
            <div className="sn-subpanel flex flex-wrap items-center gap-2" role="alert">
              <span className="mr-auto text-[15px] text-(--sn-ink)">{`Mandar ${formatBRL(parsed)} para o Pix ${summary.destination}?`}</span>
              <Button variant="ghost" size="sm" onClick={() => setArmed(false)}>Voltar</Button>
              <SubmitButton size="sm" pendingLabel="Pedindo…">Confirmar saque</SubmitButton>
            </div>
          )}
        </form>
      )}

      {state.error && <p className="sn-alert" role="alert">{state.error}</p>}
      {state.ok && <p className="sn-notice-ok" role="status">Saque pedido. Acompanhe a situação na lista abaixo.</p>}

      {summary.transfers.length > 0 && (
        <section aria-labelledby="payout-history-title" className="flex flex-col gap-3">
          <h3 id="payout-history-title" className="m-0 text-[15px] font-semibold text-(--sn-ink)">Últimos saques</h3>
          <ul className="m-0 list-none space-y-2 p-0">
            {summary.transfers.map((transfer) => {
              const meta = transferStatus(transfer.status)
              return (
                <li key={transfer.id} className="sn-subpanel flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="m-0 text-[15px] font-medium text-(--sn-ink)">{formatBRL(transfer.value)}</p>
                    <p className="m-0 mt-0.5 text-sm text-(--sn-text-muted)">
                      {transfer.status === 'FAILED' && transfer.failReason ? transfer.failReason : dateText(transfer.dateCreated)}
                    </p>
                  </div>
                  <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </>
  )
}
