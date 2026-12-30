import styles from '@/components/auth/auth.module.css'

// Só o fundo e a fonte. Cada página escolhe a moldura: AuthCentered (login e
// senha) ou AuthCheckout (cadastro, com o resumo do plano).
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <div className={styles.page}>{children}</div>
}
