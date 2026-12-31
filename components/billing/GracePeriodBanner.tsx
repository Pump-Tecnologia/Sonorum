import { LinkButton } from '@/components/ds/Button'
import styles from '@/components/app/app.module.css'

export interface GracePeriodBannerProps {
  planType: string
  inGracePeriod: boolean
  graceDaysRemaining: number
  isExpired: boolean
  expirationDate: string | null
}

const FREE_PLAN_TYPES = new Set(['free', 'solo_free'])

// Aviso no topo para administradores. Plano pago vencido: os 5 dias de
// carência antes de a conta fechar. Plano grátis com prazo (contas grátis
// antigas): até quando dá para usar antes de escolher um plano. Depois disso a
// conta só abre a tela de assinatura, e este aviso não aparece mais.
export function GracePeriodBanner({
  planType,
  inGracePeriod,
  graceDaysRemaining,
  isExpired,
  expirationDate,
}: GracePeriodBannerProps) {
  if (!expirationDate) return null
  const formattedDate = new Date(expirationDate + 'T12:00:00').toLocaleDateString('pt-BR')

  if (FREE_PLAN_TYPES.has(planType)) {
    if (isExpired) return null
    return (
      <aside aria-label="Prazo para escolher um plano" className={`${styles.notice} ${styles.noticeWarning}`}>
        <p className={styles.noticeText}>
          <strong>Seu acesso vai até {formattedDate}.</strong> Escolha um plano para continuar usando o Sonorum.
        </p>
        <LinkButton href="/upgrade" size="sm" className={styles.noticeAction}>Escolher plano</LinkButton>
      </aside>
    )
  }

  if (!inGracePeriod) return null
  const days = graceDaysRemaining === 1 ? 'Falta 1 dia' : `Faltam ${graceDaysRemaining} dias`
  return (
    <aside aria-label="Assinatura vencida" className={`${styles.notice} ${styles.noticeWarning}`}>
      <p className={styles.noticeText}>
        <strong>Sua assinatura venceu em {formattedDate}.</strong> {days} para renovar antes de o acesso ser pausado.
      </p>
      <LinkButton href="/upgrade" size="sm" className={styles.noticeAction}>Renovar</LinkButton>
    </aside>
  )
}
