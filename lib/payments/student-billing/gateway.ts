import 'server-only'

import { asaasRequest, AsaasError } from '@/lib/payments/asaas-client'
import type { GatewayPayment, PaymentDraft } from '@/lib/payments/student-billing/rules'

// Endpoints do Asaas usados na cobrança dos alunos. Conferidos na documentação
// oficial em 15/12/2026 (documentos, saldo e saque em 30/12/2026, para o BaaS).
// Nada aqui lê ou grava no nosso banco.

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
  /** Tipo pedido pelo Asaas (IDENTIFICATION, SOCIAL_CONTRACT...). Vai junto no envio pela API. */
  type: string | null
  title: string
  description: string | null
  /** Link do Asaas (documento e selfie). Sem ele, o arquivo vai pela API. */
  onboardingUrl: string | null
}

interface DocumentGroupResponse {
  id?: string
  status?: string
  type?: string
  title?: string
  description?: string
  onboardingUrl?: string
}

export async function listDocumentGroups(apiKey: string): Promise<DocumentGroup[]> {
  const body = await asaasRequest<{ data?: DocumentGroupResponse[] }>(apiKey, 'GET', '/myAccount/documents')
  return (body.data ?? []).map((group, index) => ({
    id: group.id ?? String(index),
    status: group.status ?? 'PENDING',
    type: group.type ?? null,
    title: group.title ?? 'Documento',
    description: group.description ?? null,
    onboardingUrl: group.onboardingUrl ?? null,
  }))
}

// Arquivo pode ser grande e a rede lenta: vale esperar mais que o normal.
const UPLOAD_TIMEOUT_MS = 60_000

/** Envia o arquivo de um grupo de documentos que não tem link do Asaas (BaaS). */
export async function uploadDocument(apiKey: string, groupId: string, type: string, file: File): Promise<void> {
  const form = new FormData()
  form.append('type', type)
  form.append('documentFile', file, file.name)
  await asaasRequest(apiKey, 'POST', `/myAccount/documents/${encodeURIComponent(groupId)}`, form, UPLOAD_TIMEOUT_MS)
}

// ── Saldo e saque ────────────────────────────────────────────────────────────

export async function getBalance(apiKey: string): Promise<number> {
  const body = await asaasRequest<{ balance?: number | null }>(apiKey, 'GET', '/finance/balance')
  if (typeof body.balance !== 'number') throw new AsaasError('Asaas devolveu o saldo sem valor', 0)
  return body.balance
}

export interface AccountHolder {
  /** Só dígitos e letras, como o Asaas guarda. */
  cpfCnpj: string
  name: string | null
}

/** Titular da conta da escola, para o saque ir só para o CPF/CNPJ dele. */
export async function getAccountHolder(apiKey: string): Promise<AccountHolder> {
  const body = await asaasRequest<{ cpfCnpj?: string | null; name?: string | null }>(apiKey, 'GET', '/myAccount/commercialInfo/')
  if (!body.cpfCnpj) throw new AsaasError('Asaas devolveu a conta sem CPF/CNPJ', 0)
  return { cpfCnpj: body.cpfCnpj, name: body.name ?? null }
}

export interface Transfer {
  id: string
  status: string
  value: number
  netValue: number | null
  transferFee: number | null
  dateCreated: string | null
  failReason: string | null
}

interface TransferResponse {
  id?: string
  status?: string
  value?: number | null
  netValue?: number | null
  transferFee?: number | null
  dateCreated?: string | null
  failReason?: string | null
}

function toTransfer(body: TransferResponse): Transfer {
  if (!body.id) throw new AsaasError('Asaas devolveu a transferência sem id', 0)
  return {
    id: body.id,
    status: body.status ?? 'PENDING',
    value: Number(body.value ?? 0),
    netValue: body.netValue ?? null,
    transferFee: body.transferFee ?? null,
    dateCreated: body.dateCreated ?? null,
    failReason: body.failReason ?? null,
  }
}

export type PixKeyType = 'CPF' | 'CNPJ'

export async function createPixTransfer(
  apiKey: string,
  input: { value: number; pixAddressKey: string; pixAddressKeyType: PixKeyType; description: string },
): Promise<Transfer> {
  return toTransfer(await asaasRequest<TransferResponse>(apiKey, 'POST', '/transfers', { ...input, scheduleDate: null }))
}

export async function listTransfers(apiKey: string, limit: number): Promise<Transfer[]> {
  const body = await asaasRequest<{ data?: TransferResponse[] }>(apiKey, 'GET', `/transfers?limit=${limit}`)
  return (body.data ?? []).filter((item) => item.id).map(toTransfer)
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
