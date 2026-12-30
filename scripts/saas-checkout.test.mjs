// Regressão local sem rede: checkout da assinatura do Sonorum pelo Asaas.
// Pede o CPF ou CNPJ de quem paga, não deixa duas assinaturas ativas e tira do
// gateway as tentativas que ficaram sem pagar.
// Rode com: node --test scripts/saas-checkout.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

function load(path, mocks = {}, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    FormData,
    ...globals,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

const plans = load('../lib/constants/plans.ts')
const pix = load('../lib/payments/pix.ts')

const VALID_CNPJ = '11.222.333/0001-81'

// Cliente admin falso: registra cada operação e devolve a escola e as
// assinaturas abertas que o teste definir.
function fakeAdmin(db, log) {
  return {
    from(table) {
      const state = { op: 'select', payload: null, filters: [] }
      const finish = () => {
        log.push({ table, op: state.op, payload: state.payload, filters: state.filters })
        if (state.op === 'insert') return { data: { id: 'sub-new' }, error: null }
        if (state.op === 'update') return { error: null }
        if (table === 'schools') return { data: db.school, error: null }
        return { data: db.subs, error: null }
      }
      const builder = {
        select: () => builder,
        eq: (col, val) => { state.filters.push([col, val]); return builder },
        in: (col, val) => { state.filters.push([col, val]); return builder },
        update: (payload) => { state.op = 'update'; state.payload = payload; return builder },
        insert: (payload) => { state.op = 'insert'; state.payload = payload; return builder },
        single: async () => finish(),
        maybeSingle: async () => finish(),
        then: (resolve, reject) => Promise.resolve(finish()).then(resolve, reject),
      }
      return builder
    },
  }
}

function setup({ school, subs = [], paidCharges = {} }) {
  const log = []
  const gateway = { created: [], cancelled: [], reconciled: [] }
  const provider = {
    name: 'asaas',
    createSubscription: async (req) => { gateway.created.push(req); return { subscriptionId: 'sub_asaas_new', status: 'pending', initPoint: 'https://pagar.test/fatura' } },
    cancelSubscription: async (id) => { gateway.cancelled.push(id) },
    paidCurrentSubscriptionCharge: async (id) => {
      if (paidCharges[id] instanceof Error) throw paidCharges[id]
      return paidCharges[id] ?? null
    },
  }
  const billing = load('../lib/actions/billing.ts', {
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1', email: 'dono@escola.test' }) },
    '@/lib/constants/plans': plans,
    '@/lib/payments': { appBaseUrl: () => 'https://app.test', getPaymentProvider: () => provider },
    '@/lib/payments/pix': pix,
    '@/lib/payments/reconcile': {
      reconcileSubscription: async (id, options) => { gateway.reconciled.push([id, options]); return { handled: true } },
    },
    '@/lib/supabase/server': { createAdminClient: async () => fakeAdmin({ school, subs }, log) },
    '@/lib/timezone': { dateInBR: () => '2026-12-30' },
  })
  return { billing, log, gateway }
}

const baseSchool = { id: 'school-1', name: 'Escola Lá Maior', cnpj: null, monthly_price: 0, expiration_date: null }

test('CPF e CNPJ válidos são aceitos e os inválidos recusados', () => {
  assert.equal(pix.normalizeCpfCnpj(VALID_CNPJ), '11222333000181')
  assert.equal(pix.normalizeCpfCnpj('529.982.247-25'), '52998224725')
  assert.equal(pix.normalizeCpfCnpj('123'), null)
  assert.equal(pix.normalizeCpfCnpj('111.111.111-11'), null)
})

test('sem CPF ou CNPJ salvo, o checkout pede o campo e não chama o gateway', async () => {
  const { billing, log, gateway } = setup({ school: baseSchool })
  const result = await billing.subscriptionCheckout('professional')
  assert.equal(result.ok, false)
  assert.equal(result.needsDocument, true)
  assert.equal(result.error, undefined)
  assert.deepEqual(gateway.created, [])
  assert.ok(!log.some((entry) => entry.table === 'saas_subscriptions'))
})

test('documento inválido volta para o campo com o erro', async () => {
  const { billing, gateway } = setup({ school: baseSchool })
  const result = await billing.subscriptionCheckout('professional', '123.456')
  assert.equal(result.needsDocument, true)
  assert.match(result.error, /CPF ou CNPJ inválido/)
  assert.deepEqual(gateway.created, [])
})

test('com o CNPJ digitado, salva na escola, encerra a tentativa antiga e abre a cobrança', async () => {
  const subs = [{ id: 'sub-old', status: 'pending', provider: 'asaas', provider_subscription_id: 'sub_asaas_old' }]
  const { billing, log, gateway } = setup({ school: baseSchool, subs })

  const data = new FormData()
  data.set('planType', 'professional')
  data.set('cpfCnpj', VALID_CNPJ)
  const result = await billing.startSaasSubscriptionCheckout({ ok: false }, data)

  assert.equal(result.ok, true)
  assert.equal(result.url, 'https://pagar.test/fatura')

  const saved = log.find((entry) => entry.table === 'schools' && entry.op === 'update')
  assert.equal(saved.payload.cnpj, '11222333000181')

  assert.deepEqual(gateway.cancelled, ['sub_asaas_old'])
  const cancelledLocal = log.find((entry) => entry.table === 'saas_subscriptions' && entry.op === 'update' && entry.payload.status === 'cancelled')
  assert.deepEqual(cancelledLocal.filters, [['id', 'sub-old']])

  assert.equal(gateway.created.length, 1)
  const request = gateway.created[0]
  assert.equal(request.cpfCnpj, '11222333000181')
  assert.equal(request.customerName, 'Escola Lá Maior')
  assert.equal(request.amount, 149)
  assert.equal(request.reason, 'Plano Profissional do Sonorum (Escola Lá Maior)')
  assert.equal(request.externalReference, 'school-1:professional:sub:sub-new')
})

test('com o documento já salvo, segue direto para o pagamento', async () => {
  const { billing, log, gateway } = setup({ school: { ...baseSchool, cnpj: '11222333000181' } })
  const result = await billing.subscriptionCheckout('solo')
  assert.equal(result.ok, true)
  assert.equal(gateway.created[0].cpfCnpj, '11222333000181')
  assert.equal(gateway.created[0].amount, 79)
  assert.ok(!log.some((entry) => entry.table === 'schools' && entry.op === 'update'))
})

test('escola com assinatura ativa não abre outra', async () => {
  const subs = [{ id: 'sub-ativa', status: 'authorized', provider: 'asaas', provider_subscription_id: 'sub_asaas_ativa' }]
  const { billing, gateway } = setup({ school: { ...baseSchool, cnpj: '11222333000181' }, subs })
  const result = await billing.subscriptionCheckout('premium')
  assert.equal(result.ok, false)
  assert.match(result.error, /já tem uma assinatura ativa/)
  assert.deepEqual(gateway.created, [])
  assert.deepEqual(gateway.cancelled, [])
})

test('tentativa anterior já paga não é apagada: confirma o pagamento e não cobra de novo', async () => {
  const subs = [{ id: 'sub-old', status: 'pending', provider: 'asaas', provider_subscription_id: 'sub_asaas_old' }]
  const { billing, log, gateway } = setup({
    school: { ...baseSchool, cnpj: '11222333000181' }, subs, paidCharges: { sub_asaas_old: 'pay_pago' },
  })
  const result = await billing.subscriptionCheckout('professional', undefined, 'assinatura')
  assert.equal(result.ok, true)
  assert.equal(result.url, 'https://app.test/assinatura?pagamento=enviado')
  assert.equal(gateway.reconciled.length, 1)
  assert.equal(gateway.reconciled[0][0], 'sub_asaas_old')
  assert.equal(gateway.reconciled[0][1].confirmedPaymentId, 'pay_pago')
  assert.deepEqual(gateway.cancelled, [])
  assert.deepEqual(gateway.created, [])
  assert.ok(!log.some((entry) => entry.table === 'saas_subscriptions' && entry.op !== 'select'))
})

test('sem conseguir conferir a tentativa anterior, não apaga nem abre outra', async () => {
  const subs = [{ id: 'sub-old', status: 'pending', provider: 'asaas', provider_subscription_id: 'sub_asaas_old' }]
  const { billing, gateway } = setup({
    school: { ...baseSchool, cnpj: '11222333000181' }, subs, paidCharges: { sub_asaas_old: new Error('rede') },
  })
  const result = await billing.subscriptionCheckout('professional')
  assert.equal(result.ok, false)
  assert.match(result.error, /conferir a tentativa anterior/)
  assert.deepEqual(gateway.cancelled, [])
  assert.deepEqual(gateway.created, [])
})

test('o adapter do Asaas usa um cliente por escola e manda o documento', async () => {
  const calls = []
  let existing = null
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = url.replace('https://api.asaas.com/v3', '')
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined })
    const json = (data) => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data) })
    if (method === 'GET' && path.startsWith('/customers')) return json({ data: existing ? [{ id: existing }] : [] })
    if (path.startsWith('/customers')) return json({ id: existing ?? 'cus_novo' })
    if (method === 'POST' && path === '/subscriptions') return json({ id: 'sub_1', status: 'ACTIVE', externalReference: null, nextDueDate: null })
    if (method === 'GET' && path.startsWith('/subscriptions/sub_1/payments')) return json({ data: [{ id: 'pay_1', invoiceUrl: 'https://asaas.test/i/1' }] })
    if (method === 'DELETE') return json({ id: 'sub_1', deleted: true })
    throw new Error(`chamada inesperada ${method} ${path}`)
  }
  const { asaasProvider } = load('../lib/payments/asaas.ts', { '@/lib/timezone': { dateInBR: () => '2026-12-30' } }, { fetch })
  const provider = asaasProvider('chave-falsa')
  const request = {
    schoolId: 'school-1', planType: 'professional', amount: 149,
    reason: 'Plano Profissional do Sonorum (Escola Lá Maior)', customerName: 'Escola Lá Maior',
    cpfCnpj: '11222333000181', payerEmail: 'dono@escola.test',
    externalReference: 'school-1:professional:sub:sub-new', backUrl: 'https://app.test/billing/retorno',
  }

  const created = await provider.createSubscription(request)
  assert.equal(created.initPoint, 'https://asaas.test/i/1')
  assert.equal(calls[0].path, '/customers?externalReference=school-1&limit=1')
  assert.deepEqual(calls[1], {
    method: 'POST', path: '/customers',
    body: { name: 'Escola Lá Maior', cpfCnpj: '11222333000181', email: 'dono@escola.test', externalReference: 'school-1' },
  })
  assert.equal(calls[2].body.customer, 'cus_novo')
  // Pix e cartão voltam sozinhos para o app depois de pagos.
  assert.deepEqual(calls[2].body.callback, { successUrl: 'https://app.test/billing/retorno', autoRedirect: true })

  calls.length = 0
  existing = 'cus_antigo'
  await provider.createSubscription(request)
  assert.equal(calls[1].method, 'PUT')
  assert.equal(calls[1].path, '/customers/cus_antigo')
  assert.equal(calls[1].body.cpfCnpj, '11222333000181')

  calls.length = 0
  await provider.cancelSubscription('sub_1')
  assert.deepEqual(calls[0], { method: 'DELETE', path: '/subscriptions/sub_1', body: undefined })
})

function asaasWith(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = url.replace('https://api.asaas.com/v3', '')
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    const reply = routes({ method, path, body })
    if (reply === undefined) throw new Error(`chamada inesperada ${method} ${path}`)
    const ok = reply.status === undefined
    return { ok, status: reply.status ?? 200, json: async () => reply.data, text: async () => JSON.stringify(reply.data) }
  }
  const { asaasProvider } = load('../lib/payments/asaas.ts', { '@/lib/timezone': { dateInBR: () => '2026-12-30' } }, { fetch, console: { warn: () => {} } })
  return { provider: asaasProvider('chave-falsa'), calls }
}

test('se a Asaas recusar o endereço de volta, a assinatura sai sem ele', async () => {
  const { provider, calls } = asaasWith(({ method, path, body }) => {
    if (path.startsWith('/customers')) return { data: method === 'GET' ? { data: [{ id: 'cus_1' }] } : { id: 'cus_1' } }
    if (method === 'POST' && path === '/subscriptions') {
      return body.callback ? { status: 400, data: { errors: [{ description: 'domínio não cadastrado' }] } } : { data: { id: 'sub_2', status: 'ACTIVE' } }
    }
    if (path.startsWith('/subscriptions/sub_2/payments')) return { data: { data: [{ id: 'pay_2', invoiceUrl: 'https://asaas.test/i/2' }] } }
  })
  const created = await provider.createSubscription({
    schoolId: 'school-1', amount: 149, reason: 'Plano', customerName: 'Escola', cpfCnpj: '11222333000181',
    externalReference: 'ref', backUrl: 'https://app.test/assinatura?pagamento=enviado',
  })
  assert.equal(created.subscriptionId, 'sub_2')
  assert.equal(created.initPoint, 'https://asaas.test/i/2')
  const posts = calls.filter((c) => c.method === 'POST' && c.path === '/subscriptions')
  assert.equal(posts.length, 2)
  assert.ok(posts[0].body.callback)
  assert.equal(posts[1].body.callback, undefined)
})

test('a cobrança atual paga é a que já venceu, não a do mês que vem', async () => {
  const payments = (list) => asaasWith(({ path }) => (path.startsWith('/subscriptions/sub_9/payments') ? { data: { data: list } } : undefined)).provider

  // Primeira cobrança paga; a do mês que vem já foi gerada e está em aberto.
  const firstPaid = payments([
    { id: 'pay_jan', status: 'PENDING', dueDate: '2027-01-30' },
    { id: 'pay_dez', status: 'RECEIVED', dueDate: '2026-12-28' },
  ])
  assert.equal(await firstPaid.paidCurrentSubscriptionCharge('sub_9'), 'pay_dez')

  // Mês atual atrasado: a cobrança antiga paga não libera.
  const overdue = payments([
    { id: 'pay_nov', status: 'CONFIRMED', dueDate: '2026-11-28' },
    { id: 'pay_dez', status: 'OVERDUE', dueDate: '2026-12-28' },
  ])
  assert.equal(await overdue.paidCurrentSubscriptionCharge('sub_9'), null)

  assert.equal(await payments([]).paidCurrentSubscriptionCharge('sub_9'), null)
})
