import 'server-only'

// `state` do OAuth: valor aleatório guardado num cookie do navegador que
// iniciou a conexão e conferido no retorno, junto com o usuário.
export const OAUTH_STATE_COOKIE = 'gcal_state'
export const OAUTH_STATE_MAX_AGE_S = 600

export function createOAuthState(userId: string): { state: string; cookie: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const state = Buffer.from(bytes).toString('hex')
  return { state, cookie: `${state}:${userId}` }
}

export function matchesOAuthState(cookie: string | undefined, state: string | null, userId: string): boolean {
  return Boolean(cookie && state) && cookie === `${state}:${userId}`
}
