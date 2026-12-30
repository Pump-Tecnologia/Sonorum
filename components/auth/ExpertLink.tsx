import styles from '@/components/auth/checkout.module.css'

// Mesmo número de vendas do site (NEXT_PUBLIC_WHATSAPP_SALES_NUMBER). Sem
// número configurado o link não aparece: o wa.me sem número não abre conversa.
const SALES_NUMBER = (process.env.NEXT_PUBLIC_WHATSAPP_SALES_NUMBER ?? '').replace(/\D/g, '')

interface ExpertLinkProps {
  message: string
  className?: string
}

// "Falar com um especialista" no WhatsApp, dentro do checkout.
export function ExpertLink({ message, className }: ExpertLinkProps) {
  if (!SALES_NUMBER) return null
  const href = `https://wa.me/${SALES_NUMBER}?text=${encodeURIComponent(message)}`
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${styles.expert} ${className ?? ''}`.trim()}>
      <span className={styles.expertIcon} aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
          <path d="M3.5 20.5l1.2-4.1A8.5 8.5 0 1 1 8 19.6z" />
          <path
            fill="currentColor"
            stroke="none"
            d="M9.2 8.4c.2-.5.5-.6.8-.6h.5c.2 0 .4.1.5.4l.7 1.6c.1.3 0 .5-.1.7l-.5.6c-.1.1-.1.3 0 .5.6 1 1.4 1.8 2.4 2.4.2.1.4.1.5 0l.6-.5c.2-.2.4-.2.7-.1l1.6.7c.3.1.4.3.4.5v.5c0 .3-.1.6-.6.8-.6.3-1.5.4-2.6-.1-1.9-.8-3.4-2.3-4.2-4.2-.5-1.1-.4-2-.1-2.6z"
          />
        </svg>
      </span>
      <span className={styles.expertText}>
        Ficou com dúvida?
        <strong>Falar com um especialista</strong>
      </span>
    </a>
  )
}
