// Regressão local sem rede: valida regras de criação/edição e preservação dos formulários.
// Rode com: node --test scripts/person-forms.test.mjs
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

function load(path, mocks) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    process,
    require: (id) => (id in mocks ? mocks[id] : id in BILLING_OFF ? BILLING_OFF[id] : require(id)),
  })
  return exports
}

// Módulo real do projeto: as mensagens testadas são as que o usuário vê.
const planLimitMessages = load('../lib/plan-limit-messages.ts', {})

test('createStudent recusa usuário sem escola ou que não é admin', async () => {
  const { createStudent } = load('../lib/actions/students.ts', {
    '@/lib/calendar/sync': { releaseCalendarAccess: async () => {} },
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'teacher', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'teacher', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/supabase/server': { createAdminClient: async () => ({}) },
    '@/lib/auth/plan': { effectivePlanFeatures: () => ({}) },
    '@/lib/queries/teachers': { isActiveTeacherOfSchool: async () => true },
    '@/lib/notifications/credentials': { sendCredentialsEmail: async () => ({ ok: true }) },
    '@/lib/users/admin': { createUserWithProfile: async () => ({ ok: true, userId: 'u1' }), generatePassword: () => 'pass' },
    '@/lib/plan-limit-messages': planLimitMessages,
  })
  const res = await createStudent({ ok: false }, new FormData())
  assert.equal(res.ok, false)
  assert.equal(res.error, 'Acesso negado.')
})

test('createStudent bloqueia criação quando cota de alunos do plano é atingida', async () => {
  const { createStudent } = load('../lib/actions/students.ts', {
    '@/lib/calendar/sync': { releaseCalendarAccess: async () => {} },
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'admin', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/supabase/server': {
      createAdminClient: async () => ({
        from: (table) => {
          if (table === 'schools') {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({ data: { plan_type: 'essencial', feature_overrides: null, expiration_date: null } }),
                }),
              }),
            }
          }
          if (table === 'users') {
            return {
              select: () => ({
                eq: () => ({
                  eq: async () => ({ count: 5 }),
                }),
              }),
            }
          }
          return {}
        },
      }),
    },
    '@/lib/auth/plan': {
      effectivePlanFeatures: () => ({ studentLimit: 5, label: 'Essencial' }),
    },
    '@/lib/queries/teachers': { isActiveTeacherOfSchool: async () => true },
    '@/lib/notifications/credentials': { sendCredentialsEmail: async () => ({ ok: true }) },
    '@/lib/users/admin': { createUserWithProfile: async () => ({ ok: true, userId: 'u1' }), generatePassword: () => 'pass' },
    '@/lib/plan-limit-messages': planLimitMessages,
  })

  const form = new FormData()
  form.set('name', 'Aluno Teste')
  form.set('email', 'aluno@teste.com')
  const res = await createStudent({ ok: false }, form)
  assert.equal(res.ok, false)
  assert.equal(res.error, 'O plano Essencial chegou ao limite de 5 alunos. Veja os planos para cadastrar mais.')
})

test('createTeacher bloqueia criação quando cota de professores do plano é atingida', async () => {
  const { createTeacher } = load('../lib/actions/teachers.ts', {
    '@/lib/calendar/sync': { releaseCalendarAccess: async () => {} },
    'next/cache': { revalidatePath: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ role: 'admin', schoolId: 'school-1' }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ role: 'admin', schoolId: 'school-1' }), isAccountLocked: async () => false },
    '@/lib/supabase/server': {
      createAdminClient: async () => ({
        from: (table) => {
          if (table === 'schools') {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({ data: { plan_type: 'essencial', feature_overrides: null, expiration_date: null } }),
                }),
              }),
            }
          }
          if (table === 'teachers') {
            return {
              select: () => ({
                eq: async () => ({ count: 1 }),
              }),
            }
          }
          return {}
        },
      }),
    },
    '@/lib/auth/plan': {
      effectivePlanFeatures: () => ({ teacherLimit: 1, label: 'Essencial' }),
    },
    '@/lib/notifications/credentials': { sendCredentialsEmail: async () => ({ ok: true }) },
    '@/lib/users/admin': { createUserWithProfile: async () => ({ ok: true, userId: 'u1' }), generatePassword: () => 'pass' },
    '@/lib/plan-limit-messages': planLimitMessages,
  })

  const form = new FormData()
  form.set('name', 'Professor Teste')
  form.set('email', 'prof@teste.com')
  const res = await createTeacher({ ok: false }, form)
  assert.equal(res.ok, false)
  assert.equal(res.error, 'O plano Essencial chegou ao limite de 1 professor. Veja os planos para cadastrar mais.')
})

test('formulários de pessoa e importação registram cancelamento de reset automático', () => {
  const files = [
    '../components/admin/CreateStudentForm.tsx',
    '../components/admin/CreateTeacherForm.tsx',
    '../components/admin/EditStudentForm.tsx',
    '../components/admin/EditTeacherForm.tsx',
    '../components/admin/ImportForm.tsx',
  ]

  for (const f of files) {
    const content = readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.match(content, /onReset=\{[^}]*preventDefault\(\)/, `${f} deve conter onReset com preventDefault`)
  }
})
