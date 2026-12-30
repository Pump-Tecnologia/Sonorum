// Regras puras e validação dos formulários da cobrança pelo Asaas.
// Rode com: node --test scripts/student-billing-rules.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoader } from './support/load-module.mjs'

const load = createLoader()
const rules = load('@/lib/payments/student-billing/rules')
const { schoolAccountSchema, payerSchema } = load('@/lib/payments/student-billing/schema')

const CHARGE = { id: 'c1', amount: 250, earlyPayAmount: 230, dueDate: '2026-12-20', description: 'Violão' }

test('valida CPF, CNPJ numérico e CNPJ com letras', () => {
  assert.equal(rules.isValidDocument(rules.normalizeDocument('529.982.247-25')), true)
  assert.equal(rules.isValidDocument(rules.normalizeDocument('529.982.247-26')), false)
  assert.equal(rules.isValidDocument('11111111111'), false)
  assert.equal(rules.isValidDocument(rules.normalizeDocument('11.222.333/0001-81')), true)
  assert.equal(rules.isValidDocument(rules.normalizeDocument('12.abc.345/01de-35')), true)
  assert.equal(rules.isValidDocument(rules.normalizeDocument('12.ABC.345/01DE-36')), false)
})

test('desconto de pontualidade vai para o Asaas valendo até o vencimento', () => {
  const draft = rules.paymentDraft(CHARGE, 'cus_1', '2026-12-15')
  assert.equal(draft.value, 250)
  assert.equal(draft.dueDate, '2026-12-20')
  assert.deepEqual(draft.discount, { value: 20, dueDateLimitDays: 0, type: 'FIXED' })
  assert.equal(draft.externalReference, 'c1')
})

test('cobrança vencida sai com vencimento hoje e sem desconto', () => {
  const draft = rules.paymentDraft(CHARGE, 'cus_1', '2026-12-21')
  assert.equal(draft.dueDate, '2026-12-21')
  assert.equal(draft.discount, undefined)
})

test('desconto não sofre erro de arredondamento', () => {
  const draft = rules.paymentDraft({ ...CHARGE, amount: 100.1, earlyPayAmount: 90.2 }, 'cus_1', '2026-12-15')
  assert.equal(draft.discount.value, 9.9)
})

test('valor recebido respeita o desconto nas duas formas de resposta do Asaas', () => {
  const inTime = { clientPaymentDate: '2026-12-18' }
  assert.equal(rules.receivedAmount({ value: 230, originalValue: 250, ...inTime }, CHARGE, '2026-12-18'), 230)
  assert.equal(rules.receivedAmount({ value: 250, originalValue: null, ...inTime }, CHARGE, '2026-12-18'), 230)
  assert.equal(rules.receivedAmount({ value: 250, originalValue: null, clientPaymentDate: '2026-12-22' }, CHARGE, '2026-12-22'), 250)
})

test('status do Asaas vira o resultado certo', () => {
  assert.equal(rules.paymentOutcome({ status: 'CONFIRMED', deleted: false }), 'paid')
  assert.equal(rules.paymentOutcome({ status: 'RECEIVED', deleted: true }), 'paid')
  assert.equal(rules.paymentOutcome({ status: 'PENDING', deleted: true }), 'deleted')
  assert.equal(rules.paymentOutcome({ status: 'REFUNDED', deleted: false }), 'refunded')
  assert.equal(rules.paymentOutcome({ status: 'CHARGEBACK_REQUESTED', deleted: false }), 'open')
})

test('link de pagamento só aceita https do Asaas', () => {
  assert.equal(rules.safeAsaasUrl('https://www.asaas.com/i/1'), 'https://www.asaas.com/i/1')
  for (const bad of ['http://www.asaas.com/i/1', 'https://asaas.com.golpe.com/i', 'https://notasaas.com/i', 'javascript:alert(1)', null]) {
    assert.equal(rules.safeAsaasUrl(bad), null)
  }
})

const ACCOUNT = {
  personType: 'cnpj', name: 'Escola Teste', email: 'escola@teste.local', document: '11.222.333/0001-81', companyType: 'MEI',
  mobilePhone: '(33) 99999-0000', incomeValue: 'R$ 5.000,50', postalCode: '35010-000', address: 'Rua A', addressNumber: '1', province: 'Centro',
}

test('cadastro da escola normaliza os campos', () => {
  const data = schoolAccountSchema.parse(ACCOUNT)
  assert.equal(data.document, '11222333000181')
  assert.equal(data.mobilePhone, '33999990000')
  assert.equal(data.incomeValue, 5000.5)
  assert.equal(data.postalCode, '35010000')
  assert.equal(schoolAccountSchema.parse({ ...ACCOUNT, incomeValue: '5.000' }).incomeValue, 5000)
  assert.equal(schoolAccountSchema.parse({ ...ACCOUNT, incomeValue: '5000.50' }).incomeValue, 5000.5)
})

test('cadastro da escola exige o dado de cada tipo de pessoa', () => {
  const errors = (input) => Object.keys(schoolAccountSchema.safeParse(input).error?.flatten().fieldErrors ?? {})
  assert.deepEqual(errors({ ...ACCOUNT, companyType: '' }), ['companyType'])
  assert.deepEqual(errors({ ...ACCOUNT, incomeValue: '' }), ['incomeValue'])
  const person = { ...ACCOUNT, personType: 'cpf', document: '529.982.247-25', birthDate: '1990-05-10' }
  assert.deepEqual(errors(person), [])
  assert.deepEqual(errors({ ...person, birthDate: '2015-05-10' }), ['birthDate'])
  assert.deepEqual(errors({ ...person, birthDate: '1990-02-31' }), ['birthDate'])
})

test('quem paga pode ser salvo de novo sem repetir o CPF', () => {
  const payer = { studentId: '11111111-1111-4111-8111-111111111111', name: 'Ana Souza', document: '', email: '' }
  assert.equal(payerSchema.safeParse(payer).success, true)
  assert.equal(payerSchema.safeParse({ ...payer, document: '123' }).success, false)
})
