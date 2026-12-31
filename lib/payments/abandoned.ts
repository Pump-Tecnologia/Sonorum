import 'server-only'

import { getPaymentProvider, type PaymentProvider } from '@/lib/payments'
import { reconcileSubscription } from '@/lib/payments/reconcile'
import { createAdminClient } from '@/lib/supabase/server'

// Tentativa de assinatura que ficou sem pagar. Enquanto existe na Asaas, ela
// gera uma cobrança nova todo mês e manda e-mail para quem desistiu. A primeira
// cobrança vence no dia em que a pessoa abre o pagamento; 10 dias cobrem o
// boleto pago no vencimento (até 3 dias úteis para compensar) com folga, e
// encerram a tentativa bem antes da cobrança do mês seguinte. Remover a
// assinatura na Asaas também remove as cobranças dela que estão em aberto.
export const ABANDONED_AFTER_DAYS = 10
// Cada tentativa custa de duas a cinco chamadas à Asaas: o lote cabe com folga
// nos 300 s do cron. O que sobrar fica para o dia seguinte.
const BATCH_LIMIT = 50
const DAY_MS = 24 * 60 * 60 * 1000

export interface AbandonedSweepSummary {
  checked: number
  /** Saíram da Asaas e ficaram canceladas aqui. */
  cancelled: number
  /** Estavam pagas sem o aviso ter chegado: a escola foi liberada. */
  confirmed: number
  /** Não foram encerradas porque há dinheiro no meio (cobrança paga que não
   * liberou a escola, pagamento em análise, estorno) ou porque a tentativa
   * mudou durante a limpeza. O motivo vai para o log, para alguém olhar. */
  needsReview: number
  failed: number
}

type Outcome = Exclude<keyof AbandonedSweepSummary, 'checked'>
type Admin = Awaited<ReturnType<typeof createAdminClient>>
interface PendingAttempt {
  id: string
  school_id: string
  plan_type: string
  provider_subscription_id: string | null
}

const EMPTY_SUMMARY: AbandonedSweepSummary = { checked: 0, cancelled: 0, confirmed: 0, needsReview: 0, failed: 0 }

// A mesma referência que o checkout grava na assinatura (lib/actions/billing.ts).
function attemptReference(attempt: PendingAttempt): string {
  return `${attempt.school_id}:${attempt.plan_type}:sub:${attempt.id}`
}

// Fecha a tentativa aqui. Se o aviso de pagamento chegou no meio do caminho, a
// linha já não está pendente: não desfaz, e avisa no log.
async function closeAttempt(admin: Admin, attempt: PendingAttempt): Promise<Outcome> {
  const now = new Date().toISOString()
  const { data, error } = await admin
    .from('saas_subscriptions')
    .update({ status: 'cancelled', cancelled_at: now, updated_at: now })
    .eq('id', attempt.id)
    .eq('status', 'pending')
    .select('id')
  if (error) throw error
  if (data?.length) return 'cancelled'
  console.error('[assinaturas] tentativa mudou durante a limpeza', attempt.id)
  return 'needsReview'
}

// Só encerra sozinha quando todas as cobranças seguem em aberto: apagar uma
// assinatura com pagamento faria a escola perder o acesso pelo qual pagou.
async function settleAttempt(admin: Admin, provider: PaymentProvider, attempt: PendingAttempt): Promise<Outcome> {
  try {
    // Sem a id gravada, procura pela referência: a assinatura pode existir na
    // Asaas mesmo que a gravação da id tenha falhado no checkout.
    const gatewayId = attempt.provider_subscription_id
      ?? (await provider.findSubscriptionByReference(attemptReference(attempt)))
    if (!gatewayId) return await closeAttempt(admin, attempt)

    if (await provider.hasOnlyUnpaidCharges(gatewayId)) {
      await provider.cancelSubscription(gatewayId)
      return await closeAttempt(admin, attempt)
    }

    // Tem dinheiro no meio. Paga e sem o aviso: libera a escola. O resto fica.
    const paidChargeId = await provider.paidCurrentSubscriptionCharge(gatewayId)
    if (paidChargeId) {
      const result = await reconcileSubscription(gatewayId, { confirmedPaymentId: paidChargeId })
      if (result.status === 'authorized') return 'confirmed'
      console.error('[assinaturas] cobrança paga sem liberar a escola', attempt.school_id, result.status ?? 'sem status')
      return 'needsReview'
    }
    console.error('[assinaturas] pagamento em análise, estornado ou de mês anterior', attempt.school_id)
    return 'needsReview'
  } catch (error) {
    console.error('[assinaturas] tentativa abandonada não resolvida', attempt.id, error instanceof Error ? error.message : 'erro')
    return 'failed'
  }
}

// Rotina diária (cron /api/cron/assinaturas): encerra as tentativas paradas
// há mais de ABANDONED_AFTER_DAYS dias, das mais antigas para as mais novas.
export async function cancelAbandonedSubscriptions(now: Date = new Date()): Promise<AbandonedSweepSummary> {
  const provider = getPaymentProvider()
  const admin = await createAdminClient()
  const cutoff = new Date(now.getTime() - ABANDONED_AFTER_DAYS * DAY_MS).toISOString()
  // Só as do gateway em uso: as de outro não teriam como sair de lá, e
  // ocupariam o lote todo dia.
  const { data, error } = await admin
    .from('saas_subscriptions')
    .select('id, school_id, plan_type, provider_subscription_id')
    .eq('status', 'pending')
    .eq('provider', provider.name)
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(BATCH_LIMIT)
  if (error) throw error

  // Uma por vez: são poucas por dia, e assim a Asaas não recebe rajada.
  let summary = EMPTY_SUMMARY
  for (const attempt of data ?? []) {
    const outcome = await settleAttempt(admin, provider, attempt)
    summary = { ...summary, checked: summary.checked + 1, [outcome]: summary[outcome] + 1 }
  }
  return summary
}
