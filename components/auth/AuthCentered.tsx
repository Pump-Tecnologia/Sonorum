import { AuthLogo } from '@/components/auth/AuthLogo'
import styles from '@/components/auth/auth.module.css'

// Login, recuperar e redefinir senha: uma coluna só, no meio da tela, direto
// no fundo branco.
export function AuthCentered({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.centered}>
      <div className={styles.centeredInner}>
        <div className={styles.centeredLogo}>
          <AuthLogo />
        </div>
        {children}
      </div>
    </main>
  )
}
