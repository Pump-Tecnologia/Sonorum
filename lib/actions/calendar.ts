'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { getCurrentUser } from '@/lib/auth/session'
import { disconnectCalendar } from '@/lib/calendar/sync'

// Desconecta o Google Calendar do usuário e revoga o acesso no Google.
export async function disconnectGoogleCalendar() {
  const me = await getCurrentUser()
  if (!me) return
  const { revoked } = await disconnectCalendar(me.id)
  revalidatePath('/profile')
  redirect(revoked ? '/profile' : '/profile?gcal=revoke_failed')
}
