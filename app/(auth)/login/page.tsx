import type { Metadata } from 'next'
import Link from 'next/link'

import { AuthCentered } from '@/components/auth/AuthCentered'
import { LoginForm } from '@/components/auth/LoginForm'
import styles from '@/components/auth/auth.module.css'

export const metadata: Metadata = { title: 'Entrar' }

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>
}) {
  const { next, error } = await searchParams

  return (
    <AuthCentered>
      <h1 className={styles.title}>Entrar</h1>
      <p className={styles.subtitle}>Acesse o painel da sua escola.</p>
      {error === 'auth' && (
        <p role="alert" className={styles.alert}>
          Esse link venceu ou já foi usado. <Link href="/forgot-password">Peça um novo link</Link> ou entre com sua senha.
        </p>
      )}
      {error === 'role' && (
        <p role="alert" className={styles.alert}>
          Não foi possível identificar seu perfil de acesso. Entre em contato com o suporte da sua escola.
        </p>
      )}
      <LoginForm next={next} />
    </AuthCentered>
  )
}
