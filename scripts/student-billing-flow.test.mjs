// Fluxo completo da cobrança pelo Asaas contra um servidor de mentira e um banco em
// memória: conta da escola, quem paga, emissão, webhook, baixa à mão e conferência.
// Rode com: node --test scripts/student-billing-flow.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { afterEach, beforeEach } from 'node:test'

import { PARENT_KEY, startFakeAsaas } from './support/fake-asaas.mjs'
import { createLoader } from './support/load-module.mjs'
import { createMemoryDb } from './support/memory-db.mjs'

const SCHOOL = randomUUID()
const OTHER_SCHOOL = randomUUID()
const STUDENT = randomUUID()
const CPF = '52998224725'
const TODAY = '2026-12-15'
const OLD = '2026-12-01T00:00:00.000Z'
const ACCOUNT = {
  personType: 'cnpj', name: 'Escola Teste', email: 'escola@teste.local', document: '11222333000181', companyType: 'MEI',
  mobilePhone: '33999990000', incomeValue: 5000, postalCode: '35010000', address: 'Rua A', addressNumber: '1', province: 'Centro',
}

let asaas
let db
let load
let notices
const realConsole = { error: console.error, warn: console.warn }

beforeEach(async () => {
  asaas = await startFakeAsaas()
  Object.assign(process.env, {
    ASAAS_API_BASE: asaas.url, ASAAS_API_KEY: PARENT_KEY, SECRETS_ENC_KEY: 'ab'.repeat(32),
    STUDENT_BILLING_ENABLED: 'true', NEXT_PUBLIC_APP_URL: 'https://app.teste.local',
  })
  db = createMemoryDb({
    schools: [SCHOOL, OTHER_SCHOOL].map((id) => ({
      id, asaas_status: 'none', asaas_account_id: null, updated_at: OLD,
      plan_type: 'professional', expiration_date: null, feature_overrides: { studentBilling: true },
    })),
    charges: [], student_payers: [], school_asaas_credentials: [], enrollments: [],
  })
  notices = []
  load = createLoader({
    '@/lib/supabase/server': { createAdminClient: async () => db.client, createClient: async () => db.client },
    '@/lib/notifications/notify': { notify: async (event, studentId, payload) => { notices.push({ event, studentId, payload }) } },
    '@/lib/timezone': { dateInBR: () => TODAY, brMonthBounds: () => null, isValidCalendarDate: () => true },
    '@/lib/payments': { appBaseUrl: () => process.env.NEXT_PUBLIC_APP_URL },
    '@/lib/security/rate-limit': { clientIp: async () => '127.0.0.1', rateLimit: async () => ({ ok: true }) },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: 'admin', role: 'admin', schoolId: SCHOOL }) },
    '@/lib/auth/plan': {
      getPlanContext: async () => ({ features: { financial: true, studentBilling: true } }),
      effectivePlanFeatures: (planType, _expiration, overrides) => load('@/lib/constants/plans').planFeatures(planType, overrides),
    },
    'next/cache': { revalidatePath: () => {} },
    'next/server': { NextResponse: { json: (data, init) => ({ status: init?.status ?? 200, data }) } },
  })
  console.error = () => {}
  console.warn = () => {}
})

afterEach(async () => {
  Object.assign(console, realConsole)
  await asaas.close()
})

const accounts = () => load('@/lib/payments/student-billing/accounts')
const charges = () => load('@/lib/payments/student-billing/charges')
const payers = () => load('@/lib/payments/student-billing/payers')
const school = (id = SCHOOL) => db.tables.schools.find((row) => row.id === id)
const chargeRow = (id) => db.tables.charges.find((row) => row.id === id)
const gatewayPayment = (id) => asaas.state.payments.find((row) => row.id === id)

function addCharge(values = {}) {
  const row = {
    id: randomUUID(), school_id: SCHOOL, amount: 250, early_pay_amount: 230, due_date: '2026-12-20', status: 'pending', description: null,
    student_id: null, enrollment: { student_id: STUDENT, plan: { name: 'Violão' } }, asaas_charge_id: null, asaas_status: null,
    asaas_invoice_url: null, paid_amount: null, updated_at: OLD, ...values,
  }
  db.tables.charges.push(row)
  return row.id
}

async function activeSchool() {
  assert.deepEqual(await accounts().registerSchoolAccount(SCHOOL, ACCOUNT), { ok: true })
  asaas.state.accounts[0].general = 'APPROVED'
  assert.equal(await accounts().refreshAccountStatus(SCHOOL), 'active')
  const saved = await payers().savePayer(SCHOOL, { studentId: STUDENT, name: 'Ana Souza', document: CPF, email: '' })
  assert.deepEqual(saved, { ok: true })
}

async function emitted(values) {
  await activeSchool()
  const id = addCharge(values)
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 1)
  return id
}

function webhook(schoolId, body, token) {
  const { POST } = load('@/app/api/webhooks/asaas/[schoolId]/route')
  const { schoolWebhookToken } = load('@/lib/payments/student-billing/config')
  const headers = new Headers({ 'asaas-access-token': token ?? schoolWebhookToken(schoolId) })
  return POST({ headers, json: async () => body }, { params: Promise.resolve({ schoolId }) })
}
const paymentEvent = (id, event = 'PAYMENT_RECEIVED') => ({ id: 'evt_1', event, payment: { id, value: 1, status: 'RECEIVED' } })

// ── Conta da escola ──────────────────────────────────────────────────────────

test('abre a subconta com o webhook da escola e guarda a chave cifrada', async () => {
  assert.deepEqual(await accounts().registerSchoolAccount(SCHOOL, ACCOUNT), { ok: true })
  const [request] = asaas.calls('POST /accounts')
  assert.equal(request.body.companyType, 'MEI')
  assert.equal('birthDate' in request.body, false)
  const [hook] = request.body.webhooks
  assert.equal(hook.url, `https://app.teste.local/api/webhooks/asaas/${SCHOOL}`)
  assert.ok(hook.authToken.length >= 32)
  assert.equal(school().asaas_status, 'pending')
  const stored = db.tables.school_asaas_credentials[0].api_key_enc
  const plain = asaas.state.accounts[0].apiKey
  assert.equal(stored.includes(plain), false)
  assert.equal(await accounts().getSchoolApiKey(SCHOOL), plain)
})

test('dois envios ao mesmo tempo abrem uma conta só', async () => {
  const results = await Promise.all([1, 2].map(() => accounts().registerSchoolAccount(SCHOOL, ACCOUNT)))
  assert.equal(results.filter((result) => result.ok).length, 1)
  assert.equal(asaas.state.accounts.length, 1)
})

test('recusa do Asaas volta para a escola com o motivo e deixa tentar de novo', async () => {
  asaas.state.failures.push({ match: 'POST /accounts', status: 400, body: { errors: [{ code: 'x', description: 'CEP inválido.' }] } })
  assert.deepEqual(await accounts().registerSchoolAccount(SCHOOL, ACCOUNT), { ok: false, error: 'CEP inválido.' })
  assert.equal(school().asaas_status, 'none')
  assert.deepEqual(await accounts().registerSchoolAccount(SCHOOL, ACCOUNT), { ok: true })
})

test('sem a chave de cifrar, nem chama o Asaas', async () => {
  delete process.env.SECRETS_ENC_KEY
  await assert.rejects(accounts().registerSchoolAccount(SCHOOL, ACCOUNT))
  assert.equal(asaas.state.requests.length, 0)
  assert.equal(school().asaas_status, 'none')
})

// ── Quem paga ────────────────────────────────────────────────────────────────

test('CPF de quem paga vai para o Asaas e não fica no banco', async () => {
  await activeSchool()
  assert.equal(asaas.state.customers[0].cpfCnpj, CPF)
  assert.equal(asaas.state.customers[0].notificationDisabled, true)
  assert.equal(JSON.stringify(db.tables.student_payers).includes(CPF), false)
  assert.equal(db.tables.student_payers[0].doc_hint, '725')
})

test('editar quem paga sem o CPF mantém o cliente e o documento', async () => {
  await activeSchool()
  await payers().savePayer(SCHOOL, { studentId: STUDENT, name: 'Ana S. Lima', document: '', email: '' })
  assert.equal(asaas.state.customers.length, 1)
  assert.equal(asaas.state.customers[0].name, 'Ana S. Lima')
  assert.equal(asaas.state.customers[0].cpfCnpj, CPF)
  assert.equal(db.tables.student_payers[0].doc_hint, '725')
})

// ── Emissão ──────────────────────────────────────────────────────────────────

test('emite a cobrança com desconto e guarda o link', async () => {
  const id = await emitted()
  const payment = gatewayPayment(chargeRow(id).asaas_charge_id)
  assert.equal(payment.value, 250)
  assert.deepEqual(payment.discount, { value: 20, dueDateLimitDays: 0, type: 'FIXED' })
  assert.equal(payment.externalReference, id)
  assert.equal(chargeRow(id).asaas_status, 'PENDING')
  assert.match(chargeRow(id).asaas_invoice_url, /^https:\/\/www\.asaas\.com\//)
})

test('não emite desligada, sem aprovação ou sem quem paga', async () => {
  await activeSchool()
  const id = addCharge()
  const orphan = addCharge({ enrollment: { student_id: randomUUID(), plan: null } })
  assert.equal((await charges().sendCharges(SCHOOL, [orphan])).withoutPayer, 1)
  process.env.STUDENT_BILLING_ENABLED = 'false'
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 0)
  process.env.STUDENT_BILLING_ENABLED = 'true'
  school().asaas_status = 'pending'
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 0)
  assert.equal(asaas.state.payments.length, 0)
})

test('sem STUDENT_BILLING_ENABLED, as actions da cobrança recusam e nada vai ao Asaas', async () => {
  delete process.env.STUDENT_BILLING_ENABLED
  const actions = load('@/lib/actions/student-billing')
  const form = new FormData()
  for (const [key, value] of Object.entries({ ...ACCOUNT, consent: 'on', studentId: STUDENT, payerName: 'Ana', payerDocument: CPF, chargeId: randomUUID() })) {
    form.set(key, String(value))
  }
  const denied = { ok: false, error: 'Acesso negado.' }
  assert.deepEqual(await actions.registerBillingAccount({ ok: false }, form), denied)
  assert.deepEqual(await actions.refreshBillingAccount(), denied)
  assert.deepEqual(await actions.saveStudentPayer({ ok: false }, form), denied)
  assert.deepEqual(await actions.emitCharge({ ok: false }, form), denied)
  assert.equal(asaas.state.accounts.length, 0)
  assert.equal(asaas.calls('POST /customers').length, 0)
})

test('escola que o superadmin não liberou não emite, mesmo com a conta aprovada', async () => {
  await activeSchool()
  const id = addCharge()
  school().feature_overrides = null
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 0)
  assert.equal(asaas.calls('POST /payments').length, 0)
  assert.equal((await accounts().getBillingAccount(SCHOOL)).enabled, false)
})

test('não emite a cobrança de outra escola', async () => {
  await activeSchool()
  const id = addCharge({ school_id: OTHER_SCHOOL })
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 0)
  assert.equal(asaas.state.payments.length, 0)
})

test('dois envios ao mesmo tempo criam um pagamento só', async () => {
  await activeSchool()
  const id = addCharge()
  await Promise.all([1, 2, 3].map(() => charges().sendCharges(SCHOOL, [id])))
  assert.equal(asaas.state.payments.length, 1)
})

test('envio sem resposta que criou o pagamento é reencontrado, não duplicado', async () => {
  await activeSchool()
  const id = addCharge()
  asaas.state.failures.push({ match: 'POST /payments', status: 503, afterWork: true })
  assert.equal((await charges().sendCharges(SCHOOL, [id])).failed, 1)
  assert.equal(chargeRow(id).asaas_status, 'UNCONFIRMED')
  assert.equal((await charges().sendCharges(SCHOOL, [id])).sent, 1)
  assert.equal(asaas.state.payments.length, 1)
  assert.equal(chargeRow(id).asaas_charge_id, asaas.state.payments[0].id)
})

test('quem leu a cobrança antes de um envio sem resposta não cria outro pagamento', async () => {
  await activeSchool()
  const id = addCharge()
  asaas.state.failures.push({ match: 'POST /payments', status: 503, afterWork: true })
  // O segundo pedido lê a cobrança limpa e só tenta reservar depois que o primeiro falhou.
  const lateClient = { from: (table) => db.client.from(table) }
  let release
  const firstDone = new Promise((done) => { release = done })
  const late = createLoader({
    '@/lib/supabase/server': { createAdminClient: async () => lateClient },
    '@/lib/notifications/notify': { notify: async () => {} },
    '@/lib/timezone': { dateInBR: () => TODAY },
    '@/lib/payments': { appBaseUrl: () => process.env.NEXT_PUBLIC_APP_URL },
  })('@/lib/payments/student-billing/charges')
  lateClient.from = (table) => {
    const query = db.client.from(table)
    if (table !== 'student_payers') return query
    const run = query.run.bind(query)
    query.then = (resolve, reject) => firstDone.then(run).then(resolve, reject)
    return query
  }
  const second = late.sendCharges(SCHOOL, [id])
  await new Promise((done) => setTimeout(done, 50))
  await charges().sendCharges(SCHOOL, [id])
  release()
  await second
  assert.equal(asaas.state.payments.length, 1)
})

test('recusa do Asaas na emissão mostra o motivo e libera a cobrança', async () => {
  await activeSchool()
  const id = addCharge()
  asaas.state.failures.push({ match: 'POST /payments', status: 400, body: { errors: [{ code: 'x', description: 'Valor abaixo do mínimo.' }] } })
  const summary = await charges().sendCharges(SCHOOL, [id])
  assert.equal(summary.error, 'Valor abaixo do mínimo.')
  assert.equal(chargeRow(id).asaas_status, null)
})

// ── Webhook ──────────────────────────────────────────────────────────────────

test('pagamento recebido dá a baixa com o valor do Asaas, não o do aviso', async () => {
  const id = await emitted()
  const paymentId = chargeRow(id).asaas_charge_id
  Object.assign(gatewayPayment(paymentId), { status: 'RECEIVED', value: 230, originalValue: 250, billingType: 'PIX', clientPaymentDate: TODAY })
  assert.equal((await webhook(SCHOOL, paymentEvent(paymentId))).status, 200)
  assert.equal(chargeRow(id).status, 'paid')
  assert.equal(chargeRow(id).paid_amount, 230)
  assert.equal(chargeRow(id).payment_method, 'Pix')
  assert.deepEqual(notices.map((notice) => [notice.event, notice.studentId]), [['charge.paid', STUDENT]])

  await webhook(SCHOOL, paymentEvent(paymentId))
  assert.equal(notices.length, 1)
})

test('aviso falso de pagamento não muda nada', async () => {
  const id = await emitted()
  await webhook(SCHOOL, paymentEvent(chargeRow(id).asaas_charge_id))
  assert.equal(chargeRow(id).status, 'pending')
})

test('webhook recusa token errado, de outra escola e vazio', async () => {
  const { schoolWebhookToken } = load('@/lib/payments/student-billing/config')
  for (const token of ['errado', schoolWebhookToken(OTHER_SCHOOL), '']) {
    assert.equal((await webhook(SCHOOL, paymentEvent('pay_1'), token)).status, 401)
  }
  assert.equal((await webhook('nao-e-uuid', paymentEvent('pay_1'))).status, 401)
  delete process.env.SECRETS_ENC_KEY
  assert.equal((await webhook(SCHOOL, paymentEvent('pay_1'), 'x')).status, 401)
})

test('pagamento de uma escola não baixa a cobrança de outra', async () => {
  const id = await emitted()
  const stranger = addCharge({ school_id: OTHER_SCHOOL })
  Object.assign(gatewayPayment(chargeRow(id).asaas_charge_id), { status: 'RECEIVED', externalReference: stranger })
  chargeRow(id).asaas_charge_id = null
  await webhook(SCHOOL, paymentEvent(asaas.state.payments[0].id))
  assert.equal(chargeRow(stranger).status, 'pending')
})

test('Asaas fora do ar responde 500 para o aviso ser repetido', async () => {
  const id = await emitted()
  asaas.state.failures.push({ match: 'GET /payments/', status: 503 })
  assert.equal((await webhook(SCHOOL, paymentEvent(chargeRow(id).asaas_charge_id))).status, 500)
})

test('corpo estranho é ignorado sem erro', async () => {
  for (const body of [null, {}, { event: 1 }, { event: 'PAYMENT_RECEIVED', payment: { id: '../accounts' } }, { event: 'OUTRO' }]) {
    const response = await webhook(SCHOOL, body)
    assert.equal(response.status, 200)
    assert.deepEqual(response.data, { ignored: true })
  }
})

test('aprovação da conta chega pelo webhook', async () => {
  await accounts().registerSchoolAccount(SCHOOL, ACCOUNT)
  asaas.state.accounts[0].general = 'APPROVED'
  await webhook(SCHOOL, { event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED' })
  assert.equal(school().asaas_status, 'active')
})

test('estorno cancela a cobrança e remoção no painel do Asaas libera a emissão', async () => {
  const refunded = await emitted()
  const paymentId = chargeRow(refunded).asaas_charge_id
  gatewayPayment(paymentId).status = 'RECEIVED'
  await webhook(SCHOOL, paymentEvent(paymentId))
  gatewayPayment(paymentId).status = 'REFUNDED'
  await webhook(SCHOOL, paymentEvent(paymentId, 'PAYMENT_REFUNDED'))
  assert.equal(chargeRow(refunded).status, 'cancelled')

  const removed = addCharge()
  await charges().sendCharges(SCHOOL, [removed])
  const removedPayment = chargeRow(removed).asaas_charge_id
  gatewayPayment(removedPayment).deleted = true
  await webhook(SCHOOL, paymentEvent(removedPayment, 'PAYMENT_DELETED'))
  assert.equal(chargeRow(removed).asaas_charge_id, null)
  assert.equal(chargeRow(removed).status, 'pending')
})

// ── Baixa à mão ──────────────────────────────────────────────────────────────

test('baixa à mão encerra no Asaas e o aviso de remoção não desfaz', async () => {
  const id = await emitted()
  const paymentId = chargeRow(id).asaas_charge_id
  assert.equal(await charges().closeGatewayPayment(SCHOOL, id, paymentId), 'closed')
  chargeRow(id).status = 'paid'
  assert.equal(gatewayPayment(paymentId).deleted, true)
  await webhook(SCHOOL, paymentEvent(paymentId, 'PAYMENT_DELETED'))
  assert.equal(chargeRow(id).status, 'paid')
})

test('se já foi paga no Asaas, vale a baixa de lá', async () => {
  const id = await emitted()
  const paymentId = chargeRow(id).asaas_charge_id
  Object.assign(gatewayPayment(paymentId), { status: 'CONFIRMED', billingType: 'CREDIT_CARD', clientPaymentDate: '2026-12-14' })
  assert.equal(await charges().closeGatewayPayment(SCHOOL, id, paymentId), 'paid')
  assert.equal(chargeRow(id).payment_method, 'Cartão')
  assert.equal(chargeRow(id).paid_at, '2026-12-14T12:00:00-03:00')
  assert.equal(gatewayPayment(paymentId).deleted, false)
})

const changeStatus = (chargeId, status) => {
  const form = new FormData()
  form.set('chargeId', chargeId)
  form.set('status', status)
  form.set('paymentMethod', 'Dinheiro')
  return load('@/lib/actions/charges').updateChargeStatus({ ok: true }, form)
}

test('sem resposta do Asaas, a baixa à mão não é feita e o motivo aparece', async () => {
  const id = await emitted()
  asaas.state.failures.push({ match: 'DELETE /payments/', status: 503 })
  assert.match((await changeStatus(id, 'paid')).error, /Tente de novo/)
  assert.equal(chargeRow(id).status, 'pending')
  assert.equal((await changeStatus(id, 'paid')).ok, true)
  assert.equal(chargeRow(id).status, 'paid')
  assert.equal(chargeRow(id).payment_method, 'Dinheiro')
  assert.equal(asaas.state.payments[0].deleted, true)
})

test('baixa à mão de cobrança já paga no Asaas fica com o pagamento de lá e avisa', async () => {
  const id = await emitted()
  Object.assign(gatewayPayment(chargeRow(id).asaas_charge_id), { status: 'RECEIVED', billingType: 'PIX', clientPaymentDate: '2026-12-14' })
  const result = await changeStatus(id, 'paid')
  assert.equal(result.ok, true)
  assert.match(result.message, /já tinha pagado pelo recebimento automático/)
  assert.equal(chargeRow(id).payment_method, 'Pix')
  assert.equal(chargeRow(id).asaas_status, 'RECEIVED')
})

test('cobrança paga pelo Asaas não muda de status à mão', async () => {
  const id = await emitted()
  gatewayPayment(chargeRow(id).asaas_charge_id).status = 'RECEIVED'
  await webhook(SCHOOL, paymentEvent(chargeRow(id).asaas_charge_id))
  assert.equal(chargeRow(id).status, 'paid')
  const result = await changeStatus(id, 'pending')
  assert.equal(result.ok, false)
  assert.match(result.error, /estorno/)
  assert.equal(chargeRow(id).status, 'paid')
})

test('baixa à mão encontra e encerra o envio que ficou sem resposta', async () => {
  await activeSchool()
  const id = addCharge()
  asaas.state.failures.push({ match: 'POST /payments', status: 503, afterWork: true })
  await charges().sendCharges(SCHOOL, [id])
  assert.equal((await changeStatus(id, 'paid')).ok, true)
  assert.equal(asaas.state.payments[0].deleted, true)
  assert.equal(chargeRow(id).asaas_status, null)
})

test('pagamento em dobro fica marcado e o estorno mantém a baixa à mão', async () => {
  const id = await emitted()
  const paymentId = chargeRow(id).asaas_charge_id
  Object.assign(chargeRow(id), { status: 'paid', payment_method: 'Dinheiro', asaas_charge_id: null, asaas_status: null })
  gatewayPayment(paymentId).status = 'RECEIVED'
  await webhook(SCHOOL, paymentEvent(paymentId))
  assert.equal(chargeRow(id).asaas_status, 'DUPLICATED')
  assert.equal(chargeRow(id).payment_method, 'Dinheiro')
  assert.match((await changeStatus(id, 'pending')).error, /Devolva/)

  gatewayPayment(paymentId).status = 'REFUNDED'
  await webhook(SCHOOL, paymentEvent(paymentId, 'PAYMENT_REFUNDED'))
  assert.equal(chargeRow(id).status, 'paid')
  assert.equal(chargeRow(id).asaas_status, null)
})

test('segundo pagamento da mesma cobrança não troca o primeiro', async () => {
  const id = await emitted()
  const first = chargeRow(id).asaas_charge_id
  gatewayPayment(first).status = 'RECEIVED'
  await webhook(SCHOOL, paymentEvent(first))
  const extra = { ...gatewayPayment(first), id: 'pay_extra' }
  asaas.state.payments.push(extra)
  await webhook(SCHOOL, paymentEvent('pay_extra'))
  assert.equal(chargeRow(id).asaas_charge_id, first)
  assert.equal(chargeRow(id).asaas_status, 'RECEIVED')
})

test('apagar o aluno encerra as cobranças abertas dele no Asaas', async () => {
  db.tables.enrollments.push({ id: 'e1', student_id: STUDENT })
  const id = await emitted({ enrollment_id: 'e1' })
  const loose = addCharge({ enrollment: null, student_id: STUDENT })
  const other = addCharge({ enrollment_id: 'e2' })
  await charges().sendCharges(SCHOOL, [loose, other])
  await charges().closeStudentPayments(STUDENT)
  const isDeleted = (chargeId) => asaas.state.payments.find((payment) => payment.externalReference === chargeId).deleted
  assert.deepEqual([id, loose, other].map(isDeleted), [true, true, false])
})

// ── Conferência diária ───────────────────────────────────────────────────────

test('conferência baixa o aviso perdido, encerra o resolvido e refaz o envio parado', async () => {
  const lost = await emitted()
  gatewayPayment(chargeRow(lost).asaas_charge_id).status = 'RECEIVED'

  const settled = addCharge()
  await charges().sendCharges(SCHOOL, [settled])
  const settledPayment = chargeRow(settled).asaas_charge_id
  chargeRow(settled).status = 'paid'

  const stuck = addCharge({ asaas_status: 'SENDING' })

  const ghost = addCharge()
  asaas.state.failures.push({ match: 'POST /payments', status: 503, afterWork: true })
  await charges().sendCharges(SCHOOL, [ghost])
  const ghostPayment = asaas.state.payments.find((payment) => payment.externalReference === ghost)
  chargeRow(ghost).status = 'cancelled'

  // A conferência só olha o que mudou antes de ela começar.
  for (const row of db.tables.charges) row.updated_at = OLD
  const summary = await charges().syncOpenCharges()
  assert.deepEqual(summary, { checked: 4, paid: 1, closed: 2, resent: 1, failed: 0 })
  assert.equal(chargeRow(lost).status, 'paid')
  assert.equal(gatewayPayment(settledPayment).deleted, true)
  assert.ok(chargeRow(stuck).asaas_charge_id)
  assert.equal(ghostPayment.deleted, true)
  assert.equal(chargeRow(ghost).asaas_status, null)
})

test('cobranças que falham não impedem a conferência das outras', async () => {
  const id = await emitted()
  gatewayPayment(chargeRow(id).asaas_charge_id).status = 'RECEIVED'
  chargeRow(id).updated_at = '2026-12-02T00:00:00.000Z'
  for (let i = 0; i < 12; i++) addCharge({ asaas_status: 'PENDING', asaas_charge_id: `pay_sumiu_${i}` })
  const summary = await charges().syncOpenCharges()
  assert.equal(summary.checked, 13)
  assert.equal(chargeRow(id).status, 'paid')
})
