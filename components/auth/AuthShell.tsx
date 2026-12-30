import Image from 'next/image'

import { AuthLogo } from '@/components/auth/AuthLogo'
import styles from '@/components/auth/auth.module.css'

// Fotos do site (sonorum.com.br): professor com aluno para escolas, professora
// de violão para quem dá aula sozinho.
export const AUTH_PHOTOS = {
  escola: '/auth/professor-escola.jpg',
  solo: '/auth/professor-particular.jpg',
} as const

export type AuthPhoto = keyof typeof AUTH_PHOTOS

interface AuthShellProps {
  photo?: AuthPhoto
  children: React.ReactNode
}

// Moldura de todas as telas de entrada: formulário à esquerda, direto no fundo
// branco, e uma foto à direita. No celular e no tablet, só o formulário.
export function AuthShell({ photo = 'escola', children }: AuthShellProps) {
  return (
    <div className={styles.shell}>
      <main className={styles.formSide}>
        <AuthLogo />
        <div className={styles.formBody}>
          <div className={styles.formInner}>{children}</div>
        </div>
      </main>
      <div className={styles.photoSide} aria-hidden="true">
        <div className={styles.photo}>
          {/* Fica escondida abaixo de 1024px: o sizes pede a menor versão lá. */}
          <Image src={AUTH_PHOTOS[photo]} alt="" fill sizes="(min-width: 1024px) 50vw, 1px" loading="eager" />
        </div>
      </div>
    </div>
  )
}
