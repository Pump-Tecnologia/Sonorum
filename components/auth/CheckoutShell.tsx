import Image from 'next/image'

import { AuthLogo } from '@/components/auth/AuthLogo'
import { AUTH_PHOTOS, type AuthPhoto } from '@/components/auth/AuthShell'
import { ExpertLink } from '@/components/auth/ExpertLink'
import styles from '@/components/auth/checkout.module.css'

interface CheckoutShellProps {
  photo: AuthPhoto
  /** Resumo do plano. A escolha de plano não tem. */
  summary?: React.ReactNode
  /** Primeira mensagem da conversa com o especialista no WhatsApp. */
  expertMessage: string
  children: React.ReactNode
}

// Moldura do checkout: o pedido numa coluna (plano, preço, foto e o
// especialista) e a conta na outra. No celular e no tablet o pedido vira uma
// faixa no topo, sem a foto, e o especialista desce para baixo do formulário.
export function CheckoutShell({ photo, summary, expertMessage, children }: CheckoutShellProps) {
  return (
    <div className={styles.shell}>
      <aside className={styles.order} aria-label={summary ? 'Seu plano' : undefined}>
        <div className={styles.orderInner}>
          <AuthLogo />
          {summary}
          <div className={styles.photo} aria-hidden="true">
            {/* Escondida abaixo de 1024px: o sizes pede a menor versão lá. */}
            <Image src={AUTH_PHOTOS[photo]} alt="" fill sizes="(min-width: 1024px) 400px, 1px" loading="eager" />
          </div>
          <ExpertLink message={expertMessage} className={styles.expertAside} />
        </div>
      </aside>
      <main className={styles.main}>
        <div className={styles.mainInner}>
          {children}
          <ExpertLink message={expertMessage} className={styles.expertMain} />
        </div>
      </main>
    </div>
  )
}
