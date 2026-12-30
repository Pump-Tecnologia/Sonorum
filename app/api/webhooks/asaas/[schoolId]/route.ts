import { NextResponse, type NextRequest } from 'next/server'

import { refreshAccountStatus } from '@/lib/payments/student-billing/accounts'
import { syncPayment } from '@/lib/payments/student-billing/charges'
import { schoolWebhookToken } from '@/lib/payments/student-billing/config'
import { isUuid } from '@/lib/payments/student-billing/rules'
import { safeEqual } from '@/lib/security/compare'
import { clientIp, rateLimit } from '@/lib/security/rate-limit'

// Avisos do Asaas sobre a subconta de UMA escola (pagamentos e aprovação da conta).
// Do corpo só usamos o tipo do evento e o id do pagamento: o resto é consultado de
// novo no Asaas com a chave daquela escola. Funciona com a emissão desligada, para
// a baixa do que já foi emitido não parar.
//
// Falha nossa responde 500 de propósito: o Asaas repete o aviso por várias horas, e
// o processamento pode rodar mais de uma vez sem efeito dobrado.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const WINDOW_MS = 5 * 60 * 1000
const MAX_INVALID = 30
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,100}$/

interface WebhookBody {
  event?: unknown
  payment?: { id?: unknown } | null
}

function isValidToken(schoolId: string, received: string): boolean {
  try {
    return safeEqual(received, schoolWebhookToken(schoolId))
  } catch {
    return false
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params
  if (!isUuid(schoolId) || !isValidToken(schoolId, request.headers.get('asaas-access-token') ?? '')) {
    // Limita só quem erra o token: os avisos de verdade chegam todos do mesmo IP.
    const limit = await rateLimit(`aswh-school:${await clientIp()}`, MAX_INVALID, WINDOW_MS)
    return limit.ok
      ? NextResponse.json({ error: 'unauthorized' }, { status: 401 })
      : NextResponse.json({ error: 'rate limited' }, { status: 429 })
  }

  let body: WebhookBody
  try {
    body = ((await request.json()) ?? {}) as WebhookBody
  } catch {
    return NextResponse.json({ ignored: true })
  }
  const event = typeof body.event === 'string' ? body.event : ''
  const paymentId = typeof body.payment?.id === 'string' ? body.payment.id : ''

  try {
    if (event.startsWith('PAYMENT_') && PAYMENT_ID.test(paymentId)) {
      return NextResponse.json({ received: true, result: await syncPayment(schoolId, paymentId) })
    }
    if (event.startsWith('ACCOUNT_STATUS_')) {
      return NextResponse.json({ received: true, result: await refreshAccountStatus(schoolId) })
    }
    return NextResponse.json({ ignored: true })
  } catch (error) {
    console.error('[cobranca] falha no aviso do Asaas', schoolId, event, error instanceof Error ? error.message : 'erro')
    return NextResponse.json({ error: 'temporary failure' }, { status: 500 })
  }
}
