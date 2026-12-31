'use server'

import { getCurrentUser } from '@/lib/auth/session'
import { randomUUID } from 'node:crypto'
import { PAID_PLANS_ENABLED, PAID_PLANS_SOON_MESSAGE, PLAN_FEATURES, SELLABLE_PLANS, planPrice } from '@/lib/constants/plans'
import { appBaseUrl, getPaymentProvider } from '@/lib/payments'
import { reconcileSubscription } from '@/lib/payments/reconcile'
import { normalizeCpfCnpj } from '@/lib/payments/pix'
import { createAdminClient } from '@/lib/supabase/server'
import { dateInBR } from '@/lib/timezone'

// needsDocument: falta o CPF ou CNPJ de quem paga, e a tela pede o campo.
export type CheckoutActionState = { ok: boolean; error?: string; url?: string; needsDocument?: boolean }

const ACTIVE_SUBSCRIPTION_MESSAGE = 'Sua escola já tem uma assinatura ativa. Para trocar de plano, fale com a gente.'

// Valida o plano escolhido (Profissional/Premium) e carrega escola + preço.
async function resolvePlan(planTypeRaw: string) {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { error: 'Acesso negado.' as const }
  if (!PAID_PLANS_ENABLED) return { error: PAID_PLANS_SOON_MESSAGE }
  if (!SELLABLE_PLANS.includes(planTypeRaw as (typeof SELLABLE_PLANS)[number])) {
    return { error: 'Plano inválido.' as const }
  }
  const admin = await createAdminClient()
  const { data: school } = await admin
    .from('schools')
    .select('id, name, cnpj, monthly_price, expiration_date')
    .eq('id', me.schoolId)
    .maybeSingle()
  if (!school) return { error: 'Escola não encontrada.' as const }
  const amount = planPrice(planTypeRaw, school.monthly_price)
  if (amount <= 0) return { error: 'Plano sem preço configurado.' as const }
  return { me, admin, school, planType: planTypeRaw, amount }
}

// Checkout AVULSO (Pix/boleto/cartão único) do plano escolhido.
export async function startSaasCheckout(
  _prev: CheckoutActionState,
  formData: FormData,
): Promise<CheckoutActionState> {
  const r = await resolvePlan(String(formData.get('planType') ?? ''))
  if ('error' in r) return { ok: false, error: r.error }
  const { me, admin, school, planType, amount } = r

  let provider
  try { provider = getPaymentProvider() } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Pagamento indisponível.' } }

  const periodStart = dateInBR()
  // Cada tentativa tem uma referência própria. Referências diárias repetidas
  // deixam webhooks atrasados ambíguos quando a escola tenta pagar novamente.
  const externalReference = `${school.id}:${planType}:${periodStart}:${randomUUID()}`
  const { data: payment, error: insErr } = await admin
    .from('saas_payments')
    .insert({ school_id: school.id, plan_type: planType, amount, provider: provider.name, external_reference: externalReference, status: 'pending', period_start: periodStart })
    .select('id')
    .single()
  if (insErr || !payment) return { ok: false, error: 'Não foi possível iniciar o pagamento.' }

  const base = appBaseUrl()
  try {
    const checkout = await provider.createCheckout({
      schoolId: school.id, planType, amount,
      title: `Sonorum — plano ${planType} (${school.name})`,
      payerEmail: me.email ?? null,
      externalReference,
      successUrl: `${base}/billing/retorno?status=sucesso`,
      failureUrl: `${base}/billing/retorno?status=falha`,
      pendingUrl: `${base}/billing/retorno?status=pendente`,
      notificationUrl: `${base}/api/webhooks/asaas`,
    })
    await admin.from('saas_payments').update({ provider_preference_id: checkout.preferenceId, updated_at: new Date().toISOString() }).eq('id', payment.id)
    return { ok: true, url: checkout.checkoutUrl }
  } catch (e) {
    await admin.from('saas_payments').update({ status: 'rejected', updated_at: new Date().toISOString() }).eq('id', payment.id)
    return { ok: false, error: e instanceof Error ? e.message : 'Falha ao criar o checkout.' }
  }
}

// CPF ou CNPJ de quem paga: o digitado agora (validado e salvo na escola) ou o
// que já está salvo. A Asaas não gera a cobrança sem ele.
async function resolvePayerDocument(
  admin: Awaited<ReturnType<typeof createAdminClient>>,
  school: { id: string; cnpj: string | null },
  typedRaw: string | undefined,
): Promise<{ document: string } | { error?: string }> {
  const typed = typedRaw?.trim()
  if (!typed) return school.cnpj ? { document: school.cnpj } : {}

  const document = normalizeCpfCnpj(typed)
  if (!document) return { error: 'CPF ou CNPJ inválido. Confira os números.' }
  if (document !== school.cnpj) {
    const { error } = await admin
      .from('schools')
      .update({ cnpj: document, updated_at: new Date().toISOString() })
      .eq('id', school.id)
    if (error) return { error: 'Não foi possível salvar o CPF ou CNPJ. Tente de novo.' }
  }
  return { document }
}

// Para onde o gateway devolve a pessoa depois de pagar. Conta bloqueada (nova,
// que ainda não pagou, ou vencida) não abre o /billing/retorno, que fica dentro
// do app: volta para a tela de assinatura, que confere o pagamento.
const RETURN_PATHS = {
  retorno: '/billing/retorno?status=sucesso',
  assinatura: '/assinatura?pagamento=enviado',
} as const
export type CheckoutReturn = keyof typeof RETURN_PATHS

// Núcleo do checkout de assinatura hospedada para o admin logado + plano dado.
// Reusado pela action do /upgrade, pela tela de assinatura e pelo cadastro.
export async function subscriptionCheckout(
  planTypeRaw: string,
  cpfCnpjRaw?: string,
  returnTo: CheckoutReturn = 'retorno',
): Promise<CheckoutActionState> {
  const r = await resolvePlan(planTypeRaw)
  if ('error' in r) return { ok: false, error: r.error }
  const { me, admin, school, planType, amount } = r

  const payer = await resolvePayerDocument(admin, school, cpfCnpjRaw)
  if (!('document' in payer)) return { ok: false, needsDocument: true, error: payer.error }

  let provider
  try { provider = getPaymentProvider() } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Pagamento indisponível.' } }

  const { data: openSubs, error: openErr } = await admin
    .from('saas_subscriptions')
    .select('id, status, provider, provider_subscription_id')
    .eq('school_id', school.id)
    .in('status', ['pending', 'authorized'])
  if (openErr) return { ok: false, error: 'Não foi possível iniciar a assinatura.' }

  // Uma assinatura ativa por escola: abrir outra deixaria a antiga cobrando junto.
  if (openSubs?.some((s) => s.status === 'authorized')) return { ok: false, error: ACTIVE_SUBSCRIPTION_MESSAGE }

  // Uma tentativa anterior pode já estar paga e o webhook ainda não ter chegado.
  // Apagar ela faria a pessoa pagar duas vezes: confirma o pagamento e não abre
  // outra. Se não der para conferir, não apaga nada.
  for (const old of openSubs ?? []) {
    if (old.provider !== provider.name || !old.provider_subscription_id) continue
    let paidChargeId: string | null
    try {
      paidChargeId = await provider.paidCurrentSubscriptionCharge(old.provider_subscription_id)
    } catch {
      return { ok: false, error: 'Não foi possível conferir a tentativa anterior. Tente de novo em instantes.' }
    }
    if (paidChargeId) {
      await reconcileSubscription(old.provider_subscription_id, { confirmedPaymentId: paidChargeId }).catch((err: unknown) => {
        console.error('[billing] pagamento anterior não sincronizado', school.id, err)
      })
      return { ok: true, url: `${appBaseUrl()}${RETURN_PATHS[returnTo]}` }
    }
  }

  // Tentativas anteriores que ficaram sem pagar saem do gateway, senão cada uma
  // geraria uma cobrança nova todo mês.
  for (const old of openSubs ?? []) {
    if (old.provider === provider.name && old.provider_subscription_id) {
      try {
        await provider.cancelSubscription(old.provider_subscription_id)
      } catch {
        return { ok: false, error: 'Não foi possível encerrar a tentativa anterior. Tente de novo em instantes.' }
      }
    }
    const now = new Date().toISOString()
    await admin.from('saas_subscriptions').update({ status: 'cancelled', cancelled_at: now, updated_at: now }).eq('id', old.id)
  }

  const { data: sub, error: subErr } = await admin
    .from('saas_subscriptions')
    .insert({ school_id: school.id, provider: provider.name, plan_type: planType, amount, status: 'pending' })
    .select('id')
    .single()
  if (subErr || !sub) return { ok: false, error: 'Não foi possível iniciar a assinatura.' }

  const planLabel = PLAN_FEATURES[planType as keyof typeof PLAN_FEATURES]?.label ?? planType
  try {
    const result = await provider.createSubscription({
      schoolId: school.id, planType, amount,
      reason: `Plano ${planLabel} do Sonorum (${school.name})`,
      customerName: school.name,
      cpfCnpj: payer.document,
      payerEmail: me.email ?? '',
      externalReference: `${school.id}:${planType}:sub:${sub.id}`,
      backUrl: `${appBaseUrl()}${RETURN_PATHS[returnTo]}`,
    })
    await admin.from('saas_subscriptions').update({ provider_subscription_id: result.subscriptionId, updated_at: new Date().toISOString() }).eq('id', sub.id)
    if (!result.initPoint) return { ok: false, error: 'Não foi possível abrir a página de pagamento.' }
    return { ok: true, url: result.initPoint }
  } catch (e) {
    await admin.from('saas_subscriptions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', sub.id)
    // Surfaça a causa real (admin-only) — ajuda a ver erros do gateway.
    return { ok: false, error: e instanceof Error ? e.message : 'Falha ao iniciar a assinatura.' }
  }
}

// Action do /upgrade (form) — delega ao núcleo.
export async function startSaasSubscriptionCheckout(
  _prev: CheckoutActionState,
  formData: FormData,
): Promise<CheckoutActionState> {
  const cpfCnpj = formData.get('cpfCnpj')
  return subscriptionCheckout(String(formData.get('planType') ?? ''), typeof cpfCnpj === 'string' ? cpfCnpj : undefined)
}

// Action da tela de assinatura (conta bloqueada): depois de pagar, a pessoa
// volta para essa mesma tela, que confere o pagamento.
export async function startLockedSubscriptionCheckout(
  _prev: CheckoutActionState,
  formData: FormData,
): Promise<CheckoutActionState> {
  const cpfCnpj = formData.get('cpfCnpj')
  return subscriptionCheckout(
    String(formData.get('planType') ?? ''),
    typeof cpfCnpj === 'string' ? cpfCnpj : undefined,
    'assinatura',
  )
}
