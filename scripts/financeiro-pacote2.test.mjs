// Regressão local sem rede: financeiro e avisos (pacote 2 da auditoria, dez/2026).
// Rode com: node --test scripts/financeiro-pacote2.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

// Cobrança pelo Asaas desligada: nada é emitido nem encerrado por lá.
const BILLING_OFF = {
  '@/lib/payments/student-billing/charges': {
    sendCharges: async () => ({ sent: 0, withoutPayer: 0, failed: 0, error: null }),
    closeGatewayPayment: async () => 'closed',
    closeStudentPayments: async () => {},
  },
  '@/lib/payments/student-billing/rules': { DUPLICATED: 'DUPLICATED', isPaidAtGateway: () => false },
}

function load(path, mocks = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, process, require: (id) => (id in mocks ? mocks[id] : id in BILLING_OFF ? BILLING_OFF[id] : require(id)) })
  return exports
}

// Objetos criados dentro do vm têm outro protótipo; o JSON os traz para este contexto.
const plain = (value) => JSON.parse(JSON.stringify(value))

// Supabase falso: qualquer cadeia de filtros vale; a resposta sai de handler(tabela, operações).
function fakeSupabase(handler) {
  const calls = []
  const client = {
    from(table) {
      const ops = []
      calls.push({ table, ops })
      const query = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') return (resolve, reject) => Promise.resolve(handler(table, ops)).then(resolve, reject)
          if (prop === 'maybeSingle' || prop === 'single') return async () => handler(table, ops)
          return (...args) => {
            ops.push([prop, ...args])
            return query
          }
        },
      })
      return query
    },
  }
  return { calls, client }
}

const pix = load('../lib/payments/pix.ts')
const timezoneMock = {
  dateInBR: () => '2026-11-10',
  brMonthBounds: () => ({ startISO: '2026-02-01T03:00:00.000Z', endISO: '2026-03-01T03:00:00.000Z' }),
  isValidCalendarDate: () => true,
}
const finance = load('../lib/finance.ts', { '@/lib/timezone': timezoneMock })
const { deliveryFeedback } = load('../lib/notifications/delivery-feedback.ts')

function loadCharges({ supabase, notify = async () => {}, financial = true }) {
  return load('../lib/actions/charges.ts', {
    'next/cache': { revalidatePath: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'admin', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/auth/plan': { getPlanContext: async () => ({ features: { financial } }) },
    '@/lib/supabase/server': { createClient: async () => supabase },
    '@/lib/finance': finance,
    '@/lib/payments': { appBaseUrl: () => 'https://app.sonorum.com.br' },
    '@/lib/timezone': timezoneMock,
    '@/lib/notifications/notify': { notify },
  })
}

// ── Chave Pix ───────────────────────────────────────────────────────────────
test('chave Pix: CPF e CNPJ ficam só com os números', () => {
  assert.deepEqual(plain(pix.normalizePixKey('529.982.247-25', 'cpf')), { ok: true, key: '52998224725', type: 'cpf' })
  assert.deepEqual(plain(pix.normalizePixKey('11.222.333/0001-81')), { ok: true, key: '11222333000181', type: 'cnpj' })
  // CNPJ com letras (a partir de 2026) também vale.
  assert.deepEqual(plain(pix.normalizePixKey('12.abc.345/01de-35')), { ok: true, key: '12ABC34501DE35', type: 'cnpj' })
})

test('chave Pix: celular vira +55 com DDD, de qualquer jeito que for digitado', () => {
  for (const typed of ['(33) 99700-3499', '+55 33 99700-3499', '5533997003499', '033997003499']) {
    assert.deepEqual(plain(pix.normalizePixKey(typed)), { ok: true, key: '+5533997003499', type: 'phone' }, typed)
  }
  assert.deepEqual(plain(pix.normalizePixKey('33997003499', 'phone')), { ok: true, key: '+5533997003499', type: 'phone' })
})

test('chave Pix: e-mail em minúsculas e chave aleatória como veio', () => {
  assert.deepEqual(plain(pix.normalizePixKey(' Escola@Exemplo.COM.br ')), { ok: true, key: 'escola@exemplo.com.br', type: 'email' })
  const random = '123e4567-e89b-12d3-a456-426614174000'
  assert.deepEqual(plain(pix.normalizePixKey(random)), { ok: true, key: random, type: 'random' })
})

test('chave Pix: tipo não reconhecido, dígito errado e número ambíguo são recusados', () => {
  assert.match(pix.normalizePixKey('qualquer coisa').error, /Não reconhecemos essa chave Pix/)
  assert.match(pix.normalizePixKey('123.456.789-00').error, /CPF inválido/)
  assert.match(pix.normalizePixKey('11.222.333/0001-82').error, /CNPJ inválido/)
  // 11 números que são CPF válido e também parecem celular: a pessoa escolhe o tipo.
  assert.equal(pix.detectPixKeyType('52998224725'), 'ambiguous')
  assert.match(pix.normalizePixKey('52998224725').error, /Escolha o tipo da chave/)
  assert.deepEqual(plain(pix.normalizePixKey('52998224725', 'cpf')), { ok: true, key: '52998224725', type: 'cpf' })
  assert.equal(pix.detectPixKeyType('11144477735'), 'cpf')
  assert.equal(pix.detectPixKeyType('33997003499'), 'phone')
  assert.match(pix.normalizePixKey('').error, /Informe a chave Pix/)
})

test('configurações gravam a chave Pix no formato do banco e recusam chave inválida', async () => {
  const branding = load('../lib/constants/branding.ts')
  let saved = null
  const { updateSchoolSettings } = load('../lib/actions/settings.ts', {
    'next/cache': { revalidatePath: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'admin', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/auth/plan': { getPlanContext: async () => ({ features: {} }) },
    '@/lib/supabase/server': {
      createAdminClient: async () => fakeSupabase((table, ops) => {
        saved = ops[0][1]
        return { error: null }
      }).client,
    },
    '@/lib/storage/branding': { uploadSchoolLogo: async () => ({ ok: true }), deleteSchoolLogo: async () => {} },
    '@/lib/constants/branding': branding,
    '@/lib/payments/pix': pix,
  })

  const bad = new FormData()
  bad.set('pixKey', 'qualquer coisa')
  const refused = await updateSchoolSettings({ ok: false }, bad)
  assert.equal(refused.ok, false)
  assert.match(refused.fieldErrors.pixKey, /Não reconhecemos/)
  assert.equal(saved, null)

  const good = new FormData()
  good.set('pixKey', '(33) 99700-3499')
  const res = await updateSchoolSettings({ ok: false }, good)
  assert.equal(res.ok, true)
  assert.equal(saved.pix_key, '+5533997003499')
  assert.equal(saved.pix_key_type, 'phone')
  assert.match(res.message, /\+5533997003499/)
})

// ── Status da cobrança ──────────────────────────────────────────────────────
test('status da cobrança no feminino: Pendente, Paga, Atrasada, Cancelada', () => {
  assert.deepEqual(
    plain(finance.CHARGE_STATUSES.map((s) => finance.CHARGE_STATUS_META[s].label)),
    ['Pendente', 'Paga', 'Atrasada', 'Cancelada'],
  )
  assert.equal(finance.isChargeStatus('paid'), true)
  assert.equal(finance.isChargeStatus('reaberta'), false)
  assert.equal(finance.isPaymentMethod('Pix'), true)
  assert.equal(finance.isPaymentMethod('PIX'), false)
})

function chargeRow(overrides) {
  return { status: 'pending', amount: 200, early_pay_amount: null, due_date: '2026-11-20', enrollment_id: 'enr-1', student_id: null, enrollment: { student_id: 'stu-1' }, ...overrides }
}

test('mudar status: cobrança cancelada não reabre e a tela recebe o motivo', async () => {
  const fake = fakeSupabase((table, ops) => (ops[0][0] === 'select' ? { data: chargeRow({ status: 'cancelled' }) } : { error: null }))
  const { updateChargeStatus } = loadCharges({ supabase: fake.client })
  const form = new FormData()
  form.set('chargeId', 'charge-1')
  form.set('status', 'pending')
  const res = await updateChargeStatus({ ok: true }, form)
  assert.equal(res.ok, false)
  assert.match(res.error, /Cobrança cancelada não pode ser reaberta/)
  assert.equal(fake.calls.some((c) => c.ops[0][0] === 'update'), false)
})

test('mudar status: erro do banco aparece em vez de fingir que mudou', async () => {
  const fake = fakeSupabase((table, ops) => (ops[0][0] === 'select' ? { data: chargeRow({}) } : { error: { message: 'falhou' } }))
  const { updateChargeStatus } = loadCharges({ supabase: fake.client })
  const form = new FormData()
  form.set('chargeId', 'charge-1')
  form.set('status', 'paid')
  form.set('paymentMethod', 'Pix')
  const res = await updateChargeStatus({ ok: true }, form)
  assert.deepEqual(plain(res), { ok: false, error: 'Não foi possível mudar o status. Tente de novo.' })
})

test('mudar status: forma de pagamento fora da lista é recusada', async () => {
  const fake = fakeSupabase(() => ({ data: chargeRow({}) }))
  const { updateChargeStatus } = loadCharges({ supabase: fake.client })
  const form = new FormData()
  form.set('chargeId', 'charge-1')
  form.set('status', 'paid')
  form.set('paymentMethod', 'Cheque')
  const res = await updateChargeStatus({ ok: true }, form)
  assert.equal(res.ok, false)
  assert.equal(fake.calls.length, 0)
})

test('mudar para Pendente com o vencimento passado avisa que continua atrasada', async () => {
  let update = null
  const fake = fakeSupabase((table, ops) => {
    if (ops[0][0] === 'update') update = ops[0][1]
    return ops[0][0] === 'select' ? { data: chargeRow({ status: 'overdue', due_date: '2026-11-01' }) } : { error: null }
  })
  const { updateChargeStatus } = loadCharges({ supabase: fake.client })
  const form = new FormData()
  form.set('chargeId', 'charge-1')
  form.set('status', 'pending')
  const res = await updateChargeStatus({ ok: true }, form)
  assert.equal(res.ok, true)
  assert.match(res.message, /continua atrasada/)
  assert.equal(update.status, 'pending')
})

// ── Nova cobrança reaproveita a cancelada ───────────────────────────────────
function createChargeSupabase(existing) {
  return fakeSupabase((table, ops) => {
    const op = ops[0][0]
    if (table === 'users') return { data: { id: 'stu-1' } }
    if (table === 'enrollments') {
      return { data: { id: 'enr-1', custom_amount: null, plan: { name: 'Mensal', amount: 200, billing_type: 'monthly', early_pay_amount: 180 } } }
    }
    if (op === 'select') return { data: existing }
    if (op === 'update') return { data: { id: existing.id }, error: null }
    if (op === 'insert') return { data: { id: 'charge-new' }, error: null }
    return { data: null }
  })
}

function chargeForm() {
  const form = new FormData()
  form.set('studentId', '00000000-0000-0000-0000-000000000001')
  form.set('dueDate', '2026-11-20')
  return form
}

test('nova cobrança no vencimento de uma cancelada reaproveita a linha cancelada', async () => {
  const notified = []
  const fake = createChargeSupabase({ id: 'charge-old', status: 'cancelled' })
  const { createCharge } = loadCharges({ supabase: fake.client, notify: async (...args) => { notified.push(args) } })
  const res = await createCharge({ ok: false }, chargeForm())
  assert.equal(res.ok, true)
  assert.equal(res.chargeId, 'charge-old')
  assert.match(res.message, /20\/11\/2026/)

  const update = fake.calls.find((c) => c.table === 'charges' && c.ops[0][0] === 'update')
  assert.ok(update, 'deve atualizar a linha cancelada')
  assert.deepEqual(plain(update.ops[0][1]), {
    amount: 200, early_pay_amount: 180, status: 'pending', description: null, paid_at: null, paid_amount: null, payment_method: null,
  })
  assert.equal(fake.calls.some((c) => c.ops[0][0] === 'insert'), false)
  assert.equal(notified[0][2].payUrl, 'https://app.sonorum.com.br/pagar/charge-old')
})

test('nova cobrança recusa vencimento que já tem cobrança valendo', async () => {
  const fake = createChargeSupabase({ id: 'charge-old', status: 'pending' })
  const { createCharge } = loadCharges({ supabase: fake.client })
  const res = await createCharge({ ok: false }, chargeForm())
  assert.equal(res.ok, false)
  assert.match(res.error, /Já existe uma cobrança/)
})

// ── Gerar o mês inteiro ─────────────────────────────────────────────────────
const enrollment = (id, studentName, plan, extra = {}) => ({
  id, studentId: `stu-${id}`, studentName, dueDay: 10, customAmount: null, plan, ...extra,
})
const monthly = { amount: 200, billingType: 'monthly', earlyPayAmount: 180 }
const perClass = { amount: 50, billingType: 'per_class', earlyPayAmount: null }

test('planMonthCharges separa quem recebe cobrança de quem fica de fora', () => {
  const plan = finance.planMonthCharges({
    year: 2026,
    month: 2,
    enrollments: [
      enrollment('1', 'Ana', monthly),
      enrollment('2', 'Bruno', monthly, { customAmount: 150, dueDay: 31 }),
      enrollment('3', 'Carla', perClass),
      enrollment('4', 'Davi', monthly),
      enrollment('5', 'Eva', monthly, { dueDay: 5 }),
      enrollment('6', 'Fábio', perClass),
      enrollment('7', 'Gil', { amount: 0, billingType: 'monthly', earlyPayAmount: null }),
    ],
    attendedByStudent: { 'stu-6': 3 },
    existing: [
      { enrollmentId: '4', dueDate: '2026-02-10', status: 'paid' },
      { enrollmentId: '5', dueDate: '2026-02-05', status: 'cancelled' },
    ],
  })
  assert.deepEqual(plain(plan.drafts), [
    { enrollmentId: '1', studentId: 'stu-1', amount: 200, earlyPayAmount: 180, dueDate: '2026-02-10' },
    // Valor trocado na matrícula: sem desconto do plano. Dia 31 em fevereiro vira 28.
    { enrollmentId: '2', studentId: 'stu-2', amount: 150, earlyPayAmount: null, dueDate: '2026-02-28' },
    { enrollmentId: '6', studentId: 'stu-6', amount: 150, earlyPayAmount: null, dueDate: '2026-02-10' },
  ])
  assert.deepEqual(plain(plan.skipped), [
    { studentName: 'Carla', reason: 'no_lessons' },
    { studentName: 'Davi', reason: 'exists' },
    { studentName: 'Eva', reason: 'cancelled' },
    { studentName: 'Gil', reason: 'zero_amount' },
  ])
})

test('resumo do mês diz quantas criou, quantas já existiam e quem ficou de fora', () => {
  assert.equal(finance.joinNames(['Ana']), 'Ana')
  assert.equal(finance.joinNames(['Ana', 'Bruno', 'Carla']), 'Ana, Bruno e Carla')
  assert.equal(finance.joinNames(['A', 'B', 'C', 'D', 'E', 'F']), 'A, B, C, D e mais 2')

  const summary = finance.describeMonthGeneration({
    created: 3,
    existing: 1,
    skipped: [
      { studentName: 'Carla', reason: 'no_lessons' },
      { studentName: 'Eva', reason: 'cancelled' },
      { studentName: 'Hugo', reason: 'cancelled' },
    ],
    withoutPlan: 2,
  })
  assert.deepEqual(plain(summary), {
    message: '3 cobranças criadas. 1 já existia.',
    details: [
      'Carla ficou de fora porque o plano é por aula e não teve aula dada no mês.',
      'Eva e Hugo ficaram de fora porque a cobrança deste vencimento foi cancelada. Para cobrar, use Nova cobrança.',
      '2 alunos sem plano ficaram de fora.',
    ],
  })
  assert.equal(finance.describeMonthGeneration({ created: 0, existing: 4, skipped: [], withoutPlan: 0 }).message, 'Nenhuma cobrança nova: as 4 deste mês já existiam.')
})

test('Gerar o mês inteiro cria as cobranças, avisa os alunos e devolve o resumo', async () => {
  const notified = []
  let upserted = null
  const fake = fakeSupabase((table, ops) => {
    const op = ops[0][0]
    if (table === 'enrollments') {
      return {
        data: [
          { id: 'e1', student_id: 'ana', due_day: 10, custom_amount: null, student: { name: 'Ana' }, plan: { name: 'Mensal', amount: 200, billing_type: 'monthly', early_pay_amount: 180 } },
          { id: 'e2', student_id: 'carla', due_day: 10, custom_amount: null, student: { name: 'Carla' }, plan: { name: 'Avulsa', amount: 50, billing_type: 'per_class', early_pay_amount: null } },
          { id: 'e3', student_id: 'davi', due_day: 10, custom_amount: null, student: { name: 'Davi' }, plan: { name: 'Mensal', amount: 200, billing_type: 'monthly', early_pay_amount: null } },
        ],
        error: null,
      }
    }
    if (table === 'users') return { data: [{ id: 'ana' }, { id: 'carla' }, { id: 'davi' }, { id: 'gil' }] }
    if (table === 'lessons') return { data: [], error: null }
    if (op === 'upsert') {
      upserted = ops[0][1]
      return { data: upserted.map((r, i) => ({ id: `new-${i}`, amount: r.amount, due_date: r.due_date, enrollment_id: r.enrollment_id })), error: null }
    }
    return { data: [{ enrollment_id: 'e3', due_date: '2026-02-10', status: 'pending' }], error: null }
  })
  const { generateMonthlyCharges } = loadCharges({ supabase: fake.client, notify: async (...args) => { notified.push(args) } })
  const form = new FormData()
  form.set('month', '2026-02')
  const res = await generateMonthlyCharges({ ok: false }, form)

  assert.deepEqual(plain(res), {
    ok: true,
    message: '1 cobrança criada. 1 já existia.',
    details: [
      'Carla ficou de fora porque o plano é por aula e não teve aula dada no mês.',
      '1 aluno sem plano ficou de fora.',
    ],
  })
  assert.equal(upserted.length, 1)
  assert.equal(upserted[0].due_date, '2026-02-10')
  assert.equal(notified.length, 1)
  assert.equal(notified[0][1], 'ana')
  assert.equal(notified[0][2].payUrl, 'https://app.sonorum.com.br/pagar/new-0')
})

test('Gerar o mês inteiro explica quando não há aluno com plano', async () => {
  const fake = fakeSupabase((table) => ({ data: table === 'enrollments' ? [] : [{ id: 'gil' }], error: null }))
  const { generateMonthlyCharges } = loadCharges({ supabase: fake.client })
  const form = new FormData()
  form.set('month', '2026-02')
  const res = await generateMonthlyCharges({ ok: false }, form)
  assert.equal(res.ok, false)
  assert.match(res.error, /Nenhum aluno com plano ativo/)
})

// ── Retorno do "Lembrar" e do "Enviar relatório" ────────────────────────────
const counts = (overrides) => ({
  recipients: 1,
  email: { sent: 0, failed: 0 },
  whatsapp: { sent: 0, failed: 0, links: [] },
  reasons: { emailOff: 0, noEmail: 0, noPhone: 0 },
  ...overrides,
})

test('aviso enviado diz por qual canal saiu', () => {
  assert.deepEqual(plain(deliveryFeedback(counts({ email: { sent: 1, failed: 0 } }))), { ok: true, message: 'Enviado por e-mail.' })
  assert.deepEqual(
    plain(deliveryFeedback(counts({ email: { sent: 1, failed: 0 }, whatsapp: { sent: 1, failed: 0, links: [] } }))),
    { ok: true, message: 'Enviado por e-mail e pelo WhatsApp.' },
  )
  // Só o link do WhatsApp: quem conta o que aconteceu é o botão, ao abrir a conversa.
  assert.deepEqual(plain(deliveryFeedback(counts({ whatsapp: { sent: 0, failed: 0, links: [{ url: 'x' }] } }))), { ok: true })
  assert.deepEqual(
    plain(deliveryFeedback(counts({ email: { sent: 0, failed: 1 }, whatsapp: { sent: 0, failed: 0, links: [{ url: 'x' }] } }))),
    { ok: true, message: 'O e-mail não saiu.' },
  )
})

test('aviso que não saiu diz por quê', () => {
  assert.match(deliveryFeedback(counts({ recipients: 0 })).error, /não há contato cadastrado/)
  assert.match(deliveryFeedback(counts({ email: { sent: 0, failed: 1 } })).error, /Tente de novo/)
  assert.match(deliveryFeedback(counts({ reasons: { emailOff: 1, noEmail: 0, noPhone: 1 } })).error, /e-mail de avisos está desligado/)
  assert.match(deliveryFeedback(counts({ reasons: { emailOff: 0, noEmail: 1, noPhone: 1 } })).error, /falta o telefone e o e-mail/)
})
