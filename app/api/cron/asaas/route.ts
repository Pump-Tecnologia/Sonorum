import { NextResponse } from 'next/server'

import { syncOpenCharges } from '@/lib/payments/student-billing/charges'
import { safeEqual } from '@/lib/security/compare'

// Conferência diária das cobranças emitidas no Asaas (Vercel Cron, com CRON_SECRET).
// Cobre avisos perdidos; no dia a dia a baixa vem do webhook da escola.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET
  const auth = request.headers.get('authorization')
  if (!expected || !auth || !safeEqual(auth, `Bearer ${expected}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  // Sem a chave do servidor não há escola com conta, e a função nunca foi ligada.
  if (!process.env.SECRETS_ENC_KEY) return NextResponse.json({ ok: true, disabled: true })

  try {
    return NextResponse.json({ ok: true, ...(await syncOpenCharges()) })
  } catch (error) {
    console.error('[cobranca] falha na conferência diária', error instanceof Error ? error.message : 'erro')
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
