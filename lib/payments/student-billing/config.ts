import 'server-only'

import { createHmac } from 'node:crypto'

import type { PlanFeatures } from '@/lib/constants/plans'

/**
 * Cobrança das mensalidades pelo Asaas. Desligada por padrão: só aparece para as
 * escolas com STUDENT_BILLING_ENABLED=true e as duas chaves do servidor presentes.
 * Desligar não para a baixa automática do que já foi emitido.
 */
export function isStudentBillingEnabled(): boolean {
  return (
    process.env.STUDENT_BILLING_ENABLED === 'true' &&
    Boolean(process.env.ASAAS_API_KEY) &&
    Boolean(process.env.SECRETS_ENC_KEY)
  )
}

/**
 * A escola usa o recebimento automático: a função está ligada, o plano tem o
 * Financeiro e o superadmin liberou esta escola (recurso "Recebimento automático").
 */
export function schoolHasStudentBilling(features: Pick<PlanFeatures, 'financial' | 'studentBilling'>): boolean {
  return isStudentBillingEnabled() && features.financial && features.studentBilling
}

/**
 * Senha do webhook de cada escola, derivada da chave do servidor. Sendo uma por
 * escola, quem descobre a de uma não consegue forjar avisos para outra.
 */
export function schoolWebhookToken(schoolId: string): string {
  const secret = process.env.SECRETS_ENC_KEY
  if (!secret) throw new Error('SECRETS_ENC_KEY não configurada.')
  return createHmac('sha256', secret).update(`asaas-webhook:v1:${schoolId}`).digest('hex')
}
