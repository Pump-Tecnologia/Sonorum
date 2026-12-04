import 'server-only'

import { getCalendarProvider, isGoogleCalendarEnabled } from '@/lib/calendar'
import { decryptToken } from '@/lib/calendar/crypto'
import { revokeGoogleToken } from '@/lib/calendar/google'
import type { CalendarEventInput, CalendarProvider } from '@/lib/calendar/types'
import { createAdminClient } from '@/lib/supabase/server'

type Conn = { user_id: string; calendar_id: string; refresh_token_enc: string }

// Quantas aulas vão ao Google ao mesmo tempo no envio da agenda inteira.
const BACKFILL_CONCURRENCY = 3
// Tamanho da página de leitura (o Supabase devolve no máximo 1000 linhas).
const BACKFILL_PAGE = 500

type SyncOptions = {
  /** Mexe só na agenda desta pessoa. */
  onlyUserId?: string
  provider?: CalendarProvider
}

// Id do evento derivado da aula e da pessoa (o Google aceita 0-9 e a-v): dois
// envios simultâneos caem no mesmo evento.
function calendarEventId(lessonId: string, userId: string): string {
  return `${lessonId}${userId}`.replace(/-/g, '')
}

function logFailure(lessonId: string, reason: string): false {
  console.error(`Google Agenda: aula ${lessonId} não sincronizada: ${reason}`)
  return false
}

// Empurra uma aula para as agendas dos participantes (professor + aluno)
// conectados. No-op enquanto o Google não estiver configurado.
// `false` quando alguma agenda ficou sem a atualização (o motivo vai ao log).
export async function syncLessonToCalendars(lessonId: string, options: SyncOptions = {}): Promise<boolean> {
  if (!isGoogleCalendarEnabled()) return true
  const admin = await createAdminClient()

  const { data: lesson, error: lessonError } = await admin
    .from('lessons')
    .select('id, title, start_datetime, end_datetime, status, student_id, teacher_id, room:rooms(name)')
    .eq('id', lessonId)
    .maybeSingle()
  if (lessonError) return logFailure(lessonId, lessonError.message)
  if (!lesson) return true
  if (lesson.status === 'canceled') return removeLessonFromCalendars(lessonId, options)

  const participantIds = ([lesson.student_id, lesson.teacher_id].filter(Boolean) as string[])
    .filter((id) => !options.onlyUserId || id === options.onlyUserId)
  if (participantIds.length === 0) return true

  const { data: conns, error: connError } = await admin
    .from('google_calendar_connections')
    .select('user_id, calendar_id, refresh_token_enc')
    .in('user_id', participantIds)
    .is('revoked_at', null)
  if (connError) return logFailure(lessonId, connError.message)
  if (!conns?.length) return true

  const provider = options.provider ?? getCalendarProvider()
  const room = (lesson.room as { name: string } | null)?.name ?? null
  const event: CalendarEventInput = {
    title: lesson.title,
    description: 'Aula marcada no Sonorum',
    // ISO UTC explícito (…Z) pro Google interpretar o instante sem ambiguidade
    // de fuso e exibir no fuso do usuário.
    startISO: new Date(lesson.start_datetime).toISOString(),
    endISO: new Date(lesson.end_datetime).toISOString(),
    location: room,
  }

  let synced = true
  for (const c of conns as Conn[]) {
    let refresh: string
    try { refresh = await decryptToken(c.refresh_token_enc) } catch { synced = logFailure(lessonId, 'token ilegível'); continue }
    const { data: map } = await admin
      .from('lesson_calendar_events')
      .select('external_event_id')
      .eq('lesson_id', lessonId)
      .eq('user_id', c.user_id)
      .maybeSingle()
    const res = await provider.upsertEvent(
      refresh,
      c.calendar_id,
      { ...event, id: calendarEventId(lessonId, c.user_id) },
      map?.external_event_id ?? null,
    )
    if (!res.ok) { synced = logFailure(lessonId, res.error ?? 'recusada pelo Google'); continue }
    if (!res.externalEventId) continue
    const { error: saveError } = await admin.from('lesson_calendar_events').upsert(
      { lesson_id: lessonId, user_id: c.user_id, provider: 'google', external_event_id: res.externalEventId },
      { onConflict: 'lesson_id,user_id,provider' },
    )
    if (saveError) synced = logFailure(lessonId, saveError.message)
  }
  return synced
}

// Remove os eventos de uma aula (cancelamento/exclusão) das agendas externas.
// O vínculo de quem está desconectado, ou cujo evento o Google não apagou, fica
// guardado para uma próxima tentativa.
export async function removeLessonFromCalendars(lessonId: string, options: SyncOptions = {}): Promise<boolean> {
  if (!isGoogleCalendarEnabled()) return true
  const admin = await createAdminClient()
  const { data: maps, error } = await admin
    .from('lesson_calendar_events')
    .select('user_id, external_event_id')
    .eq('lesson_id', lessonId)
  if (error) return logFailure(lessonId, error.message)

  const targets = ((maps ?? []) as { user_id: string; external_event_id: string }[])
    .filter((m) => !options.onlyUserId || m.user_id === options.onlyUserId)
  if (targets.length === 0) return true

  const provider = options.provider ?? getCalendarProvider()
  const removed: string[] = []
  let synced = true
  for (const m of targets) {
    const { data: conn } = await admin
      .from('google_calendar_connections')
      .select('calendar_id, refresh_token_enc')
      .eq('user_id', m.user_id)
      .is('revoked_at', null)
      .maybeSingle()
    if (!conn) continue
    let refresh: string
    try { refresh = await decryptToken(conn.refresh_token_enc) } catch { synced = logFailure(lessonId, 'token ilegível'); continue }
    const res = await provider.deleteEvent(refresh, conn.calendar_id, m.external_event_id)
    if (res.ok) removed.push(m.user_id)
    else synced = logFailure(lessonId, res.error ?? 'não removida do Google')
  }
  if (removed.length > 0) {
    await admin.from('lesson_calendar_events').delete().eq('lesson_id', lessonId).in('user_id', removed)
  }
  return synced
}

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>

async function readAll<T>(page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += BACKFILL_PAGE) {
    const { data, error } = await page(from, from + BACKFILL_PAGE - 1)
    if (error) throw new Error(`Falha ao ler a agenda: ${error.message}`)
    rows.push(...(data ?? []))
    if ((data?.length ?? 0) < BACKFILL_PAGE) return rows
  }
}

// Põe em dia a agenda de quem acabou de conectar com as aulas que ainda não
// terminaram. Primeiro as que nunca foram enviadas, para uma execução
// interrompida ser completada na próxima; as canceladas só têm evento a apagar.
export async function syncUpcomingLessonsForUser(userId: string): Promise<void> {
  if (!isGoogleCalendarEnabled()) return
  const admin = await createAdminClient()
  const now = new Date().toISOString()

  const lessons = await readAll<{ id: string; status: string }>((from, to) =>
    admin
      .from('lessons')
      .select('id, status')
      .or(`student_id.eq.${userId},teacher_id.eq.${userId}`)
      .gt('end_datetime', now)
      .order('start_datetime')
      .order('id')
      .range(from, to),
  )
  if (lessons.length === 0) return

  const maps = await readAll<{ lesson_id: string }>((from, to) =>
    admin.from('lesson_calendar_events').select('lesson_id').eq('user_id', userId).order('lesson_id').range(from, to),
  )
  const sent = new Set(maps.map((m) => m.lesson_id))
  const active = lessons.filter((l) => l.status !== 'canceled')
  const queue = [
    ...active.filter((l) => !sent.has(l.id)),
    ...lessons.filter((l) => l.status === 'canceled' && sent.has(l.id)),
    ...active.filter((l) => sent.has(l.id)),
  ].map((l) => l.id)

  const provider = getCalendarProvider()
  let next = 0
  let failed = 0
  const worker = async () => {
    while (next < queue.length) {
      const id = queue[next++]
      const synced = await syncLessonToCalendars(id, { onlyUserId: userId, provider })
        .catch((e: unknown) => logFailure(id, e instanceof Error ? e.message : 'erro inesperado'))
      if (!synced) failed += 1
    }
  }
  await Promise.all(Array.from({ length: BACKFILL_CONCURRENCY }, worker))
  if (failed > 0) console.error(`Google Agenda: ${failed} de ${queue.length} aulas não foram sincronizadas.`)
}

// Desconecta: revoga a autorização no Google e apaga o token guardado.
// `revoked: false` quando o Google não confirmou; a sincronização para de
// qualquer forma, e a pessoa pode remover o acesso na própria conta Google.
export async function disconnectCalendar(userId: string): Promise<{ revoked: boolean }> {
  const admin = await createAdminClient()
  const { data: conn, error } = await admin
    .from('google_calendar_connections')
    .select('refresh_token_enc')
    .eq('user_id', userId)
    .eq('provider', 'google')
    .is('revoked_at', null)
    .maybeSingle()
  if (error) throw new Error('Não foi possível ler a conexão com o Google.')
  if (!conn) return { revoked: true }

  let revoked = false
  try {
    revoked = await revokeGoogleToken(await decryptToken(conn.refresh_token_enc))
  } catch {
    console.error('Google Agenda: não foi possível ler o token guardado para revogar.')
  }

  const now = new Date().toISOString()
  const { error: updateError } = await admin
    .from('google_calendar_connections')
    .update({ refresh_token_enc: '', revoked_at: now, updated_at: now })
    .eq('user_id', userId)
    .eq('provider', 'google')
  if (updateError) throw new Error('Não foi possível desconectar o Google Agenda.')
  return { revoked }
}

// Antes de apagar uma conta: devolve o acesso ao Google. Nunca impede a exclusão.
export async function releaseCalendarAccess(userId: string): Promise<void> {
  try {
    const { revoked } = await disconnectCalendar(userId)
    if (!revoked) console.error(`Google Agenda: o Google não confirmou a revogação da conta ${userId}.`)
  } catch (e) {
    console.error(`Google Agenda: falha ao revogar a conta ${userId}:`, e instanceof Error ? e.message : e)
  }
}
