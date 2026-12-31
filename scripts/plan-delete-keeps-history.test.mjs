// Apagar um plano não leva as matrículas e as cobranças junto (migration 0047), e a
// action só apaga plano que nunca teve matrícula.
// SQL real em cluster PostgreSQL temporário. Não acessa .env nem Supabase.
// Requer binários PostgreSQL instalados: node --test scripts/plan-delete-keeps-history.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoader } from './support/load-module.mjs'
import { id, migration, person, withDatabase } from './support/temp-postgres.mjs'

const SCHOOL = id(101)
const ADMIN = id(2)
const STUDENT = id(5)
const USED_PLAN = id(201)
const CANCELLED_PLAN = id(202)
const UNUSED_PLAN = id(203)
const ENROLLMENT = id(301)
const OLD_ENROLLMENT = id(302)
const PAID_CHARGE = id(401)
const OPEN_CHARGE = id(402)

const BASE = [
  '0001_schema', '0002_rls', '0003_auth_hook', '0004_harden_functions', '0009_rooms', '0015_plan_billing',
  '0016_charges_unique', '0017_enrollment_cancelled_at', '0018_saas_payments', '0020_pix_avulsa', '0029_teacher_membership',
  '0031_atomic_saas_payment_approval', '0041_student_records_same_school',
]
const MIGRATION = '0047_plan_delete_keeps_enrollments'

const SEED = `
  insert into public.schools(id, name, slug) values ('${SCHOOL}', 'Escola A', 'a');
  ${person(ADMIN, 'admin', SCHOOL)}
  ${person(STUDENT, 'student', SCHOOL)}
  insert into public.plans(id, school_id, name, amount) values
    ('${USED_PLAN}', '${SCHOOL}', 'Mensal', 200), ('${CANCELLED_PLAN}', '${SCHOOL}', 'Antigo', 150),
    ('${UNUSED_PLAN}', '${SCHOOL}', 'Sem aluno', 90);
  insert into public.enrollments(id, school_id, student_id, plan_id, due_day, status) values
    ('${ENROLLMENT}', '${SCHOOL}', '${STUDENT}', '${USED_PLAN}', 10, 'active'),
    ('${OLD_ENROLLMENT}', '${SCHOOL}', '${STUDENT}', '${CANCELLED_PLAN}', 10, 'cancelled');
  insert into public.charges(id, school_id, enrollment_id, amount, due_date, status) values
    ('${PAID_CHARGE}', '${SCHOOL}', '${OLD_ENROLLMENT}', 150, '2026-11-10', 'paid'),
    ('${OPEN_CHARGE}', '${SCHOOL}', '${ENROLLMENT}', 200, '2026-12-10', 'pending');`

const deletePlan = (plan) => `delete from public.plans where id = '${plan}' returning id`

test('antes da 0047, apagar o plano levava a matrícula e a cobrança paga', () => {
  withDatabase({ migrations: BASE, seed: SEED }, ({ as, count }) => {
    assert.equal(as(ADMIN, deletePlan(CANCELLED_PLAN)), CANCELLED_PLAN)
    assert.equal(count('enrollments'), 1)
    assert.equal(count('charges', `id = '${PAID_CHARGE}'`), 0)
  })
})

test('com a 0047, plano com matrícula não sai e o histórico fica; o resto segue igual', () => {
  withDatabase({ migrations: BASE, seed: SEED }, ({ sql, as, count }) => {
    sql(migration(MIGRATION))
    sql(migration(MIGRATION)) // reaplicar é seguro

    // Matrícula ativa ou encerrada: o plano não é apagado, nem pelo servidor.
    for (const plan of [USED_PLAN, CANCELLED_PLAN]) {
      assert.throws(() => as(ADMIN, deletePlan(plan)), /foreign key/)
      assert.throws(() => as(null, deletePlan(plan), 'service_role'), /foreign key/)
    }
    assert.equal(count('plans'), 3)
    assert.equal(count('enrollments'), 2)
    assert.equal(count('charges'), 2)

    // Plano sem matrícula sai normalmente.
    assert.equal(as(ADMIN, deletePlan(UNUSED_PLAN)), UNUSED_PLAN)

    // Excluir o aluno ainda leva a matrícula e as cobranças dele.
    as(null, `delete from auth.users where id = '${STUDENT}'`, 'supabase_auth_admin')
    assert.equal(count('enrollments'), 0)
    assert.equal(count('charges'), 0)
  })
})

test('com a 0047, apagar a escola inteira continua funcionando', () => {
  withDatabase({ migrations: BASE, seed: SEED }, ({ sql, count }) => {
    sql(migration(MIGRATION))
    sql(`delete from public.schools where id = '${SCHOOL}'`)
    assert.equal(count('plans'), 0)
    assert.equal(count('enrollments'), 0)
    assert.equal(count('charges'), 0)
  })
})

// ── Action ───────────────────────────────────────────────────────────────────

function planAction(enrollmentCount) {
  const deleted = []
  const query = (table) => {
    const filters = {}
    const chain = {
      select: () => chain,
      delete: () => {
        filters.delete = true
        return chain
      },
      eq: (column, value) => {
        filters[column] = value
        if (table === 'plans' && filters.delete && filters.school_id) deleted.push(filters.id)
        return chain
      },
      then: (resolve) => resolve(table === 'enrollments' ? { count: enrollmentCount, error: null } : { error: null }),
    }
    return chain
  }
  const load = createLoader({
    'next/cache': { revalidatePath: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => ({ id: ADMIN, role: 'admin', schoolId: SCHOOL }) },
    '@/lib/auth/access': { getActiveUser: async () => ({ id: ADMIN, role: 'admin', schoolId: SCHOOL }), isAccountLocked: async () => false },
    '@/lib/auth/plan': { getPlanContext: async () => ({ features: { financial: true } }) },
    '@/lib/supabase/server': { createClient: async () => ({ from: query }) },
  })
  const form = new FormData()
  form.set('planId', USED_PLAN)
  return { run: () => load('@/lib/actions/plans').deletePlan(form), deleted }
}

test('a action não apaga plano que já teve matrícula', async () => {
  const used = planAction(1)
  await used.run()
  assert.deepEqual(used.deleted, [])

  const unused = planAction(0)
  await unused.run()
  assert.deepEqual(unused.deleted, [USED_PLAN])
})
