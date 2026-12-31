// Regressão local da limpeza diária das tentativas de assinatura que ficaram
// sem pagar. Nada aqui chama a Asaas: o gateway e o banco são falsos.
// Rode com: node --test scripts/abandoned-subscriptions.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const nextServer = require('next/server')

function load(file, mocks = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    console,
    Buffer,
    ...globals,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

const NOW = new Date('2026-12-31T12:00:00.000Z')
const attempt = (id, overrides = {}) => ({
  id,
  school_id: `escola-${id}`,
  plan_type: 'premium',
  provider_subscription_id: `sub_${id}`,
  ...overrides,
})

// Banco falso: guarda o filtro da busca e cada update, e devolve as tentativas.
// changedMeanwhile: linhas que deixaram de estar pendentes antes do update.
function fakeDb(rows, { updateError = null, changedMeanwhile = [] } = {}) {
  const calls = { query: null, updates: [] }
  const admin = {
    from(table) {
      assert.equal(table, 'saas_subscriptions')
      const state = { op: 'select', filters: [], values: null }
      const builder = {
        select: () => builder,
        update: (values) => { state.op = 'update'; state.values = values; return builder },
        eq: (column, value) => { state.filters.push(['eq', column, value]); return builder },
        lt: (column, value) => { state.filters.push(['lt', column, value]); return builder },
        order: (column, options) => { state.order = [column, options?.ascending]; return builder },
        limit: (count) => { state.limit = count; return builder },
        then: (resolve, reject) => {
          if (state.op === 'update') {
            calls.updates.push({ values: state.values, filters: state.filters })
            const id = state.filters.find(([, column]) => column === 'id')?.[2]
            const data = updateError ? null : changedMeanwhile.includes(id) ? [] : [{ id }]
            return Promise.resolve({ data, error: updateError }).then(resolve, reject)
          }
          calls.query = { filters: state.filters, order: state.order, limit: state.limit }
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
  return { admin, calls }
}

// Gateway falso. Por padrão, toda assinatura só tem cobranças em aberto.
// withMoney: assinaturas com alguma cobrança paga, em análise ou estornada.
function fakeGateway({ withMoney = [], paid = {}, found = {}, failList = [], failCancel = [] } = {}) {
  const calls = { searched: [], listed: [], cancelled: [] }
  const provider = {
    name: 'asaas',
    async findSubscriptionByReference(reference) {
      calls.searched.push(reference)
      return found[reference] ?? null
    },
    async hasOnlyUnpaidCharges(id) {
      calls.listed.push(id)
      if (failList.includes(id)) throw new Error('Asaas fora do ar')
      return !withMoney.includes(id)
    },
    async paidCurrentSubscriptionCharge(id) {
      return paid[id] ?? null
    },
    async cancelSubscription(id) {
      if (failCancel.includes(id)) throw new Error('Asaas fora do ar')
      calls.cancelled.push(id)
    },
  }
  return { provider, calls }
}

async function sweep(rows, { gateway = fakeGateway(), reconcile, db: dbOptions } = {}) {
  const db = fakeDb(rows, dbOptions)
  const reconciled = []
  const logs = []
  const { cancelAbandonedSubscriptions, ABANDONED_AFTER_DAYS } = load('../lib/payments/abandoned.ts', {
    'server-only': {},
    '@/lib/payments': { getPaymentProvider: () => gateway.provider },
    '@/lib/payments/reconcile': {
      reconcileSubscription: async (id, options) => {
        reconciled.push({ id, confirmedPaymentId: options?.confirmedPaymentId })
        return reconcile ? reconcile(id) : { handled: true, status: 'authorized', schoolId: 'escola' }
      },
    },
    '@/lib/supabase/server': { createAdminClient: async () => db.admin },
  }, { console: { error: (...args) => logs.push(args.join(' ')) } })
  const summary = await cancelAbandonedSubscriptions(NOW)
  // O resumo nasce em outro contexto do vm: copiar antes de comparar.
  return { summary: { ...summary }, db: db.calls, gateway: gateway.calls, reconciled, logs, ABANDONED_AFTER_DAYS }
}

test('tentativa parada há mais de 10 dias, sem nada pago, sai da Asaas e fica cancelada aqui', async () => {
  const run = await sweep([attempt('a')])
  assert.equal(run.ABANDONED_AFTER_DAYS, 10)
  // Busca só as pendentes do gateway em uso criadas antes do corte, das mais
  // antigas para as novas.
  assert.deepEqual(run.db.query.filters, [
    ['eq', 'status', 'pending'],
    ['eq', 'provider', 'asaas'],
    ['lt', 'created_at', '2026-12-21T12:00:00.000Z'],
  ])
  assert.deepEqual(run.db.query.order, ['created_at', true])
  assert.equal(run.db.query.limit, 50)

  assert.deepEqual(run.gateway.listed, ['sub_a'])
  assert.deepEqual(run.gateway.cancelled, ['sub_a'])
  assert.equal(run.db.updates.length, 1)
  assert.equal(run.db.updates[0].values.status, 'cancelled')
  assert.ok(run.db.updates[0].values.cancelled_at)
  // Só fecha se ainda estiver pendente: um aviso de pagamento no meio não é desfeito.
  assert.deepEqual(run.db.updates[0].filters, [['eq', 'id', 'a'], ['eq', 'status', 'pending']])
  assert.deepEqual(run.summary, { checked: 1, cancelled: 1, confirmed: 0, needsReview: 0, failed: 0 })
  assert.deepEqual(run.logs, [])
})

test('cobrança atual paga sem o aviso: libera a escola e não cancela', async () => {
  const gateway = fakeGateway({ withMoney: ['sub_b'], paid: { sub_b: 'pay_1' } })
  const run = await sweep([attempt('b')], { gateway })
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 0)
  assert.deepEqual(run.reconciled, [{ id: 'sub_b', confirmedPaymentId: 'pay_1' }])
  assert.equal(run.summary.confirmed, 1)
})

test('cobrança paga que a conferência não libera fica como está, com aviso no log', async () => {
  const gateway = fakeGateway({ withMoney: ['sub_c'], paid: { sub_c: 'pay_2' } })
  const run = await sweep([attempt('c')], { gateway, reconcile: () => ({ handled: true, status: 'awaiting_payment' }) })
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 0)
  assert.equal(run.summary.needsReview, 1)
  assert.match(run.logs.join('\n'), /cobrança paga sem liberar a escola escola-c awaiting_payment/)
})

test('cobrança de mês anterior paga, ou pagamento em análise, não deixa cancelar', async () => {
  // A cobrança atual não está paga, mas alguma da assinatura tem dinheiro.
  const run = await sweep([attempt('d')], { gateway: fakeGateway({ withMoney: ['sub_d'] }) })
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 0)
  assert.equal(run.reconciled.length, 0)
  assert.equal(run.summary.needsReview, 1)
  assert.equal(run.logs.length, 1)
})

test('sem conseguir conferir as cobranças, não cancela nada e tenta no dia seguinte', async () => {
  const run = await sweep([attempt('e')], { gateway: fakeGateway({ failList: ['sub_e'] }) })
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 0)
  assert.equal(run.summary.failed, 1)
})

test('se a Asaas não encerrar a tentativa, ela continua pendente aqui', async () => {
  const run = await sweep([attempt('f')], { gateway: fakeGateway({ failCancel: ['sub_f'] }) })
  assert.equal(run.db.updates.length, 0)
  assert.equal(run.summary.failed, 1)
})

test('falha ao liberar a escola que pagou não cancela a assinatura', async () => {
  const gateway = fakeGateway({ withMoney: ['sub_g'], paid: { sub_g: 'pay_3' } })
  const run = await sweep([attempt('g')], { gateway, reconcile: () => { throw new Error('banco fora') } })
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 0)
  assert.equal(run.summary.failed, 1)
})

test('tentativa sem id gravada: acha a assinatura pela referência e encerra', async () => {
  const gateway = fakeGateway({ found: { 'escola-h:premium:sub:h': 'sub_achada' } })
  const run = await sweep([attempt('h', { provider_subscription_id: null })], { gateway })
  assert.deepEqual(run.gateway.searched, ['escola-h:premium:sub:h'])
  assert.deepEqual(run.gateway.listed, ['sub_achada'])
  assert.deepEqual(run.gateway.cancelled, ['sub_achada'])
  assert.equal(run.db.updates.length, 1)
  assert.equal(run.summary.cancelled, 1)
})

test('tentativa sem id e sem assinatura na Asaas só é fechada aqui', async () => {
  const run = await sweep([attempt('i', { provider_subscription_id: null })])
  assert.deepEqual(run.gateway.searched, ['escola-i:premium:sub:i'])
  assert.deepEqual(run.gateway.listed, [])
  assert.deepEqual(run.gateway.cancelled, [])
  assert.equal(run.db.updates.length, 1)
  assert.equal(run.summary.cancelled, 1)
})

test('se o pagamento chegar durante a limpeza, a linha não é desfeita e fica no log', async () => {
  const run = await sweep([attempt('j')], { db: { changedMeanwhile: ['j'] } })
  assert.deepEqual(run.gateway.cancelled, ['sub_j'])
  assert.equal(run.summary.cancelled, 0)
  assert.equal(run.summary.needsReview, 1)
  assert.match(run.logs.join('\n'), /tentativa mudou durante a limpeza j/)
})

test('uma falha não impede as outras do mesmo dia', async () => {
  const gateway = fakeGateway({ failList: ['sub_k'], withMoney: ['sub_m'], paid: { sub_m: 'pay_4' } })
  const run = await sweep([attempt('k'), attempt('l'), attempt('m')], { gateway })
  assert.deepEqual(run.gateway.cancelled, ['sub_l'])
  assert.deepEqual(run.summary, { checked: 3, cancelled: 1, confirmed: 1, needsReview: 0, failed: 1 })
})

test('erro ao gravar o cancelamento conta como falha, sem esconder', async () => {
  const run = await sweep([attempt('n')], { db: { updateError: { message: 'banco fora' } } })
  assert.deepEqual(run.gateway.cancelled, ['sub_n'])
  assert.equal(run.summary.failed, 1)
  assert.match(run.logs.join('\n'), /tentativa abandonada não resolvida n/)
})

// Asaas falsa por fetch, para as duas consultas que a limpeza usa.
function asaasWith(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = url.replace('https://api.asaas.com/v3', '')
    calls.push({ method, path })
    const reply = routes({ method, path })
    if (reply === undefined) throw new Error(`chamada inesperada ${method} ${path}`)
    return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) }
  }
  const { asaasProvider } = load('../lib/payments/asaas.ts', { '@/lib/timezone': { dateInBR: () => '2026-12-31' } }, { fetch })
  return { provider: asaasProvider('chave-falsa'), calls }
}

test('Asaas: só conta como abandonada a assinatura com todas as cobranças em aberto', async () => {
  const charges = (list) => asaasWith(({ path }) => (
    path === '/subscriptions/sub_1/payments?limit=100' ? { data: list } : undefined
  )).provider
  assert.equal(await charges([]).hasOnlyUnpaidCharges('sub_1'), true)
  assert.equal(await charges([{ status: 'PENDING' }, { status: 'OVERDUE' }]).hasOnlyUnpaidCharges('sub_1'), true)
  for (const status of ['RECEIVED', 'CONFIRMED', 'AWAITING_RISK_ANALYSIS', 'REFUND_REQUESTED', 'REFUNDED', 'CHARGEBACK_REQUESTED']) {
    assert.equal(await charges([{ status: 'OVERDUE' }, { status }]).hasOnlyUnpaidCharges('sub_1'), false, status)
  }
})

test('Asaas: a busca pela referência só aceita a assinatura com a mesma referência', async () => {
  const ref = 'escola-1:premium:sub:tentativa-1'
  const { provider, calls } = asaasWith(({ path }) => (path.startsWith('/subscriptions?') ? {
    data: [
      { id: 'sub_outra', externalReference: 'escola-2:premium:sub:x' },
      { id: 'sub_apagada', externalReference: ref, deleted: true },
      { id: 'sub_certa', externalReference: ref },
    ],
  } : undefined))
  assert.equal(await provider.findSubscriptionByReference(ref), 'sub_certa')
  assert.equal(calls[0].path, `/subscriptions?externalReference=${encodeURIComponent(ref)}&limit=10`)

  // Se o filtro não for aplicado e vier outra escola, não devolve nada.
  const none = asaasWith(() => ({ data: [{ id: 'sub_outra', externalReference: 'escola-2:premium:sub:x' }] })).provider
  assert.equal(await none.findSubscriptionByReference(ref), null)
})

function loadCron(sweepResult) {
  return load('../app/api/cron/assinaturas/route.ts', {
    'next/server': nextServer,
    '@/lib/payments/abandoned': { cancelAbandonedSubscriptions: async () => sweepResult() },
    '@/lib/security/compare': load('../lib/security/compare.ts'),
  })
}

// Troca variáveis de ambiente só durante o teste.
function withEnv(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

test('cron: só roda com o segredo do Vercel Cron', async (t) => {
  withEnv(t, { CRON_SECRET: 'segredo-de-teste', ASAAS_API_KEY: 'chave-de-teste' })
  let ran = 0
  const { GET } = loadCron(() => { ran += 1; return { checked: 2, cancelled: 2 } })
  const call = (authorization) => GET(new Request('https://app.test/api/cron/assinaturas', {
    headers: authorization ? { authorization } : {},
  }))

  assert.equal((await call()).status, 401)
  assert.equal((await call('Bearer outro')).status, 401)
  assert.equal(ran, 0)

  const ok = await call('Bearer segredo-de-teste')
  assert.equal(ok.status, 200)
  const body = await ok.json()
  assert.equal(body.ok, true)
  assert.equal(body.cancelled, 2)

  delete process.env.CRON_SECRET
  assert.equal((await call('Bearer undefined')).status, 401)
})

test('cron: sem a chave da Asaas fica desligado e não consulta nada', async (t) => {
  withEnv(t, { CRON_SECRET: 'segredo-de-teste', ASAAS_API_KEY: undefined })
  const { GET } = loadCron(() => assert.fail('sem a chave não roda'))
  const res = await GET(new Request('https://app.test/api/cron/assinaturas', {
    headers: { authorization: 'Bearer segredo-de-teste' },
  }))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, disabled: true })
})

test('cron: falha geral responde 500 sem detalhes', async (t) => {
  withEnv(t, { CRON_SECRET: 'segredo-de-teste', ASAAS_API_KEY: 'chave-de-teste' })
  const { GET } = loadCron(() => { throw new Error('banco fora') })
  const originalError = console.error
  console.error = () => {}
  try {
    const res = await GET(new Request('https://app.test/api/cron/assinaturas', {
      headers: { authorization: 'Bearer segredo-de-teste' },
    }))
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { ok: false })
  } finally {
    console.error = originalError
  }
})

test('cron diário cadastrado no vercel.json', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const cron = config.crons.find((entry) => entry.path === '/api/cron/assinaturas')
  assert.ok(cron)
  assert.match(cron.schedule, /^\d+ \d+ \* \* \*$/)
})
