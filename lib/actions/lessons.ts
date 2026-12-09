'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth/session'
import { removeLessonFromCalendars, syncLessonToCalendars } from '@/lib/calendar/sync'
import { notify } from '@/lib/notifications/notify'
import { LESSON_STATUS } from '@/lib/constants/lessons'
import { RECURRENCE_PRESETS, presetWeeks } from '@/lib/constants/recurrence'
import { CATEGORIES, CONTENT_TYPES } from '@/lib/constants/resources'
import { lessonWhenText } from '@/lib/format'
import { isActiveTeacherOfSchool } from '@/lib/queries/teachers'
import { dayMonthText, recurringWhenText, seriesWhenText, weeklySlotText } from '@/lib/schedule/lesson-text'
import { addDaysToBRDate, dateInBR, diffInBRDays, localBrToServerISO, timeInBR } from '@/lib/timezone'

export type LessonActionState = {
  ok: boolean
  error?: string
  fieldErrors?: Record<string, string>
}

const RECURRENCE_PRESET_KEYS = Object.keys(RECURRENCE_PRESETS) as [keyof typeof RECURRENCE_PRESETS, ...Array<keyof typeof RECURRENCE_PRESETS>]

// z.union([a, b]) é o mesmo que a.or(b), mas aceita a mensagem de erro em português.
const createLessonSchema = z.object({
  studentId: z.string({ error: 'Selecione o aluno.' }).uuid('Selecione o aluno.'),
  teacherId: z.union([z.string().uuid('Selecione o professor da aula.').optional(), z.literal('')], { error: 'Selecione o professor da aula.' }),
  roomId: z.union([z.string().uuid('Selecione uma sala da lista.').optional(), z.literal('')], { error: 'Selecione uma sala da lista.' }),
  title: z.string({ error: 'Informe o título.' }).min(1, 'Informe o título.').max(255, 'Use no máximo 255 caracteres.'),
  startDatetime: z.union([z.string().datetime({ local: true }), z.string().min(1)], { error: 'Informe o início da aula.' }),
  endDatetime: z.union([z.string().datetime({ local: true }), z.string().min(1)], { error: 'Informe o fim da aula.' }),
  notes: z.string().optional(),
  // Preset único: substitui o trio repeatWeekly/recurrenceMode/recurrenceCount.
  // 'none' = aula única; demais = N semanas (definido em RECURRENCE_PRESETS).
  recurrence: z.enum(RECURRENCE_PRESET_KEYS, { error: 'Escolha uma opção de repetição.' }).default('none'),
})

type DbClient = Awaited<ReturnType<typeof createClient>>

// Verifica se a sala já tem uma aula (não cancelada) sobreposta ao intervalo.
async function roomHasConflict(
  supabase: DbClient,
  roomId: string,
  start: string,
  end: string,
  excludeId?: string,
): Promise<boolean> {
  let q = supabase
    .from('lessons')
    .select('id')
    .eq('room_id', roomId)
    .neq('status', 'canceled')
    .lt('start_datetime', end)
    .gt('end_datetime', start)
  if (excludeId) q = q.neq('id', excludeId)
  const { data } = await q.limit(1)
  return (data?.length ?? 0) > 0
}

export async function createLesson(
  _prev: LessonActionState,
  formData: FormData,
): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role))
    return { ok: false, error: 'Acesso negado.' }

  const parsed = createLessonSchema.safeParse({
    studentId: formData.get('studentId'),
    teacherId: formData.get('teacherId') || '',
    roomId: formData.get('roomId') || '',
    title: formData.get('title'),
    startDatetime: formData.get('startDatetime'),
    endDatetime: formData.get('endDatetime'),
    notes: formData.get('notes') || undefined,
    recurrence: formData.get('recurrence') || 'none',
  })
  if (!parsed.success) {
    const flat = parsed.error.flatten().fieldErrors
    return { ok: false, fieldErrors: Object.fromEntries(Object.entries(flat).map(([k, v]) => [k, v?.[0] ?? 'Inválido'])) }
  }

  const d = parsed.data
  // Professor (role='teacher' ou admin que também dá aula, ver isTeacher em
  // lib/auth/session.ts): vincula a si por padrão se não escolher outro na
  // seleção. Admin que NÃO dá aula precisa selecionar obrigatoriamente.
  if (!d.teacherId && !me.isTeacher) {
    return { ok: false, fieldErrors: { teacherId: 'Selecione o professor da aula.' } }
  }
  const teacherId = d.teacherId || (me.isTeacher ? me.id : null)
  const roomId = d.roomId || null
  const supabase = await createClient()

  // CORREÇÃO DE FUSO: <input type="datetime-local"> não envia offset, e o
  // Postgres trataria a string como UTC — uma aula 'das 14:00' viraria
  // '14:00 UTC = 11:00 BRT'. Anexamos BRT (-03:00) p/ o instante gravado
  // corresponder ao horário que o usuário digitou.
  const startISO = localBrToServerISO(d.startDatetime)
  const endISO = localBrToServerISO(d.endDatetime)
  if (new Date(endISO) <= new Date(startISO)) {
    return { ok: false, fieldErrors: { endDatetime: 'O fim precisa ser depois do início.' } }
  }

  // Cross-tenant: aluno/professor/sala precisam ser da MESMA escola do user.
  // RLS protege o INSERT (school_id colado é o meu), mas sem essa checagem
  // dá pra criar uma aula apontando aluno/prof/sala de outra escola.
  const [studentCheck, teacherOk, roomCheck] = await Promise.all([
    supabase.from('users').select('id').eq('id', d.studentId).eq('school_id', me.schoolId).eq('role', 'student').maybeSingle(),
    teacherId ? isActiveTeacherOfSchool(supabase, teacherId, me.schoolId) : Promise.resolve(true),
    roomId
      ? supabase.from('rooms').select('id').eq('id', roomId).eq('school_id', me.schoolId).maybeSingle()
      : Promise.resolve({ data: 'skip' as const }),
  ])
  if (!studentCheck.data) return { ok: false, fieldErrors: { studentId: 'Aluno não encontrado na escola.' } }
  if (!teacherOk) return { ok: false, fieldErrors: { teacherId: 'Professor não encontrado na escola.' } }
  if (roomCheck.data === null) return { ok: false, fieldErrors: { roomId: 'Sala não encontrada na escola.' } }

  // Todas as ocorrências (aula principal + recorrência semanal por preset).
  const weeksExtra = presetWeeks(d.recurrence)
  const occurrences: Array<[string, string]> = [[startISO, endISO]]
  const startMs = new Date(startISO).getTime()
  const endMs = new Date(endISO).getTime()
  const weekMs = 7 * 24 * 60 * 60 * 1000
  for (let i = 1; i <= weeksExtra; i++) {
    occurrences.push([
      new Date(startMs + i * weekMs).toISOString(),
      new Date(endMs + i * weekMs).toISOString(),
    ])
  }
  // Série tem UUID estável quando há recorrência (permite editar/cancelar
  // a série inteira ou só as próximas a partir de uma ocorrência).
  const seriesId = weeksExtra > 0 ? crypto.randomUUID() : null

  // Conflito de sala: nenhuma ocorrência pode cair numa sala já ocupada no
  // horário — inclui as datas da recorrência (não só a primeira aula).
  if (roomId) {
    for (const [s, e] of occurrences) {
      if (await roomHasConflict(supabase, roomId, s, e)) {
        // Dia no horário de Brasília: no servidor (UTC) uma aula às 22h cairia no dia seguinte.
        const [, month, day] = dateInBR(new Date(s)).split('-')
        const when = `${day}/${month}`
        return { ok: false, error: `Essa sala já tem uma aula nesse horário (conflito em ${when}).` }
      }
    }
  }

  const toInsert = (start: string, end: string) => ({
    school_id: me.schoolId,
    student_id: d.studentId,
    teacher_id: teacherId,
    room_id: roomId,
    title: d.title,
    start_datetime: start,
    end_datetime: end,
    status: 'scheduled',
    notes: d.notes ?? null,
    series_id: seriesId,
  })

  const { data: inserted, error } = await supabase
    .from('lessons')
    .insert(occurrences.map(([s, e]) => toInsert(s, e)))
    .select('id')
  if (error) return { ok: false, error: 'Não foi possível criar a aula.' }

  // Espelha nas agendas externas dos participantes conectados (no-op sem Google).
  await Promise.all((inserted ?? []).map((l) => syncLessonToCalendars(l.id).catch(() => {})))

  // Um aviso só: a 1ª aula e, se ela se repete, por quanto tempo.
  const repeatLabel = weeksExtra > 0 ? RECURRENCE_PRESETS[d.recurrence].label : null
  await notify('lesson.scheduled', d.studentId, {
    title: d.title,
    when: recurringWhenText(occurrences[0][0], repeatLabel),
  }, { schoolId: me.schoolId })

  revalidatePath('/schedule')
  return { ok: true }
}

const CANCEL_ERROR = 'Não foi possível cancelar a aula. Tente de novo.'

// Caminho único para cancelar uma aula (botão da agenda e status manual): só
// aula agendada; tira das agendas externas e avisa o aluno depois de gravar.
async function cancelScheduledLesson(supabase: DbClient, schoolId: string, lessonId: string): Promise<LessonActionState> {
  const { data: lesson, error: readError } = await supabase
    .from('lessons')
    .select('student_id, start_datetime, status')
    .eq('id', lessonId)
    .eq('school_id', schoolId)
    .maybeSingle()
  if (readError) return { ok: false, error: CANCEL_ERROR }
  if (!lesson) return { ok: false, error: 'Aula não encontrada.' }
  if (lesson.status !== 'scheduled') return { ok: false, error: 'Só dá para cancelar uma aula agendada.' }

  const { data: canceled, error } = await supabase
    .from('lessons')
    .update({ status: 'canceled' })
    .eq('id', lessonId)
    .eq('school_id', schoolId)
    .eq('status', 'scheduled')
    .select('id')
  if (error || !canceled?.length) return { ok: false, error: CANCEL_ERROR }

  await removeLessonFromCalendars(lessonId).catch(() => {})
  await notify('lesson.canceled', lesson.student_id, {
    when: lessonWhenText(lesson.start_datetime),
  }, { schoolId, relatedId: lessonId })
  return { ok: true }
}

const isLessonStatus = (value: string): boolean => Object.keys(LESSON_STATUS).includes(value)

// Atualiza status / recado / objetivos / notas privadas.
export async function updateLesson(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const lessonId = String(formData.get('lessonId') ?? '')
  if (!lessonId) return { ok: false, error: 'Aula inválida.' }

  const status = formData.has('status') ? String(formData.get('status')) : null
  if (status !== null && !isLessonStatus(status)) return { ok: false, error: 'Escolha um status da lista.' }

  const supabase = await createClient()

  // "Cancelada" no status manual tem o mesmo efeito do botão Cancelar aula.
  if (status === 'canceled') {
    const { data: current, error: readError } = await supabase
      .from('lessons')
      .select('status')
      .eq('id', lessonId)
      .eq('school_id', me.schoolId)
      .maybeSingle()
    if (readError) return { ok: false, error: CANCEL_ERROR }
    if (!current) return { ok: false, error: 'Aula não encontrada.' }
    if (current.status !== 'canceled') {
      const canceled = await cancelScheduledLesson(supabase, me.schoolId, lessonId)
      if (!canceled.ok) return canceled
    }
  }

  const updates = {
    ...(status && status !== 'canceled' ? { status } : {}),
    ...(formData.has('notes') ? { notes: String(formData.get('notes')) || null } : {}),
    ...(formData.has('goals') ? { goals: String(formData.get('goals')) || null } : {}),
    ...(formData.has('private_notes') ? { private_notes: String(formData.get('private_notes')) || null } : {}),
  }

  if (Object.keys(updates).length > 0) {
    const { error } = await supabase.from('lessons').update(updates).eq('id', lessonId).eq('school_id', me.schoolId)
    if (error) return { ok: false, error: 'Não foi possível salvar. Tente de novo.' }
  }

  // Relatório de desempenho
  if (formData.has('technique_score')) {
    const report = {
      school_id: me.schoolId,
      lesson_id: lessonId,
      technique_score: Number(formData.get('technique_score')),
      theory_score: Number(formData.get('theory_score')),
      repertoire_score: Number(formData.get('repertoire_score')),
      practice_score: Number(formData.get('practice_score')),
      current_song: String(formData.get('current_song') ?? '') || null,
      initial_bpm: formData.get('initial_bpm') ? Number(formData.get('initial_bpm')) : null,
      reached_bpm: formData.get('reached_bpm') ? Number(formData.get('reached_bpm')) : null,
    }
    const { error } = await supabase
      .from('lesson_reports')
      .upsert(report, { onConflict: 'lesson_id' })
    if (error) return { ok: false, error: 'Não foi possível salvar o relatório.' }
  }

  revalidatePath('/schedule')
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

const SCHEDULE_ERROR = 'Não foi possível atualizar a aula.'

type MovedLesson = { id: string; status: string; oldStart: string; newStart: string }

// Um aviso só ao aluno, mesmo quando "esta e as próximas" muda várias aulas.
// Avisa se a aula estava agendada, mudou de horário e ainda vai acontecer.
async function notifyRescheduled(
  supabase: DbClient,
  schoolId: string,
  lesson: { student_id: string; title: string },
  moved: MovedLesson[],
  roomId: string | null,
): Promise<void> {
  const scheduled = moved.filter((m) => m.status === 'scheduled')
  const first = scheduled[0]
  if (!first) return
  const newStartMs = new Date(first.newStart).getTime()
  if (newStartMs === new Date(first.oldStart).getTime() || newStartMs <= Date.now()) return

  const isSeries = scheduled.length > 1
  const { data: room } = roomId
    ? await supabase.from('rooms').select('name').eq('id', roomId).eq('school_id', schoolId).maybeSingle()
    : { data: null }
  await notify('lesson.rescheduled', lesson.student_id, {
    title: lesson.title,
    oldWhen: isSeries ? weeklySlotText(first.oldStart) : lessonWhenText(first.oldStart),
    when: isSeries ? seriesWhenText(first.newStart) : lessonWhenText(first.newStart),
    room: room?.name ?? null,
  }, { schoolId, relatedId: first.id })
}

// Edita horário/sala/professor de uma aula existente (planner).
// Aceita campos opcionais: só atualiza o que foi enviado no form.
// apply='future' propaga a mudança p/ todas as ocorrências FUTURAS da
// mesma série (mantém o desvio relativo no horário) — útil quando o
// aluno muda o dia/horário da aula semanal a partir de uma data.
const updateScheduleSchema = z.object({
  lessonId: z.string().uuid(),
  startDatetime: z.string().min(1).optional(),
  endDatetime: z.string().min(1).optional(),
  roomId: z.string().uuid().optional().or(z.literal('')).or(z.literal('clear')),
  teacherId: z.string().uuid().optional().or(z.literal('')).or(z.literal('clear')),
  apply: z.enum(['this', 'future']).default('this'),
})

export async function updateLessonSchedule(
  _prev: LessonActionState,
  formData: FormData,
): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const parsed = updateScheduleSchema.safeParse({
    lessonId: formData.get('lessonId'),
    startDatetime: formData.get('startDatetime') || undefined,
    endDatetime: formData.get('endDatetime') || undefined,
    roomId: formData.get('roomId') ?? undefined,
    teacherId: formData.get('teacherId') ?? undefined,
    apply: formData.get('apply') || 'this',
  })
  if (!parsed.success) return { ok: false, error: 'Dados inválidos.' }
  const d = parsed.data

  const supabase = await createClient()
  // Lê o estado atual da aula p/ preencher campos faltantes (necessário p/
  // validar conflito de sala mesmo quando só o horário muda, e vice-versa).
  const { data: lesson, error: readError } = await supabase
    .from('lessons')
    .select('start_datetime, end_datetime, room_id, teacher_id, school_id, series_id, status, student_id, title')
    .eq('id', d.lessonId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (readError) return { ok: false, error: SCHEDULE_ERROR }
  if (!lesson) return { ok: false, error: 'Aula não encontrada.' }

  type LessonUpdate = {
    start_datetime?: string; end_datetime?: string
    room_id?: string | null; teacher_id?: string | null
  }
  const update: LessonUpdate = {}

  // Horário (com correção de fuso e validação start<end).
  let nextStart = lesson.start_datetime
  let nextEnd = lesson.end_datetime
  if (d.startDatetime) { nextStart = localBrToServerISO(d.startDatetime); update.start_datetime = nextStart }
  if (d.endDatetime) { nextEnd = localBrToServerISO(d.endDatetime); update.end_datetime = nextEnd }
  if (new Date(nextEnd) <= new Date(nextStart)) {
    return { ok: false, fieldErrors: { endDatetime: 'O fim precisa ser depois do início.' } }
  }

  // Sala: '' / 'clear' = remover; uuid = nova sala. Valida cross-tenant + conflito.
  let nextRoom: string | null = lesson.room_id
  if (d.roomId !== undefined) {
    if (!d.roomId || d.roomId === 'clear') {
      nextRoom = null
    } else {
      const { data: r } = await supabase.from('rooms').select('id').eq('id', d.roomId).eq('school_id', me.schoolId).maybeSingle()
      if (!r) return { ok: false, fieldErrors: { roomId: 'Sala não encontrada na escola.' } }
      nextRoom = d.roomId
    }
    update.room_id = nextRoom
  }
  if (nextRoom && (await roomHasConflict(supabase, nextRoom, nextStart, nextEnd, d.lessonId))) {
    return { ok: false, fieldErrors: { roomId: 'Essa sala já está ocupada nesse horário.' } }
  }

  // Professor: '' / 'clear' = remover; uuid = novo professor.
  if (d.teacherId !== undefined) {
    if (!d.teacherId || d.teacherId === 'clear') {
      update.teacher_id = null
    } else {
      const teacherOk = await isActiveTeacherOfSchool(supabase, d.teacherId, me.schoolId)
      if (!teacherOk) return { ok: false, fieldErrors: { teacherId: 'Professor não encontrado na escola.' } }
      update.teacher_id = d.teacherId
    }
  }

  if (Object.keys(update).length === 0) return { ok: true }

  // Aulas gravadas com o horário antigo e o novo, para o aviso ao aluno.
  let moved: MovedLesson[]

  // "Esta aula e as próximas", como no Google Agenda: cada aula seguinte da
  // série anda o mesmo número de dias que esta e passa a ter o horário e a
  // duração novos. Não usa a diferença de horário desta aula, que pode já ter
  // sido remarcada sozinha antes. Sala/professor viram o mesmo valor em todas.
  // Conflito de sala é checado por ocorrência.
  if (d.apply === 'future' && lesson.series_id) {
    const timeChanged = Boolean(update.start_datetime || update.end_datetime)
    const dayDelta = diffInBRDays(dateInBR(new Date(lesson.start_datetime)), dateInBR(new Date(nextStart)))
    const newStartTime = update.start_datetime ? timeInBR(new Date(nextStart)) : null
    const durationMs = new Date(nextEnd).getTime() - new Date(nextStart).getTime()
    const shifted = (s: { start_datetime: string; end_datetime: string }) => {
      if (!timeChanged) return { start: s.start_datetime, end: s.end_datetime }
      const day = addDaysToBRDate(dateInBR(new Date(s.start_datetime)), dayDelta)
      const start = new Date(localBrToServerISO(`${day}T${newStartTime ?? timeInBR(new Date(s.start_datetime))}`))
      return { start: start.toISOString(), end: new Date(start.getTime() + durationMs).toISOString() }
    }

    // Das seguintes, só as ainda agendadas: realizada, falta e em andamento
    // ficam como estão. A aula aberta muda como em "Só esta aula".
    const { data: siblings, error: siblingsError } = await supabase
      .from('lessons')
      .select('id, start_datetime, end_datetime, status')
      .eq('series_id', lesson.series_id)
      .eq('school_id', me.schoolId)
      .eq('status', 'scheduled')
      .gte('start_datetime', lesson.start_datetime)
      .neq('id', d.lessonId)
      .order('start_datetime')
    if (siblingsError) return { ok: false, error: SCHEDULE_ERROR }
    const targets = [
      { id: d.lessonId, start_datetime: lesson.start_datetime, end_datetime: lesson.end_datetime, status: lesson.status },
      ...(siblings ?? []),
    ]

    // Pré-checa conflito de sala em todas as futuras (com horário novo).
    if (nextRoom) {
      for (const s of targets) {
        const { start: newStart, end: newEnd } = shifted(s)
        if (await roomHasConflict(supabase, nextRoom, newStart, newEnd, s.id)) {
          const when = new Date(newStart).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })
          return { ok: false, fieldErrors: { roomId: `Conflito de sala em ${when}.` } }
        }
      }
    }

    // Aplica em cada aula (não dá pra fazer um único UPDATE pq cada uma
    // tem horário próprio + delta). Para na primeira falha.
    const applied: MovedLesson[] = []
    let failed = false
    for (const s of targets) {
      const next = shifted(s)
      const sibUpdate: LessonUpdate = timeChanged ? { ...update, start_datetime: next.start, end_datetime: next.end } : update
      const { error } = await supabase.from('lessons').update(sibUpdate).eq('id', s.id).eq('school_id', me.schoolId)
      if (error) {
        failed = true
        break
      }
      applied.push({ id: s.id, status: s.status, oldStart: s.start_datetime, newStart: next.start })
    }
    // Reflete o novo horário/sala/professor das aulas mudadas nas agendas
    // externas (no-op sem Google).
    await Promise.all(applied.map((s) => syncLessonToCalendars(s.id).catch(() => {})))
    if (failed) {
      revalidatePath(`/lessons/${d.lessonId}/planner`)
      revalidatePath('/schedule')
      return { ok: false, error: 'Não foi possível remarcar todas as aulas. Confira a agenda e tente de novo.' }
    }
    moved = applied
  } else {
    const { error } = await supabase.from('lessons').update(update).eq('id', d.lessonId).eq('school_id', me.schoolId)
    if (error) return { ok: false, error: SCHEDULE_ERROR }
    // Reflete o novo horário/sala/professor nas agendas externas (no-op sem Google).
    await syncLessonToCalendars(d.lessonId).catch(() => {})
    moved = [{ id: d.lessonId, status: lesson.status, oldStart: lesson.start_datetime, newStart: nextStart }]
  }

  await notifyRescheduled(supabase, me.schoolId, lesson, moved, nextRoom)

  revalidatePath(`/lessons/${d.lessonId}/planner`)
  revalidatePath('/schedule')
  return { ok: true }
}

const SERIES_CANCEL_ERROR = 'Não foi possível cancelar a série. Tente de novo.'

// Cancela as próximas aulas agendadas de uma série, a partir desta (incluída)
// e nunca antes de agora: realizadas, faltas e aulas que já passaram ficam.
export async function cancelLessonSeries(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }
  const lessonId = String(formData.get('lessonId') ?? '')
  if (!lessonId) return { ok: false, error: 'Aula inválida.' }

  const supabase = await createClient()
  const { data: lesson, error: readError } = await supabase
    .from('lessons')
    .select('series_id, start_datetime, student_id')
    .eq('id', lessonId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (readError) return { ok: false, error: SERIES_CANCEL_ERROR }
  if (!lesson?.series_id) return { ok: false, error: 'Aula não encontrada.' }

  const now = new Date().toISOString()
  const from = new Date(lesson.start_datetime) > new Date(now) ? lesson.start_datetime : now
  const { data: canceled, error } = await supabase
    .from('lessons')
    .update({ status: 'canceled' })
    .eq('series_id', lesson.series_id)
    .eq('school_id', me.schoolId)
    .eq('status', 'scheduled')
    .gte('start_datetime', from)
    .select('id, start_datetime')
  if (error) return { ok: false, error: SERIES_CANCEL_ERROR }
  const rows = canceled ?? []
  if (rows.length === 0) return { ok: false, error: 'Esta série não tem mais aulas agendadas para cancelar.' }

  // Tira as aulas canceladas das agendas externas (no-op sem Google).
  await Promise.all(rows.map((l) => removeLessonFromCalendars(l.id).catch(() => {})))

  // Um aviso só para a série, com o horário semanal e a primeira aula cancelada.
  // Sobrou uma aula só: o aviso é o de uma aula comum.
  const firstStart = rows.map((l) => l.start_datetime).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0]
  const payload = rows.length > 1
    ? { when: seriesWhenText(firstStart), seriesSlot: weeklySlotText(firstStart), fromDate: dayMonthText(firstStart), count: rows.length }
    : { when: lessonWhenText(firstStart) }
  await notify('lesson.canceled', lesson.student_id, payload, { schoolId: me.schoolId, relatedId: lessonId })

  revalidatePath('/schedule')
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

export async function cancelLesson(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }
  const lessonId = String(formData.get('lessonId') ?? '')
  if (!lessonId) return { ok: false, error: 'Aula inválida.' }

  const supabase = await createClient()
  const result = await cancelScheduledLesson(supabase, me.schoolId, lessonId)
  if (!result.ok) return result

  revalidatePath('/schedule')
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

// Registro de presença na hora da aula — botões rápidos do planner.
// 'completed' = presente, 'late' = atrasado (conta como presença), 'missed' = faltou.
const ATTENDANCE_STATUSES = ['completed', 'late', 'missed'] as const

export async function markAttendance(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const lessonId = String(formData.get('lessonId') ?? '')
  const status = String(formData.get('status') ?? '')
  const isValid = (ATTENDANCE_STATUSES as readonly string[]).includes(status)
  if (!lessonId || !isValid) return { ok: false, error: 'Escolha como a aula terminou.' }

  const supabase = await createClient()
  const { error } = await supabase.from('lessons').update({ status }).eq('id', lessonId).eq('school_id', me.schoolId)
  if (error) return { ok: false, error: 'Não foi possível registrar a presença. Tente de novo.' }

  revalidatePath('/schedule')
  revalidatePath('/teacher')
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

// Inicia a aula: scheduled → in_progress (estado "Em andamento"). Só avança a
// partir de agendada; idempotente para in_progress.
export async function startLesson(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const lessonId = String(formData.get('lessonId') ?? '')
  if (!lessonId) return { ok: false, error: 'Aula inválida.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('lessons')
    .update({ status: 'in_progress' })
    .eq('id', lessonId)
    .eq('school_id', me.schoolId)
    .in('status', ['scheduled', 'in_progress'])
  if (error) return { ok: false, error: 'Não foi possível iniciar a aula. Tente de novo.' }

  revalidatePath('/schedule')
  revalidatePath('/teacher')
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

// ── Lesson Plan ──────────────────────────────────────────────────────────────
// Salva objetivos (lessons.goals) + planejamento (lesson_plans) num passo só —
// é o "Salvar/Atualizar" único da tela da aula. Notas por seção (warmup/
// repertoire/homework) e BPM são opcionais; o conteúdo "estruturado" mora nos
// recursos anexados (lesson_pedagogical_resource).
export async function saveLessonPlan(
  _prev: LessonActionState,
  formData: FormData,
): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const lessonId = String(formData.get('lessonId') ?? '')
  if (!lessonId) return { ok: false, error: 'Aula inválida.' }

  const supabase = await createClient()

  // Pré-flight: a aula tem que ser da escola do staff (defense-in-depth além do RLS).
  const { data: owned } = await supabase
    .from('lessons')
    .select('id')
    .eq('id', lessonId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (!owned) return { ok: false, error: 'Aula não encontrada.' }

  // Seções (sec.<id>) e campos (fld.<key>) são dinâmicos — vêm do blueprint da
  // categoria. Guardamos tudo num envelope em specific_data e espelhamos as
  // seções/campos canônicos nas colunas legadas (relatório e "Dar aula" leem delas).
  const sections: Record<string, string> = {}
  const fields: Record<string, string> = {}
  for (const [k, v] of formData.entries()) {
    if (typeof v !== 'string' || !v.trim()) continue
    if (k.startsWith('sec.')) sections[k.slice(4)] = v
    else if (k.startsWith('fld.')) fields[k.slice(4)] = v
  }
  const blueprintKey = String(formData.get('blueprintKey') ?? '') || null
  const planNotes = String(formData.get('plan_notes') ?? '') || null

  const plan = {
    // espelho legado (subconjunto canônico)
    warmup: sections.warmup ?? null,
    repertoire: sections.repertoire ?? null,
    homework: sections.homework ?? null,
    target_bpm: fields.target_bpm ?? null,
    notes: planNotes,
    // fonte completa (dinâmica)
    specific_data: { v: 1, blueprintKey, sections, fields },
  }
  const { data: saved, error } = await supabase.rpc('save_lesson_plan', {
    p_lesson_id: lessonId,
    p_goals: String(formData.get('goals') ?? '') || null,
    p_plan: plan,
  })
  if (error || saved !== true) return { ok: false, error: 'Não foi possível salvar o planejamento.' }

  revalidatePath(`/lessons/${lessonId}/planner`)
  revalidatePath('/schedule')
  return { ok: true }
}

// ── Anexar / desanexar recursos pedagógicos à aula ───────────────────────────
const ATTACH_ERROR = 'Não foi possível anexar o recurso. Tente de novo.'
const DETACH_ERROR = 'Não foi possível tirar o recurso da aula. Tente de novo.'

export async function attachResource(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const lessonId = String(formData.get('lessonId') ?? '')
  const resourceId = String(formData.get('resourceId') ?? '')
  const section = String(formData.get('section') ?? 'general')

  if (!lessonId || !resourceId) return { ok: false, error: ATTACH_ERROR }

  const supabase = await createClient()

  // A aula tem que ser da escola do staff (defense-in-depth além do RLS).
  const { data: ownedLesson, error: lessonError } = await supabase
    .from('lessons')
    .select('id')
    .eq('id', lessonId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (lessonError) return { ok: false, error: ATTACH_ERROR }
  if (!ownedLesson) return { ok: false, error: 'Aula não encontrada.' }

  // Evita duplicata (lesson + resource + section)
  const { data: existing, error: existingError } = await supabase
    .from('lesson_pedagogical_resource')
    .select('id')
    .eq('lesson_id', lessonId)
    .eq('pedagogical_resource_id', resourceId)
    .eq('section', section)
    .maybeSingle()
  if (existingError) return { ok: false, error: ATTACH_ERROR }
  if (existing) return { ok: true }

  const { error } = await supabase.from('lesson_pedagogical_resource').insert({
    lesson_id: lessonId,
    pedagogical_resource_id: resourceId,
    section,
  })
  if (error) return { ok: false, error: ATTACH_ERROR }
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

export async function detachResource(formData: FormData): Promise<LessonActionState> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const pivotId = String(formData.get('pivotId') ?? '')
  const lessonId = String(formData.get('lessonId') ?? '')

  if (!pivotId) return { ok: false, error: DETACH_ERROR }

  const supabase = await createClient()
  const { error } = await supabase.from('lesson_pedagogical_resource').delete().eq('id', pivotId)
  if (error) return { ok: false, error: DETACH_ERROR }
  revalidatePath(`/lessons/${lessonId}/planner`)
  return { ok: true }
}

// Cria um recurso pedagógico LEVE direto da aula e já anexa na seção escolhida.
// Pensado para o professor que percebe, planejando, que precisa de um material
// novo — uma versão resumida agora, refinável depois no fluxo de Recursos.
const createFromLessonSchema = z.object({
  lessonId: z.string().uuid(),
  // Seção é um id de blueprint (slug dinâmico), não mais um enum fixo.
  section: z.string().min(1).max(64).regex(/^[a-z0-9_]+$/).default('general'),
  title: z.string().min(1, 'Dê um título ao recurso.').max(255),
  category: z.enum(CATEGORIES),
  contentType: z.enum(CONTENT_TYPES).default('Texto'),
  body: z.string().optional(),
  contentLink: z.string().url('Link inválido.').optional().or(z.literal('')),
  // instrument_category é TEXT no banco; aceita qualquer string (o instrumento do
  // aluno pode não estar no enum). Evita falha críptica de validação.
  instrumentCategory: z.string().max(255).optional(),
  instrument: z.string().max(255).optional().or(z.literal('')),
})

export interface CreateResourceFromLessonInput {
  lessonId: string
  section: string
  title: string
  category: string
  contentType?: string
  body?: string
  contentLink?: string
  instrumentCategory?: string | null
  instrument?: string | null
}

export async function createResourceFromLesson(
  input: CreateResourceFromLessonInput,
): Promise<{ ok: boolean; error?: string }> {
  const me = await getCurrentUser()
  if (!me?.schoolId || !['admin', 'teacher'].includes(me.role)) return { ok: false, error: 'Acesso negado.' }

  const parsed = createFromLessonSchema.safeParse({
    lessonId: input.lessonId,
    section: input.section || 'general',
    title: input.title,
    category: input.category,
    contentType: input.contentType || 'Texto',
    body: input.body,
    contentLink: input.contentLink || '',
    instrumentCategory: input.instrumentCategory || '',
    instrument: input.instrument || '',
  })
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' }
  }
  const d = parsed.data
  const supabase = await createClient()

  // A aula tem que ser da escola do staff — evita criar recurso órfão (anexação
  // bloqueada pelo RLS) e cross-tenant.
  const { data: lesson } = await supabase
    .from('lessons')
    .select('id')
    .eq('id', d.lessonId)
    .eq('school_id', me.schoolId)
    .maybeSingle()
  if (!lesson) return { ok: false, error: 'Aula não encontrada.' }

  const { data: created, error } = await supabase
    .from('pedagogical_resources')
    .insert({
      school_id: me.schoolId,
      title: d.title,
      category: d.category,
      instrument_category: d.instrumentCategory || null,
      instrument: d.instrument || null,
      difficulty: 'Iniciante',
      content_type: d.contentType,
      body: d.body || null,
      content_link: d.contentLink || null,
      created_by: me.id,
    })
    .select('id')
    .single()

  if (error || !created) return { ok: false, error: 'Não foi possível criar o recurso.' }

  await supabase.from('lesson_pedagogical_resource').insert({
    lesson_id: d.lessonId,
    pedagogical_resource_id: created.id,
    section: d.section,
  })

  revalidatePath(`/lessons/${d.lessonId}/planner`)
  revalidatePath('/resources')
  return { ok: true }
}
