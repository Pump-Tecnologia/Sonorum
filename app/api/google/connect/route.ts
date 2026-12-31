import { NextResponse } from 'next/server'

import { isAccountLocked, LOCKED_ACCOUNT_PATH } from '@/lib/auth/access'
import { getCurrentUser } from '@/lib/auth/session'
import { googleAuthUrl, isGoogleCalendarEnabled } from '@/lib/calendar'
import { createOAuthState, OAUTH_STATE_COOKIE, OAUTH_STATE_MAX_AGE_S } from '@/lib/calendar/state'
import { appBaseUrl } from '@/lib/payments'

// Inicia o OAuth do Google Calendar. Inerte (redireciona com aviso) sem creds.
export async function GET() {
  const base = appBaseUrl()
  const me = await getCurrentUser()
  if (!me) return NextResponse.redirect(`${base}/login`)
  if (await isAccountLocked(me)) return NextResponse.redirect(`${base}${LOCKED_ACCOUNT_PATH}`)
  if (!isGoogleCalendarEnabled()) return NextResponse.redirect(`${base}/profile?gcal=unavailable`)

  const { state, cookie } = createOAuthState(me.id)
  const res = NextResponse.redirect(googleAuthUrl(state))
  res.cookies.set(OAUTH_STATE_COOKIE, cookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/google',
    maxAge: OAUTH_STATE_MAX_AGE_S,
  })
  return res
}
