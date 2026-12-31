import type {
  CheckoutRequest, CheckoutResult, PaymentProvider, PaymentStatus, ProviderPayment,
  ProviderSubscription, SubscriptionRequest, SubscriptionResult, SubscriptionStatus,
} from '@/lib/payments/types'
import { dateInBR } from '@/lib/timezone'

// Adapter Asaas. Usa a API Key (sandbox ou produção) via ASAAS_API_KEY.
// Sem SDK — só fetch na API REST, mesmo padrão do adapter Mercado Pago.
//
// Mapeamento de conceitos:
//   createCheckout      → POST /v3/paymentLinks (link de pagamento hospedado, avulso)
//   getPayment          → GET  /v3/payments/{id}
//   createSubscription  → GET/PUT/POST /v3/customers (um por escola) + POST /v3/subscriptions
//   cancelSubscription  → DELETE /v3/subscriptions/{id}
//   getSubscription     → GET  /v3/subscriptions/{id}
//   subscriptionIdFromCharge → GET /v3/payments/{id} → campo `subscription`
//
// Sandbox: ASAAS_ENV=sandbox → https://api-sandbox.asaas.com/v3

function apiBase(): string {
  return process.env.ASAAS_ENV === 'sandbox'
    ? 'https://api-sandbox.asaas.com/v3'
    : 'https://api.asaas.com/v3'
}

// https://docs.asaas.com → status de cobrança
function mapStatus(s: string): PaymentStatus {
  switch (s) {
    case 'CONFIRMED':
    case 'RECEIVED':
    case 'RECEIVED_IN_CASH':
      return 'approved'
    case 'PENDING':
    case 'AWAITING_RISK_ANALYSIS':
    case 'OVERDUE':
    case 'REFUND_REQUESTED':
    case 'REFUND_IN_PROGRESS':
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'pending'
    case 'REFUNDED':
      return 'refunded'
    case 'PARTIALLY_REFUNDED':
      // Estorno parcial não equivale à reversão integral do plano.
      return 'approved'
    case 'DELETED':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

// Cobrança em aberto: ninguém pagou nem está pagando.
const UNPAID_STATUSES = new Set(['PENDING', 'OVERDUE'])

function mapSubStatus(s: string): SubscriptionStatus {
  switch (s) {
    case 'ACTIVE':
      return 'authorized'
    case 'INACTIVE':
    case 'EXPIRED':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

interface AsaasCustomer {
  id: string
}

interface AsaasPayment {
  id: string
  status: string
  externalReference: string | null
  value: number | null
  subscription?: string | null
  invoiceUrl?: string | null
  dueDate?: string | null
}

interface AsaasSubscription {
  id: string
  status: string
  externalReference: string | null
  nextDueDate: string | null
  deleted?: boolean
}

export function asaasProvider(apiKey: string): PaymentProvider {
  const headers = { access_token: apiKey, 'Content-Type': 'application/json' }
  const base = apiBase()

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      const detail = await res.text()
      throw new Error(`Asaas ${method} ${path} falhou (${res.status}): ${detail.slice(0, 300)}`)
    }
    return (await res.json()) as T
  }

  // Um cliente Asaas por escola (externalReference = id da escola). Quando já
  // existe, atualiza nome, documento e e-mail: a Asaas não gera cobrança sem o
  // CPF ou CNPJ de quem paga.
  async function ensureCustomer(req: SubscriptionRequest): Promise<string> {
    const data = {
      name: req.customerName,
      cpfCnpj: req.cpfCnpj,
      email: req.payerEmail || undefined,
    }
    const found = await call<{ data: AsaasCustomer[] }>(
      'GET',
      `/customers?externalReference=${encodeURIComponent(req.schoolId)}&limit=1`,
    )
    const existingId = found.data?.[0]?.id
    if (existingId) {
      await call<AsaasCustomer>('PUT', `/customers/${existingId}`, data)
      return existingId
    }
    const created = await call<AsaasCustomer>('POST', '/customers', { ...data, externalReference: req.schoolId })
    return created.id
  }

  // Pix e cartão voltam sozinhos para o app depois de pagos (callback). A Asaas
  // recusa o pedido quando o endereço não é do domínio cadastrado na conta: aí
  // cria a assinatura sem o retorno, e a pessoa volta para o app por conta.
  async function createWithReturn(body: Record<string, unknown>, backUrl: string): Promise<AsaasSubscription> {
    try {
      return await call<AsaasSubscription>('POST', '/subscriptions', {
        ...body,
        callback: { successUrl: backUrl, autoRedirect: true },
      })
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('(400)')) throw err
      console.warn('[asaas] assinatura criada sem retorno automático ao app:', err.message)
      return call<AsaasSubscription>('POST', '/subscriptions', body)
    }
  }

  return {
    name: 'asaas',

    async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
      // Link de pagamento hospedado: não exige customer nem CPF antecipado —
      // o pagador preenche os dados na página da Asaas.
      const data = await call<{ id: string; url: string }>('POST', '/paymentLinks', {
        name: req.title,
        billingType: 'UNDEFINED', // pagador escolhe Pix/boleto/cartão
        chargeType: 'DETACHED',
        value: Number(req.amount),
        externalReference: req.externalReference,
        callback: { successUrl: req.successUrl, autoRedirect: true },
      })
      return { checkoutUrl: data.url, preferenceId: data.id }
    },

    async getPayment(paymentId: string): Promise<ProviderPayment | null> {
      const res = await fetch(`${base}/payments/${paymentId}`, { headers })
      if (!res.ok) return null
      const p = (await res.json()) as AsaasPayment
      return {
        paymentId: p.id,
        status: mapStatus(p.status),
        externalReference: p.externalReference,
        amount: p.value,
        subscriptionId: p.subscription ?? null,
      }
    },

    async createSubscription(req: SubscriptionRequest): Promise<SubscriptionResult> {
      const customerId = await ensureCustomer(req)
      const today = dateInBR()

      const body: Record<string, unknown> = {
        customer: customerId,
        value: Number(req.amount),
        nextDueDate: today,
        cycle: 'MONTHLY',
        description: req.reason,
        externalReference: req.externalReference,
      }
      if (req.cardTokenId) {
        // Transparente: token gerado no front (tokenização JS da Asaas).
        body.billingType = 'CREDIT_CARD'
        body.creditCardToken = req.cardTokenId
      } else {
        // Hospedado: a Asaas gera a 1ª cobrança e devolvemos a invoiceUrl
        // como "initPoint" (pagador escolhe Pix/boleto/cartão na página Asaas).
        body.billingType = 'UNDEFINED'
      }

      const sub = await createWithReturn(body, req.backUrl)

      let initPoint: string | null = null
      if (!req.cardTokenId) {
        const payments = await call<{ data: AsaasPayment[] }>(
          'GET',
          `/subscriptions/${sub.id}/payments?limit=1`,
        ).catch(() => null)
        initPoint = payments?.data?.[0]?.invoiceUrl ?? null
      }

      return {
        subscriptionId: sub.id,
        // Asaas cria a assinatura ACTIVE, mas o acesso só libera quando o
        // webhook confirmar o pagamento (reconcile). Sem token → pending.
        status: req.cardTokenId ? mapSubStatus(sub.status) : 'pending',
        initPoint,
      }
    },

    async getSubscription(subscriptionId: string): Promise<ProviderSubscription | null> {
      const res = await fetch(`${base}/subscriptions/${subscriptionId}`, { headers })
      if (!res.ok) return null
      const s = (await res.json()) as AsaasSubscription
      return {
        subscriptionId: s.id,
        status: mapSubStatus(s.status),
        externalReference: s.externalReference,
        nextChargeDate: s.nextDueDate ? s.nextDueDate.slice(0, 10) : null,
      }
    },

    async cancelSubscription(subscriptionId: string): Promise<void> {
      await call<{ id: string }>('DELETE', `/subscriptions/${encodeURIComponent(subscriptionId)}`)
    },

    async subscriptionIdFromCharge(chargeId: string): Promise<string | null> {
      const res = await fetch(`${base}/payments/${chargeId}`, { headers })
      if (!res.ok) return null
      const p = (await res.json()) as AsaasPayment
      return p.subscription ?? null
    },

    async paidCurrentSubscriptionCharge(subscriptionId: string): Promise<string | null> {
      const today = dateInBR()
      const list = await call<{ data: AsaasPayment[] }>(
        'GET',
        `/subscriptions/${encodeURIComponent(subscriptionId)}/payments?limit=100`,
      )
      // As cobranças do mês que vem já podem existir: só conta a que já venceu.
      const current = (list.data ?? [])
        .filter((p) => Boolean(p.dueDate) && String(p.dueDate).slice(0, 10) <= today)
        .sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)))[0]
      return current && mapStatus(current.status) === 'approved' ? current.id : null
    },

    async hasOnlyUnpaidCharges(subscriptionId: string): Promise<boolean> {
      const list = await call<{ data: AsaasPayment[] }>(
        'GET',
        `/subscriptions/${encodeURIComponent(subscriptionId)}/payments?limit=100`,
      )
      return (list.data ?? []).every((p) => UNPAID_STATUSES.has(p.status))
    },

    async findSubscriptionByReference(externalReference: string): Promise<string | null> {
      const list = await call<{ data: AsaasSubscription[] }>(
        'GET',
        `/subscriptions?externalReference=${encodeURIComponent(externalReference)}&limit=10`,
      )
      // Confere a referência de cada uma: se o filtro não fosse aplicado, a
      // lista traria assinaturas de outras escolas.
      return (list.data ?? []).find((s) => s.externalReference === externalReference && !s.deleted)?.id ?? null
    },
  }
}
