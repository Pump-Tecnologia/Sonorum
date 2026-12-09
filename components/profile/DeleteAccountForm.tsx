'use client'

import { useActionState, useState } from 'react'

import { Button, SubmitButton } from '@/components/ds/Button'
import { Field, Input } from '@/components/ui/Field'
import { deleteOwnAccount, type ProfileActionState } from '@/lib/actions/profile'

const initial: ProfileActionState = { ok: false }

export function DeleteAccountForm() {
  const [confirming, setConfirming] = useState(false)

  if (!confirming) {
    return <Button variant="danger" onClick={() => setConfirming(true)}>Excluir minha conta</Button>
  }

  return <ConfirmDeleteForm onCancel={() => setConfirming(false)} />
}

// Só existe durante a confirmação: cancelar e abrir de novo começa sem o erro anterior.
function ConfirmDeleteForm({ onCancel }: { onCancel: () => void }) {
  const [state, action] = useActionState(deleteOwnAccount, initial)
  const fe = state.fieldErrors ?? {}

  return (
    <form
      action={action}
      onReset={(event) => event.preventDefault()}
      className="space-y-3 rounded-(--sn-radius-lg) bg-(--sn-danger-soft) p-4"
    >
      <p className="m-0 text-[15px] font-medium text-(--sn-danger)">
        Não dá para desfazer. Confirme sua senha para excluir a conta.
      </p>
      {state.error && <p className="sn-alert" role="alert">{state.error}</p>}
      <Field label="Senha" htmlFor="del-pwd" error={fe.password}>
        <Input id="del-pwd" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <div className="flex flex-wrap gap-2">
        <SubmitButton variant="danger" pendingLabel="Excluindo…">Excluir conta</SubmitButton>
        <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}
