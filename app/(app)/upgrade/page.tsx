import { PageHeader } from '@/components/app/PageHeader'
import { Button } from '@/components/ds/Button'
import { IconCheck } from '@/components/ds/icons'
import { StatusPill } from '@/components/ds/StatusPill'
import styles from '@/components/billing/locked.module.css'
import { CheckoutButton } from '@/components/billing/CheckoutButton'
import { startSaasSubscriptionCheckout } from '@/lib/actions/billing'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { SCHOOL_BRAND_COLOR_ENABLED } from '@/lib/constants/branding'
import { PAID_PLANS_ENABLED, PAID_PLANS_SOON_MESSAGE, PLAN_FEATURES, SELLABLE_PLANS, planPrice } from '@/lib/constants/plans'
import { TRANSCRIPTION_ENABLED } from '@/lib/constants/transcription'
import { formatBRL } from '@/lib/format'
import { dateInBR } from '@/lib/timezone'
import { createClient } from '@/lib/supabase/server'

export const metadata = { title: 'Planos do Sonorum' }

const TRANSCRIPTION_LINE = 'Transcrição de cifra por IA'

const ALL_FEATURE_LINES: Record<string, string[]> = {
  professional: ['Alunos e professores ilimitados', 'Financeiro completo', 'Relatórios completos'],
  premium: ['Tudo do Profissional', TRANSCRIPTION_LINE, SCHOOL_BRAND_COLOR_ENABLED ? 'Marca personalizada (logo e cores)' : 'Marca personalizada (logo e nome)'],
  solo: ['Feito para 1 professor só', 'Alunos ilimitados', 'Financeiro completo'],
  solo_pro: ['Tudo do Solo', 'Relatórios de desempenho', TRANSCRIPTION_LINE],
}

// Com a transcrição desligada, ela não é anunciada nos planos.
const FEATURE_LINES: Record<string, string[]> = Object.fromEntries(
  Object.entries(ALL_FEATURE_LINES).map(([plan, lines]) => [
    plan,
    TRANSCRIPTION_ENABLED ? lines : lines.filter((line) => line !== TRANSCRIPTION_LINE),
  ]),
)

export default async function UpgradePage({ searchParams }: { searchParams: Promise<{ plan?: string }> }) {
  const { plan: chosenPlan } = await searchParams
  const { planType, expirationDate, inGracePeriod, graceDaysRemaining } = await getPlanContext()
  const me = await getCurrentUser()

  let monthlyPrice = 0
  let teacherCount = 0
  let hasPayerDocument = false
  if (me?.schoolId) {
    const supabase = await createClient()
    const [{ data: school }, { count }] = await Promise.all([
      supabase.from('schools').select('monthly_price, cnpj').eq('id', me.schoolId).maybeSingle(),
      supabase.from('teachers').select('id', { count: 'exact', head: true }).eq('school_id', me.schoolId),
    ])
    monthlyPrice = Number(school?.monthly_price ?? 0)
    hasPayerDocument = Boolean(school?.cnpj)
    teacherCount = count ?? 0
  }

  const today = dateInBR()
  // Sem data de vencimento o plano vale sem prazo (como em getPlanContext): conta como ativo.
  const active = expirationDate == null || expirationDate >= today

  // Os planos Solo/Solo Pro (1 professor só) só aparecem pra quem já está
  // neles ou pra escola que ainda tem só 1 professor cadastrado — não faz
  // sentido oferecer pra quem já tem equipe. Escola com equipe só vê
  // Profissional/Premium; professor sozinho só vê Solo/Solo Pro.
  // Quem chega do site escolhendo Profissional ou Premium (?plan=) vê os planos
  // de escola, mesmo antes de cadastrar professores.
  const isSoloEligible = planType === 'solo' || planType === 'solo_pro' || teacherCount <= 1
  const choseSchoolPlan = chosenPlan === 'professional' || chosenPlan === 'premium'
  const showSoloPlans = isSoloEligible && !choseSchoolPlan
  const soloPlans: (typeof SELLABLE_PLANS)[number][] = ['solo', 'solo_pro']
  const visiblePlans = SELLABLE_PLANS.filter((plan) => {
    const isSoloPlan = soloPlans.includes(plan)
    return isSoloPlan ? showSoloPlans : !showSoloPlans
  })

  return (
    <>
      <PageHeader
        title={PAID_PLANS_ENABLED ? 'Escolha seu plano' : 'Planos'}
        info={PAID_PLANS_ENABLED ? 'A cobrança é mensal. Você paga no ambiente seguro do Asaas, no Pix, no boleto ou no cartão, e pode cancelar quando quiser falando com a gente.' : undefined}
        subtitle={
          planType === 'free' || planType === 'solo_free'
            ? `Você está no plano ${PLAN_FEATURES[planType as keyof typeof PLAN_FEATURES]?.label ?? 'Essencial'} (grátis)`
            : `Plano atual: ${PLAN_FEATURES[planType as keyof typeof PLAN_FEATURES]?.label ?? planType}${
                expirationDate
                  ? `, ${
                      active
                        ? `válido até ${new Date(expirationDate + 'T12:00:00').toLocaleDateString('pt-BR')}`
                        : inGracePeriod
                          ? `venceu em ${new Date(expirationDate + 'T12:00:00').toLocaleDateString('pt-BR')}, com ${graceDaysRemaining} ${graceDaysRemaining === 1 ? 'dia' : 'dias'} de carência`
                          : `venceu em ${new Date(expirationDate + 'T12:00:00').toLocaleDateString('pt-BR')}`
                    }`
                  : ''
              }`
        }
      />

      {!PAID_PLANS_ENABLED && <p className={styles.soon} role="status">{PAID_PLANS_SOON_MESSAGE}</p>}

      <ul className={styles.plans} aria-label="Planos">
        {visiblePlans.map((plan) => {
          const f = PLAN_FEATURES[plan]
          const price = planPrice(plan, monthlyPrice)
          const isCurrent = planType === plan && active
          return (
            <li key={plan} className={styles.plan} data-current={isCurrent || undefined}>
              <div className={styles.planHead}>
                <h2 className={styles.planName}>{f.label}</h2>
                {isCurrent && <StatusPill tone="success">Plano atual</StatusPill>}
              </div>
              <p className={styles.price}>{formatBRL(price)}<small>/mês</small></p>
              <ul className={styles.planLines}>
                {FEATURE_LINES[plan]?.map((line) => (
                  <li key={line}><span className={styles.check}><IconCheck /></span>{line}</li>
                ))}
              </ul>
              {PAID_PLANS_ENABLED ? (
                <CheckoutButton
                  action={startSaasSubscriptionCheckout}
                  planType={plan}
                  label={isCurrent && expirationDate ? 'Renovar assinatura' : 'Assinar'}
                  variant={isCurrent ? 'outline' : 'primary'}
                  askDocument={chosenPlan === plan && !hasPayerDocument}
                />
              ) : (
                !isCurrent && <Button disabled variant="soft" className={styles.soonButton}>Em breve</Button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
