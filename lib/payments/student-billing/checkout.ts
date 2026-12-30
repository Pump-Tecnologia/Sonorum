import 'server-only'

import { getSchoolApiKey } from '@/lib/payments/student-billing/accounts'
import { getPixQrCode, type PixQrCode } from '@/lib/payments/student-billing/gateway'
import { clientIp, rateLimit } from '@/lib/security/rate-limit'

const WINDOW_MS = 5 * 60 * 1000
const MAX_VIEWS = 40

/**
 * Pix de uma cobrança emitida no Asaas, para a página pública de pagamento. Null
 * quando não deu para buscar: a página ainda oferece o link do Asaas.
 */
export async function getChargePix(schoolId: string, paymentId: string): Promise<PixQrCode | null> {
  // A página é pública: sem limite, recarregar sem parar gastaria a cota da escola.
  const limit = await rateLimit(`pagar-pix:${await clientIp()}`, MAX_VIEWS, WINDOW_MS)
  if (!limit.ok) return null
  try {
    const apiKey = await getSchoolApiKey(schoolId)
    return apiKey ? await getPixQrCode(apiKey, paymentId) : null
  } catch (error) {
    console.error('[cobranca] falha ao buscar o Pix', paymentId, error instanceof Error ? error.message : 'erro')
    return null
  }
}
