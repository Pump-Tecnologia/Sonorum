import { after, NextResponse, type NextRequest } from 'next/server'

import { isAccountLocked } from '@/lib/auth/access'
import { getCurrentUser } from '@/lib/auth/session'
import { exchangeCodeForTokens, hasCalendarScope, isGoogleCalendarEnabled } from '@/lib/calendar'
import { encryptToken } from '@/lib/calendar/crypto'
import { matchesOAuthState, OAUTH_STATE_COOKIE } from '@/lib/calendar/state'
import { syncUpcomingLessonsForUser } from '@/lib/calendar/sync'
import { appBaseUrl } from '@/lib/payments'
import { createAdminClient } from '@/lib/supabase/server'

// O envio das aulas futuras roda depois da resposta e pode demorar.
export const maxDuration = 300

// Callback do OAuth: troca o code por tokens, salva a conexão (refresh cifrado)
// e envia para a agenda as aulas já marcadas.
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const back = (result: 'connected' | 'denied' | 'error') => {
    const res = NextResponse.redirect(`${appBaseUrl()}/profile?gcal=${result}`)
    res.cookies.delete({ name: OAUTH_STATE_COOKIE, path: '/api/google' })
    return res
  }

  const me = await getCurrentUser()
  if (!me || !isGoogleCalendarEnabled() || !code) return back('error')
  if (await isAccountLocked(me)) return back('error')
  if (!matchesOAuthState(req.cookies.get(OAUTH_STATE_COOKIE)?.value, state, me.id)) return back('error')

  const tokens = await exchangeCodeForTokens(code)
  if (!tokens.ok) return back('error')
  if (!hasCalendarScope(tokens.scope)) return back('denied')

  const enc = await encryptToken(tokens.refreshToken)
  const admin = await createAdminClient()
  const now = new Date().toISOString()
  const { error } = await admin.from('google_calendar_connections').upsert(
    {
      user_id: me.id,
      school_id: me.schoolId,
      provider: 'google',
      calendar_id: 'primary',
      refresh_token_enc: enc,
      scope: tokens.scope,
      revoked_at: null,
      connected_at: now,
      updated_at: now,
    },
    { onConflict: 'user_id,provider' },
  )
  if (error) return back('error')

  const userId = me.id
  after(() => syncUpcomingLessonsForUser(userId).catch((e) => console.error('Google Agenda: envio das aulas futuras falhou.', e)))

  return back('connected')
}
