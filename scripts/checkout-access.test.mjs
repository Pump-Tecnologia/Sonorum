// Regressão local do checkout novo: quando a conta fica bloqueada (só abre a
// tela de assinatura) e o que essa tela mostra em cada caso.
// Rode com: node --test scripts/checkout-access.test.mjs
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
    console,
    require: (id) => (id in mocks ? mocks[id] : require(id)),
  })
  return exports
}

const TODAY = '2026-12-30'
const timezone = load('../lib/timezone.ts')
const plans = load('../lib/constants/plans.ts')
const roles = load('../lib/constants/roles.ts')
const styles = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) }

const { isAccessLocked } = load('../lib/auth/plan.ts', {
  '@/lib/auth/lock': load('../lib/auth/lock.ts', { '@/lib/timezone': timezone }),
  react: { cache: (fn) => fn },
  'next/navigation': { redirect: () => {} },
  '@/lib/auth/session': { getCurrentUser: async () => null },
  '@/lib/auth/access': { getActiveUser: async () => null, isAccountLocked: async () => false },
  '@/lib/constants/plans': plans,
  '@/lib/supabase/server': {},
  '@/lib/timezone': timezone,
})

test('sem vencimento a conta nunca bloqueia (parceria no plano grátis)', () => {
  for (const plan of ['free', 'solo_free', 'professional', 'premium']) {
    assert.equal(isAccessLocked(plan, null, TODAY), false)
  }
})

test('plano grátis com vencimento bloqueia no dia seguinte, sem carência', () => {
  // Conta nova que ainda não pagou: nasce vencida ontem.
  assert.equal(isAccessLocked('free', '2026-12-29', TODAY), true)
  assert.equal(isAccessLocked('solo_free', '2026-12-29', TODAY), true)
  // Conta grátis antiga dentro do prazo de 30 dias.
  assert.equal(isAccessLocked('free', '2027-01-29', TODAY), false)
  assert.equal(isAccessLocked('free', TODAY, TODAY), false)
})

test('plano pago vencido só bloqueia depois dos 5 dias de carência', () => {
  assert.equal(isAccessLocked('professional', '2027-01-15', TODAY), false)
  assert.equal(isAccessLocked('professional', '2026-12-25', TODAY), false)
  assert.equal(isAccessLocked('solo_pro', '2026-12-24', TODAY), true)
})

class Redirect extends Error {
  constructor(url) { super(url); this.url = url }
}

// Banco falso: escola e última assinatura. O reconcile pode "confirmar" o
// pagamento trocando o plano e a validade da escola.
async function subscriptionPage({ role = 'admin', school, subscription = null, query = {}, paidOnReconcile = false }) {
  const db = { school: { ...school }, reconciled: [] }
  const tableQuery = (rows) => {
    const q = {
      select: () => q, eq: () => q, order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: rows() }),
    }
    return q
  }
  const { default: Page } = load('../app/(auth)/assinatura/page.tsx', {
    'next/link': { __esModule: true, default: ({ href, children, className }) => createElement('a', { href, className }, children) },
    'next/navigation': { redirect: (url) => { throw new Redirect(url) } },
    '@/components/auth/AuthShell': { AuthShell: ({ children }) => createElement('main', { 'data-shell': 'auth' }, children) },
    '@/components/auth/CheckoutShell': {
      CheckoutShell: ({ summary, children }) => createElement('main', { 'data-shell': 'checkout' }, summary, children),
    },
    '@/components/auth/PayForm': {
      PayForm: ({ planId, askDocument }) => createElement('form', { 'data-plan': planId, 'data-document': String(askDocument) }),
    },
    '@/components/auth/PlanChooser': {
      PlanChooser: ({ audience, planHref }) => createElement('nav', { 'data-audience': audience }, planHref('solo')),
    },
    '@/components/auth/PlanOrder': { PlanOrder: ({ planId }) => createElement('aside', null, `pedido ${planId}`) },
    '@/components/auth/SignOutLine': { SignOutLine: () => createElement('p', null, 'Sair') },
    '@/components/auth/auth.module.css': styles,
    '@/components/auth/checkout.module.css': styles,
    '@/components/ds/InfoButton': { InfoButton: ({ children }) => createElement('span', null, children) },
    '@/lib/auth/plan': { isAccessLocked: (plan, date) => isAccessLocked(plan, date, TODAY) },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: 'user-1', role, schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ id: 'user-1', role, schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/constants/plans': plans,
    '@/lib/constants/roles': roles,
    '@/lib/payments/reconcile': {
      // Na tela real, só libera se o gateway tiver a cobrança atual paga.
      reconcileSubscriptionNow: async (id) => {
        db.reconciled.push(id)
        if (paidOnReconcile) db.school = { ...db.school, plan_type: subscription.plan_type, expiration_date: '2027-01-30' }
        return { handled: true }
      },
    },
    '@/lib/supabase/server': {
      createAdminClient: async () => ({
        from: (name) => tableQuery(() => (name === 'schools' ? db.school : subscription)),
      }),
    },
  })
  try {
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(query) }))
    return { html, db }
  } catch (err) {
    if (err instanceof Redirect) return { redirect: err.url, db }
    throw err
  }
}

const NEW_ACCOUNT = { plan_type: 'free', expiration_date: '2026-12-29', cnpj: '52998224725' }
const PENDING = { plan_type: 'professional', status: 'pending', provider_subscription_id: 'sub_1' }

test('conta que não está bloqueada sai da tela de assinatura', async () => {
  const active = await subscriptionPage({ school: { plan_type: 'premium', expiration_date: '2027-01-30', cnpj: null } })
  assert.equal(active.redirect, '/admin')
  const partner = await subscriptionPage({ role: 'teacher', school: { plan_type: 'free', expiration_date: null, cnpj: null } })
  assert.equal(partner.redirect, '/teacher')
})

test('conta nova que ainda não pagou vê o plano escolhido e conclui o pagamento', async () => {
  const { html, db } = await subscriptionPage({ school: NEW_ACCOUNT, subscription: PENDING })
  assert.deepEqual(db.reconciled, ['sub_1'])
  assert.match(html, /pedido professional/)
  assert.match(html, /Conclua a assinatura/)
  assert.match(html, /data-plan="professional" data-document="false"/)
})

test('se o pagamento já entrou, a conta abre ao voltar para a tela', async () => {
  const { redirect } = await subscriptionPage({ school: NEW_ACCOUNT, subscription: PENDING, paidOnReconcile: true })
  assert.equal(redirect, '/admin')
})

test('de volta do gateway com a cobrança em aberto, a tela espera a confirmação', async () => {
  const { html } = await subscriptionPage({ school: NEW_ACCOUNT, subscription: PENDING, query: { pagamento: 'enviado' } })
  assert.match(html, /Estamos confirmando seu pagamento/)
  assert.match(html, /Atualizar/)
  assert.doesNotMatch(html, /data-plan/)
})

test('plano pago vencido depois da carência vê a tela de renovar', async () => {
  const { html } = await subscriptionPage({
    school: { plan_type: 'solo_pro', expiration_date: '2026-12-20', cnpj: null },
    subscription: { plan_type: 'solo_pro', status: 'cancelled', provider_subscription_id: 'sub_2' },
  })
  assert.match(html, /Renove sua assinatura/)
  assert.match(html, /data-plan="solo_pro" data-document="true"/)
})

test('conta grátis antiga depois do prazo escolhe o plano primeiro', async () => {
  const { html, db } = await subscriptionPage({ school: { plan_type: 'free', expiration_date: '2026-12-20', cnpj: null } })
  assert.deepEqual(db.reconciled, [])
  assert.match(html, /Escolha seu plano/)
  assert.match(html, /data-audience="escola"/)
  assert.match(html, /\/assinatura\?plan=solo/)

  const chosen = await subscriptionPage({ school: { plan_type: 'free', expiration_date: '2026-12-20', cnpj: null }, query: { plan: 'premium' } })
  assert.match(chosen.html, /pedido premium/)
  assert.match(chosen.html, /Conclua a assinatura/)
})

test('assinatura ativa com a mensalidade atrasada pede o pagamento da cobrança aberta', async () => {
  const { html, db } = await subscriptionPage({
    school: { plan_type: 'professional', expiration_date: '2026-12-20', cnpj: '52998224725' },
    subscription: { plan_type: 'professional', status: 'authorized', provider_subscription_id: 'sub_3' },
  })
  assert.deepEqual(db.reconciled, ['sub_3'])
  assert.match(html, /Sua mensalidade está em aberto/)
  assert.match(html, /Atualizar/)
  // Abrir outra assinatura cobraria duas vezes.
  assert.doesNotMatch(html, /data-plan/)
})

test('professor e aluno de escola bloqueada veem o acesso pausado', async () => {
  for (const role of ['teacher', 'student']) {
    const { html, db } = await subscriptionPage({ role, school: NEW_ACCOUNT, subscription: PENDING })
    assert.match(html, /Acesso pausado/)
    assert.doesNotMatch(html, /<form|pedido/)
    assert.deepEqual(db.reconciled, [])
  }
})
