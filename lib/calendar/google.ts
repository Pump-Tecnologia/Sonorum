import 'server-only'

import type { CalendarProvider, CalendarEventInput } from '@/lib/calendar/types'

// Adapter REST do Google Calendar (sem SDK). Recebe o refresh token (já
// decifrado), troca por access token e cria/atualiza/apaga o evento.
// Inerte até GOOGLE_CLIENT_ID/SECRET existirem (ver index.ts).

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://www.googleapis.com/calendar/v3'

const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

// Esperas antes de repetir uma chamada recusada por excesso de requisições.
const RETRY_DELAYS_MS = [1000, 2000, 4000]
// Renova o access token um pouco antes de vencer.
const EXPIRY_MARGIN_S = 60

type ApiBody = { id?: string; error?: { message?: string; errors?: { reason?: string }[] } }

async function accessTokenFromRefresh(refreshToken: string): Promise<{ token: string; expiresAt: number } | null> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? '',
    client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })
  try {
    const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
    if (!res.ok) return null
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
    if (!json.access_token) return null
    return { token: json.access_token, expiresAt: Date.now() + ((json.expires_in ?? 3600) - EXPIRY_MARGIN_S) * 1000 }
  } catch {
    return null
  }
}

// Revoga a autorização no Google. `true` quando o token deixou de valer,
// inclusive se já estava inválido (revogado antes pelo próprio usuário).
export async function revokeGoogleToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    })
    if (res.ok) return true
    const json = (await res.json().catch(() => ({}))) as { error?: string }
    return json.error === 'invalid_token'
  } catch {
    return false
  }
}

function isRateLimited(status: number, body: ApiBody): boolean {
  if (status === 429) return true
  return status === 403 && Boolean(body.error?.errors?.some((e) => /rateLimitExceeded/i.test(e.reason ?? '')))
}

async function callApi(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; body: ApiBody }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init)
    const body = (await res.json().catch(() => ({}))) as ApiBody
    if (!isRateLimited(res.status, body) || attempt >= RETRY_DELAYS_MS.length) {
      return { ok: res.ok, status: res.status, body }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
  }
}

function toGoogleEvent(e: CalendarEventInput) {
  return {
    summary: e.title,
    description: e.description ?? undefined,
    location: e.location ?? undefined,
    start: { dateTime: e.startISO },
    end: { dateTime: e.endISO },
    // Reativa o evento caso a pessoa o tenha apagado da agenda.
    status: 'confirmed',
  }
}

export function googleCalendarProvider(): CalendarProvider {
  // Um access token serve para várias aulas: quem empurra a agenda inteira usa
  // a mesma instância e renova uma vez só.
  const tokens = new Map<string, Promise<{ token: string; expiresAt: number } | null>>()

  async function accessToken(refreshToken: string): Promise<string | null> {
    const cached = await tokens.get(refreshToken)
    if (cached && cached.expiresAt > Date.now()) return cached.token
    const pending = accessTokenFromRefresh(refreshToken)
    tokens.set(refreshToken, pending)
    return (await pending)?.token ?? null
  }

  return {
    name: 'google',
    async upsertEvent(refreshToken, calendarId, event, externalEventId) {
      const token = await accessToken(refreshToken)
      if (!token) return { ok: false, error: 'Falha ao renovar o acesso ao Google.' }
      const base = `${API}/calendars/${encodeURIComponent(calendarId)}/events`
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
      const body = JSON.stringify(toGoogleEvent(event))
      const update = (id: string) => callApi(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', headers, body })
      const insert = async () => {
        const res = await callApi(base, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...toGoogleEvent(event), id: event.id ?? undefined }),
        })
        // O id já existe (outro envio chegou antes, ou o evento foi apagado): atualiza o mesmo.
        return res.status === 409 && event.id ? update(event.id) : res
      }
      try {
        let res = externalEventId ? await update(externalEventId) : await insert()
        // O evento sumiu (ou a pessoa reconectou com outra conta): cria de novo.
        if (externalEventId && (res.status === 404 || res.status === 410)) res = await insert()
        if (!res.ok) return { ok: false, error: res.body.error?.message ?? `Google ${res.status}` }
        return { ok: true, externalEventId: res.body.id ?? externalEventId ?? event.id ?? null }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Falha ao sincronizar com o Google.' }
      }
    },
    async deleteEvent(refreshToken, calendarId, externalEventId) {
      const token = await accessToken(refreshToken)
      if (!token) return { ok: false, error: 'Falha ao renovar o acesso ao Google.' }
      try {
        const res = await callApi(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(externalEventId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        })
        // 410 = já removido; tratamos como sucesso.
        if (!res.ok && res.status !== 410 && res.status !== 404) return { ok: false, error: `Google ${res.status}` }
        return { ok: true }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Falha ao remover no Google.' }
      }
    },
  }
}
