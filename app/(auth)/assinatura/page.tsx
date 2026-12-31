import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { AuthShell } from '@/components/auth/AuthShell'
import { CheckoutShell } from '@/components/auth/CheckoutShell'
import { PayForm } from '@/components/auth/PayForm'
import { PlanChooser, type PlanAudience } from '@/components/auth/PlanChooser'
import { PlanOrder } from '@/components/auth/PlanOrder'
import { SignOutLine } from '@/components/auth/SignOutLine'
import styles from '@/components/auth/auth.module.css'
import checkout from '@/components/auth/checkout.module.css'
import { InfoButton } from '@/components/ds/InfoButton'
import { isAccessLocked } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { SELLABLE_PLANS, isSoloPlanId } from '@/lib/constants/plans'
import { homeForRole } from '@/lib/constants/roles'
import { reconcileSubscriptionNow } from '@/lib/payments/reconcile'
import { createAdminClient } from '@/lib/supabase/server'
import type { SchoolPlanType } from '@/lib/types/app'

export const metadata: Metadata = { title: 'Assinatura' }

const EXPERT_MESSAGE = 'Olá! Quero concluir a assinatura do Sonorum e queria tirar uma dúvida.'

// Assinaturas que o gateway ainda pode ter confirmado sem o webhook chegar.
const OPEN_STATUSES = new Set(['pending', 'authorized'])

type Admin = Awaited<ReturnType<typeof createAdminClient>>

interface SearchParams {
  plan?: string
  publico?: string
  escolher?: string
  pagamento?: string
}

function isSellable(plan: string | null | undefined): plan is SchoolPlanType {
  return SELLABLE_PLANS.includes(plan as SchoolPlanType)
}

async function loadSchool(admin: Admin, schoolId: string) {
  const { data } = await admin
    .from('schools')
    .select('plan_type, expiration_date, cnpj')
    .eq('id', schoolId)
    .maybeSingle()
  return data
}

async function latestSubscription(admin: Admin, schoolId: string) {
  const { data } = await admin
    .from('saas_subscriptions')
    .select('plan_type, status, provider_subscription_id')
    .eq('school_id', schoolId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return data
}

// Tela de assinatura: a única que abre para uma conta bloqueada (nova, que
// ainda não pagou, ou vencida). O app manda para cá (app/(app)/layout.tsx) e o
// gateway devolve para cá depois do pagamento.
export default async function SubscriptionPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=/assinatura')
  if (!user.schoolId) redirect(homeForRole(user.role))

  const admin = await createAdminClient()
  const isAdmin = user.role === 'admin'
  let subscription = isAdmin ? await latestSubscription(admin, user.schoolId) : null

  // A cobrança pode já estar paga e o webhook ainda não ter chegado: confere no
  // gateway antes de mostrar a tela. Se entrou, a conta abre.
  if (subscription?.provider_subscription_id && OPEN_STATUSES.has(subscription.status)) {
    await reconcileSubscriptionNow(subscription.provider_subscription_id).catch((err: unknown) => {
      console.error('[assinatura] não conferiu a assinatura', user.schoolId, err)
    })
    subscription = await latestSubscription(admin, user.schoolId)
  }

  const school = await loadSchool(admin, user.schoolId)
  if (!school || !isAccessLocked(school.plan_type, school.expiration_date)) redirect(homeForRole(user.role))

  if (!isAdmin) {
    return (
      <AuthShell>
        <h1 className={styles.title}>Acesso pausado</h1>
        <p className={styles.subtitle}>A assinatura da escola está pendente. Fale com a escola para voltar a usar o Sonorum.</p>
        <SignOutLine />
      </AuthShell>
    )
  }

  const plan = [sp.plan, subscription?.plan_type, school.plan_type].find(isSellable) ?? null
  const audience: PlanAudience =
    sp.publico === 'solo' || (sp.publico !== 'escola' && isSoloPlanId(plan ?? school.plan_type)) ? 'solo' : 'escola'
  const photo = audience === 'solo' ? 'solo' : 'escola'

  if (sp.escolher === '1' || !plan) {
    return (
      <CheckoutShell photo={photo} expertMessage={EXPERT_MESSAGE}>
        <h1 className={`${styles.title} ${checkout.heading}`}>Escolha seu plano</h1>
        <PlanChooser
          audience={audience}
          planHref={(id) => `/assinatura?plan=${id}`}
          audienceHref={(a) => `/assinatura?escolher=1&publico=${a}`}
        />
        <SignOutLine />
      </CheckoutShell>
    )
  }

  const summary = <PlanOrder planId={plan} changeHref="/assinatura?escolher=1" />

  // Assinatura ativa com a cobrança do mês atrasada: não dá para abrir outra
  // (cobraria duas vezes). A pessoa paga a cobrança que já existe.
  if (subscription?.status === 'authorized') {
    return (
      <CheckoutShell photo={photo} summary={summary} expertMessage={EXPERT_MESSAGE}>
        <h1 className={`${styles.title} ${checkout.heading}`}>
          Sua mensalidade está em aberto{' '}
          <InfoButton label="Onde pagar" align="end" className={checkout.titleInfo}>
            A cobrança foi enviada para o e-mail de quem paga. Depois de pagar, toque em Atualizar.
          </InfoButton>
        </h1>
        <Link href="/assinatura" className={styles.submit}>Atualizar</Link>
        <SignOutLine />
      </CheckoutShell>
    )
  }

  // Voltou do gateway com a cobrança ainda em aberto: espera a confirmação.
  if (sp.pagamento === 'enviado' && subscription?.status === 'pending') {
    return (
      <CheckoutShell photo={photo} summary={summary} expertMessage={EXPERT_MESSAGE}>
        <h1 className={`${styles.title} ${checkout.heading}`}>
          Estamos confirmando seu pagamento{' '}
          <InfoButton label="Quanto tempo leva" align="end" className={checkout.titleInfo}>
            Pix e cartão confirmam em poucos minutos. Boleto leva até 3 dias úteis depois de pago.
          </InfoButton>
        </h1>
        <Link href="/assinatura?pagamento=enviado" className={styles.submit}>Atualizar</Link>
        <p className={styles.footerLine}>
          <Link href="/assinatura">Pagar de outro jeito</Link>
        </p>
        <SignOutLine />
      </CheckoutShell>
    )
  }

  // Plano pago no banco = a escola já pagou antes e venceu.
  const renewing = isSellable(school.plan_type)
  return (
    <CheckoutShell photo={photo} summary={summary} expertMessage={EXPERT_MESSAGE}>
      <h1 className={`${styles.title} ${checkout.heading}`}>
        {renewing ? 'Renove sua assinatura' : 'Conclua a assinatura'}
      </h1>
      <PayForm planId={plan} askDocument={!school.cnpj} />
      <SignOutLine />
    </CheckoutShell>
  )
}
