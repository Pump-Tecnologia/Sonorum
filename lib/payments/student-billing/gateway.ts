import 'server-only'

import { asaasRequest, AsaasError } from '@/lib/payments/asaas-client'
import type { GatewayPayment, PaymentDraft } from '@/lib/payments/student-billing/rules'

// Endpoints do Asaas usados na cobrança dos alunos. Conferidos na documentação
// oficial em 15/12/2026. Nada aqui lê ou grava no nosso banco.

// A chave da conta nova só aparece nesta resposta: vale esperar mais.
const CREATE_ACCOUNT_TIMEOUT_MS = 45_000

const WEBHOOK_EVENTS = [
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'PAYMENT_DELETED',
  'PAYMENT_REFUNDED',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_AWAITING_APPROVAL',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_PENDING',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_REJECTED',
] as const

export type CompanyType = 'MEI' | 'LIMITED' | 'INDIVIDUAL' | 'ASSOCIATION'

export interface SubaccountInput {
  name: string
  email: string
  cpfCnpj: string
  mobilePhone: string
  incomeValue: number
  postalCode: string
  address: string
  addressNumber: string
  complement?: string
  province: string
  /** Só pessoa jurídica. */
  companyType?: CompanyType
  /** Só pessoa física (YYYY-MM-DD). */
  birthDate?: string
}

export interface Subaccount {
  accountId: string
  walletId: string | null
  apiKey: string // SENSÍVEL: o Asaas mostra uma única vez
}

interface AccountResponse {
  id?: string
  walletId?: string
  apiKey?: string
  accessToken?: { apiKey?: string } | null
}

export async function createSubaccount(
  parentKey: string,
  input: SubaccountInput,
  webhook: { url: string; token: string; email: string },
): Promise<Subaccount> {
  const account = await asaasRequest<AccountResponse>(parentKey, 'POST', '/accounts', {
    ...input,
    webhooks: [
      {
        name: 'Sonorum',
        url: webhook.url,
        email: webhook.email,
        enabled: true,
        interrupted: false,
        apiVersion: 3,
        sendType: 'SEQUENTIALLY',
        authToken: webhook.token,
        events: WEBHOOK_EVENTS,
      },
    ],
  }, CREATE_ACCOUNT_TIMEOUT_MS)
  const apiKey = account.accessToken?.apiKey ?? account.apiKey
  if (!account.id || !apiKey) throw new AsaasError('Asaas criou a conta sem devolver a chave', 0)
  return { accountId: account.id, walletId: account.walletId ?? null, apiKey }
}

export async function getGeneralStatus(apiKey: string): Promise<string | null> {
  const status = await asaasRequest<{ general?: string }>(apiKey, 'GET', '/myAccount/status')
  return status.general ?? null
}

export interface DocumentGroup {
  id: string
  status: string
  title: string
  description: string | null
  onboardingUrl: string | null
}

interface DocumentGroupResponse {
  id?: string
  status?: string
  title?: string
  description?: string
  onboardingUrl?: string
}

export async function listDocumentGroups(apiKey: string): Promise<DocumentGroup[]> {
  const body = await asaasRequest<{ data?: DocumentGroupResponse[] }>(apiKey, 'GET', '/myAccount/documents')
  return (body.data ?? []).map((group, index) => ({
    id: group.id ?? String(index),
    status: group.status ?? 'PENDING',
    title: group.title ?? 'Documento',
    description: group.description ?? null,
    onboardingUrl: group.onboardingUrl ?? null,
  }))
}

export interface CustomerInput {
  name: string
  cpfCnpj?: string
  email?: string
  externalReference: string
}

export async function createCustomer(apiKey: string, input: CustomerInput): Promise<string> {
  const customer = await asaasRequest<{ id?: string }>(apiKey, 'POST', '/customers', {
    ...input,
    // Quem avisa o aluno é o Sonorum; o Asaas cobraria por cada aviso dele.
    notificationDisabled: true,
  })
  if (!customer.id) throw new AsaasError('Asaas criou o cliente sem devolver o id', 0)
  return customer.id
}

export async function updateCustomer(apiKey: string, customerId: string, input: CustomerInput): Promise<void> {
  await asaasRequest(apiKey, 'PUT', `/customers/${encodeURIComponent(customerId)}`, input)
}

interface PaymentResponse {
  id?: string
  status?: string
  value?: number | null
  originalValue?: number | null
  billingType?: string | null
  externalReference?: string | null
  invoiceUrl?: string | null
  clientPaymentDate?: string | null
  deleted?: boolean
}

function toPayment(raw: PaymentResponse): GatewayPayment {
  if (!raw.id || !raw.status) throw new AsaasError('Asaas devolveu uma cobrança incompleta', 0)
  return {
    id: raw.id,
    status: raw.status,
    value: raw.value ?? null,
    originalValue: raw.originalValue ?? null,
    billingType: raw.billingType ?? null,
    externalReference: raw.externalReference ?? null,
    invoiceUrl: raw.invoiceUrl ?? null,
    clientPaymentDate: raw.clientPaymentDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null,
    deleted: raw.deleted === true,
  }
}

export async function createPayment(apiKey: string, draft: PaymentDraft): Promise<GatewayPayment> {
  return toPayment(await asaasRequest<PaymentResponse>(apiKey, 'POST', '/payments', draft))
}

/** Devolve null quando a cobrança não existe nessa conta. */
export async function getPayment(apiKey: string, paymentId: string): Promise<GatewayPayment | null> {
  try {
    return toPayment(await asaasRequest<PaymentResponse>(apiKey, 'GET', `/payments/${encodeURIComponent(paymentId)}`))
  } catch (error) {
    if (error instanceof AsaasError && error.status === 404) return null
    throw error
  }
}

/** Cobrança que já existe para a nossa referência, para não emitir duas vezes. */
export async function findPayment(apiKey: string, externalReference: string): Promise<GatewayPayment | null> {
  const query = `externalReference=${encodeURIComponent(externalReference)}&limit=10`
  const body = await asaasRequest<{ data?: PaymentResponse[] }>(apiKey, 'GET', `/payments?${query}`)
  return (body.data ?? []).map(toPayment).find((payment) => !payment.deleted) ?? null
}

export async function deletePayment(apiKey: string, paymentId: string): Promise<void> {
  await asaasRequest(apiKey, 'DELETE', `/payments/${encodeURIComponent(paymentId)}`)
}

export interface PixQrCode {
  /** PNG em base64, sem o prefixo data:. */
  image: string
  payload: string
}

export async function getPixQrCode(apiKey: string, paymentId: string): Promise<PixQrCode | null> {
  const body = await asaasRequest<{ encodedImage?: string; payload?: string }>(
    apiKey,
    'GET',
    `/payments/${encodeURIComponent(paymentId)}/pixQrCode`,
  )
  if (!body.payload || !body.encodedImage || !/^[A-Za-z0-9+/=\s]+$/.test(body.encodedImage)) return null
  return { image: body.encodedImage.replace(/\s/g, ''), payload: body.payload }
}
