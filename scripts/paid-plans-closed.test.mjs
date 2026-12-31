// Regressão local: a venda dos planos pagos abriu em 30/12/2026, e desde o
// checkout novo não existe cadastro grátis: a conta nasce de um plano à venda,
// já vencida, e só abre depois do pagamento. Os testes de venda fechada simulam
// PAID_PLANS_ENABLED = false para o dia em que precisar fechar de novo: nada
// inicia cobrança, o cadastro não cria conta e as telas avisam.
// Rode com: node --test scripts/paid-plans-closed.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

function load(path, mocks = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    FormData,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

const realPlans = load('../lib/constants/plans.ts')
const realTimezone = load('../lib/timezone.ts')
const realPix = load('../lib/payments/pix.ts')
const plans = { ...realPlans, PAID_PLANS_ENABLED: false }
const openPlans = { ...realPlans, PAID_PLANS_ENABLED: true }
const styles = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) }

function form(values) {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

test('a venda dos planos pagos está aberta', () => {
  assert.equal(realPlans.PAID_PLANS_ENABLED, true)
})

test('nenhuma action de cobrança toca no banco ou no gateway', async () => {
  const touched = []
  const billing = load('../lib/actions/billing.ts', {
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'admin', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/constants/plans': plans,
    '@/lib/payments': {
      appBaseUrl: () => 'https://app.test',
      getPaymentProvider: () => { touched.push('gateway'); throw new Error('gateway') },
    },
    '@/lib/payments/pix': { normalizeCpfCnpj: () => { touched.push('documento'); return null } },
    '@/lib/payments/reconcile': { reconcileSubscription: async () => { touched.push('gateway'); return { handled: false } } },
    '@/lib/supabase/server': { createAdminClient: async () => { touched.push('banco'); throw new Error('banco') } },
    '@/lib/timezone': { dateInBR: () => '2026-12-10' },
  })

  const results = [
    await billing.subscriptionCheckout('professional'),
    await billing.startSaasCheckout({ ok: false }, form({ planType: 'solo' })),
    await billing.startSaasSubscriptionCheckout({ ok: false }, form({ planType: 'premium' })),
    await billing.startLockedSubscriptionCheckout({ ok: false }, form({ planType: 'solo_pro' })),
  ]

  for (const result of results) {
    assert.equal(result.ok, false)
    assert.equal(result.error, plans.PAID_PLANS_SOON_MESSAGE)
  }
  assert.deepEqual(touched, [])
})

const VALID_CPF = '529.982.247-25'

async function signUpWith(fields, planModule, checkoutResult = { ok: true, url: 'https://pagar.test' }) {
  const log = { schools: [], teachers: [], checkouts: [], redirects: [], catalogs: [], users: 0 }
  const table = (name) => ({
    insert: (row) => {
      log[name].push(row)
      const result = { data: { id: 'school-1' }, error: null }
      return { select: () => ({ single: async () => result }), then: (resolve) => resolve(result) }
    },
    update: () => ({ eq: async () => ({ error: null }) }),
  })
  const { signUp } = load('../lib/auth/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/headers': { cookies: async () => ({ delete: () => {} }) },
    'next/navigation': { redirect: (url) => { log.redirects.push(url) } },
    '@/lib/actions/billing': {
      subscriptionCheckout: async (...args) => { log.checkouts.push(args); return checkoutResult },
    },
    '@/lib/constants/plans': planModule,
    '@/lib/auth/redirects': { safeInternalRedirect: () => '/admin' },
    '@/lib/payments/pix': realPix,
    '@/lib/resources/catalog': { copyCatalogToSchool: async (id) => { log.catalogs.push(id); return 0 } },
    '@/lib/users/duplicate-email': { isDuplicateEmailError: () => false },
    '@/lib/auth/password-errors': { updatePasswordErrorMessage: () => 'erro' },
    '@/lib/security/rate-limit': { rateLimit: async () => ({ ok: true }), clientIp: async () => '127.0.0.1' },
    '@/lib/supabase/server': {
      createClient: async () => ({ auth: { signInWithPassword: async () => ({ error: null }) } }),
      createAdminClient: async () => ({
        from: table,
        auth: {
          admin: { createUser: async () => { log.users += 1; return { data: { user: { id: 'user-1' } }, error: null } } },
        },
      }),
    },
    '@/lib/timezone': { ...realTimezone, dateInBR: () => '2026-12-30' },
    './schemas': {
      registerSchema: { safeParse: (data) => ({ success: true, data }) },
      loginSchema: {}, forgotPasswordSchema: {}, resetPasswordSchema: {},
    },
  })
  const base = { schoolName: 'Escola', name: 'Ana', email: 'ana@exemplo.test', password: 'x'.repeat(10), cpfCnpj: VALID_CPF }
  log.result = await signUp({ ok: false }, form({ ...base, ...fields }))
  return log
}

test('com a venda fechada, o cadastro não cria conta nem cobrança', async () => {
  const log = await signUpWith({ plan: 'professional' }, plans)
  assert.equal(log.result.error, plans.PAID_PLANS_SOON_MESSAGE)
  assert.deepEqual(log.schools, [])
  assert.equal(log.users, 0)
  assert.deepEqual(log.checkouts, [])
})

test('o cadastro cria a conta já vencida e segue direto para o pagamento', async () => {
  const log = await signUpWith({ plan: 'professional' }, openPlans)
  const school = log.schools[0]
  assert.equal(school.plan_type, 'free')
  // Nasce vencida (ontem): só abre quando o webhook confirmar o pagamento.
  assert.equal(school.expiration_date, '2026-12-29')
  assert.equal(school.cnpj, '52998224725')
  assert.deepEqual(log.checkouts, [['professional', undefined, 'assinatura']])
  assert.deepEqual(log.redirects, ['https://pagar.test'])
  // Conta de 1 professor: o admin nasce professor e a biblioteca já vem cheia.
  assert.equal(log.teachers.length, 1)
  assert.deepEqual(log.catalogs, ['school-1'])

  for (const plan of ['solo', 'solo_pro']) {
    const solo = await signUpWith({ plan }, openPlans)
    assert.equal(solo.schools[0].plan_type, 'solo_free')
    assert.deepEqual(solo.checkouts, [[plan, undefined, 'assinatura']])
  }
})

test('sem plano à venda ou sem documento válido, o cadastro não cria conta', async () => {
  for (const plan of ['', 'free', 'solo_free', 'enterprise']) {
    const log = await signUpWith({ plan }, openPlans)
    assert.equal(log.result.error, 'Escolha um plano para continuar.')
    assert.deepEqual(log.schools, [])
  }

  const invalid = await signUpWith({ plan: 'premium', cpfCnpj: '111.111.111-11' }, openPlans)
  assert.equal(invalid.result.fieldErrors.cpfCnpj, 'CPF ou CNPJ inválido. Confira os números.')
  assert.deepEqual(invalid.schools, [])
  assert.equal(invalid.users, 0)
})

test('se o gateway falhar, o cadastro leva para a tela de assinatura', async () => {
  const log = await signUpWith({ plan: 'premium' }, openPlans, { ok: false, error: 'gateway' })
  assert.equal(log.schools.length, 1)
  assert.deepEqual(log.redirects, ['/assinatura?plan=premium'])
})

async function registerPage(query, planModule = plans) {
  const { default: RegisterPage } = load('../app/(auth)/register/page.tsx', {
    'next/link': { __esModule: true, default: ({ href, children }) => createElement('a', { href }, children) },
    '@/components/auth/AuthShell': {
      AuthShell: ({ children }) => createElement('main', { 'data-shell': 'auth' }, children),
    },
    '@/components/auth/CheckoutShell': {
      CheckoutShell: ({ photo, summary, children }) => createElement('main', { 'data-shell': 'checkout', 'data-photo': photo }, summary, children),
    },
    '@/components/auth/PlanChooser': {
      PlanChooser: ({ audience, planHref }) => createElement('nav', { 'data-audience': audience }, planHref('premium')),
    },
    '@/components/auth/PlanOrder': {
      PlanOrder: ({ planId, changeHref }) => createElement('aside', { 'data-change': changeHref }, `pedido ${planId}`),
    },
    '@/components/auth/RegisterForm': { RegisterForm: () => createElement('form', null, 'formulário') },
    '@/components/auth/auth.module.css': styles,
    '@/components/auth/checkout.module.css': styles,
    '@/lib/constants/plans': planModule,
  })
  return renderToStaticMarkup(await RegisterPage({ searchParams: Promise.resolve(query) }))
}

test('com a venda fechada, a página de cadastro avisa e não mostra formulário', async () => {
  for (const query of [{ plan: 'professional' }, {}]) {
    const html = await registerPage(query)
    assert.match(html, /Assinaturas em breve/)
    assert.ok(html.includes(plans.PAID_PLANS_SOON_MESSAGE))
    assert.doesNotMatch(html, /<form|pedido|grátis/)
  }
})

test('com a venda aberta, o cadastro é o checkout do plano escolhido', async () => {
  const school = await registerPage({ plan: 'professional' }, openPlans)
  assert.match(school, /data-shell="checkout"/)
  assert.match(school, /pedido professional/)
  assert.match(school, /data-change="\/register\?publico=escola"/)
  assert.match(school, /Crie sua conta/)
  assert.match(school, /<form>formulário<\/form>/)
  assert.match(school, /data-photo="escola"/)

  const solo = await registerPage({ plan: 'solo_pro' }, openPlans)
  assert.match(solo, /pedido solo_pro/)
  assert.match(solo, /data-photo="solo"/)
  assert.match(solo, /data-change="\/register\?publico=solo"/)
})

test('sem plano à venda no link, a pessoa escolhe o plano primeiro', async () => {
  for (const query of [{}, { plan: 'free' }]) {
    const html = await registerPage(query, openPlans)
    assert.match(html, /Escolha seu plano/)
    assert.match(html, /data-audience="escola"/)
    assert.match(html, /\/register\?plan=premium/)
    assert.doesNotMatch(html, /<form|grátis/)
  }
  const solo = await registerPage({ plan: 'solo_free' }, openPlans)
  assert.match(solo, /data-audience="solo"/)
  assert.match(await registerPage({ publico: 'solo' }, openPlans), /data-audience="solo"/)
})

test('o formulário de cadastro pede o CPF ou CNPJ e leva ao pagamento', () => {
  const { RegisterForm } = load('../components/auth/RegisterForm.tsx', {
    'next/link': { __esModule: true, default: (props) => createElement('a', props) },
    'next/navigation': { useSearchParams: () => new URLSearchParams('plan=professional') },
    '@/components/auth/AuthField': {
      AuthField: ({ label, children }) => createElement('label', null, label, children),
      AuthInput: (props) => createElement('input', { name: props.name }),
    },
    '@/components/auth/AuthSubmit': { AuthSubmit: ({ children }) => createElement('button', null, children) },
    '@/components/auth/auth.module.css': styles,
    '@/components/auth/copy': { DOCUMENT_INFO: 'documento' },
    '@/lib/auth/actions': { signUp: async () => ({ ok: false }) },
    '@/lib/constants/plans': openPlans,
  })
  const html = renderToStaticMarkup(createElement(RegisterForm))
  assert.match(html, /CPF ou CNPJ de quem paga/)
  assert.match(html, /name="cpfCnpj"/)
  assert.match(html, /name="plan" value="professional"/)
  assert.match(html, /Continuar para o pagamento/)
  assert.doesNotMatch(html, /grátis/)
})

async function upgradePage(planType) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: { monthly_price: 0 } }),
    then: (resolve) => resolve({ count: 3 }),
  }
  const { default: UpgradePage } = load('../app/(app)/upgrade/page.tsx', {
    '@/components/app/PageHeader': {
      PageHeader: ({ title, subtitle, info }) => createElement('header', null, title, subtitle, info),
    },
    '@/components/ds/icons': { IconCheck: () => null },
    '@/components/ds/StatusPill': { StatusPill: ({ children }) => createElement('span', null, children) },
    '@/components/ds/Button': { Button: ({ children, disabled }) => createElement('button', { disabled }, children) },
    '@/components/billing/locked.module.css': styles,
    '@/components/billing/CheckoutButton': { CheckoutButton: ({ label }) => createElement('form', null, label) },
    '@/lib/actions/billing': { startSaasSubscriptionCheckout: async () => ({ ok: false }) },
    '@/lib/auth/plan': { getPlanContext: async () => ({ planType, expirationDate: null }) },
    '@/lib/auth/session': { getCurrentUser: async () => ({ schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/constants/branding': { SCHOOL_BRAND_COLOR_ENABLED: false },
    '@/lib/constants/plans': plans,
    '@/lib/constants/transcription': { TRANSCRIPTION_ENABLED: false },
    '@/lib/format': { formatBRL: (value) => `R$ ${value}` },
    '@/lib/timezone': { dateInBR: () => '2026-12-10' },
    '@/lib/supabase/server': { createClient: async () => ({ from: () => query }) },
  })
  return renderToStaticMarkup(await UpgradePage({ searchParams: Promise.resolve({}) }))
}

test('a página de planos troca os botões de pagamento pelo aviso', async () => {
  const html = await upgradePage('free')
  assert.ok(html.includes(plans.PAID_PLANS_SOON_MESSAGE))
  assert.doesNotMatch(html, /<form|Assinar|Renovar|cobrança/)
  assert.equal(html.match(/<button disabled="">Em breve<\/button>/g)?.length, 2)
})

test('quem já está em um plano pago não recebe botão no plano atual', async () => {
  const html = await upgradePage('professional')
  assert.match(html, /Plano atual/)
  assert.equal(html.match(/Em breve<\/button>/g)?.length, 1)
})
