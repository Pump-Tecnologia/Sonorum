import styles from '@/components/auth/auth.module.css'
import { linkFieldControl } from '@/components/ds/Field'
import { InfoButton } from '@/components/ds/InfoButton'
import { infoLabel } from '@/components/ds/infoLabel'

interface AuthFieldProps {
  label: string
  htmlFor: string
  error?: string
  /** Só limite de formato (ex.: "Mínimo de 8 caracteres"). */
  hint?: string
  /** Explicação: num botão "i" ao lado do rótulo. */
  info?: React.ReactNode
  children: React.ReactNode
}

export function AuthField({ label, htmlFor, error, hint, info, children }: AuthFieldProps) {
  const messageId = error || hint ? `${htmlFor}-message` : undefined
  const labelEl = <label htmlFor={htmlFor} className={styles.label}>{label}</label>
  return (
    <div className={styles.field}>
      {info ? (
        <div className={styles.labelRow}>
          {labelEl}
          <InfoButton label={infoLabel(label)}>{info}</InfoButton>
        </div>
      ) : labelEl}
      {linkFieldControl(children, htmlFor, error, messageId)}
      {error ? (
        <p id={messageId} className={styles.error} role="alert">{error}</p>
      ) : (
        hint && <p id={messageId} className={styles.hint}>{hint}</p>
      )}
    </div>
  )
}

interface AuthInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
}

export function AuthInput({ invalid, className, ...props }: AuthInputProps) {
  return (
    <input
      className={`${styles.input} ${className ?? ''}`.trim()}
      aria-invalid={invalid || undefined}
      {...props}
    />
  )
}
