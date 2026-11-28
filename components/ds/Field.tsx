import { Children, cloneElement, isValidElement } from 'react'

import styles from '@/components/ds/ds.module.css'
import { InfoButton } from '@/components/ds/InfoButton'
import { infoLabel } from '@/components/ds/infoLabel'
import { cn } from '@/lib/cn'

interface FieldProps {
  label: string
  htmlFor: string
  error?: string
  /** Só limite de formato, visível sob o campo (ex.: "PDF de até 10 MB"). */
  hint?: string
  /** Explicação do campo: fica num botão "i" ao lado do rótulo, nunca solta na tela. */
  info?: React.ReactNode
  children: React.ReactNode
}

interface LinkableControlProps {
  id?: string
  'aria-invalid'?: boolean | 'true' | 'false'
  'aria-describedby'?: string
}

/**
 * Liga o campo (o filho com o mesmo id do `htmlFor`) à mensagem embaixo dele:
 * com erro, fica vermelho (aria-invalid) e o leitor de tela lê o erro ao entrar
 * no campo (aria-describedby). Sem erro, vale o `invalid` do próprio campo.
 */
export function linkFieldControl(children: React.ReactNode, htmlFor: string, error?: string, messageId?: string): React.ReactNode {
  return Children.map(children, (child) => {
    if (!isValidElement<LinkableControlProps>(child) || child.props.id !== htmlFor) return child
    const describedBy = cn(child.props['aria-describedby'], messageId) || undefined
    return cloneElement(child, error ? { 'aria-invalid': true, 'aria-describedby': describedBy } : { 'aria-describedby': describedBy })
  })
}

/** Rótulo, campo e mensagem (erro ou limite de formato), com "i" opcional ao lado do rótulo. */
export function Field({ label, htmlFor, error, hint, info, children }: FieldProps) {
  const messageId = error || hint ? `${htmlFor}-message` : undefined
  const linked = linkFieldControl(children, htmlFor, error, messageId)

  return (
    <div className={styles.field}>
      {info ? (
        <div className={styles.labelRow}>
          <label htmlFor={htmlFor} className={styles.label}>{label}</label>
          <InfoButton label={infoLabel(label)}>{info}</InfoButton>
        </div>
      ) : (
        <label htmlFor={htmlFor} className={styles.label}>{label}</label>
      )}
      {linked}
      {error ? (
        <p id={messageId} className={styles.error} role="alert">{error}</p>
      ) : (
        hint && <p id={messageId} className={styles.hint}>{hint}</p>
      )}
    </div>
  )
}

export function FieldRow({ children }: { children: React.ReactNode }) {
  return <div className={styles.row}>{children}</div>
}

interface ControlProps { invalid?: boolean }

export function Input({ invalid, className, ...props }: React.InputHTMLAttributes<HTMLInputElement> & ControlProps) {
  return <input className={cn(styles.control, className)} aria-invalid={invalid || undefined} {...props} />
}

export function Select({ invalid, className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & ControlProps) {
  return <select className={cn(styles.control, className)} aria-invalid={invalid || undefined} {...props} />
}

export function Textarea({ invalid, className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & ControlProps) {
  return <textarea className={cn(styles.control, className)} aria-invalid={invalid || undefined} {...props} />
}

export function FormAlert({ children }: { children: React.ReactNode }) {
  return <p className={styles.alert} role="alert">{children}</p>
}
