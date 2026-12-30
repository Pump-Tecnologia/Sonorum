import Link from 'next/link'

import styles from '@/components/auth/checkout.module.css'
import { InfoButton } from '@/components/ds/InfoButton'
import { PLAN_FEATURES, planPrice } from '@/lib/constants/plans'
import { formatBRL } from '@/lib/format'
import type { SchoolPlanType } from '@/lib/types/app'

// "R$ 149" em vez de "R$ 149,00", como na tabela de preços do site.
export function formatPlanPrice(value: number): string {
  return formatBRL(value).replace(/,00$/, '')
}

interface PlanOrderProps {
  planId: SchoolPlanType
  changeHref: string
}

// Resumo do pedido no checkout: o plano, o preço e como pagar.
export function PlanOrder({ planId, changeHref }: PlanOrderProps) {
  return (
    <div className={styles.summary}>
      <div className={styles.planRow}>
        <p className={styles.planName}>Plano {PLAN_FEATURES[planId].label}</p>
        <Link href={changeHref} className={styles.change}>Trocar plano</Link>
      </div>
      <p className={styles.price}>
        <strong>{formatPlanPrice(planPrice(planId))}</strong>
        <span className={styles.per}>por mês</span>
        <InfoButton label="Garantia de 7 dias" className={styles.priceInfo}>
          Se você desistir nos primeiros 7 dias, devolvemos o valor pago.
        </InfoButton>
      </p>
      <p className={styles.pay}>Pague no Pix, no boleto ou no cartão.</p>
    </div>
  )
}
