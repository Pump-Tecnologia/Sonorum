// Conta da escola no modelo BaaS: a escola não entra no Asaas. Envia os documentos,
// vê o saldo e saca pelo Sonorum. Roda contra o Asaas de mentira e um banco em memória.
// Rode com: node --test scripts/student-billing-baas.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { afterEach, beforeEach } from 'node:test'

import { PARENT_KEY, startFakeAsaas } from './support/fake-asaas.mjs'
import { createLoader } from './support/load-module.mjs'
import { createMemoryDb } from './support/memory-db.mjs'

const SCHOOL = randomUUID()
const CNPJ = '11222333000181'
const ACCOUNT = {
  personType: 'cnpj', name: 'Escola Teste', email: 'escola@teste.local', document: CNPJ, companyType: 'MEI',
  mobilePhone: '33999990000', incomeValue: 5000, postalCode: '35010000', address: 'Rua A', addressNumber: '1', province: 'Centro',
}
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])

let asaas
let db
let load
let impersonator
const realConsole = { error: console.error }

beforeEach(async () => {
  asaas = await startFakeAsaas()
  Object.assign(process.env, {
    ASAAS_API_BASE: asaas.url, ASAAS_API_KEY: PARENT_KEY, SECRETS_ENC_KEY: 'cd'.repeat(32),
    STUDENT_BILLING_ENABLED: 'true', NEXT_PUBLIC_APP_URL: 'https://app.teste.local',
  })
  db = createMemoryDb({
    schools: [{
      id: SCHOOL, asaas_status: 'none', asaas_account_id: null, updated_at: '2026-12-01T00:00:00.000Z',
      plan_type: 'professional', expiration_date: null, feature_overrides: { studentBilling: true },
    }],
    school_asaas_credentials: [],
  })
  impersonator = null
  load = createLoader({
    '@/lib/supabase/server': { createAdminClient: async () => db.client, createClient: async () => db.client },
    '@/lib/payments': { appBaseUrl: () => process.env.NEXT_PUBLIC_APP_URL },
    '@/lib/security/rate-limit': { rateLimit: async () => ({ ok: true }), RATE_LIMIT_MESSAGE: 'Muitas tentativas.' },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: 'admin', role: 'admin', schoolId: SCHOOL }) },
    '@/lib/actions/impersonate': { getImpersonatorId: async () => impersonator },
    '@/lib/auth/plan': {
      getPlanContext: async () => ({ features: load('@/lib/constants/plans').planFeatures('professional', school().feature_overrides) }),
      effectivePlanFeatures: (planType, _expiration, overrides) => load('@/lib/constants/plans').planFeatures(planType, overrides),
    },
    'next/cache': { revalidatePath: () => {} },
  })
  console.error = () => {}
})

afterEach(async () => {
  console.error = realConsole.error
  await asaas.close()
})

const rules = () => load('@/lib/payments/student-billing/rules')
const actions = () => load('@/lib/actions/student-billing')
const payouts = () => load('@/lib/payments/student-billing/payouts')
const school = () => db.tables.schools[0]
const subaccount = () => asaas.state.accounts[0]

async function openAccount({ approved = true } = {}) {
  assert.deepEqual(await load('@/lib/payments/student-billing/accounts').registerSchoolAccount(SCHOOL, ACCOUNT), { ok: true })
  if (approved) {
    subaccount().general = 'APPROVED'
    await load('@/lib/payments/student-billing/accounts').refreshAccountStatus(SCHOOL)
  }
}

function form(values) {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

const pdfFile = (name = 'contrato.pdf') => new File([PDF], name, { type: 'application/pdf' })
const sendDocument = (documentId, file = pdfFile()) => actions().sendBillingDocument({ ok: false }, form({ documentId, file }))
const payout = (value) => actions().requestBillingPayout({ ok: false }, form({ value }))

// ── Regras ───────────────────────────────────────────────────────────────────

test('saque só vai para a chave CPF/CNPJ válida do titular', () => {
  assert.deepEqual(rules().holderPixKey('11.222.333/0001-81'), { key: CNPJ, type: 'CNPJ' })
  assert.deepEqual(rules().holderPixKey('529.982.247-25'), { key: '52998224725', type: 'CPF' })
  assert.equal(rules().holderPixKey('***.982.247-**'), null)
  assert.equal(rules().holderPixKey('11222333000100'), null)
  assert.equal(rules().maskedDocument(CNPJ), '11.***.***/0001-81')
  assert.equal(rules().maskedDocument('52998224725'), '***.982.247-**')
})

test('valor do saque aceita o jeito brasileiro de escrever', () => {
  const cases = { '150': 150, '150,5': 150.5, '1.234,56': 1234.56, '1234.56': 1234.56, '1.234': 1234, 'R$ 80,00': 80 }
  for (const [text, value] of Object.entries(cases)) assert.equal(rules().parseAmount(text), value, text)
  for (const text of ['0', '-10', 'abc', '1,234', '10,999', '']) assert.equal(rules().parseAmount(text), null, text)
})

// ── Documentos ───────────────────────────────────────────────────────────────

test('documento sem link vai pelo Sonorum, com o tipo que o Asaas pediu', async () => {
  await openAccount({ approved: false })
  asaas.state.documents.push({ id: 'grp_1', status: 'NOT_SENT', type: 'SOCIAL_CONTRACT', title: 'Contrato social' })
  assert.deepEqual(await sendDocument('grp_1'), { ok: true })
  const [upload] = asaas.calls('POST /myAccount/documents/grp_1')
  assert.equal(upload.body.fields.type, 'SOCIAL_CONTRACT')
  assert.equal(upload.body.hasFile, true)
  assert.equal(asaas.state.documents[0].status, 'PENDING')
})

test('documento com link do Asaas (selfie) não aceita arquivo por aqui', async () => {
  await openAccount({ approved: false })
  asaas.state.documents.push({ id: 'grp_2', status: 'NOT_SENT', type: 'IDENTIFICATION_SELFIE', title: 'Selfie', onboardingUrl: 'https://cadastro.io/x' })
  const result = await sendDocument('grp_2')
  assert.equal(result.ok, false)
  assert.equal(asaas.calls('POST /myAccount/documents/grp_2').length, 0)
})

test('arquivo que não é PDF, JPG ou PNG de verdade é recusado antes do Asaas', async () => {
  await openAccount({ approved: false })
  asaas.state.documents.push({ id: 'grp_3', status: 'NOT_SENT', type: 'SOCIAL_CONTRACT', title: 'Contrato social' })
  const fake = new File([new TextEncoder().encode('não sou pdf')], 'contrato.pdf', { type: 'application/pdf' })
  assert.deepEqual(await sendDocument('grp_3', fake), { ok: false, error: 'Envie em PDF, JPG ou PNG.' })
  assert.equal(asaas.calls('POST /myAccount/documents/grp_3').length, 0)
})

test('no modo “Entrar como”, o suporte não envia documento nem pede saque', async () => {
  await openAccount()
  subaccount().balance = 100
  asaas.state.documents.push({ id: 'grp_4', status: 'NOT_SENT', type: 'SOCIAL_CONTRACT', title: 'Contrato social' })
  impersonator = 'superadmin'
  assert.match((await sendDocument('grp_4')).error, /Entrar como/)
  assert.match((await payout('50')).error, /Entrar como/)
  assert.equal(asaas.state.transfers.length, 0)
})

// ── Saldo e saque ────────────────────────────────────────────────────────────

test('saque vai por Pix para o CNPJ do titular e aparece na lista', async () => {
  await openAccount()
  subaccount().balance = 500
  assert.deepEqual(await payout('200,00'), { ok: true })
  const [request] = asaas.calls('POST /transfers')
  assert.deepEqual(
    { value: request.body.value, key: request.body.pixAddressKey, type: request.body.pixAddressKeyType },
    { value: 200, key: CNPJ, type: 'CNPJ' },
  )
  const summary = await payouts().getPayoutSummary(SCHOOL)
  assert.equal(summary.balance, 300)
  assert.equal(summary.destination, '11.***.***/0001-81')
  assert.deepEqual(summary.transfers.map((item) => [item.value, item.status]), [[200, 'PENDING']])
})

test('saque acima do saldo mostra o saldo e não chama o Asaas', async () => {
  await openAccount()
  subaccount().balance = 80
  assert.deepEqual(await payout('100'), { ok: false, error: 'O saldo disponível é R$\u00a080,00.' })
  assert.equal(asaas.calls('POST /transfers').length, 0)
})

test('recusa do Asaas (chave Pix inexistente) volta com o motivo', async () => {
  await openAccount()
  Object.assign(subaccount(), { balance: 100, missingPixKey: true })
  assert.deepEqual(await payout('50'), { ok: false, error: 'Chave Pix não encontrada.' })
})

test('Asaas que falha depois de pedir o saque não convida a pedir de novo', async () => {
  await openAccount()
  subaccount().balance = 100
  asaas.state.failures.push({ match: 'POST /transfers', status: 503, afterWork: true })
  const result = await payout('50')
  assert.equal(result.ok, false)
  assert.match(result.error, /Confira a lista de saques/)
  assert.equal(asaas.state.transfers.length, 1)
})

test('valor inválido, conta em análise ou escola não liberada não sacam', async () => {
  await openAccount({ approved: false })
  subaccount().balance = 100
  assert.deepEqual((await payout('abc')).fieldErrors, { value: 'Informe um valor, por exemplo 150,00.' })
  assert.deepEqual(await payout('50'), { ok: false, error: 'A conta ainda não foi aprovada.' })
  school().feature_overrides = null
  assert.deepEqual(await payout('50'), { ok: false, error: 'Acesso negado.' })
  assert.equal(asaas.state.transfers.length, 0)
})
