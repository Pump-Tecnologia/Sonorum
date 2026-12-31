import Link from 'next/link'

import { formatPlanPrice } from '@/components/auth/PlanOrder'
import { PLAN_ITEMS } from '@/components/auth/planItems'
import styles from '@/components/auth/checkout.module.css'
import { IconChevronRight } from '@/components/ds/icons'
import { InfoButton } from '@/components/ds/InfoButton'
import { PLAN_FEATURES, planPrice } from '@/lib/constants/plans'
import type { SchoolPlanType } from '@/lib/types/app'

export type PlanAudience = 'escola' | 'solo'

const PLANS_BY_AUDIENCE: Record<PlanAudience, readonly SchoolPlanType[]> = {
  escola: ['professional', 'premium'],
  solo: ['solo', 'solo_pro'],
}

interface PlanChooserProps {
  audience: PlanAudience
  planHref: (planId: SchoolPlanType) => string
  audienceHref: (audience: PlanAudience) => string
}

// Escolha do plano antes do checkout, com a mesma divisão do site: escola ou
// quem dá aula sozinho. O que cada plano inclui fica no "i".
export function PlanChooser({ audience, planHref, audienceHref }: PlanChooserProps) {
  return (
    <>
      <nav className={styles.audience} aria-label="Para quem é o plano">
        <Link href={audienceHref('escola')} aria-current={audience === 'escola' ? 'true' : undefined}>
          Tenho uma escola
        </Link>
        <Link href={audienceHref('solo')} aria-current={audience === 'solo' ? 'true' : undefined}>
          Dou aula sozinho
        </Link>
      </nav>
      <ul className={styles.plans}>
        {PLANS_BY_AUDIENCE[audience].map((planId) => {
          const label = PLAN_FEATURES[planId].label
          return (
            <li key={planId} className={styles.planOption}>
              <Link href={planHref(planId)} className={styles.planLink}>{label}</Link>
              <InfoButton label={`O que o ${label} inclui`} className={styles.planInfo}>
                <ul className={styles.infoList}>
                  {(PLAN_ITEMS[planId] ?? []).map((item) => <li key={item}>{item}</li>)}
                </ul>
              </InfoButton>
              <span className={styles.planPrice}>
                {formatPlanPrice(planPrice(planId))} <span>por mês</span>
              </span>
              <IconChevronRight className={styles.planChevron} aria-hidden="true" />
            </li>
          )
        })}
      </ul>
    </>
  )
}
