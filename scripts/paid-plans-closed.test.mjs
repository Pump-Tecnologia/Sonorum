// Regressão local: a venda dos planos pagos abriu em 30/12/2026. Os testes de
// venda fechada simulam PAID_PLANS_ENABLED = false para o dia em que precisar
// fechar de novo: nada inicia cobrança, o cadastro cria conta gratuita e as
// telas avisam que os planos abrem depois.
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
    '@/lib/constants/plans': plans,
    '@/lib/payments': {
      appBaseUrl: () => 'https://app.test',
      getPaymentProvider: () => { touched.push('gateway'); throw new Error('gateway') },
    },
    '@/lib/payments/pix': { normalizeCpfCnpj: () => { touched.push('documento'); return null } },
    '@/lib/supabase/server': { createAdminClient: async () => { touched.push('banco'); throw new Error('banco') } },
    '@/lib/timezone': { dateInBR: () => '2026-12-10' },
  })

  const results = [
    await billing.subscriptionCheckout('professional'),
    await billing.startSaasCheckout({ ok: false }, form({ planType: 'solo' })),
    await billing.startSaasSubscriptionCheckout({ ok: false }, form({ planType: 'premium' })),
  ]

  for (const result of results) {
    assert.equal(result.ok, false)
    assert.equal(result.error, plans.PAID_PLANS_SOON_MESSAGE)
  }
  assert.deepEqual(touched, [])
})

async function signUpWith(plan, planModule) {
  const log = { schools: [], teachers: [], checkouts: [], redirects: [], catalogs: [] }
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
      subscriptionCheckout: async (id) => { log.checkouts.push(id); return { ok: true, url: 'https://pagar.test' } },
    },
    '@/lib/constants/plans': planModule,
    '@/lib/auth/redirects': { safeInternalRedirect: () => '/admin' },
    '@/lib/resources/catalog': { copyCatalogToSchool: async (id) => { log.catalogs.push(id); return 0 } },
    '@/lib/users/duplicate-email': { isDuplicateEmailError: () => false },
    '@/lib/auth/password-errors': { updatePasswordErrorMessage: () => 'erro' },
    '@/lib/security/rate-limit': { rateLimit: async () => ({ ok: true }), clientIp: async () => '127.0.0.1' },
    '@/lib/supabase/server': {
      createClient: async () => ({ auth: { signInWithPassword: async () => ({ error: null }) } }),
      createAdminClient: async () => ({
        from: table,
        auth: { admin: { createUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) } },
      }),
    },
    './schemas': {
      registerSchema: { safeParse: (data) => ({ success: true, data }) },
      loginSchema: {}, forgotPasswordSchema: {}, resetPasswordSchema: {},
    },
  })
  await signUp({ ok: false }, form({ schoolName: 'Escola', name: 'Ana', email: 'ana@exemplo.test', password: 'x'.repeat(10), plan }))
  return log
}

test('cadastro com plano pago cria conta gratuita sem ir ao pagamento', async () => {
  const school = await signUpWith('professional', plans)
  assert.equal(school.schools[0].plan_type, 'free')
  assert.deepEqual(school.checkouts, [])
  assert.deepEqual(school.redirects, ['/admin'])
  // Essencial é conta de 1 professor sem tela de Professores: o admin nasce
  // professor para conseguir marcar a primeira aula, e a biblioteca já vem cheia.
  assert.equal(school.teachers.length, 1)
  assert.deepEqual(school.catalogs, ['school-1'])

  for (const plan of ['solo', 'solo_pro']) {
    const solo = await signUpWith(plan, plans)
    assert.equal(solo.schools[0].plan_type, 'solo_free')
    assert.equal(solo.teachers.length, 1)
    assert.deepEqual(solo.checkouts, [])
  }
})

test('com a venda aberta, o cadastro volta a levar ao pagamento', async () => {
  const log = await signUpWith('solo', openPlans)
  assert.equal(log.schools[0].plan_type, 'free')
  assert.deepEqual(log.checkouts, ['solo'])
  assert.equal(log.redirects[0], 'https://pagar.test')
})

async function registerPage(plan, planModule = plans) {
  const { default: RegisterPage } = load('../app/(auth)/register/page.tsx', {
    '@/components/auth/AuthCentered': { AuthCentered: ({ children }) => createElement('main', { 'data-shell': 'centered' }, children) },
    '@/components/auth/AuthCheckout': {
      AuthCheckout: ({ summary, children }) => createElement('div', { 'data-shell': 'checkout' }, summary, children),
    },
    '@/components/auth/PlanSummary': { PlanSummary: ({ planId }) => createElement('aside', null, `resumo ${planId}`) },
    '@/components/auth/RegisterForm': { RegisterForm: () => null },
    '@/components/auth/auth.module.css': styles,
    '@/lib/constants/plans': planModule,
    '@/lib/format': { formatBRL: (value) => `R$ ${value}` },
  })
  return renderToStaticMarkup(await RegisterPage({ searchParams: Promise.resolve({ plan }) }))
}

test('a página de cadastro avisa e não fala em pagamento', async () => {
  const paid = await registerPage('solo')
  assert.match(paid, /Criar conta grátis/)
  assert.ok(paid.includes(plans.PAID_PLANS_SOON_MESSAGE))
  assert.match(paid, /Solo Essencial/)
  assert.doesNotMatch(paid, /pagamento|R\$/)

  const free = await registerPage(undefined)
  assert.ok(!free.includes(plans.PAID_PLANS_SOON_MESSAGE))
  // Sem plano pago não há resumo de compra: a tela é uma coluna só.
  assert.match(paid, /data-shell="centered"/)
  assert.doesNotMatch(paid, /resumo/)
})

test('com a venda aberta, o cadastro com plano pago mostra o resumo do plano', async () => {
  const paid = await registerPage('professional', openPlans)
  assert.match(paid, /data-shell="checkout"/)
  assert.match(paid, /resumo professional/)
  assert.match(paid, /Assinar plano Profissional/)

  const free = await registerPage(undefined, openPlans)
  assert.match(free, /data-shell="centered"/)
  assert.doesNotMatch(free, /resumo/)
})

test('o formulário de cadastro não promete pagamento', () => {
  const { RegisterForm } = load('../components/auth/RegisterForm.tsx', {
    'next/link': { __esModule: true, default: (props) => createElement('a', props) },
    'next/navigation': { useSearchParams: () => new URLSearchParams('plan=professional') },
    '@/components/auth/AuthField': { AuthField: ({ children }) => children, AuthInput: () => null },
    '@/components/auth/AuthSubmit': { AuthSubmit: ({ children }) => createElement('button', null, children) },
    '@/components/auth/auth.module.css': styles,
    '@/lib/auth/actions': { signUp: async () => ({ ok: false }) },
    '@/lib/constants/plans': plans,
  })
  const html = renderToStaticMarkup(createElement(RegisterForm))
  assert.match(html, /Criar conta grátis/)
  assert.doesNotMatch(html, /pagamento|upgrade/)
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
