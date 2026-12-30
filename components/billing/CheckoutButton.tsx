'use client'

import { useActionState, useEffect, useRef } from 'react'

import { Button } from '@/components/ds/Button'
import { Field, Input } from '@/components/ds/Field'
import type { CheckoutActionState } from '@/lib/actions/billing'

const initial: CheckoutActionState = { ok: false }

type CheckoutAction = (prev: CheckoutActionState, formData: FormData) => Promise<CheckoutActionState>

// Dispara uma action de checkout e redireciona pra URL do gateway. Quando falta
// o CPF ou CNPJ de quem paga (needsDocument), mostra o campo antes de seguir.
export function CheckoutButton({
  action,
  planType,
  label = 'Pagar',
  variant = 'primary',
  askDocument = false,
}: {
  action: CheckoutAction
  planType: string
  label?: string
  variant?: 'primary' | 'outline'
  askDocument?: boolean
}) {
  const [state, run, pending] = useActionState(action, initial)
  const handled = useRef<CheckoutActionState | null>(null)
  const showDocument = askDocument || state.needsDocument === true
  const fieldId = `cpfCnpj-${planType}`

  useEffect(() => {
    if (state === handled.current) return
    handled.current = state
    if (state.ok && state.url) window.location.href = state.url
  }, [state])

  return (
    <form action={run} className="grid gap-3">
      <input type="hidden" name="planType" value={planType} />
      {showDocument && (
        <Field label="CPF ou CNPJ de quem paga" htmlFor={fieldId} error={state.needsDocument ? state.error : undefined}>
          <Input id={fieldId} name="cpfCnpj" autoComplete="off" maxLength={18} required autoFocus={state.needsDocument} />
        </Field>
      )}
      <Button type="submit" disabled={pending} variant={variant === 'outline' ? 'soft' : 'primary'}>
        {pending ? 'Redirecionando…' : showDocument ? 'Continuar para o pagamento' : label}
      </Button>
      {state.error && !state.needsDocument && <p className="sn-error" role="alert">{state.error}</p>}
    </form>
  )
}
