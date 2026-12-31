import { NextResponse, type NextRequest } from 'next/server'

import { IMPERSONATOR_COOKIE, isSuperadminSupportCookie } from '@/lib/auth/impersonation-cookie'
import { homeForRole, ROLE_ALLOWED_PREFIXES, ROLE_HOME, type Role } from '@/lib/constants/roles'
import { updateSession } from '@/lib/supabase/middleware'

// Next 16 renomeou a convenção `middleware` → `proxy` (mesma assinatura).
// Este app é só a área autenticada (app.sonorum.com.br). A marketing/blog vive
// num app separado (sonorum.com.br). Aqui: refresh da sessão Supabase, proteção
// da área autenticada e roteamento por papel.

// Área autenticada: na URL aparece como /admin, /teacher, /student, etc.
const APP_PREFIXES = [
  '/dashboard',
  '/superadmin',
  '/admin',
  '/teacher',
  '/student',
  '/schedule',
  '/resources',
  '/modelos',
  '/financial',
  '/plans',
  '/lessons',
  '/profile',
  '/upgrade',
]

// Conta bloqueada por falta de pagamento só vê a tela de assinatura.
const LOCKED_ACCOUNT_PATH = '/assinatura'
// Rotas /api que não usam a sessão do navegador: webhooks e cron vêm de fora,
// e as do app mobile autenticam pelo token e conferem o bloqueio sozinhas.
const LOCK_FREE_API = ['/api/webhooks', '/api/cron', '/api/mobile']

function isUnder(path: string, prefixes: string[]): boolean {
  return prefixes.some((p) => path === p || path.startsWith(`${p}/`))
}

export async function proxy(request: NextRequest) {
  const { response, claims, verificationUnavailable, accessLocked } = await updateSession(request)
  const path = request.nextUrl.pathname
  const role = (claims?.user_role as Role | undefined) ?? null
  const isAuthed = Boolean(claims)
  function withSessionCookies(result: NextResponse) {
    response.cookies.getAll().forEach((cookie) => result.cookies.set(cookie))
    for (const key of ['cache-control', 'expires', 'pragma']) {
      const value = response.headers.get(key)
      if (value) result.headers.set(key, value)
    }
    result.headers.set('Cache-Control', 'private, no-store')
    return result
  }
  const redirect = (url: URL, status?: number) => withSessionCookies(NextResponse.redirect(url, status))

  if (verificationUnavailable && (path === '/' || isUnder(path, [...APP_PREFIXES, '/login', '/register']))) {
    return withSessionCookies(new NextResponse('Não foi possível verificar sua sessão. Tente novamente.', { status: 503 }))
  }

  // Conta sem pagamento (ou vencida depois da carência): só a tela de
  // assinatura. Passa por aqui também quem já estava com o app aberto, porque a
  // navegação dentro do app pede cada página ao servidor. Só seguem as ações de
  // verdade (POST com o cabeçalho next-action): cada uma confere o bloqueio
  // (getActiveUser) e manda para a assinatura do jeito que o Next entende.
  // Qualquer outro pedido volta para a assinatura, de qualquer método, porque
  // um POST comum desenharia a página com os dados. O superadmin dando suporte
  // continua vendo o app.
  const locked = isAuthed && accessLocked &&
    !isSuperadminSupportCookie(request.cookies.get(IMPERSONATOR_COOKIE)?.value, String(claims?.sub ?? ''))
  if (locked && path.startsWith('/api/') && !isUnder(path, LOCK_FREE_API)) {
    return withSessionCookies(NextResponse.json({ error: 'account_locked' }, { status: 403 }))
  }
  const isServerAction = request.method === 'POST' && request.headers.has('next-action')
  if (locked && !isServerAction && (path === '/' || isUnder(path, [...APP_PREFIXES, '/billing', '/login', '/register']))) {
    const url = new URL(LOCKED_ACCOUNT_PATH, request.url)
    const plan = request.nextUrl.searchParams.get('plan')
    if (plan) url.searchParams.set('plan', plan)
    // 303 faz o navegador seguir com GET, qualquer que seja o método pedido.
    const isRead = request.method === 'GET' || request.method === 'HEAD'
    return redirect(url, isRead ? 307 : 303)
  }

  // Sem landing aqui: '/' → home do papel (logado) ou login.
  if (path === '/') {
    const destination = isAuthed ? (role ? '/dashboard' : '/login?error=role') : '/login'
    return redirect(new URL(destination, request.url))
  }

  // Usuário logado tentando acessar páginas de auth → manda pra home do role.
  if (isAuthed && role && isUnder(path, ['/login', '/register'])) {
    return redirect(new URL(homeForRole(role), request.url))
  }

  // Rota da área autenticada sem sessão → login.
  if (!isAuthed && isUnder(path, APP_PREFIXES)) {
    const url = new URL('/login', request.url)
    url.searchParams.set('next', path)
    return redirect(url)
  }

  // /dashboard é um hub que redireciona para a home do papel.
  if (isAuthed && path === '/dashboard') {
    return redirect(new URL(homeForRole(role), request.url))
  }

  // Autorização por prefixo: impede um papel de acessar área de outro.
  if (isAuthed && isUnder(path, APP_PREFIXES)) {
    if (!role || !Object.hasOwn(ROLE_HOME, role)) {
      const url = new URL('/login', request.url)
      url.searchParams.set('error', 'role')
      return redirect(url)
    }
    const allowed = ROLE_ALLOWED_PREFIXES[role] ?? []
    if (!isUnder(path, allowed)) {
      return redirect(new URL(homeForRole(role), request.url))
    }
  }

  return response
}

export const config = {
  // Roda em tudo, menos assets estáticos e imagens.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
}
