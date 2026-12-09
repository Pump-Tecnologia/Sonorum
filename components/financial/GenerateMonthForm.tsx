'use client'

import { useActionState } from 'react'

import { PlainSubmit } from '@/components/ds/PlainSubmit'
import styles from '@/components/financial/financial.module.css'
import { generateMonthlyCharges, type GenerateMonthState } from '@/lib/actions/charges'

const initial: GenerateMonthState = { ok: false }

// "Gerar o mês inteiro": cria as cobranças do mês e conta o que fez, quem ficou
// de fora e por quê. Use com key={month} para o resumo não passar de um mês a outro.
export function GenerateMonthForm({ month }: { month: string }) {
  const [state, action, pending] = useActionState(generateMonthlyCharges, initial)
  const details = state.details ?? []

  return (
    <>
      <form action={action} onReset={(event) => event.preventDefault()}>
        <input type="hidden" name="month" value={month} />
        <PlainSubmit className={styles.bulk} pendingLabel="Gerando…">Gerar o mês inteiro</PlainSubmit>
      </form>
      {!pending && state.error && <p className={`${styles.warn} ${styles.generateNote}`} role="alert">{state.error}</p>}
      {!pending && state.ok && state.message && (
        <div className={`${styles.planNote} ${styles.generateNote}`} role="status">
          <strong>{state.message}</strong>
          {details.length > 0 && (
            <ul className={styles.generateDetails}>
              {details.map((d) => <li key={d}>{d}</li>)}
            </ul>
          )}
        </div>
      )}
    </>
  )
}
