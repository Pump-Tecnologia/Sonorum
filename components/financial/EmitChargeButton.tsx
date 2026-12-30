'use client'

import { useActionState } from 'react'

import dsStyles from '@/components/ds/ds.module.css'
import { PlainSubmit } from '@/components/ds/PlainSubmit'
import styles from '@/components/financial/financial.module.css'
import { emitCharge, type BillingActionState } from '@/lib/actions/student-billing'

const initial: BillingActionState = { ok: false }

/** Item do menu da cobrança: emite no Asaas a que ainda não foi. */
export function EmitChargeButton({ chargeId }: { chargeId: string }) {
  const [state, action] = useActionState(emitCharge, initial)
  return (
    <form action={action}>
      <input type="hidden" name="chargeId" value={chargeId} />
      <PlainSubmit className={dsStyles.menuItem} pendingLabel="Emitindo…">Emitir com Pix, boleto e cartão</PlainSubmit>
      {state.error && <p className={styles.menuError} role="alert">{state.error}</p>}
    </form>
  )
}
