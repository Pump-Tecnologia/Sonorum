import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'

import { AuthShell } from '@/components/auth/AuthShell'
import { CheckoutShell } from '@/components/auth/CheckoutShell'
import { PlanChooser, type PlanAudience } from '@/components/auth/PlanChooser'
import { PlanOrder } from '@/components/auth/PlanOrder'
import { RegisterForm } from '@/components/auth/RegisterForm'
import styles from '@/components/auth/auth.module.css'
import checkout from '@/components/auth/checkout.module.css'
import { PAID_PLANS_ENABLED, PAID_PLANS_SOON_MESSAGE, SELLABLE_PLANS, isSoloPlanId } from '@/lib/constants/plans'
import type { SchoolPlanType } from '@/lib/types/app'

export const metadata: Metadata = { title: 'Assinar o Sonorum' }

const EXPERT_MESSAGE = 'Olá! Estou assinando o Sonorum e queria tirar uma dúvida.'

function isSellable(plan: string | undefined): plan is SchoolPlanType {
  return SELLABLE_PLANS.includes(plan as SchoolPlanType)
}

// Checkout do Sonorum. Não existe cadastro grátis: o site manda para cá com o
// plano escolhido (?plan=). Sem plano, a pessoa escolhe primeiro. A conta só
// abre depois do pagamento.
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; publico?: string }>
}) {
  const { plan, publico } = await searchParams

  if (!PAID_PLANS_ENABLED) {
    return (
      <AuthShell>
        <h1 className={styles.title}>Assinaturas em breve</h1>
        <p className={styles.subtitle}>{PAID_PLANS_SOON_MESSAGE}</p>
        <p className={styles.footerLine}>
          Já tem conta? <Link href="/login">Entrar</Link>
        </p>
      </AuthShell>
    )
  }

  if (!isSellable(plan)) {
    const audience: PlanAudience = publico === 'solo' || isSoloPlanId(plan) ? 'solo' : 'escola'
    return (
      <CheckoutShell photo={audience === 'solo' ? 'solo' : 'escola'} expertMessage={EXPERT_MESSAGE}>
        <h1 className={`${styles.title} ${checkout.heading}`}>Escolha seu plano</h1>
        <PlanChooser
          audience={audience}
          planHref={(id) => `/register?plan=${id}`}
          audienceHref={(a) => `/register?publico=${a}`}
        />
        <p className={styles.footerLine}>
          Já tem conta? <Link href="/login">Entrar</Link>
        </p>
      </CheckoutShell>
    )
  }

  const solo = isSoloPlanId(plan)
  return (
    <CheckoutShell
      photo={solo ? 'solo' : 'escola'}
      summary={<PlanOrder planId={plan} changeHref={`/register?publico=${solo ? 'solo' : 'escola'}`} />}
      expertMessage={EXPERT_MESSAGE}
    >
      <h1 className={`${styles.title} ${checkout.heading}`}>Crie sua conta</h1>
      <Suspense fallback={null}>
        <RegisterForm />
      </Suspense>
    </CheckoutShell>
  )
}
