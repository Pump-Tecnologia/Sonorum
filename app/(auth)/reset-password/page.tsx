import type { Metadata } from 'next'
import Link from 'next/link'

import { AuthCentered } from '@/components/auth/AuthCentered'
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm'
import styles from '@/components/auth/auth.module.css'
import { createClient } from '@/lib/supabase/server'

export const metadata: Metadata = { title: 'Nova senha' }

// Só chega aqui com sessão quem abriu o link do e-mail (o callback troca o link
// por uma sessão). Sem ela, o formulário falharia de qualquer jeito: melhor
// dizer logo que o link não vale mais e mostrar o caminho.
export default async function ResetPasswordPage() {
  const supabase = await createClient()
  const { data } = await supabase.auth.getUser()

  if (!data.user) {
    return (
      <AuthCentered>
        <h1 className={styles.title}>Link inválido</h1>
        <p className={styles.subtitle}>Esse link venceu ou já foi usado. Peça um novo para criar sua senha.</p>
        <Link href="/forgot-password" className={styles.submit}>Pedir um novo link</Link>
        <p className={styles.footerLine}>
          <Link href="/login">Voltar ao login</Link>
        </p>
      </AuthCentered>
    )
  }

  return (
    <AuthCentered>
      <h1 className={styles.title}>Definir nova senha</h1>
      <p className={styles.subtitle}>Escolha uma senha forte para sua conta.</p>
      <ResetPasswordForm />
      <p className={styles.footerLine}>
        <Link href="/login">Voltar ao login</Link>
      </p>
    </AuthCentered>
  )
}
