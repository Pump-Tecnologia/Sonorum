// Regressão local do bloqueio da conta sem pagamento fora das telas: proxy
// (aba aberta e rotas /api), ações do servidor, rotas do app mobile, trilha do
// suporte e as políticas do banco (migration 0049) num Postgres temporário.
// Rode com: node --test scripts/school-access-lock.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const nextServer = require('next/server')

function load(file, mocks = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    console,
    URL,
    ...globals,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

class Redirect extends Error {
  constructor(url) { super(url); this.url = url }
}

const timezone = load('../lib/timezone.ts')
const roles = load('../lib/constants/roles.ts')
const lock = load('../lib/auth/lock.ts', { '@/lib/timezone': timezone })
const TODAY = timezone.dateInBR()
const YESTERDAY = timezone.addDaysToBRDate(TODAY, -1)
const NEXT_MONTH = timezone.addDaysToBRDate(TODAY, 30)
const LESSON = '20000000-0000-4000-8000-000000000001'
const supportCookie = {
  IMPERSONATOR_COOKIE: 'sonorum_impersonator',
  isSuperadminSupportCookie: (value, userId) => value === `suporte:${userId}`,
}

async function runProxy({ path: url, method = 'GET', role = 'admin', accessLocked = false, support = false, headers: extra = {} }) {
  const { proxy } = load('../proxy.ts', {
    'next/server': nextServer,
    '@/lib/constants/roles': roles,
    '@/lib/auth/impersonation-cookie': supportCookie,
    '@/lib/supabase/middleware': {
      updateSession: async () => ({
        response: nextServer.NextResponse.next(),
        claims: { sub: 'user-1', user_role: role },
        verificationUnavailable: false,
        accessLocked,
      }),
    },
  })
  const headers = { ...extra, ...(support ? { cookie: 'sonorum_impersonator=suporte:user-1' } : {}) }
  return proxy(new nextServer.NextRequest(`https://app.test${url}`, { method, headers }))
}

const passedThrough = (res) => res.headers.get('x-middleware-next') === '1'
const location = (res) => {
  const value = res.headers.get('location')
  return value ? new URL(value).pathname + new URL(value).search : null
}

test('aba aberta: conta bloqueada que navega no app cai na tela de assinatura', async () => {
  for (const url of ['/admin', '/admin/students', '/teacher/lessons', '/schedule', '/billing/retorno', '/', '/login']) {
    const res = await runProxy({ path: url, accessLocked: true })
    assert.equal(res.status, 307, url)
    assert.equal(location(res), '/assinatura', url)
  }
  const student = await runProxy({ path: '/student', role: 'student', accessLocked: true })
  assert.equal(location(student), '/assinatura')
})

test('quem volta do site com o plano escolhido chega na assinatura com o plano', async () => {
  const res = await runProxy({ path: '/register?plan=premium', accessLocked: true })
  assert.equal(location(res), '/assinatura?plan=premium')
})

test('só as ações de verdade passam: qualquer outro pedido de conta bloqueada volta para a assinatura', async () => {
  // A ação confere o bloqueio sozinha (getActiveUser) e manda para a assinatura.
  const action = await runProxy({ path: '/admin/students', method: 'POST', accessLocked: true, headers: { 'next-action': 'abc123' } })
  assert.ok(passedThrough(action))
  // POST comum, PUT, PATCH e DELETE desenhariam a página com os dados.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await runProxy({ path: '/admin/students', method, accessLocked: true })
    assert.equal(res.status, 303, method)
    assert.equal(location(res), '/assinatura', method)
  }
  // Conta em dia segue como sempre.
  assert.ok(passedThrough(await runProxy({ path: '/admin/students', method: 'POST' })))
})

test('rotas /api da sessão do navegador recusam a conta bloqueada', async () => {
  for (const url of ['/api/lessons', '/api/resources', '/api/upcoming-lesson', '/api/google/connect']) {
    const res = await runProxy({ path: url, accessLocked: true })
    assert.equal(res.status, 403, url)
    assert.equal((await res.json()).error, 'account_locked', url)
  }
  // Webhooks, cron e as rotas do mobile (autenticam pelo token) seguem.
  for (const url of ['/api/webhooks/asaas', '/api/cron/asaas', '/api/mobile/resource-url']) {
    assert.ok(passedThrough(await runProxy({ path: url, accessLocked: true })), url)
  }
})

test('a tela de assinatura e as contas em dia passam direto', async () => {
  assert.ok(passedThrough(await runProxy({ path: '/assinatura', accessLocked: true })))
  assert.ok(passedThrough(await runProxy({ path: '/admin/students' })))
  assert.ok(passedThrough(await runProxy({ path: '/api/lessons' })))
})

test('superadmin dando suporte numa escola bloqueada continua vendo o app', async () => {
  assert.ok(passedThrough(await runProxy({ path: '/admin/students', accessLocked: true, support: true })))
  assert.ok(passedThrough(await runProxy({ path: '/api/lessons', accessLocked: true, support: true })))
})

async function sessionLock(profile) {
  const auth = {
    getClaims: async () => ({ data: { claims: { sub: 'user-1', user_role: profile.role, school_id: profile.school_id } }, error: null }),
    getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }),
    signOut: async () => ({ error: null }),
  }
  let selected = ''
  const query = {
    select: (columns) => { selected = columns; return query },
    eq: () => query,
    maybeSingle: async () => ({ data: profile, error: null }),
  }
  const { updateSession } = load('../lib/supabase/middleware.ts', {
    'next/server': nextServer,
    '@/lib/auth/lock': lock,
    '@supabase/ssr': { createServerClient: () => ({ auth, from: () => query }) },
  })
  const result = await updateSession(new nextServer.NextRequest('https://app.test/admin'))
  return { locked: result.accessLocked, selected }
}

test('a consulta do perfil que o proxy já fazia traz o plano da escola e diz se bloqueia', async () => {
  const locked = await sessionLock({ role: 'admin', school_id: 'school-1', school: { plan_type: 'free', expiration_date: YESTERDAY } })
  assert.equal(locked.locked, true)
  assert.match(locked.selected, /schools!users_school_id_fkey\(plan_type, expiration_date\)/)
  const paid = { role: 'admin', school_id: 'school-1', school: { plan_type: 'premium', expiration_date: NEXT_MONTH } }
  assert.equal((await sessionLock(paid)).locked, false)
  const partner = { role: 'teacher', school_id: 'school-1', school: { plan_type: 'free', expiration_date: null } }
  assert.equal((await sessionLock(partner)).locked, false)
  assert.equal((await sessionLock({ role: 'superadmin', school_id: null, school: null })).locked, false)
})

test('rotas /api conferem o bloqueio antes de consultar o banco', async () => {
  const admin = { id: 'user-1', role: 'admin', schoolId: 'school-1', isTeacher: true }
  const common = {
    'next/server': nextServer,
    '@/lib/auth/access': { isAccountLocked: async () => true },
    '@/lib/auth/session': { getCurrentUser: async () => admin },
    '@/lib/supabase/server': { createClient: async () => assert.fail('conta bloqueada não consulta o banco') },
  }
  const lessons = load('../app/api/lessons/route.ts', { ...common, '@/lib/constants/instrument-tone': { instrumentTone: () => 'blue' } })
  const resources = load('../app/api/resources/route.ts', {
    ...common,
    '@/lib/constants/resources': { CATEGORIES: [], DIFFICULTIES: [], INST_CATEGORIES: [] },
  })
  const upcoming = load('../app/api/upcoming-lesson/route.ts', common)
  for (const res of [
    await lessons.GET(new nextServer.NextRequest('https://app.test/api/lessons')),
    await resources.GET(new nextServer.NextRequest('https://app.test/api/resources')),
    await upcoming.GET(),
  ]) {
    assert.equal(res.status, 403)
  }
})

function loadAccess({ user, isLocked = false, cookie }) {
  const calls = { plan: 0 }
  const access = load('../lib/auth/access.ts', {
    'server-only': {},
    'next/headers': { cookies: async () => ({ get: (name) => (name === 'sonorum_impersonator' && cookie ? { value: cookie } : undefined) }) },
    'next/navigation': { redirect: (url) => { throw new Redirect(url) } },
    '@/lib/auth/impersonation-cookie': supportCookie,
    '@/lib/auth/plan': { getPlanContext: async () => { calls.plan += 1; return { isLocked } } },
    '@/lib/auth/session': { getCurrentUser: async () => user },
  })
  return { access, calls }
}

test('ação chamada direto por conta bloqueada não roda: vai para a assinatura', async () => {
  const admin = { id: 'user-1', role: 'admin', schoolId: 'school-1' }
  const { access } = loadAccess({ user: admin, isLocked: true })
  await assert.rejects(access.getActiveUser(), (error) => error instanceof Redirect && error.url === '/assinatura')
  assert.equal(await access.isAccountLocked(admin), true)
})

test('ação: suporte do superadmin, superadmin, conta em dia e sem sessão', async () => {
  const admin = { id: 'user-1', role: 'admin', schoolId: 'school-1' }
  const support = loadAccess({ user: admin, isLocked: true, cookie: 'suporte:user-1' })
  assert.equal(await support.access.getActiveUser(), admin)
  // O cookie de suporte de outra pessoa não vale.
  const otherSupport = loadAccess({ user: admin, isLocked: true, cookie: 'suporte:user-2' })
  await assert.rejects(otherSupport.access.getActiveUser(), Redirect)

  const superadmin = { id: 'super-1', role: 'superadmin', schoolId: null }
  const asSuper = loadAccess({ user: superadmin, isLocked: true })
  assert.equal(await asSuper.access.getActiveUser(), superadmin)
  assert.equal(asSuper.calls.plan, 0)

  assert.equal(await loadAccess({ user: admin }).access.getActiveUser(), admin)
  assert.equal(await loadAccess({ user: null, isLocked: true }).access.getActiveUser(), null)
})

test('as ações do app usam o usuário que confere o bloqueio, menos assinatura e sair do suporte', () => {
  const dir = new URL('../lib/actions/', import.meta.url)
  const files = ['calendar', 'charges', 'credentials', 'enrollments', 'import', 'lesson-templates', 'lessons',
    'notifications', 'plans', 'profile', 'resource-templates', 'resources', 'rooms', 'schools', 'settings',
    'student-billing', 'student-detail', 'students', 'teachers', 'transcription', 'update-user']
  for (const name of files) {
    const source = readFileSync(new URL(`${name}.ts`, dir), 'utf8')
    assert.equal(source.includes('getCurrentUser'), false, `${name}.ts ainda usa getCurrentUser`)
    assert.ok(source.includes("from '@/lib/auth/access'"), name)
  }
  // Pagar e voltar do suporte precisam funcionar com a conta bloqueada.
  assert.ok(readFileSync(new URL('billing.ts', dir), 'utf8').includes('await getCurrentUser()'))
  const impersonate = readFileSync(new URL('impersonate.ts', dir), 'utf8')
  assert.ok(/export async function stopImpersonating[\s\S]*await getCurrentUser\(\)/.test(impersonate))
})

function fakeAdmin(rows, user = { id: 'teacher-1' }, errors = {}) {
  return {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from(table) {
      const chain = new Proxy({}, {
        get: (_, key) => {
          if (key === 'then') return undefined
          if (key === 'maybeSingle' || key === 'single') {
            return async () => (errors[table] ? { data: null, error: errors[table] } : { data: rows[table] ?? null, error: null })
          }
          return () => chain
        },
      })
      return chain
    },
  }
}

async function mobileReport(school, errors = {}) {
  let delivered = false
  const { POST } = load('../app/api/mobile/lesson-report/route.ts', {
    'next/server': nextServer,
    '@/lib/auth/lock': lock,
    '@/lib/auth/plan': { effectivePlanFeatures: () => ({ reports: true }) },
    '@/lib/reports/lesson-report': {
      deliverLessonReport: async () => {
        delivered = true
        return { ok: true, result: { email: 'enviado', whatsapp: { sent: false } } }
      },
    },
    '@/lib/security/rate-limit': { rateLimit: async () => ({ ok: true }) },
    '@/lib/supabase/server': {
      createAdminClient: async () => fakeAdmin({
        users: { role: 'teacher', school_id: 'school-1' },
        lessons: { school_id: 'school-1', teacher_id: 'teacher-1' },
        schools: { ...school, feature_overrides: null },
      }, undefined, errors),
    },
  })
  const res = await POST(new Request('https://app.test/api/mobile/lesson-report', {
    method: 'POST',
    headers: { authorization: 'Bearer token' },
    body: JSON.stringify({ lessonId: LESSON }),
  }))
  return { res, delivered }
}

test('mobile: relatório da aula não sai de escola sem pagamento', async () => {
  const locked = await mobileReport({ plan_type: 'free', expiration_date: YESTERDAY })
  assert.equal(locked.res.status, 403)
  assert.equal((await locked.res.json()).error, 'account_locked')
  assert.equal(locked.delivered, false)

  const paid = await mobileReport({ plan_type: 'premium', expiration_date: NEXT_MONTH })
  assert.equal(paid.res.status, 200)
  assert.equal(paid.delivered, true)

  const partner = await mobileReport({ plan_type: 'free', expiration_date: null })
  assert.equal(partner.res.status, 200)
})

async function mobileFile(school, errors = {}) {
  const { GET } = load('../app/api/mobile/resource-url/route.ts', {
    'next/server': nextServer,
    '@/lib/auth/lock': lock,
    '@/lib/storage/resources': { signedResourceUrl: async () => 'https://arquivo.test/assinado' },
    '@/lib/supabase/server': {
      createAdminClient: async () => fakeAdmin({
        users: { school },
        pedagogical_resources: { file_path: 'escola/material.pdf' },
      }, { id: 'student-1' }, errors),
    },
  })
  return GET(new Request(`https://app.test/api/mobile/resource-url?resourceId=${LESSON}`, {
    headers: { authorization: 'Bearer token' },
  }))
}

test('mobile: aluno de escola sem pagamento não recebe o link do material', async () => {
  const locked = await mobileFile({ plan_type: 'professional', expiration_date: timezone.addDaysToBRDate(TODAY, -6) })
  assert.equal(locked.status, 403)
  assert.equal((await locked.json()).error, 'account_locked')

  // Plano pago vencido há 3 dias ainda está na carência.
  const grace = await mobileFile({ plan_type: 'professional', expiration_date: timezone.addDaysToBRDate(TODAY, -3) })
  assert.equal(grace.status, 200)
  assert.equal((await grace.json()).url, 'https://arquivo.test/assinado')
})

test('mobile: sem conseguir ler a escola, não entrega nada', async () => {
  const paid = { plan_type: 'premium', expiration_date: NEXT_MONTH }
  const report = await mobileReport(paid, { schools: { message: 'banco fora' } })
  assert.equal(report.res.status, 503)
  assert.equal(report.delivered, false)
  const file = await mobileFile(paid, { users: { message: 'banco fora' } })
  assert.equal(file.status, 503)
})

async function runImpersonate({ me, target, support = null, insertError = () => null }) {
  const sessionId = '11111111-2222-4333-8444-555555555555'
  const payload = Buffer.from(JSON.stringify({ sub: target.id, session_id: sessionId })).toString('base64url')
  const inserts = []
  const signed = []
  const logs = []
  const admin = {
    from(table) {
      if (table === 'users') {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: target }) }) }) }
      }
      assert.equal(table, 'impersonation_events')
      return {
        insert: async (row) => {
          inserts.push(row)
          return { error: insertError(row) }
        },
      }
    },
    auth: { admin: { generateLink: async () => ({ data: { properties: { hashed_token: 'hash' } }, error: null }) } },
  }
  const supabase = {
    auth: { verifyOtp: async () => ({ data: { session: { access_token: `cabecalho.${payload}.assinatura` } }, error: null }) },
  }
  const { impersonate } = load('../lib/actions/impersonate.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/headers': {
      cookies: async () => ({ set: () => {}, get: () => (support ? { value: 'cookie-do-suporte' } : undefined), delete: () => {} }),
    },
    'next/navigation': { redirect: (url) => { throw new Redirect(url) } },
    '@/lib/supabase/server': { createAdminClient: async () => admin, createClient: async () => supabase },
    '@/lib/auth/access': { getActiveUser: async () => me },
    '@/lib/auth/session': { getCurrentUser: async () => null },
    '@/lib/constants/roles': roles,
    '@/lib/auth/impersonation-cookie': {
      IMPERSONATOR_COOKIE: 'sonorum_impersonator',
      signImpersonationState: (state) => { signed.push({ ...state }); return 'assinado' },
      verifyImpersonationState: (value) => (value === 'cookie-do-suporte' ? support : null),
    },
  }, { Buffer, console: { error: (...args) => logs.push(args.join(' ')) } })
  const form = new FormData()
  form.set('targetUserId', target.id)
  await assert.rejects(impersonate(form), Redirect)
  return { inserts, signed, logs, sessionId }
}

test('suporte do superadmin: a trilha guarda a sessão aberta, e sem a coluna nova grava como antes', async () => {
  const target = { id: 'target-1', email: 'alvo@escola.test', role: 'admin', school_id: 'school-1' }
  const superadmin = { id: 'super-1', role: 'superadmin', schoolId: null }

  const ok = await runImpersonate({ me: superadmin, target })
  assert.equal(ok.inserts.length, 1)
  assert.equal(ok.inserts[0].session_id, ok.sessionId)
  assert.equal(ok.inserts[0].impersonator_role, 'superadmin')

  // Sem a coluna (migration 0049 ainda não aplicada): grava a trilha sem ela.
  const missing = await runImpersonate({
    me: superadmin, target, insertError: (row) => ('session_id' in row ? { code: 'PGRST204', message: 'sem a coluna' } : null),
  })
  assert.equal(missing.inserts.length, 2)
  assert.equal('session_id' in missing.inserts[1], false)
  assert.equal(missing.inserts[1].target_id, 'target-1')

  // Outro erro não é escondido: vai para o log, sem gravar outra linha.
  const failed = await runImpersonate({ me: superadmin, target, insertError: () => ({ code: '08006', message: 'conexão caiu' }) })
  assert.equal(failed.inserts.length, 1)
  assert.match(failed.logs.join('\n'), /trilha de auditoria não gravada 08006/)
})

test('suporte do superadmin: entrar como professor por dentro da escola mantém o superadmin como quem age', async () => {
  const schoolAdmin = { id: 'admin-1', role: 'admin', schoolId: 'school-1' }
  const teacher = { id: 'teacher-1', email: 'prof@escola.test', role: 'teacher', school_id: 'school-1' }
  const support = { actorId: 'super-1', actorRole: 'superadmin', actorSchoolId: null, targetId: 'admin-1', expiresAt: 0 }

  const nested = await runImpersonate({ me: schoolAdmin, target: teacher, support })
  assert.equal(nested.signed[0].actorId, 'super-1')
  assert.equal(nested.signed[0].actorRole, 'superadmin')
  assert.equal(nested.signed[0].targetId, 'teacher-1')
  assert.equal(nested.inserts[0].impersonator_id, 'super-1')
  assert.equal(nested.inserts[0].impersonator_role, 'superadmin')

  // Sem suporte, o admin da escola continua sendo quem age.
  const own = await runImpersonate({ me: schoolAdmin, target: teacher })
  assert.equal(own.signed[0].actorId, 'admin-1')
  assert.equal(own.signed[0].actorRole, 'admin')
  assert.equal(own.inserts[0].impersonator_role, 'admin')

  // Cookie de suporte feito para outra pessoa não vale.
  const other = await runImpersonate({ me: schoolAdmin, target: teacher, support: { ...support, targetId: 'outro-admin' } })
  assert.equal(other.signed[0].actorId, 'admin-1')
})

const ID = {
  schoolLocked: '10000000-0000-4000-8000-000000000001',
  schoolGrace: '10000000-0000-4000-8000-000000000002',
  schoolGraceOver: '10000000-0000-4000-8000-000000000003',
  schoolPartner: '10000000-0000-4000-8000-000000000004',
  lockedAdmin: '00000000-0000-4000-8000-000000000001',
  lockedTeacher: '00000000-0000-4000-8000-000000000002',
  lockedStudent: '00000000-0000-4000-8000-000000000003',
  graceAdmin: '00000000-0000-4000-8000-000000000004',
  graceStudent: '00000000-0000-4000-8000-000000000005',
  graceOverAdmin: '00000000-0000-4000-8000-000000000006',
  partnerAdmin: '00000000-0000-4000-8000-000000000007',
  superadmin: '00000000-0000-4000-8000-000000000008',
  lockedLesson: '20000000-0000-4000-8000-000000000001',
  graceLesson: '20000000-0000-4000-8000-000000000002',
  lockedPlan: '30000000-0000-4000-8000-000000000001',
  gracePlan: '30000000-0000-4000-8000-000000000002',
  supportSession: '40000000-0000-4000-8000-000000000001',
  otherSession: '40000000-0000-4000-8000-000000000002',
  oldSupportSession: '40000000-0000-4000-8000-000000000003',
  adminImpersonation: '40000000-0000-4000-8000-000000000004',
}

// Tabelas que a migration trava. As de verdade têm mais colunas; aqui basta a escola.
const STUB_TABLES = ['charges', 'google_calendar_connections', 'lesson_calendar_events', 'lesson_pedagogical_resource',
  'lesson_plan_templates', 'lesson_plans', 'lesson_reports', 'materials', 'notifications', 'pedagogical_resources',
  'rooms', 'student_goals', 'student_notes', 'student_payers', 'teachers', 'transcription_jobs']
const SCHOOL_TABLES = [...STUB_TABLES, 'lessons', 'plans', 'enrollments']

test('banco: escola sem pagamento não lê nem grava, e o suporte do superadmin continua entrando', (t) => {
  let bin
  try {
    bin = execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim()
  } catch {
    t.skip('sem Postgres local (pg_config)')
    return
  }
  // Sem locale definido o Postgres do macOS não sobe ("became multithreaded").
  const env = { ...process.env, LC_ALL: 'C' }
  const dir = mkdtempSync(path.join(tmpdir(), 'sonorum-lock-'))
  const run = (command, args, input) => execFileSync(path.join(bin, command), args, {
    input, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  let started = false
  try {
    run('initdb', ['-D', path.join(dir, 'data'), '-A', 'trust', '--no-locale'])
    // Socket privado; nenhuma porta TCP e nenhum banco existente é usado.
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-l', path.join(dir, 'server.log'), '-o', `-k ${dir} -p 55447 -c listen_addresses=''`, '-w', 'start'])
    started = true
    const sql = (input) => run('psql', ['-h', dir, '-p', '55447', '-d', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], input).trim()
    const as = (user, query, sessionId = null) =>
      sql(`set role authenticated; set request.jwt.claims = '${JSON.stringify({ sub: user, session_id: sessionId })}'; ${query}`)
    const lessons = (user, sessionId) => as(user, 'select count(*) from public.lessons', sessionId)

    sql(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create function auth.jwt() returns jsonb language sql stable as
        $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
      create schema storage;
      grant usage on schema public, auth, storage to anon, authenticated, service_role;

      create table public.schools(id uuid primary key, plan_type text not null, expiration_date date);
      create table public.users(id uuid primary key, role text not null, school_id uuid references public.schools(id), name text);
      create table public.impersonation_events(
        id uuid primary key default gen_random_uuid(), action text not null, impersonator_id uuid not null,
        impersonator_role text not null, target_id uuid not null, target_role text not null, school_id uuid,
        created_at timestamptz not null default now());
      create table public.lessons(id uuid primary key, school_id uuid, student_id uuid, teacher_id uuid, private_notes text);
      create table public.plans(id uuid primary key, school_id uuid, active boolean not null default true);
      create table public.enrollments(id uuid primary key default gen_random_uuid(), school_id uuid, student_id uuid,
        plan_id uuid, due_day int, custom_amount numeric, status text, cancelled_at timestamptz, updated_at timestamptz);
      ${STUB_TABLES.map((name) => `create table public.${name}(id uuid primary key default gen_random_uuid(), school_id uuid);`).join('\n')}
      create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    `)
    const rls = readFileSync(new URL('../supabase/migrations/0002_rls.sql', import.meta.url), 'utf8')
    const helpers = rls.indexOf('create or replace function public.current_user_role()')
    sql(rls.slice(helpers, rls.indexOf('-- ─', helpers)))
    sql(`
      grant select, insert, update, delete on all tables in schema public to authenticated;
      grant select on storage.objects to authenticated;
      alter table public.users enable row level security;
      create policy users_read on public.users for select to authenticated
        using (id = auth.uid() or school_id = public.current_school_id() or public.is_superadmin());
      create policy users_self_update on public.users for update to authenticated
        using (id = auth.uid()) with check (id = auth.uid());
      ${SCHOOL_TABLES.map((name) => `
        alter table public.${name} enable row level security;
        create policy member_all on public.${name} for all to authenticated
          using (public.is_superadmin() or school_id = public.current_school_id())
          with check (public.is_superadmin() or school_id = public.current_school_id());`).join('\n')}
      alter table storage.objects enable row level security;
      create policy files_read on storage.objects for select to authenticated using (true);

      insert into public.schools values
        ('${ID.schoolLocked}', 'free', (now() at time zone 'America/Sao_Paulo')::date - 1),
        ('${ID.schoolGrace}', 'premium', (now() at time zone 'America/Sao_Paulo')::date - 3),
        ('${ID.schoolGraceOver}', 'professional', (now() at time zone 'America/Sao_Paulo')::date - 6),
        ('${ID.schoolPartner}', 'free', null);
      insert into public.users values
        ('${ID.lockedAdmin}', 'admin', '${ID.schoolLocked}', 'Admin'),
        ('${ID.lockedTeacher}', 'teacher', '${ID.schoolLocked}', 'Professor'),
        ('${ID.lockedStudent}', 'student', '${ID.schoolLocked}', 'Aluno'),
        ('${ID.graceAdmin}', 'admin', '${ID.schoolGrace}', 'Admin em dia'),
        ('${ID.graceStudent}', 'student', '${ID.schoolGrace}', 'Aluno em dia'),
        ('${ID.graceOverAdmin}', 'admin', '${ID.schoolGraceOver}', 'Admin vencido'),
        ('${ID.partnerAdmin}', 'admin', '${ID.schoolPartner}', 'Parceria'),
        ('${ID.superadmin}', 'superadmin', null, 'Sonorum');
      insert into public.lessons values
        ('${ID.lockedLesson}', '${ID.schoolLocked}', '${ID.lockedStudent}', '${ID.lockedTeacher}', 'segredo da escola bloqueada'),
        ('${ID.graceLesson}', '${ID.schoolGrace}', '${ID.graceStudent}', '${ID.graceAdmin}', 'segredo da escola em dia'),
        (gen_random_uuid(), '${ID.schoolGraceOver}', null, null, null),
        (gen_random_uuid(), '${ID.schoolPartner}', null, null, null);
      insert into public.plans values ('${ID.lockedPlan}', '${ID.schoolLocked}', true), ('${ID.gracePlan}', '${ID.schoolGrace}', true);
      insert into storage.objects(bucket_id, name) values ('resources', 'escola/material.pdf'), ('branding', 'escola/logo.png');
    `)

    const migration = readFileSync(new URL('../supabase/migrations/0049_school_access_lock.sql', import.meta.url), 'utf8')
    sql(migration)
    sql(migration) // reaplicar não quebra nem duplica política
    sql(`insert into public.impersonation_events(action, impersonator_id, impersonator_role, target_id, target_role, school_id, session_id, created_at) values
      ('start', '${ID.superadmin}', 'superadmin', '${ID.lockedAdmin}', 'admin', '${ID.schoolLocked}', '${ID.supportSession}', now()),
      ('start', '${ID.superadmin}', 'superadmin', '${ID.lockedAdmin}', 'admin', '${ID.schoolLocked}', '${ID.oldSupportSession}', now() - interval '2 hours'),
      ('start', '${ID.lockedAdmin}', 'admin', '${ID.lockedTeacher}', 'teacher', '${ID.schoolLocked}', '${ID.adminImpersonation}', now());`)

    // Escola sem pagamento: equipe e aluno não leem nem gravam nada da escola.
    assert.equal(lessons(ID.lockedAdmin), '0')
    assert.equal(lessons(ID.lockedTeacher), '0')
    assert.equal(lessons(ID.lockedStudent), '0')
    assert.throws(
      () => as(ID.lockedAdmin, `insert into public.lessons(id, school_id) values (gen_random_uuid(), '${ID.schoolLocked}')`),
      /row-level security/,
    )
    assert.equal(as(ID.lockedAdmin, 'select count(*) from public.rooms; select count(*) from public.teachers'), '0\n0')
    // Só o próprio perfil continua visível (login e tela de assinatura).
    assert.equal(as(ID.lockedAdmin, 'select count(*) from public.users'), '1')
    assert.equal(as(ID.lockedAdmin, `update public.users set name = 'Novo nome' where id = '${ID.lockedAdmin}'; select name from public.users`), 'Novo nome')
    // Arquivos dos materiais somem; a logo pública da escola, não.
    assert.equal(as(ID.lockedAdmin, 'select bucket_id from storage.objects'), 'branding')
    // Funções que passam por cima do RLS também conferem.
    assert.equal(as(ID.lockedStudent, 'select count(*) from public.student_lesson_teachers()'), '0')
    assert.throws(() => as(ID.lockedTeacher, `select public.get_lesson_private_notes('${ID.lockedLesson}')`), /Acesso negado/)
    assert.match(
      as(ID.lockedAdmin, `select public.replace_active_enrollment('${ID.lockedStudent}', '${ID.lockedPlan}', 10)`),
      /access_denied/,
    )

    // Carência do plano pago, parceria e superadmin seguem normais.
    assert.equal(lessons(ID.graceAdmin), '1')
    assert.equal(as(ID.graceAdmin, 'select count(*) from public.users'), '2')
    assert.equal(as(ID.graceAdmin, 'select count(*) from storage.objects'), '2')
    assert.equal(as(ID.graceStudent, 'select teacher_name from public.student_lesson_teachers()'), 'Admin em dia')
    assert.equal(as(ID.graceAdmin, `select public.get_lesson_private_notes('${ID.graceLesson}')`), 'segredo da escola em dia')
    assert.match(as(ID.graceAdmin, `select public.replace_active_enrollment('${ID.graceStudent}', '${ID.gracePlan}', 10)`), /"ok": true/)
    assert.equal(lessons(ID.graceOverAdmin), '0')
    assert.equal(lessons(ID.partnerAdmin), '1')
    assert.equal(lessons(ID.superadmin), '4')

    // Suporte: só a sessão aberta pelo superadmin, e só dentro de 1 hora.
    assert.equal(lessons(ID.lockedAdmin, ID.supportSession), '1')
    assert.equal(lessons(ID.lockedAdmin, ID.otherSession), '0')
    assert.equal(lessons(ID.lockedAdmin, ID.oldSupportSession), '0')
    assert.equal(lessons(ID.lockedTeacher, ID.adminImpersonation), '0')

    // A regra por escola não fica exposta para quem usa o app.
    assert.throws(() => as(ID.graceAdmin, `select public.school_is_locked('${ID.schoolLocked}')`), /permission denied/)
  } finally {
    if (started) run('pg_ctl', ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop'])
    rmSync(dir, { recursive: true, force: true })
  }
})
