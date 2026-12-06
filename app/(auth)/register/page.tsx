import type { Metadata } from 'next'
import { Suspense } from 'react'

import { RegisterForm } from '@/components/auth/RegisterForm'
import styles from '@/components/auth/auth.module.css'
import {
  PAID_PLANS_ENABLED, PAID_PLANS_SOON_MESSAGE, PLAN_FEATURES, SELLABLE_PLANS, isSoloPlanId, planPrice,
} from '@/lib/constants/plans'
import { formatBRL } from '@/lib/format'

export const metadata: Metadata = { title: 'Criar conta' }

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>
}) {
  const { plan } = await searchParams
  const sellable = SELLABLE_PLANS.includes(plan as (typeof SELLABLE_PLANS)[number])
  const f = PAID_PLANS_ENABLED && sellable ? PLAN_FEATURES[plan as keyof typeof PLAN_FEATURES] : null
  // Porta de entrada gratuita: 'solo_free' (professor autônomo) ou 'free' (escola/padrão).
  const freeLabel = isSoloPlanId(plan) ? PLAN_FEATURES.solo_free.label : PLAN_FEATURES.free.label

  return (
    <>
      <h1 className={styles.title}>{f ? `Assinar plano ${f.label}` : 'Criar conta grátis'}</h1>
      <p className={styles.subtitle}>
        {f
          ? `Crie sua conta e finalize o pagamento — ${formatBRL(planPrice(plan!))}/mês no cartão, cancele quando quiser.`
          : `${sellable ? `${PAID_PLANS_SOON_MESSAGE} ` : ''}Crie sua conta no plano ${freeLabel} e comece hoje, sem cartão.`}
      </p>
      <Suspense fallback={null}>
        <RegisterForm />
      </Suspense>
    </>
  )
}
