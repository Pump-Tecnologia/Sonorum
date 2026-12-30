import { AuthLogo } from '@/components/auth/AuthLogo'
import styles from '@/components/auth/auth.module.css'
import { PLAN_SUMMARY_ITEMS } from '@/components/auth/planSummaryItems'
import { IconCheck } from '@/components/ds/icons'
import { PLAN_FEATURES, planPrice } from '@/lib/constants/plans'
import { formatBRL } from '@/lib/format'
import type { SchoolPlanType } from '@/lib/types/app'

// O que a pessoa está comprando: plano, preço, o que vem nele e como paga.
// Só para plano pago; a conta grátis usa a moldura centrada.
export function PlanSummary({ planId }: { planId: SchoolPlanType }) {
  const label = PLAN_FEATURES[planId].label
  const price = formatBRL(planPrice(planId))
  const items = PLAN_SUMMARY_ITEMS[planId] ?? []

  return (
    <aside className={styles.summary} aria-label="Resumo do plano">
      <div className={styles.summaryBar}>
        <AuthLogo onDark />
        <ol className={styles.steps} aria-label="Etapas da assinatura">
          <li aria-current="step"><span className={styles.stepDot}>1</span>Conta</li>
          <li><span className={styles.stepDot}>2</span>Pagamento</li>
        </ol>
      </div>

      <div className={styles.summaryBody}>
        <div className={styles.planHead}>
          <p className={styles.planName}>{label}</p>
          <p className={styles.planPrice}>
            {price}<span className={styles.planPer}>/mês</span>
          </p>
        </div>

        {items.length > 0 && (
          <ul className={styles.planItems} aria-label={`O que vem no plano ${label}`}>
            {items.map((item) => (
              <li key={item}>
                <span className={styles.planCheck}><IconCheck /></span>
                {item}
              </li>
            ))}
          </ul>
        )}

        <dl className={styles.planTotals}>
          <div>
            <dt>Total por mês</dt>
            <dd>{price}</dd>
          </div>
          <div>
            <dt>Pagamento</dt>
            <dd>Pix, boleto ou cartão</dd>
          </div>
        </dl>
      </div>
    </aside>
  )
}
