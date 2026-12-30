import Image from 'next/image'
import Link from 'next/link'

import styles from '@/components/auth/auth.module.css'

export function AuthLogo() {
  return (
    <Link href="/" className={styles.logo} aria-label="Sonorum">
      <Image src="/brand/logo-vazado.png" alt="" width={64} height={64} className={styles.logoMark} />
      <span className={styles.logoWord}>Sonorum</span>
    </Link>
  )
}
