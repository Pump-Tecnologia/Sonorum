'use client'

import { useActionState, useOptimistic, useState } from 'react'

import { buttonClass } from '@/components/ds/buttonClass'
import { PlainSubmit } from '@/components/ds/PlainSubmit'
import { useArmed } from '@/components/ds/useArmed'
import styles from '@/components/financial/financial.module.css'
import { updateChargeStatus, type ChargeStatusState } from '@/lib/actions/charges'
import { CHARGE_STATUS_META, CHARGE_STATUSES, PAYMENT_METHODS } from '@/lib/finance'

interface Props {
  chargeId: string
  /** Status efetivo (uma pendente vencida já chega como "overdue"). */
  currentStatus: string
}

const TONE: Record<string, string> = {
  pending: styles['status-pending'],
  paid: styles['status-paid'],
  overdue: styles['status-overdue'],
  cancelled: styles['status-cancelled'],
}

const initial: ChargeStatusState = { ok: true }

// Pílula de status que também troca o status. "Paga" pede a forma de pagamento,
// "Cancelada" pede confirmação; os demais enviam na hora. Se o servidor recusar,
// a pílula volta ao status real e o motivo aparece embaixo.
export function ChargeStatusForm({ chargeId, currentStatus }: Props) {
  // Escolha que ainda espera o 2º passo (forma de pagamento ou confirmação).
  const [draft, setDraft] = useState<string | null>(null)
  const { armed, arm, disarm, hold } = useArmed()
  const [optimistic, setOptimistic] = useOptimistic(currentStatus)
  const [state, action, pending] = useActionState(async (prev: ChargeStatusState, formData: FormData) => {
    setOptimistic(String(formData.get('status') ?? currentStatus))
    const result = await updateChargeStatus(prev, formData)
    setDraft(null)
    disarm()
    return result
  }, initial)

  // A pergunta do cancelamento some sozinha; aí a pílula volta ao status real.
  const choice = draft === 'cancelled' && !armed ? null : draft
  const shown = choice ?? optimistic
  const askCancel = choice === 'cancelled'
  const askMethod = choice === 'paid'

  function choose(next: string, form: HTMLFormElement | null) {
    disarm()
    // Cancelada não reabre: envia direto e o servidor explica o motivo.
    if (currentStatus === 'cancelled' || next === currentStatus) {
      setDraft(null)
      if (next !== currentStatus) form?.requestSubmit()
      return
    }
    if (next === 'paid') {
      setDraft('paid')
      return
    }
    if (next === 'cancelled') {
      setDraft('cancelled')
      arm()
      return
    }
    setDraft(null)
    form?.requestSubmit()
  }

  return (
    <form action={action} onSubmit={hold} onReset={(event) => event.preventDefault()} className={styles.statusPick}>
      <input type="hidden" name="chargeId" value={chargeId} />
      <select
        name="status"
        value={shown}
        aria-label="Status da cobrança"
        disabled={pending}
        onChange={(e) => choose(e.target.value, e.currentTarget.form)}
        className={`${styles.statusSelect} ${TONE[shown] ?? ''}`}
      >
        {CHARGE_STATUSES.map((s) => (
          <option key={s} value={s}>{CHARGE_STATUS_META[s].label}</option>
        ))}
      </select>

      {askMethod && (
        <span className={styles.statusExtra}>
          <select name="paymentMethod" defaultValue={PAYMENT_METHODS[0]} aria-label="Forma de pagamento" className={styles.methodSelect}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <PlainSubmit className={styles.confirm} pendingLabel="Salvando…">Confirmar</PlainSubmit>
        </span>
      )}

      {askCancel && (
        <span className={styles.statusExtra} role="alert">
          <span className={styles.statusQuestion}>Cancelar esta cobrança?</span>
          <PlainSubmit className={buttonClass('danger', 'sm')} pendingLabel="Cancelando…">Cancelar cobrança</PlainSubmit>
          <button
            type="button"
            className={buttonClass('ghost', 'sm')}
            onClick={() => {
              setDraft(null)
              disarm()
            }}
          >
            Voltar
          </button>
        </span>
      )}

      {!pending && !choice && state.error && <p role="alert" className={`sn-error ${styles.statusNote}`}>{state.error}</p>}
      {!pending && !choice && state.message && <p role="status" className={`${styles.statusNote} ${styles.statusMessage}`}>{state.message}</p>}
    </form>
  )
}
