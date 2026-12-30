import Image from 'next/image'
import Link from 'next/link'

import styles from '@/components/auth/auth.module.css'

// Símbolo com fundo transparente. Sobre o verde escuro ele vai num quadro
// branco: o azul do violão não aparece direto no verde.
const LOGO = '/brand/logo-vazado.png'

export function AuthLogo({ onDark = false }: { onDark?: boolean }) {
  return (
    <Link href="/" className={onDark ? `${styles.logo} ${styles.logoOnDark}` : styles.logo} aria-label="Sonorum">
      <span className={styles.logoMark}>
        <Image src={LOGO} alt="" width={64} height={64} priority />
      </span>
      <span className={styles.logoWord}>Sonorum</span>
    </Link>
  )
}
