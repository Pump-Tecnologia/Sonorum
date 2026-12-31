import { NextResponse } from 'next/server'

import { cancelAbandonedSubscriptions } from '@/lib/payments/abandoned'
import { safeEqual } from '@/lib/security/compare'

// Limpeza diária das tentativas de assinatura que ficaram sem pagar (Vercel
// Cron, com CRON_SECRET). Sem ela, a Asaas manda cobrança nova todo mês para
// quem abriu o pagamento e desistiu. Antes de encerrar, confere se já foi pago.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET
  const auth = request.headers.get('authorization')
  if (!expected || !auth || !safeEqual(auth, `Bearer ${expected}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  // Sem a chave da Asaas nenhuma assinatura foi aberta lá: não há o que encerrar.
  if (!process.env.ASAAS_API_KEY) return NextResponse.json({ ok: true, disabled: true })

  try {
    return NextResponse.json({ ok: true, ...(await cancelAbandonedSubscriptions()) })
  } catch (error) {
    console.error('[assinaturas] falha na limpeza diária', error instanceof Error ? error.message : 'erro')
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
