import 'server-only'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { IMPERSONATOR_COOKIE, isSuperadminSupportCookie } from '@/lib/auth/impersonation-cookie'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser, type CurrentUser } from '@/lib/auth/session'

// Para onde vai quem está com a conta bloqueada por falta de pagamento.
export const LOCKED_ACCOUNT_PATH = '/assinatura'

export async function isSuperadminSupportFor(userId: string): Promise<boolean> {
  const jar = await cookies()
  return isSuperadminSupportCookie(jar.get(IMPERSONATOR_COOKIE)?.value, userId)
}

// A conta da sessão atual está bloqueada (regra em lib/auth/lock.ts)? Recebe o
// usuário de getCurrentUser. Superadmin e o suporte do superadmin nunca ficam
// bloqueados.
export async function isAccountLocked(user: Pick<CurrentUser, 'id' | 'role'>): Promise<boolean> {
  if (user.role === 'superadmin') return false
  const { isLocked } = await getPlanContext()
  if (!isLocked) return false
  return !(await isSuperadminSupportFor(user.id))
}

// Para Server Actions: igual a getCurrentUser, mas manda a conta bloqueada para
// a tela de assinatura em vez de deixar a ação rodar. Quem chama a ação direto,
// com a aba aberta de antes do bloqueio ou fora das telas, para aqui.
export async function getActiveUser(): Promise<CurrentUser | null> {
  const user = await getCurrentUser()
  if (user && (await isAccountLocked(user))) redirect(LOCKED_ACCOUNT_PATH)
  return user
}
