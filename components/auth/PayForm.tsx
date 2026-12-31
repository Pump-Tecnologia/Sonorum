'use client'

import { useActionState, useEffect, useRef } from 'react'

import { AuthField, AuthInput } from '@/components/auth/AuthField'
import { AuthSubmit } from '@/components/auth/AuthSubmit'
import styles from '@/components/auth/auth.module.css'
import { DOCUMENT_INFO } from '@/components/auth/copy'
import { startLockedSubscriptionCheckout, type CheckoutActionState } from '@/lib/actions/billing'

const initial: CheckoutActionState = { ok: false }

interface PayFormProps {
  planId: string
  /** A escola ainda não tem CPF ou CNPJ salvo. */
  askDocument: boolean
}

// Tela de assinatura (conta bloqueada): abre o pagamento do plano escolhido.
export function PayForm({ planId, askDocument }: PayFormProps) {
  const [state, run] = useActionState(startLockedSubscriptionCheckout, initial)
  const handled = useRef<CheckoutActionState | null>(null)
  const showDocument = askDocument || state.needsDocument === true
  const redirecting = state.ok && Boolean(state.url)

  useEffect(() => {
    if (state === handled.current) return
    handled.current = state
    if (state.ok && state.url) window.location.href = state.url
  }, [state])

  return (
    <form action={run} className={styles.form}>
      <input type="hidden" name="planType" value={planId} />
      {state.error && !state.needsDocument && <p className={styles.alert} role="alert">{state.error}</p>}
      {showDocument && (
        <AuthField
          label="CPF ou CNPJ de quem paga"
          htmlFor="cpfCnpj"
          error={state.needsDocument ? state.error : undefined}
          info={DOCUMENT_INFO}
        >
          <AuthInput
            id="cpfCnpj"
            name="cpfCnpj"
            inputMode="numeric"
            autoComplete="off"
            maxLength={18}
            placeholder="000.000.000-00"
            invalid={state.needsDocument === true}
            required
          />
        </AuthField>
      )}
      {redirecting ? (
        <button type="button" className={styles.submit} disabled>Indo para o pagamento…</button>
      ) : (
        <AuthSubmit pendingLabel="Indo para o pagamento…">Continuar para o pagamento</AuthSubmit>
      )}
    </form>
  )
}
