'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useActionState, useState } from 'react'

import { AuthField, AuthInput } from '@/components/auth/AuthField'
import { AuthSubmit } from '@/components/auth/AuthSubmit'
import styles from '@/components/auth/auth.module.css'
import { DOCUMENT_INFO } from '@/components/auth/copy'
import { signUp } from '@/lib/auth/actions'
import type { ActionState } from '@/lib/auth/schemas'
import { isSoloPlanId } from '@/lib/constants/plans'

const initial: ActionState = { ok: false }

// Termos e Privacidade ficam no site de marketing (sonorum.com.br).
const TERMS_URL = 'https://www.sonorum.com.br/termos'
const PRIVACY_URL = 'https://www.sonorum.com.br/privacidade'

export function RegisterForm() {
  const [state, action] = useActionState(signUp, initial)
  // Keep only non-sensitive fields in component memory across failed actions.
  // Password stays uncontrolled and is cleared by React's form reset.
  const [values, setValues] = useState({ schoolName: '', name: '', email: '', cpfCnpj: '' })
  const fe = state.fieldErrors ?? {}
  // A página só mostra o formulário com um plano à venda escolhido: depois do
  // cadastro a pessoa segue direto para o pagamento dele.
  const plan = useSearchParams().get('plan') ?? ''
  // Nos planos Solo e Solo Pro não existe "escola": o campo vira o nome do
  // trabalho do professor.
  const isSolo = isSoloPlanId(plan)
  // Quem já tem conta entra e escolhe o plano dentro do app.
  const loginHref = `/login?next=${encodeURIComponent(`/upgrade?plan=${plan}`)}`

  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="plan" value={plan} />
      {state.error && <p className={styles.alert} role="alert">{state.error}</p>}

      <AuthField
        label={isSolo ? 'Nome do seu trabalho' : 'Nome da escola'}
        htmlFor="schoolName"
        error={fe.schoolName}
        info={isSolo ? 'Como você se apresenta para seus alunos. Pode ser seu próprio nome.' : undefined}
      >
        <AuthInput
          id="schoolName"
          name="schoolName"
          value={values.schoolName}
          onChange={(e) => setValues((v) => ({ ...v, schoolName: e.target.value }))}
          autoComplete="organization"
          placeholder={isSolo ? 'Ex.: Aulas de violão com Ana Souza' : 'Ex.: Escola Tom Maior'}
          invalid={Boolean(fe.schoolName)}
          required
        />
      </AuthField>

      <AuthField label="Seu nome" htmlFor="name" error={fe.name}>
        <AuthInput
          id="name"
          name="name"
          value={values.name}
          onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
          autoComplete="name"
          placeholder="Como devemos te chamar?"
          invalid={Boolean(fe.name)}
          required
        />
      </AuthField>

      <AuthField label="E-mail" htmlFor="email" error={fe.email}>
        <AuthInput
          id="email"
          name="email"
          value={values.email}
          onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
          type="email"
          autoComplete="email"
          placeholder="voce@exemplo.com"
          invalid={Boolean(fe.email)}
          required
        />
      </AuthField>

      <AuthField label="Senha" htmlFor="password" error={fe.password} hint="Mínimo de 8 caracteres">
        <AuthInput
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="••••••••"
          invalid={Boolean(fe.password)}
          required
        />
      </AuthField>

      <AuthField label="CPF ou CNPJ de quem paga" htmlFor="cpfCnpj" error={fe.cpfCnpj} info={DOCUMENT_INFO}>
        <AuthInput
          id="cpfCnpj"
          name="cpfCnpj"
          value={values.cpfCnpj}
          onChange={(e) => setValues((v) => ({ ...v, cpfCnpj: e.target.value }))}
          inputMode="numeric"
          autoComplete="off"
          maxLength={18}
          placeholder="000.000.000-00"
          invalid={Boolean(fe.cpfCnpj)}
          required
        />
      </AuthField>

      <AuthSubmit pendingLabel="Indo para o pagamento…">Continuar para o pagamento</AuthSubmit>

      <p className={styles.legalLine}>
        Ao criar a conta, você concorda com os{' '}
        <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Termos de Serviço</a> e a{' '}
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Política de Privacidade</a>.
      </p>

      <p className={styles.footerLine}>
        Já tem conta? <Link href={loginHref}>Entrar</Link>
      </p>
    </form>
  )
}
