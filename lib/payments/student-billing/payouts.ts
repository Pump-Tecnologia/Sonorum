import 'server-only'

import { SUPPORT_EMAIL } from '@/lib/constants/student-billing'
import { formatBRL } from '@/lib/format'
import { AsaasError } from '@/lib/payments/asaas-client'
import { getSchoolApiKey } from '@/lib/payments/student-billing/accounts'
import {
  createPixTransfer, getAccountHolder, getBalance, listTransfers, type Transfer,
} from '@/lib/payments/student-billing/gateway'
import { holderPixKey, maskedDocument } from '@/lib/payments/student-billing/rules'

// Saldo e saque da conta da escola no Asaas. No modelo BaaS a escola não entra no
// Asaas: é por aqui que ela vê o dinheiro e manda para o banco dela.

const RECENT_TRANSFERS = 10
const PAYOUT_DESCRIPTION = 'Saque pelo Sonorum'

export interface PayoutSummary {
  balance: number
  /** CPF/CNPJ do titular com o meio escondido: é a única chave que recebe o saque. */
  destination: string
  transfers: Transfer[]
}

/** Null quando a escola não tem conta ou o Asaas não respondeu. */
export async function getPayoutSummary(schoolId: string): Promise<PayoutSummary | null> {
  try {
    const apiKey = await getSchoolApiKey(schoolId)
    if (!apiKey) return null
    const [balance, holder, transfers] = await Promise.all([
      getBalance(apiKey),
      getAccountHolder(apiKey),
      listTransfers(apiKey, RECENT_TRANSFERS),
    ])
    return { balance, destination: maskedDocument(holder.cpfCnpj), transfers }
  } catch (error) {
    console.error('[cobranca] falha ao consultar o saldo', schoolId, error instanceof Error ? error.message : 'erro')
    return null
  }
}

export type PayoutResult = { ok: true } | { ok: false; error: string }

/**
 * Manda `value` reais por Pix para a chave CPF/CNPJ do próprio titular. Confere o
 * saldo antes, para a escola ver o motivo em vez de um erro do Asaas.
 */
export async function requestPayout(schoolId: string, value: number): Promise<PayoutResult> {
  const apiKey = await getSchoolApiKey(schoolId)
  if (!apiKey) return { ok: false, error: 'A escola ainda não tem conta.' }
  const [balance, holder] = await Promise.all([getBalance(apiKey), getAccountHolder(apiKey)])
  if (value > balance) return { ok: false, error: `O saldo disponível é ${formatBRL(balance)}.` }
  const key = holderPixKey(holder.cpfCnpj)
  if (!key) {
    console.error('[cobranca] titular sem CPF/CNPJ legível', schoolId)
    return { ok: false, error: `Não foi possível confirmar o CPF/CNPJ da conta. Escreva para ${SUPPORT_EMAIL}.` }
  }

  try {
    await createPixTransfer(apiKey, {
      value,
      pixAddressKey: key.key,
      pixAddressKeyType: key.type,
      description: PAYOUT_DESCRIPTION,
    })
  } catch (error) {
    if (error instanceof AsaasError && error.status === 400) {
      return { ok: false, error: error.description ?? 'A instituição de pagamento recusou o saque.' }
    }
    if (error instanceof AsaasError && (error.status === 0 || error.status >= 500)) {
      // O pedido pode ter chegado: pedir de novo sem olhar a lista faria dois saques.
      console.error('[cobranca] saque sem confirmação do Asaas', schoolId, error.message)
      return { ok: false, error: 'A instituição de pagamento não confirmou o saque. Confira a lista de saques antes de pedir de novo.' }
    }
    throw error
  }
  return { ok: true }
}
