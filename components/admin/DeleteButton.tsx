'use client'

import { buttonClass } from '@/components/ds/buttonClass'
import dsStyles from '@/components/ds/ds.module.css'
import { PlainSubmit } from '@/components/ds/PlainSubmit'
import { useArmed } from '@/components/ds/useArmed'

type Action = (formData: FormData) => void | Promise<void>

const DELETE_CONFIRM_MS = 10000

export function DeleteButton({
  action,
  hidden,
  label = 'Excluir',
  confirmText = 'Tem certeza? Esta ação não pode ser desfeita.',
  pendingLabel = 'Excluindo…',
  className,
  buttonClassName,
}: {
  action: Action
  hidden: Record<string, string>
  label?: string
  confirmText?: string
  pendingLabel?: string
  className?: string
  /** Substitui o estilo padrão do botão (ex.: item do menu "⋯"). */
  buttonClassName?: string
}) {
  // Confirmação em duas etapas inline (sem window.confirm): 1º clique arma, 2º envia.
  // A pergunta diz o que vai sumir junto, então fica mais tempo na tela.
  const { armed, arm, disarm, hold } = useArmed(DELETE_CONFIRM_MS)

  const baseClass = buttonClassName ?? buttonClass('danger', 'sm', className)

  return (
    <form action={action} onSubmit={hold} className={dsStyles.confirmForm}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {armed ? (
        <span className={dsStyles.confirmRow} role="alert">
          <span>{confirmText}</span>
          <PlainSubmit className={baseClass} ariaLabel={confirmText} pendingLabel={pendingLabel}>Confirmar</PlainSubmit>
          <button type="button" onClick={disarm} className={buttonClass('ghost', 'sm')}>Voltar</button>
        </span>
      ) : (
        <button type="button" onClick={arm} className={baseClass}>
          {label}
        </button>
      )}
    </form>
  )
}
