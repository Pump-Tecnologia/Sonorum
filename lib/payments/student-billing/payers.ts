import 'server-only'

import { AsaasError } from '@/lib/payments/asaas-client'
import { getSchoolApiKey } from '@/lib/payments/student-billing/accounts'
import { createCustomer, updateCustomer } from '@/lib/payments/student-billing/gateway'
import { documentHint } from '@/lib/payments/student-billing/rules'
import type { PayerInput } from '@/lib/payments/student-billing/schema'
import { createAdminClient } from '@/lib/supabase/server'

export type SavePayerResult = { ok: true } | { ok: false; error: string; field?: 'document' }

/**
 * Guarda quem paga a mensalidade. O CPF/CNPJ vai para o Asaas e não fica no nosso
 * banco: aqui ficam o id do cliente de lá e os três últimos dígitos.
 * Quem chama já conferiu que o aluno é da escola.
 */
export async function savePayer(schoolId: string, input: PayerInput): Promise<SavePayerResult> {
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return { ok: false, error: 'A escola ainda não tem conta para receber.' }

  const admin = await createAdminClient()
  const { data: current, error: readError } = await admin
    .from('student_payers')
    .select('asaas_customer_id, doc_hint')
    .eq('student_id', input.studentId)
    .eq('school_id', schoolId)
    .maybeSingle()
  if (readError) throw readError
  if (!current && !input.document) return { ok: false, error: 'Informe o CPF ou CNPJ.', field: 'document' }

  const customer = {
    name: input.name,
    cpfCnpj: input.document || undefined,
    email: input.email || undefined,
    externalReference: input.studentId,
  }

  let customerId: string
  try {
    if (current) {
      await updateCustomer(apiKey, current.asaas_customer_id, customer)
      customerId = current.asaas_customer_id
    } else {
      customerId = await createCustomer(apiKey, customer)
    }
  } catch (error) {
    console.error('[cobranca] falha ao salvar quem paga', schoolId, error instanceof Error ? error.message : 'erro')
    const refused = error instanceof AsaasError && error.status === 400 ? error.description : null
    return { ok: false, error: refused ?? 'A instituição de pagamento não respondeu. Tente de novo em alguns minutos.' }
  }

  const { error } = await admin.from('student_payers').upsert(
    {
      student_id: input.studentId,
      school_id: schoolId,
      asaas_customer_id: customerId,
      name: input.name,
      email: input.email || null,
      doc_hint: input.document ? documentHint(input.document) : (current?.doc_hint ?? ''),
    },
    { onConflict: 'student_id' },
  )
  if (error) throw error
  return { ok: true }
}
