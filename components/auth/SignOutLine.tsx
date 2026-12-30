import styles from '@/components/auth/auth.module.css'
import { signOut } from '@/lib/auth/actions'

// "Sair" no pé das telas de assinatura: a conta bloqueada não tem o menu do app.
export function SignOutLine() {
  return (
    <form action={signOut} className={`${styles.footerLine} ${styles.signOut}`}>
      <button type="submit" className={styles.footerButton}>Sair</button>
    </form>
  )
}
