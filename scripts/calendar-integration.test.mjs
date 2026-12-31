// Regressão local sem rede: valida regras de integração e criptografia do Google Calendar.
// Rode com: node --test scripts/calendar-integration.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

function load(path, mocks) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    crypto,
    // Nos testes as esperas entre tentativas rodam na hora.
    setTimeout: (fn) => queueMicrotask(fn),
    fetch: (...args) => globalThis.fetch(...args),
    console: { error: (...args) => console.error(...args) },
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

test('isGoogleCalendarEnabled detecta corretamente a presença das credenciais', () => {
  const origId = process.env.GOOGLE_CLIENT_ID
  const origSec = process.env.GOOGLE_CLIENT_SECRET
  const origKey = process.env.CALENDAR_ENC_KEY
  const origProv = process.env.GOOGLE_CALENDAR_PROVIDER

  try {
    delete process.env.GOOGLE_CLIENT_ID
    delete process.env.GOOGLE_CLIENT_SECRET
    delete process.env.CALENDAR_ENC_KEY

    const { isGoogleCalendarEnabled, getCalendarProvider } = load('../lib/calendar/index.ts', {
      'server-only': {},
      '@/lib/calendar/google': { googleCalendarProvider: () => ({ name: 'google' }) },
      '@/lib/calendar/mock': { mockCalendarProvider: () => ({ name: 'mock' }) },
      '@/lib/payments': { appBaseUrl: () => 'https://app.sonorum.com.br' },
    })

    assert.equal(isGoogleCalendarEnabled(), false)
    assert.equal(getCalendarProvider().name, 'mock')

    process.env.GOOGLE_CLIENT_ID = 'test-client-id'
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret'
    process.env.CALENDAR_ENC_KEY = Buffer.alloc(32).toString('base64')

    assert.equal(isGoogleCalendarEnabled(), true)
    assert.equal(getCalendarProvider().name, 'google')
  } finally {
    if (origId) process.env.GOOGLE_CLIENT_ID = origId
    if (origSec) process.env.GOOGLE_CLIENT_SECRET = origSec
    if (origKey) process.env.CALENDAR_ENC_KEY = origKey
    if (origProv) process.env.GOOGLE_CALENDAR_PROVIDER = origProv
  }
})

test('googleAuthUrl gera URL de consentimento com offline access e escopo correto', () => {
  const origId = process.env.GOOGLE_CLIENT_ID
  try {
    process.env.GOOGLE_CLIENT_ID = 'my-client-id'
    const { googleAuthUrl } = load('../lib/calendar/index.ts', {
      'server-only': {},
      '@/lib/calendar/google': { googleCalendarProvider: () => ({ name: 'google' }) },
      '@/lib/calendar/mock': { mockCalendarProvider: () => ({ name: 'mock' }) },
      '@/lib/payments': { appBaseUrl: () => 'https://app.sonorum.com.br' },
    })

    const urlStr = googleAuthUrl('state-123')
    const url = new URL(urlStr)
    assert.equal(url.searchParams.get('client_id'), 'my-client-id')
    assert.equal(url.searchParams.get('access_type'), 'offline')
    assert.equal(url.searchParams.get('prompt'), 'consent')
    assert.equal(url.searchParams.get('state'), 'state-123')
    assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events.owned')
  } finally {
    if (origId) process.env.GOOGLE_CLIENT_ID = origId
  }
})

test('encryptToken e decryptToken preservam o segredo com integridade AES-256-GCM', async () => {
  const origKey = process.env.CALENDAR_ENC_KEY
  try {
    // 32 bytes random key in base64
    const keyBytes = crypto.getRandomValues(new Uint8Array(32))
    process.env.CALENDAR_ENC_KEY = Buffer.from(keyBytes).toString('base64')

    const { encryptToken, decryptToken } = load('../lib/calendar/crypto.ts', {
      'server-only': {},
    })

    const plain = '1//04test_refresh_token_xyz_abc123'
    const encrypted = await encryptToken(plain)
    assert.notEqual(encrypted, plain)
    assert.ok(encrypted.includes('.'))

    const decrypted = await decryptToken(encrypted)
    assert.equal(decrypted, plain)
  } finally {
    if (origKey) process.env.CALENDAR_ENC_KEY = origKey
  }
})

const reply = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? String(init.body) : '' })
    return handler(String(url), init, calls)
  }
  try { await run(calls) } finally { globalThis.fetch = original }
}

const loadGoogle = () => load('../lib/calendar/google.ts', { 'server-only': {} })
const EVENT = { title: 'Violão', startISO: '2026-12-11T12:00:00.000Z', endISO: '2026-12-11T13:00:00.000Z' }

test('hasCalendarScope exige permissão de escrever eventos', () => {
  const { hasCalendarScope } = load('../lib/calendar/index.ts', {
    'server-only': {},
    '@/lib/calendar/google': {},
    '@/lib/calendar/mock': {},
    '@/lib/payments': {},
  })
  assert.equal(hasCalendarScope('https://www.googleapis.com/auth/calendar.events.owned'), true)
  assert.equal(hasCalendarScope('openid https://www.googleapis.com/auth/calendar.events'), true)
  assert.equal(hasCalendarScope('openid https://www.googleapis.com/auth/calendar.events.owned.readonly'), false)
  assert.equal(hasCalendarScope(null), false)
})

test('revokeGoogleToken manda o token no corpo e reconhece token já inválido', async () => {
  const { revokeGoogleToken } = loadGoogle()
  await withFetch(() => reply(200), async (calls) => {
    assert.equal(await revokeGoogleToken('refresh-1'), true)
    assert.equal(calls[0].url, 'https://oauth2.googleapis.com/revoke')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].body, 'token=refresh-1')
  })
  await withFetch(() => reply(400, { error: 'invalid_token' }), async () => {
    assert.equal(await revokeGoogleToken('refresh-1'), true)
  })
  await withFetch(() => reply(503), async () => {
    assert.equal(await revokeGoogleToken('refresh-1'), false)
  })
  await withFetch(() => { throw new Error('sem rede') }, async () => {
    assert.equal(await revokeGoogleToken('refresh-1'), false)
  })
})

test('provider reaproveita o access token e recria evento que sumiu da agenda', async () => {
  const { googleCalendarProvider } = loadGoogle()
  await withFetch((url, init) => {
    if (url.includes('/token')) return reply(200, { access_token: 'a', expires_in: 3600 })
    if (init.method === 'PATCH') return reply(404, { error: { message: 'Not Found' } })
    return reply(200, { id: 'novo' })
  }, async (calls) => {
    const provider = googleCalendarProvider()
    const first = await provider.upsertEvent('r', 'primary', EVENT, 'antigo')
    const second = await provider.upsertEvent('r', 'primary', EVENT, null)
    assert.equal(first.externalEventId, 'novo')
    assert.equal(second.ok, true)
    assert.equal(calls.filter((c) => c.url.includes('/token')).length, 1)
    assert.deepEqual(calls.filter((c) => !c.url.includes('/token')).map((c) => c.method), ['PATCH', 'POST', 'POST'])
  })
})

test('provider espera e tenta de novo quando o Google limita a taxa', async () => {
  const { googleCalendarProvider } = loadGoogle()
  let inserts = 0
  await withFetch((url) => {
    if (url.includes('/token')) return reply(200, { access_token: 'a', expires_in: 3600 })
    inserts += 1
    return inserts === 1 ? reply(403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }) : reply(200, { id: 'ok' })
  }, async () => {
    const res = await googleCalendarProvider().upsertEvent('r', 'primary', EVENT, null)
    assert.equal(res.ok, true)
    assert.equal(inserts, 2)
  })
})

// Banco de mentira: guarda cada consulta e responde pelo handler.
function fakeAdmin(handler) {
  const queries = []
  return {
    queries,
    createAdminClient: async () => ({
      from(table) {
        const query = { table, ops: [] }
        queries.push(query)
        const chain = new Proxy({}, {
          get(_t, name) {
            if (name === 'then') return (res, rej) => Promise.resolve(handler(query)).then(res, rej)
            return (...args) => { query.ops.push([name, ...args]); return chain }
          },
        })
        return chain
      },
    }),
  }
}
const op = (query, name) => query.ops.find((o) => o[0] === name)
const eqValue = (query, column) => query.ops.find((o) => o[0] === 'eq' && o[1] === column)?.[2]

function loadSync({ handler, provider, revoke = async () => true, enabled = true }) {
  const db = fakeAdmin(handler)
  const sync = load('../lib/calendar/sync.ts', {
    'server-only': {},
    '@/lib/calendar': { isGoogleCalendarEnabled: () => enabled, getCalendarProvider: () => provider },
    '@/lib/calendar/crypto': { decryptToken: async (v) => `claro:${v}` },
    '@/lib/calendar/google': { revokeGoogleToken: revoke },
    '@/lib/supabase/server': { createAdminClient: db.createAdminClient },
  })
  return { sync, db }
}

test('ao conectar, as aulas futuras vão só para a agenda de quem conectou', async () => {
  const pushed = []
  const lesson = (id) => ({ id, title: id, start_datetime: '2027-01-01T12:00:00Z', end_datetime: '2027-01-01T13:00:00Z', status: 'scheduled', student_id: 'aluno', teacher_id: 'prof', room: null })
  const { sync, db } = loadSync({
    provider: { upsertEvent: async (token, _cal, event) => { pushed.push([token, event.title]); return { ok: true, externalEventId: `g-${event.title}` } } },
    handler: (q) => {
      if (q.table === 'lessons' && op(q, 'or')) return { data: [{ id: 'l1', status: 'scheduled' }, { id: 'l2', status: 'scheduled' }, { id: 'l3', status: 'canceled' }], error: null }
      if (q.table === 'lessons') return { data: lesson(eqValue(q, 'id')), error: null }
      if (q.table === 'google_calendar_connections') {
        const users = op(q, 'in')[2]
        return { data: users.map((u) => ({ user_id: u, calendar_id: 'primary', refresh_token_enc: u })), error: null }
      }
      if (op(q, 'upsert')) return { error: null }
      return { data: op(q, 'maybeSingle') ? null : [], error: null }
    },
  })
  await sync.syncUpcomingLessonsForUser('prof')
  assert.deepEqual(pushed.sort(), [['claro:prof', 'l1'], ['claro:prof', 'l2']])
  const list = db.queries.find((q) => q.table === 'lessons' && op(q, 'or'))
  assert.equal(op(list, 'or')[1], 'student_id.eq.prof,teacher_id.eq.prof')
  assert.equal(op(list, 'gt')[1], 'end_datetime')
})

test('desconectar revoga no Google e apaga o token guardado', async () => {
  const revoked = []
  const { sync, db } = loadSync({
    revoke: async (t) => { revoked.push(t); return true },
    handler: (q) => (op(q, 'update') ? { error: null } : { data: { refresh_token_enc: 'cifrado' }, error: null }),
  })
  assert.deepEqual({ ...(await sync.disconnectCalendar('u1')) }, { revoked: true })
  assert.deepEqual(revoked, ['claro:cifrado'])
  const update = db.queries.map((q) => op(q, 'update')).find(Boolean)[1]
  assert.equal(update.refresh_token_enc, '')
  assert.ok(update.revoked_at)
})

test('se o Google não confirmar a revogação, desconecta mesmo assim e avisa', async () => {
  const { sync, db } = loadSync({
    revoke: async () => false,
    handler: (q) => (op(q, 'update') ? { error: null } : { data: { refresh_token_enc: 'cifrado' }, error: null }),
  })
  assert.deepEqual({ ...(await sync.disconnectCalendar('u1')) }, { revoked: false })
  assert.ok(db.queries.some((q) => op(q, 'update')))
})

function loadCallback({ scope = 'https://www.googleapis.com/auth/calendar.events.owned' } = {}) {
  const log = { saved: [], synced: [], later: [] }
  const db = fakeAdmin((q) => { if (op(q, 'upsert')) log.saved.push(op(q, 'upsert')[1]); return { error: null } })
  const route = load('../app/api/google/callback/route.ts', {
    'next/server': {
      after: (fn) => log.later.push(fn),
      NextResponse: { redirect: (url) => ({ url, cookies: { delete: () => {} } }) },
    },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: 'u1', schoolId: 's1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ id: 'u1', schoolId: 's1' }), isAccountLocked: async () => false },
    '@/lib/calendar': {
      isGoogleCalendarEnabled: () => true,
      exchangeCodeForTokens: async () => ({ ok: true, refreshToken: 'r', scope }),
      hasCalendarScope: (s) => s.endsWith('events.owned'),
    },
    '@/lib/calendar/crypto': { encryptToken: async () => 'cifrado' },
    '@/lib/calendar/state': { OAUTH_STATE_COOKIE: 'gcal_state', matchesOAuthState: (cookie, state, user) => cookie === `${state}:${user}` },
    '@/lib/calendar/sync': { syncUpcomingLessonsForUser: async (id) => { log.synced.push(id) } },
    '@/lib/payments': { appBaseUrl: () => 'https://app.sonorum.com.br' },
    '@/lib/supabase/server': { createAdminClient: db.createAdminClient },
  })
  const call = (state, cookie) => route.GET({
    url: `https://app.sonorum.com.br/api/google/callback?code=c&state=${state}`,
    cookies: { get: () => (cookie ? { value: cookie } : undefined) },
  })
  return { call, log }
}

test('callback salva a conexão e envia as aulas futuras depois de responder', async () => {
  const { call, log } = loadCallback()
  const res = await call('abc', 'abc:u1')
  assert.match(res.url, /gcal=connected$/)
  assert.equal(log.saved[0].refresh_token_enc, 'cifrado')
  assert.deepEqual(log.synced, [])
  await Promise.all(log.later.map((fn) => fn()))
  assert.deepEqual(log.synced, ['u1'])
})

test('callback recusa retorno que não começou neste navegador', async () => {
  const { call, log } = loadCallback()
  const res = await call('abc', null)
  assert.match(res.url, /gcal=error$/)
  assert.equal(log.saved.length, 0)
})

test('callback não salva conexão sem a permissão da agenda', async () => {
  const { call, log } = loadCallback({ scope: 'openid' })
  const res = await call('abc', 'abc:u1')
  assert.match(res.url, /gcal=denied$/)
  assert.equal(log.saved.length, 0)
})

test('state do OAuth é aleatório e preso ao usuário', () => {
  const { createOAuthState, matchesOAuthState } = load('../lib/calendar/state.ts', { 'server-only': {} })
  const a = createOAuthState('u1')
  const b = createOAuthState('u1')
  assert.notEqual(a.state, b.state)
  assert.ok(a.state.length >= 32)
  assert.equal(matchesOAuthState(a.cookie, a.state, 'u1'), true)
  assert.equal(matchesOAuthState(a.cookie, a.state, 'u2'), false)
  assert.equal(matchesOAuthState(a.cookie, b.state, 'u1'), false)
  assert.equal(matchesOAuthState(undefined, a.state, 'u1'), false)
})

const LESSON = { id: 'aaaa-1111', title: 'Violão', start_datetime: '2027-01-01T12:00:00Z', end_datetime: '2027-01-01T13:00:00Z', status: 'scheduled', student_id: null, teacher_id: 'bbbb-2222', room: null }
const CONN = { user_id: 'bbbb-2222', calendar_id: 'primary', refresh_token_enc: 'x' }

test('provider atualiza o mesmo evento quando o id já existe na agenda', async () => {
  const { googleCalendarProvider } = loadGoogle()
  await withFetch((url, init) => {
    if (url.includes('/token')) return reply(200, { access_token: 'a', expires_in: 3600 })
    if (init.method === 'POST') return reply(409, { error: { message: 'The requested identifier already exists.' } })
    return reply(200, { id: 'abc12' })
  }, async (calls) => {
    const res = await googleCalendarProvider().upsertEvent('r', 'primary', { ...EVENT, id: 'abc12' }, null)
    assert.equal(res.ok, true)
    const [insert, update] = calls.filter((c) => !c.url.includes('/token'))
    assert.equal(JSON.parse(insert.body).id, 'abc12')
    assert.equal(update.method, 'PATCH')
    assert.match(update.url, /\/events\/abc12$/)
    // Reativa o evento caso a pessoa o tenha apagado.
    assert.equal(JSON.parse(update.body).status, 'confirmed')
  })
})

test('envio usa um id de evento derivado da aula e da pessoa', async () => {
  const sent = []
  const { sync } = loadSync({
    provider: { upsertEvent: async (_t, _c, event) => { sent.push(event.id); return { ok: true, externalEventId: event.id } } },
    handler: (q) => {
      if (q.table === 'lessons') return { data: LESSON, error: null }
      if (q.table === 'google_calendar_connections') return { data: [CONN], error: null }
      return { data: null, error: null }
    },
  })
  assert.equal(await sync.syncLessonToCalendars(LESSON.id), true)
  assert.deepEqual(sent, ['aaaa1111bbbb2222'])
})

test('falha devolvida pelo Google é contada e registrada', async () => {
  const logged = []
  const original = console.error
  console.error = (message) => logged.push(String(message))
  try {
    const { sync } = loadSync({
      provider: { upsertEvent: async () => ({ ok: false, error: 'API desativada' }) },
      handler: (q) => {
        if (q.table === 'lessons' && op(q, 'or')) return { data: [{ id: LESSON.id, status: 'scheduled' }], error: null }
        if (q.table === 'lessons') return { data: LESSON, error: null }
        if (q.table === 'google_calendar_connections') return { data: [CONN], error: null }
        return { data: op(q, 'maybeSingle') ? null : [], error: null }
      },
    })
    await sync.syncUpcomingLessonsForUser('bbbb-2222')
  } finally { console.error = original }
  assert.ok(logged.some((m) => m.includes('API desativada')))
  assert.ok(logged.some((m) => m.includes('1 de 1')))
})

test('aula cancelada mantém o vínculo de quem ainda não teve o evento apagado', async () => {
  const deleted = []
  const { sync, db } = loadSync({
    provider: { deleteEvent: async (_t, _c, id) => { deleted.push(id); return { ok: true } } },
    handler: (q) => {
      if (op(q, 'delete')) return { error: null }
      if (q.table === 'lesson_calendar_events') return { data: [{ user_id: 'u1', external_event_id: 'e1' }, { user_id: 'u2', external_event_id: 'e2' }], error: null }
      return { data: eqValue(q, 'user_id') === 'u1' ? CONN : null, error: null }
    },
  })
  await sync.removeLessonFromCalendars('l1')
  assert.deepEqual(deleted, ['e1'])
  const removal = db.queries.find((q) => op(q, 'delete'))
  assert.deepEqual([...op(removal, 'in')[2]], ['u1'])
})

test('ao reconectar, apaga os eventos de aulas canceladas nesse intervalo', async () => {
  const deleted = []
  const { sync } = loadSync({
    provider: { deleteEvent: async (_t, _c, id) => { deleted.push(id); return { ok: true } } },
    handler: (q) => {
      if (op(q, 'delete')) return { error: null }
      if (q.table === 'lessons' && op(q, 'or')) return { data: [{ id: 'l1', status: 'canceled' }, { id: 'l2', status: 'canceled' }], error: null }
      if (q.table === 'lessons') return { data: { ...LESSON, id: 'l1', status: 'canceled' }, error: null }
      if (q.table === 'lesson_calendar_events' && op(q, 'range')) return { data: [{ lesson_id: 'l1' }], error: null }
      if (q.table === 'lesson_calendar_events') return { data: [{ user_id: 'bbbb-2222', external_event_id: 'e1' }], error: null }
      return { data: CONN, error: null }
    },
  })
  await sync.syncUpcomingLessonsForUser('bbbb-2222')
  assert.deepEqual(deleted, ['e1'])
})

test('antes de apagar a conta, revoga o Google sem impedir a exclusão', async () => {
  const revoked = []
  const ok = loadSync({
    revoke: async (t) => { revoked.push(t); return true },
    handler: (q) => (op(q, 'update') ? { error: null } : { data: { refresh_token_enc: 'cifrado' }, error: null }),
  })
  await ok.sync.releaseCalendarAccess('u1')
  assert.deepEqual(revoked, ['claro:cifrado'])

  const original = console.error
  console.error = () => {}
  try {
    const broken = loadSync({ handler: () => ({ data: null, error: { message: 'fora do ar' } }) })
    await assert.doesNotReject(() => broken.sync.releaseCalendarAccess('u1'))
  } finally { console.error = original }
})
