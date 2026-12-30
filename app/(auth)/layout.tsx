import styles from '@/components/auth/auth.module.css'

// Só o fundo e a fonte. Cada página usa a moldura AuthShell (o cadastro
// escolhe a foto pelo plano).
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <div className={styles.page}>{children}</div>
}
