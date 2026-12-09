// Regressão local sem rede: agenda e aulas do pacote 2 da auditoria (dez/2026).
// Avisos ao remarcar e cancelar, série só com aulas agendadas, erros do banco
// e textos de data. Rode com: LC_ALL=C node --test scripts/agenda-pacote2.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

function load(path, mocks = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    console,
    crypto: globalThis.crypto,
    require: (id) => {
      if (id in mocks) return mocks[id]
      if (id.startsWith('@/')) throw new Error(`Sem mock para ${id}`)
      return require(id)
    },
  })
  return exports
}

const timezone = load('../lib/timezone.ts')
const format = load('../lib/format.ts', { '@/lib/timezone': timezone })
const text = load('../lib/schedule/lesson-text.ts', { '@/lib/format': format, '@/lib/timezone': timezone })

// Quarta 11/12/2030 14:00 e quinta 12/12/2030 16:00 em Brasília.
const WED_14H = '2030-12-11T17:00:00+00:00'
const THU_16H = '2030-12-12T19:00:00.000Z'

test('textos de data: série, repetição, intervalo e primeira letra', () => {
  assert.equal(text.capitalizeFirst('terça-feira, 3 de novembro'), 'Terça-feira, 3 de novembro')
  assert.equal(text.capitalizeFirst(''), '')
  assert.equal(text.lessonRangeText(THU_16H, '2030-12-12T19:50:00Z'), 'quinta-feira, 12 de dezembro, das 16:00 às 16:50')
  assert.equal(text.lessonRangeText(THU_16H, ''), 'quinta-feira, 12 de dezembro, às 16:00')
  assert.equal(text.weeklySlotText(WED_14H), 'toda quarta-feira às 14:00')
  assert.equal(text.weeklySlotText('2030-12-14T12:00:00Z'), 'todo sábado às 09:00')
  assert.equal(text.seriesWhenText(THU_16H), 'toda quinta-feira às 16:00 a partir de 12 de dezembro')
  assert.equal(text.recurringWhenText(THU_16H, 'Toda semana por 3 meses'), 'quinta-feira, 12 de dezembro, às 16:00, toda semana por 3 meses')
  assert.equal(text.recurringWhenText(THU_16H, null), 'quinta-feira, 12 de dezembro, às 16:00')
})

test('fuso de Brasília da agenda: hora de parede e deslocamento fixo', () => {
  class NamedTimeZoneImpl {
    constructor(name) { this.timeZoneName = name }
  }
  const tz = load('../components/schedule/brasiliaTimeZone.ts', {
    '@fullcalendar/core': { createPlugin: (input) => input },
    '@fullcalendar/core/internal': { NamedTimeZoneImpl },
  })
  assert.equal(tz.SCHEDULE_TIME_ZONE, 'America/Sao_Paulo')
  const Impl = tz.brasiliaTimeZonePlugin.namedTimeZonedImpl
  const zone = new Impl('America/Sao_Paulo')
  assert.deepEqual([...zone.timestampToArray(Date.parse(THU_16H))], [2030, 11, 12, 16, 0, 0, 0])
  // 01:30 UTC ainda é o dia anterior em Brasília.
  assert.deepEqual([...zone.timestampToArray(Date.parse('2030-12-13T01:30:00Z'))], [2030, 11, 12, 22, 30, 0, 0])
  assert.equal(zone.offsetForArray([2030, 11, 12, 16, 0, 0, 0]), -180)
})

// Supabase de mentira: cada consulta vira um registro com tabela, colunas,
// filtros e valores; a resposta vem da função `reply` de cada teste.
function fakeDb(reply) {
  const queries = []
  const from = (table) => {
    const q = { table, select: null, update: null, insert: null, filters: [] }
    queries.push(q)
    const run = (mode) => Promise.resolve(reply(q, mode) ?? { data: null, error: null })
    const builder = {
      select(columns) { q.select = columns; return builder },
      update(values) { q.update = { ...values }; return builder },
      insert(values) { q.insert = values; return builder },
      upsert(values) { q.insert = values; return builder },
      maybeSingle: () => run('single'),
      single: () => run('single'),
      then: (resolve, reject) => run('many').then(resolve, reject),
    }
    for (const op of ['eq', 'neq', 'gte', 'gt', 'lt', 'lte', 'in', 'order', 'limit']) {
      builder[op] = (...args) => { q.filters.push([op, ...args]); return builder }
    }
    return builder
  }
  return { client: { from }, queries }
}

const has = (q, ...filter) => q.filters.some((f) => JSON.stringify(f) === JSON.stringify(filter))

function loadLessons(reply, { role = 'teacher' } = {}) {
  const db = fakeDb(reply)
  const notified = []
  const removed = []
  const synced = []
  const actions = load('../lib/actions/lessons.ts', {
    'next/cache': { revalidatePath: () => {} },
    '@/lib/supabase/server': { createClient: async () => db.client },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: 'teacher-1', role, schoolId: 'school-a', isTeacher: true }) },
    '@/lib/calendar/sync': {
      removeLessonFromCalendars: async (id) => { removed.push(id) },
      syncLessonToCalendars: async (id) => { synced.push(id) },
    },
    '@/lib/notifications/notify': { notify: async (...args) => { notified.push(args); return {} } },
    '@/lib/constants/lessons': load('../lib/constants/lessons.ts'),
    '@/lib/constants/recurrence': load('../lib/constants/recurrence.ts'),
    '@/lib/constants/resources': { CATEGORIES: ['Texto'], CONTENT_TYPES: ['Texto'] },
    '@/lib/format': format,
    '@/lib/queries/teachers': { isActiveTeacherOfSchool: async () => true },
    '@/lib/schedule/lesson-text': text,
    '@/lib/timezone': timezone,
  })
  return { actions, queries: db.queries, notified, removed, synced }
}

function form(fields) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) fd.set(key, value)
  return fd
}

test('cancelar aula: só agendada, e o aviso sai depois de gravar', async () => {
  const lesson = { student_id: 'student-1', start_datetime: THU_16H, status: 'scheduled' }

  const ok = loadLessons((q) => (q.update ? { data: [{ id: 'l1' }], error: null } : { data: lesson, error: null }))
  assert.deepEqual({ ...(await ok.actions.cancelLesson(form({ lessonId: 'l1' }))) }, { ok: true })
  const update = ok.queries.find((q) => q.update)
  assert.equal(update.update.status, 'canceled')
  assert.ok(has(update, 'eq', 'status', 'scheduled'))
  assert.deepEqual(ok.removed, ['l1'])
  assert.equal(ok.notified.length, 1)
  assert.equal(ok.notified[0][0], 'lesson.canceled')
  assert.equal(ok.notified[0][2].when, 'quinta-feira, 12 de dezembro, às 16:00')

  const done = loadLessons(() => ({ data: { ...lesson, status: 'completed' }, error: null }))
  const refused = await done.actions.cancelLesson(form({ lessonId: 'l1' }))
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'Só dá para cancelar uma aula agendada.')
  assert.equal(done.queries.some((q) => q.update), false)
  assert.equal(done.notified.length, 0)

  const failing = loadLessons((q) => (q.update ? { data: null, error: { code: '42501' } } : { data: lesson, error: null }))
  const failed = await failing.actions.cancelLesson(form({ lessonId: 'l1' }))
  assert.equal(failed.ok, false)
  assert.match(failed.error, /Não foi possível cancelar/)
  assert.equal(failing.notified.length, 0)
  assert.equal(failing.removed.length, 0)
})

test('cancelar a série: só agendadas a partir de agora, com um aviso só', async () => {
  const rows = [{ id: 'l3', start_datetime: '2030-12-26T19:00:00Z' }, { id: 'l2', start_datetime: THU_16H }]
  const ok = loadLessons((q) => (q.update
    ? { data: rows, error: null }
    : { data: { series_id: 'series-1', start_datetime: THU_16H, student_id: 'student-1' }, error: null }))
  assert.deepEqual({ ...(await ok.actions.cancelLessonSeries(form({ lessonId: 'l2' }))) }, { ok: true })
  const update = ok.queries.find((q) => q.update)
  assert.ok(has(update, 'eq', 'status', 'scheduled'))
  assert.ok(has(update, 'gte', 'start_datetime', THU_16H))
  assert.deepEqual([...ok.removed].sort(), ['l2', 'l3'])
  assert.equal(ok.notified.length, 1)
  assert.equal(ok.notified[0][0], 'lesson.canceled')
  assert.equal(ok.notified[0][2].when, 'toda quinta-feira às 16:00 a partir de 12 de dezembro')
  assert.equal(ok.notified[0][2].seriesSlot, 'toda quinta-feira às 16:00')
  assert.equal(ok.notified[0][2].fromDate, '12 de dezembro')
  assert.equal(ok.notified[0][2].count, 2)

  // Aberta numa aula antiga: nada antes de agora é cancelado.
  const past = '2020-01-02T13:00:00Z'
  const old = loadLessons((q) => (q.update
    ? { data: [{ id: 'l9', start_datetime: THU_16H }], error: null }
    : { data: { series_id: 'series-1', start_datetime: past, student_id: 'student-1' }, error: null }))
  await old.actions.cancelLessonSeries(form({ lessonId: 'l1' }))
  const from = old.queries.find((q) => q.update).filters.find((f) => f[0] === 'gte')[2]
  assert.ok(Date.parse(from) > Date.parse(past))
  assert.equal(old.notified[0][2].when, 'quinta-feira, 12 de dezembro, às 16:00')
  assert.equal(old.notified[0][2].seriesSlot, undefined)

  const failing = loadLessons((q) => (q.update
    ? { data: null, error: { code: '42501' } }
    : { data: { series_id: 'series-1', start_datetime: THU_16H, student_id: 'student-1' }, error: null }))
  const failed = await failing.actions.cancelLessonSeries(form({ lessonId: 'l2' }))
  assert.equal(failed.ok, false)
  assert.equal(failing.notified.length, 0)
})

test('remarcar uma aula avisa o aluno com o horário antigo e o novo', async () => {
  const lesson = { start_datetime: WED_14H, end_datetime: '2030-12-11T17:50:00+00:00', room_id: null, teacher_id: 'teacher-1', school_id: 'school-a', series_id: null, status: 'scheduled', student_id: 'student-1', title: 'Violão' }
  const run = loadLessons((q) => (q.update ? { data: null, error: null } : { data: lesson, error: null }))
  const result = await run.actions.updateLessonSchedule({ ok: false }, form({ lessonId: '11111111-1111-4111-8111-111111111111', startDatetime: '2030-12-12T16:00', endDatetime: '2030-12-12T16:50' }))
  assert.equal(result.ok, true)
  assert.equal(run.notified.length, 1)
  const [event, studentId, payload] = run.notified[0]
  assert.equal(event, 'lesson.rescheduled')
  assert.equal(studentId, 'student-1')
  assert.equal(payload.oldWhen, 'quarta-feira, 11 de dezembro, às 14:00')
  assert.equal(payload.when, 'quinta-feira, 12 de dezembro, às 16:00')

  // Mesmo horário (só sala ou professor) ou aula já realizada: sem aviso.
  const same = loadLessons((q) => (q.update ? { data: null, error: null } : { data: lesson, error: null }))
  await same.actions.updateLessonSchedule({ ok: false }, form({ lessonId: '11111111-1111-4111-8111-111111111111', startDatetime: '2030-12-11T14:00', endDatetime: '2030-12-11T14:50' }))
  assert.equal(same.notified.length, 0)
  const done = loadLessons((q) => (q.update ? { data: null, error: null } : { data: { ...lesson, status: 'completed' }, error: null }))
  await done.actions.updateLessonSchedule({ ok: false }, form({ lessonId: '11111111-1111-4111-8111-111111111111', startDatetime: '2030-12-12T16:00', endDatetime: '2030-12-12T16:50' }))
  assert.equal(done.notified.length, 0)
})

test('"esta e as próximas" só move aulas agendadas e manda um aviso só', async () => {
  const id = '22222222-2222-4222-8222-222222222222'
  const lesson = { start_datetime: WED_14H, end_datetime: '2030-12-11T17:50:00+00:00', room_id: null, teacher_id: 'teacher-1', school_id: 'school-a', series_id: 'series-1', status: 'scheduled', student_id: 'student-1', title: 'Violão' }
  const siblings = [
    { id: 's2', start_datetime: '2030-12-18T17:00:00+00:00', end_datetime: '2030-12-18T17:50:00+00:00', status: 'scheduled' },
    { id: 's3', start_datetime: '2030-12-25T17:00:00+00:00', end_datetime: '2030-12-25T17:50:00+00:00', status: 'scheduled' },
  ]
  const run = loadLessons((q, mode) => {
    if (q.update) return { data: null, error: null }
    return mode === 'single' ? { data: lesson, error: null } : { data: siblings, error: null }
  })
  const result = await run.actions.updateLessonSchedule({ ok: false }, form({ lessonId: id, startDatetime: '2030-12-12T16:00', endDatetime: '2030-12-12T16:50', apply: 'future' }))
  assert.equal(result.ok, true)
  const siblingQuery = run.queries.find((q) => q.select?.includes('status') && !q.update && q.filters.some((f) => f[1] === 'series_id'))
  assert.ok(has(siblingQuery, 'eq', 'status', 'scheduled'))
  assert.ok(has(siblingQuery, 'neq', 'id', id))
  const updates = run.queries.filter((q) => q.update)
  assert.deepEqual(updates.map((q) => q.filters.find((f) => f[1] === 'id')[2]), [id, 's2', 's3'])
  assert.equal(updates[2].update.start_datetime, '2030-12-26T19:00:00.000Z')
  assert.equal(run.notified.length, 1)
  assert.equal(run.notified[0][2].oldWhen, 'toda quarta-feira às 14:00')
  assert.equal(run.notified[0][2].when, 'toda quinta-feira às 16:00 a partir de 12 de dezembro')

  // Uma aula da série falha ao gravar: erro na tela e nenhum aviso.
  let count = 0
  const failing = loadLessons((q, mode) => {
    if (q.update) return { data: null, error: ++count === 2 ? { code: '42501' } : null }
    return mode === 'single' ? { data: lesson, error: null } : { data: siblings, error: null }
  })
  const failed = await failing.actions.updateLessonSchedule({ ok: false }, form({ lessonId: id, startDatetime: '2030-12-12T16:00', endDatetime: '2030-12-12T16:50', apply: 'future' }))
  assert.equal(failed.ok, false)
  assert.equal(failing.notified.length, 0)
  assert.deepEqual(failing.synced, [id])
})

test('aula nova que se repete avisa a repetição', async () => {
  const run = loadLessons((q) => {
    if (q.insert) return { data: q.insert.map((_, i) => ({ id: `n${i}` })), error: null }
    return { data: { id: 'student-1' }, error: null }
  })
  const result = await run.actions.createLesson({ ok: false }, form({
    studentId: '33333333-3333-4333-8333-333333333333', title: 'Violão',
    startDatetime: '2030-12-12T16:00', endDatetime: '2030-12-12T16:50', recurrence: 'weekly_3m',
  }))
  assert.equal(result.ok, true)
  assert.equal(run.notified.length, 1)
  assert.equal(run.notified[0][0], 'lesson.scheduled')
  assert.equal(run.notified[0][2].when, 'quinta-feira, 12 de dezembro, às 16:00, toda semana por 3 meses')
})

test('presença, iniciar e status manual devolvem o erro do banco', async () => {
  const failing = () => loadLessons((q) => (q.update ? { data: null, error: { code: '42501' } } : { data: null, error: null }))
  const attendance = await failing().actions.markAttendance(form({ lessonId: 'l1', status: 'missed' }))
  assert.deepEqual({ ...attendance }, { ok: false, error: 'Não foi possível registrar a presença. Tente de novo.' })
  const start = await failing().actions.startLesson(form({ lessonId: 'l1' }))
  assert.deepEqual({ ...start }, { ok: false, error: 'Não foi possível iniciar a aula. Tente de novo.' })
  const manual = await failing().actions.updateLesson(form({ lessonId: 'l1', status: 'completed' }))
  assert.equal(manual.ok, false)

  const ok = loadLessons(() => ({ data: null, error: null }))
  assert.deepEqual({ ...(await ok.actions.markAttendance(form({ lessonId: 'l1', status: 'late' }))) }, { ok: true })
  assert.equal((await ok.actions.updateLesson(form({ lessonId: 'l1', status: 'inventado' }))).ok, false)
})

test('"Cancelada" no status manual tem o mesmo efeito do botão Cancelar aula', async () => {
  const run = loadLessons((q) => {
    if (q.update) return { data: [{ id: 'l1' }], error: null }
    if (q.select === 'status') return { data: { status: 'scheduled' }, error: null }
    return { data: { student_id: 'student-1', start_datetime: THU_16H, status: 'scheduled' }, error: null }
  })
  assert.deepEqual({ ...(await run.actions.updateLesson(form({ lessonId: 'l1', status: 'canceled' }))) }, { ok: true })
  assert.deepEqual(run.removed, ['l1'])
  assert.equal(run.notified.length, 1)
  assert.equal(run.notified[0][0], 'lesson.canceled')
  assert.equal(run.queries.filter((q) => q.update).length, 1)

  // Aula já realizada não vira cancelada pelo status manual.
  const done = loadLessons((q) => (q.select === 'status'
    ? { data: { status: 'completed' }, error: null }
    : { data: { student_id: 'student-1', start_datetime: THU_16H, status: 'completed' }, error: null }))
  const refused = await done.actions.updateLesson(form({ lessonId: 'l1', status: 'canceled' }))
  assert.equal(refused.error, 'Só dá para cancelar uma aula agendada.')
  assert.equal(done.queries.some((q) => q.update), false)
})
