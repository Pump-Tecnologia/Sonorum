'use server'

import { revalidatePath } from 'next/cache'
import type { z } from 'zod'

import { getImpersonatorId } from '@/lib/actions/impersonate'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { RESOURCE_FILE_MAX_BYTES, RESOURCE_FILE_MAX_MB } from '@/lib/constants/uploads'
import {
  getBillingAccount, refreshAccountStatus, registerSchoolAccount, sendSchoolDocument,
} from '@/lib/payments/student-billing/accounts'
import { sendCharges } from '@/lib/payments/student-billing/charges'
import { isStudentBillingEnabled, schoolHasStudentBilling } from '@/lib/payments/student-billing/config'
import { savePayer } from '@/lib/payments/student-billing/payers'
import { requestPayout } from '@/lib/payments/student-billing/payouts'
import { ACCOUNT_DOCUMENT_TYPES, isUuid, parseAmount } from '@/lib/payments/student-billing/rules'
import { payerSchema, schoolAccountSchema } from '@/lib/payments/student-billing/schema'
import { rateLimit, RATE_LIMIT_MESSAGE } from '@/lib/security/rate-limit'
import { matchesDeclaredMime } from '@/lib/storage/validate'
import { createClient } from '@/lib/supabase/server'

export type BillingActionState = {
  ok: boolean
  error?: string
  fieldErrors?: Record<string, string>
}

const SETTINGS_PATH = '/admin/settings/recebimentos'
const UNAVAILABLE = 'Não foi possível concluir agora. Tente de novo em alguns minutos.'

interface BillingAdmin {
  userId: string
  schoolId: string
}

async function billingAdmin(): Promise<BillingAdmin | null> {
  if (!isStudentBillingEnabled()) return null
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return null
  const { features } = await getPlanContext()
  return schoolHasStudentBilling(features) ? { userId: me.id, schoolId: me.schoolId } : null
}

function fieldErrors(error: z.ZodError): Record<string, string> {
  const flat = error.flatten().fieldErrors as Record<string, string[] | undefined>
  return Object.fromEntries(Object.entries(flat).map(([key, messages]) => [key, messages?.[0] ?? 'Inválido']))
}

const text = (formData: FormData, key: string): string => {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

function logFailure(action: string, schoolId: string, error: unknown): void {
  console.error(`[cobranca] ${action}`, schoolId, error instanceof Error ? error.message : 'erro')
}

/** Ações sobre a conta e o dinheiro da escola: nunca pelo suporte no modo “Entrar como”. */
async function isImpersonated(admin: BillingAdmin): Promise<boolean> {
  const impersonator = await getImpersonatorId()
  return Boolean(impersonator && impersonator !== admin.userId)
}

/** Abre a conta da escola no Asaas. */
export async function registerBillingAccount(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  if (await isImpersonated(admin)) {
    return { ok: false, error: 'Só a própria escola pode abrir a conta. Saia do modo “Entrar como”.' }
  }

  const parsed = schoolAccountSchema.safeParse({
    personType: text(formData, 'personType'),
    name: text(formData, 'name'),
    email: text(formData, 'email'),
    document: text(formData, 'document'),
    birthDate: text(formData, 'birthDate'),
    companyType: text(formData, 'companyType'),
    mobilePhone: text(formData, 'mobilePhone'),
    incomeValue: text(formData, 'incomeValue'),
    postalCode: text(formData, 'postalCode'),
    address: text(formData, 'address'),
    addressNumber: text(formData, 'addressNumber'),
    complement: text(formData, 'complement') || undefined,
    province: text(formData, 'province'),
  })
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) }
  if (formData.get('consent') !== 'on') {
    return { ok: false, fieldErrors: { consent: 'Marque a autorização para abrir a conta.' } }
  }

  const limit = await rateLimit(`asaas-account:${admin.schoolId}`, 5, 60 * 60 * 1000)
  if (!limit.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }

  try {
    const result = await registerSchoolAccount(admin.schoolId, parsed.data)
    if (!result.ok) return result
  } catch (error) {
    logFailure('cadastro da escola', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
  revalidatePath(SETTINGS_PATH)
  revalidatePath('/admin/settings')
  return { ok: true }
}

/** Consulta no Asaas se a conta já foi aprovada. */
export async function refreshBillingAccount(): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  const limit = await rateLimit(`asaas-status:${admin.schoolId}`, 20, 10 * 60 * 1000)
  if (!limit.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }
  try {
    await refreshAccountStatus(admin.schoolId)
  } catch (error) {
    logFailure('consulta da conta', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
  revalidatePath(SETTINGS_PATH)
  revalidatePath('/admin/settings')
  return { ok: true }
}

/** Guarda quem paga a mensalidade de um aluno. */
export async function saveStudentPayer(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  const parsed = payerSchema.safeParse({
    studentId: text(formData, 'studentId'),
    name: text(formData, 'payerName'),
    document: text(formData, 'payerDocument'),
    email: text(formData, 'payerEmail').trim(),
  })
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) }

  const limit = await rateLimit(`asaas-payer:${admin.schoolId}`, 120, 10 * 60 * 1000)
  if (!limit.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }

  const supabase = await createClient()
  const { data: student } = await supabase
    .from('users')
    .select('id')
    .eq('id', parsed.data.studentId)
    .eq('school_id', admin.schoolId)
    .eq('role', 'student')
    .maybeSingle()
  if (!student) return { ok: false, error: 'Aluno não encontrado nesta escola.' }

  try {
    const result = await savePayer(admin.schoolId, parsed.data)
    if (!result.ok) return result.field ? { ok: false, fieldErrors: { [result.field]: result.error } } : result
  } catch (error) {
    logFailure('cadastro de quem paga', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
  revalidatePath(`/admin/students/${student.id}/edit`)
  revalidatePath('/financial')
  return { ok: true }
}

/** Emite no Asaas uma cobrança que ainda não está lá. */
export async function emitCharge(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  const chargeId = text(formData, 'chargeId')
  if (!isUuid(chargeId)) return { ok: false, error: 'Cobrança inválida.' }

  try {
    const summary = await sendCharges(admin.schoolId, [chargeId])
    revalidatePath('/financial')
    if (summary.withoutPayer) return { ok: false, error: 'Falta informar quem paga.' }
    if (summary.failed) return { ok: false, error: summary.error ?? UNAVAILABLE }
    return { ok: true }
  } catch (error) {
    logFailure('emissão', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
}

const DOCUMENT_GROUP_ID = /^[\w-]{1,100}$/

/** Envia ao Asaas um documento pedido sem link (BaaS: a escola não entra no Asaas). */
export async function sendBillingDocument(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  if (await isImpersonated(admin)) {
    return { ok: false, error: 'Só a própria escola envia os documentos. Saia do modo “Entrar como”.' }
  }
  const groupId = text(formData, 'documentId')
  const file = formData.get('file')
  if (!DOCUMENT_GROUP_ID.test(groupId)) return { ok: false, error: 'Documento inválido.' }
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: 'Escolha o arquivo.' }
  if (file.size > RESOURCE_FILE_MAX_BYTES) return { ok: false, error: `O arquivo passa de ${RESOURCE_FILE_MAX_MB} MB.` }
  const accepted = (ACCOUNT_DOCUMENT_TYPES as readonly string[]).includes(file.type)
  if (!accepted || !(await matchesDeclaredMime(file))) return { ok: false, error: 'Envie em PDF, JPG ou PNG.' }

  const limit = await rateLimit(`asaas-document:${admin.schoolId}`, 20, 60 * 60 * 1000)
  if (!limit.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }

  try {
    const result = await sendSchoolDocument(admin.schoolId, groupId, file)
    if (!result.ok) return result
  } catch (error) {
    logFailure('envio de documento', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
  revalidatePath(SETTINGS_PATH)
  return { ok: true }
}

/** Manda o saldo (ou parte dele) por Pix para o CPF/CNPJ do titular da conta. */
export async function requestBillingPayout(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const admin = await billingAdmin()
  if (!admin) return { ok: false, error: 'Acesso negado.' }
  if (await isImpersonated(admin)) {
    return { ok: false, error: 'Só a própria escola pede saque. Saia do modo “Entrar como”.' }
  }
  const value = parseAmount(text(formData, 'value'))
  if (value === null) return { ok: false, fieldErrors: { value: 'Informe um valor, por exemplo 150,00.' } }

  try {
    if ((await getBillingAccount(admin.schoolId)).status !== 'active') {
      return { ok: false, error: 'A conta ainda não foi aprovada.' }
    }
    // Um saque por minuto: dois cliques seguidos não viram dois saques.
    const limit = await rateLimit(`asaas-payout:${admin.schoolId}`, 1, 60 * 1000)
    if (!limit.ok) return { ok: false, error: 'Aguarde um minuto para pedir outro saque.' }
    const result = await requestPayout(admin.schoolId, value)
    if (!result.ok) return result
  } catch (error) {
    logFailure('saque', admin.schoolId, error)
    return { ok: false, error: UNAVAILABLE }
  }
  revalidatePath(SETTINGS_PATH)
  return { ok: true }
}
