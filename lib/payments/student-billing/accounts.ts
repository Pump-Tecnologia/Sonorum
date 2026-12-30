import 'server-only'

import { SUPPORT_EMAIL } from '@/lib/constants/student-billing'
import { appBaseUrl } from '@/lib/payments'
import { effectivePlanFeatures } from '@/lib/auth/plan'
import { AsaasError } from '@/lib/payments/asaas-client'
import { schoolHasStudentBilling, schoolWebhookToken } from '@/lib/payments/student-billing/config'
import {
  createSubaccount, getGeneralStatus, listDocumentGroups, uploadDocument, type DocumentGroup, type SubaccountInput,
} from '@/lib/payments/student-billing/gateway'
import { accountStatusFrom, needsDocument, type AccountStatus } from '@/lib/payments/student-billing/rules'
import type { SchoolAccountInput } from '@/lib/payments/student-billing/schema'
import { decryptSecret, encryptSecret } from '@/lib/security/crypto'
import { createAdminClient } from '@/lib/supabase/server'

type Admin = Awaited<ReturnType<typeof createAdminClient>>

/** Depois disso, um cadastro que ficou no meio do caminho pode ser refeito. */
const STALE_CLAIM_MS = 10 * 60 * 1000

export interface BillingAccount {
  status: AccountStatus
  /** A conta já existe no Asaas (mesmo que ainda em análise). */
  hasAccount: boolean
  /** A escola pode usar o recebimento automático (função ligada e escola liberada). */
  enabled: boolean
}

export type RegisterResult = { ok: true } | { ok: false; error: string }

export async function getBillingAccount(schoolId: string): Promise<BillingAccount> {
  const admin = await createAdminClient()
  const { data, error } = await admin
    .from('schools')
    .select('asaas_status, asaas_account_id, plan_type, expiration_date, feature_overrides')
    .eq('id', schoolId)
    .maybeSingle()
  if (error) throw error
  const features = effectivePlanFeatures(data?.plan_type, data?.expiration_date, data?.feature_overrides)
  return {
    status: (data?.asaas_status ?? 'none') as AccountStatus,
    hasAccount: Boolean(data?.asaas_account_id),
    enabled: schoolHasStudentBilling(features),
  }
}

/** Chave da subconta da escola, decifrada. Null quando a escola não tem conta. */
export async function getSchoolApiKey(schoolId: string): Promise<string | null> {
  const admin = await createAdminClient()
  const { data, error } = await admin
    .from('school_asaas_credentials')
    .select('api_key_enc')
    .eq('school_id', schoolId)
    .maybeSingle()
  if (error) throw error
  return data ? decryptSecret(data.api_key_enc) : null
}

function toSubaccountInput(input: SchoolAccountInput): SubaccountInput {
  return {
    name: input.name,
    email: input.email,
    cpfCnpj: input.document,
    mobilePhone: input.mobilePhone,
    incomeValue: input.incomeValue,
    postalCode: input.postalCode,
    address: input.address,
    addressNumber: input.addressNumber,
    complement: input.complement || undefined,
    province: input.province,
    ...(input.personType === 'cpf' ? { birthDate: input.birthDate } : { companyType: input.companyType }),
  }
}

/** Reserva a escola antes de chamar o Asaas: dois cliques não criam duas contas. */
async function claimSchool(admin: Admin, schoolId: string): Promise<boolean> {
  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString()
  const { data, error } = await admin
    .from('schools')
    .update({ asaas_status: 'pending' })
    .eq('id', schoolId)
    .is('asaas_account_id', null)
    .or(`asaas_status.eq.none,and(asaas_status.eq.pending,updated_at.lt."${staleBefore}")`)
    .select('id')
  if (error) throw error
  return (data?.length ?? 0) > 0
}

async function releaseSchool(admin: Admin, schoolId: string): Promise<void> {
  const { error } = await admin
    .from('schools')
    .update({ asaas_status: 'none' })
    .eq('id', schoolId)
    .is('asaas_account_id', null)
  if (error) console.error('[cobranca] não liberou o cadastro da escola', schoolId, error.message)
}

function registrationError(error: unknown): string {
  if (error instanceof AsaasError && error.status === 400) {
    return error.description ?? 'A instituição de pagamento recusou os dados. Confira e tente de novo.'
  }
  if (error instanceof AsaasError && error.status === 0) {
    return `A instituição de pagamento não respondeu. Tente de novo em alguns minutos. Se aparecer que o documento já está em uso, escreva para ${SUPPORT_EMAIL}.`
  }
  return `Não foi possível abrir a conta agora. Tente de novo ou escreva para ${SUPPORT_EMAIL}.`
}

/**
 * Abre a subconta da escola no Asaas. A chave dela aparece uma única vez, então
 * tudo que poderia impedir de guardá-la é conferido antes de chamar o Asaas.
 */
export async function registerSchoolAccount(schoolId: string, input: SchoolAccountInput): Promise<RegisterResult> {
  const parentKey = process.env.ASAAS_API_KEY
  if (!parentKey) throw new Error('ASAAS_API_KEY (conta principal) não configurada.')
  encryptSecret('verificação')

  const admin = await createAdminClient()
  const { error: storageError } = await admin.from('school_asaas_credentials').select('school_id').limit(1)
  if (storageError) throw storageError

  if (!(await claimSchool(admin, schoolId))) {
    return { ok: false, error: 'O cadastro desta escola já foi enviado. Atualize a página.' }
  }

  let account
  try {
    account = await createSubaccount(parentKey, toSubaccountInput(input), {
      url: `${appBaseUrl()}/api/webhooks/asaas/${schoolId}`,
      token: schoolWebhookToken(schoolId),
      email: SUPPORT_EMAIL,
    })
  } catch (error) {
    console.error('[cobranca] falha ao abrir a subconta', schoolId, error instanceof Error ? error.message : 'erro')
    await releaseSchool(admin, schoolId)
    return { ok: false, error: registrationError(error) }
  }

  const credential = { school_id: schoolId, api_key_enc: encryptSecret(account.apiKey) }
  const { error: keyError } = await admin.from('school_asaas_credentials').upsert(credential, { onConflict: 'school_id' })
  const { error: schoolError } = await admin
    .from('schools')
    .update({ asaas_account_id: account.accountId, asaas_wallet_id: account.walletId, asaas_status: 'pending' })
    .eq('id', schoolId)
  if (keyError || schoolError) {
    // A conta existe no Asaas. O id no log permite recuperá-la pela conta principal.
    console.error('[cobranca] subconta criada e não gravada', schoolId, account.accountId, (keyError ?? schoolError)?.message)
    return { ok: false, error: `A conta foi criada, mas não conseguimos concluir aqui. Escreva para ${SUPPORT_EMAIL}.` }
  }
  return { ok: true }
}

/** Consulta a situação no Asaas e guarda. Null quando a escola não tem conta. */
export async function refreshAccountStatus(schoolId: string): Promise<AccountStatus | null> {
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return null
  const status = accountStatusFrom(await getGeneralStatus(apiKey))
  const admin = await createAdminClient()
  const { error } = await admin
    .from('schools')
    .update({ asaas_status: status })
    .eq('id', schoolId)
    .neq('asaas_status', status)
  if (error) throw error
  return status
}

/** Documentos que o Asaas ainda espera. Null quando não deu para consultar. */
export async function getPendingDocuments(schoolId: string): Promise<DocumentGroup[] | null> {
  try {
    const apiKey = await getSchoolApiKey(schoolId)
    if (!apiKey) return null
    return (await listDocumentGroups(apiKey)).filter((group) => group.status !== 'APPROVED')
  } catch (error) {
    console.error('[cobranca] falha ao listar documentos', schoolId, error instanceof Error ? error.message : 'erro')
    return null
  }
}

/**
 * Envia o arquivo de um documento que o Asaas pediu sem link. O tipo vem do próprio
 * Asaas, nunca do navegador. Quem chama já conferiu o arquivo.
 */
export async function sendSchoolDocument(schoolId: string, groupId: string, file: File): Promise<RegisterResult> {
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return { ok: false, error: 'A escola ainda não tem conta.' }
  const group = (await listDocumentGroups(apiKey)).find((item) => item.id === groupId)
  if (!group?.type || group.onboardingUrl || !needsDocument(group.status)) {
    return { ok: false, error: 'Este documento não espera arquivo agora. Atualize a página.' }
  }
  try {
    await uploadDocument(apiKey, group.id, group.type, file)
  } catch (error) {
    if (error instanceof AsaasError && error.status === 400) {
      return { ok: false, error: error.description ?? 'A instituição de pagamento recusou o arquivo. Confira e envie de novo.' }
    }
    throw error
  }
  return { ok: true }
}
