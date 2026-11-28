import styles from '@/components/ds/ds.module.css'
import { cn } from '@/lib/cn'

export type ButtonVariant = 'primary' | 'soft' | 'ghost' | 'danger'
export type ButtonSize = 'md' | 'sm'

const VARIANT: Record<ButtonVariant, string> = {
  primary: styles.primary,
  soft: styles.soft,
  ghost: styles.ghost,
  danger: styles.danger,
}

/**
 * Classe do botão do ds, para quando o elemento não pode ser o <Button>:
 * link para rota de API, envio com estado próprio (PlainSubmit), botão com
 * formAction. Fica fora do módulo 'use client' para servir também no servidor.
 */
export function buttonClass(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', className?: string): string {
  return cn(styles.button, VARIANT[variant], size === 'sm' && styles.small, className)
}
