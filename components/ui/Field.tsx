import { cn } from '@/lib/cn'

// Um Field só para o app todo (rótulo, "i", erro ligado ao campo): o do ds.
// Os controles daqui usam as classes globais .sn-control, que aceitam
// utilitários do Tailwind por cima (ex.: font-mono).
export { Field } from '@/components/ds/Field'

type InputProps = React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }

export function Input({ invalid, className, ...props }: InputProps) {
  return <input className={cn('sn-control', className)} aria-invalid={invalid || undefined} {...props} />
}

type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }

export function Textarea({ invalid, className, ...props }: TextareaProps) {
  return <textarea className={cn('sn-control', className)} aria-invalid={invalid || undefined} {...props} />
}

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }

export function Select({ invalid, className, children, ...props }: SelectProps) {
  return (
    <select className={cn('sn-control', className)} aria-invalid={invalid || undefined} {...props}>
      {children}
    </select>
  )
}
