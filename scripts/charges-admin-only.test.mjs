// SQL real em cluster PostgreSQL temporário. Não acessa .env nem Supabase.
// Requer binários PostgreSQL instalados: node --test scripts/charges-admin-only.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { RLS, id, migration, person, withDatabase } from './support/temp-postgres.mjs'

const SCHOOL_A = id(101)
const SCHOOL_B = id(102)
const SUPERADMIN = id(1)
const ADMIN_A = id(2)
const TEACHER_A = id(3)
const STUDENT_A = id(4)
const CLASSMATE_A = id(5)
const ADMIN_B = id(6)
const STUDENT_B = id(7)
const PLAN_A = id(201)
const PLAN_B = id(202)
const ENROLLMENT_A = id(301)
const ENROLLMENT_CLASSMATE = id(302)
const ENROLLMENT_B = id(303)
const BY_PLAN = id(401) // do aluno A, pela matrícula
const LOOSE = id(402) // do aluno A, avulsa
const CLASSMATE = id(403) // do colega, pela matrícula
const OTHER_SCHOOL = id(404)

const ONLY_ADMIN_DELETES = /Só o admin da escola pode apagar cobranças/

// As migrations de verdade que definem charges e quem mexe nela, nesta ordem.
const BASE = [
  '0001_schema', '0002_rls', '0003_auth_hook', '0004_harden_functions', '0015_plan_billing', '0016_charges_unique',
  '0017_enrollment_cancelled_at', '0020_pix_avulsa', '0041_student_records_same_school',
]
const ASAAS = '0044_asaas_student_billing'
const ADMIN_ONLY = '0045_charges_admin_only'

const SEED = `
  insert into public.schools(id, name, slug) values ('${SCHOOL_A}', 'Escola A', 'a'), ('${SCHOOL_B}', 'Escola B', 'b');
  ${person(SUPERADMIN, 'superadmin')}
  ${person(ADMIN_A, 'admin', SCHOOL_A)}
  ${person(TEACHER_A, 'teacher', SCHOOL_A)}
  ${person(STUDENT_A, 'student', SCHOOL_A)}
  ${person(CLASSMATE_A, 'student', SCHOOL_A)}
  ${person(ADMIN_B, 'admin', SCHOOL_B)}
  ${person(STUDENT_B, 'student', SCHOOL_B)}
  insert into public.plans(id, school_id, name, amount) values
    ('${PLAN_A}', '${SCHOOL_A}', 'Mensal', 200), ('${PLAN_B}', '${SCHOOL_B}', 'Mensal', 300);
  insert into public.enrollments(id, school_id, student_id, plan_id, due_day) values
    ('${ENROLLMENT_A}', '${SCHOOL_A}', '${STUDENT_A}', '${PLAN_A}', 10),
    ('${ENROLLMENT_CLASSMATE}', '${SCHOOL_A}', '${CLASSMATE_A}', '${PLAN_A}', 10),
    ('${ENROLLMENT_B}', '${SCHOOL_B}', '${STUDENT_B}', '${PLAN_B}', 10);
  insert into public.charges(id, school_id, enrollment_id, student_id, amount, due_date) values
    ('${BY_PLAN}', '${SCHOOL_A}', '${ENROLLMENT_A}', null, 200, '2026-12-10'),
    ('${LOOSE}', '${SCHOOL_A}', null, '${STUDENT_A}', 50, '2026-12-12'),
    ('${CLASSMATE}', '${SCHOOL_A}', '${ENROLLMENT_CLASSMATE}', null, 200, '2026-12-10'),
    ('${OTHER_SCHOOL}', '${SCHOOL_B}', '${ENROLLMENT_B}', null, 300, '2026-12-10');`

const insertCharge = (key, school, student, due = '2026-12-20') =>
  `insert into public.charges(id, school_id, student_id, amount, due_date)
   values ('${key}', '${school}', '${student}', 80, '${due}')`

const DATABASE = { migrations: BASE, seed: SEED }

test('antes da migration, o professor lia, gravava e apagava cobranças', () => {
  withDatabase(DATABASE, ({ trying, visible }) => {
    assert.deepEqual(visible(TEACHER_A, 'charges'), [BY_PLAN, LOOSE, CLASSMATE])
    assert.equal(trying(TEACHER_A, `${insertCharge(id(501), SCHOOL_A, STUDENT_A)} returning id`), id(501))
    assert.equal(trying(TEACHER_A, `update public.charges set status = 'paid', amount = 1 where id = '${BY_PLAN}' returning amount`), '1.00')
    assert.equal(trying(TEACHER_A, `delete from public.charges where id = '${BY_PLAN}' returning id`), BY_PLAN)
    // Em cascata, sem tocar em charges: um plano leva junto as cobranças de todas as matrículas.
    const afterPlan = `delete from public.plans where id = '${PLAN_A}'; select count(*) from public.charges where enrollment_id is not null`
    assert.equal(trying(TEACHER_A, afterPlan), '0')
  })
})

// A 0044 ainda não foi aplicada em produção: a ordem entre as duas não pode importar.
for (const order of [[ADMIN_ONLY], [ASAAS, ADMIN_ONLY], [ADMIN_ONLY, ASAAS]]) {
  test(`só o admin da escola mexe em cobranças (${order.map((name) => name.slice(0, 4)).join(' e ')})`, () => {
    withDatabase(DATABASE, ({ sql, as, trying, visible, count }) => {
      for (const name of order) sql(migration(name))
      sql(migration(ADMIN_ONLY)) // reaplicar é seguro

      // Admin: lê, cria (inclusive a geração do mês), dá baixa e apaga, só na escola dele.
      assert.deepEqual(visible(ADMIN_A, 'charges'), [BY_PLAN, LOOSE, CLASSMATE])
      assert.equal(trying(ADMIN_A, `${insertCharge(id(502), SCHOOL_A, STUDENT_A)} returning id`), id(502))
      assert.equal(
        trying(ADMIN_A, `insert into public.charges(school_id, enrollment_id, amount, due_date) values
          ('${SCHOOL_A}', '${ENROLLMENT_A}', 200, '2026-12-10'), ('${SCHOOL_A}', '${ENROLLMENT_A}', 200, '2027-01-10')
          on conflict (enrollment_id, due_date) do nothing returning due_date`),
        '2027-01-10',
      )
      assert.equal(trying(ADMIN_A, `update public.charges set status = 'paid', paid_amount = amount where id = '${BY_PLAN}' returning status`), 'paid')
      assert.equal(trying(ADMIN_A, `delete from public.charges where id = '${LOOSE}' returning id`), LOOSE)
      assert.equal(trying(ADMIN_A, `delete from public.plans where id = '${PLAN_A}' returning id`), PLAN_A)
      assert.throws(() => as(ADMIN_A, insertCharge(id(503), SCHOOL_B, STUDENT_B)), RLS)
      assert.throws(() => as(ADMIN_A, `update public.charges set school_id = '${SCHOOL_B}' where id = '${LOOSE}'`), RLS)

      // Admin de outra escola: não vê nem altera nada da escola A.
      assert.deepEqual(visible(ADMIN_B, 'charges'), [OTHER_SCHOOL])
      assert.equal(trying(ADMIN_B, `update public.charges set status = 'paid' where school_id = '${SCHOOL_A}' returning id`), '')
      assert.equal(trying(ADMIN_B, `delete from public.charges where school_id = '${SCHOOL_A}' returning id`), '')
      assert.throws(() => as(ADMIN_B, insertCharge(id(504), SCHOOL_A, STUDENT_A)), RLS)

      // Professor: não lê, não grava e não apaga, nem em cascata.
      assert.deepEqual(visible(TEACHER_A, 'charges'), [])
      assert.throws(() => as(TEACHER_A, insertCharge(id(505), SCHOOL_A, STUDENT_A)), RLS)
      assert.equal(trying(TEACHER_A, `update public.charges set status = 'paid', amount = 1 returning id`), '')
      assert.equal(trying(TEACHER_A, 'delete from public.charges returning id'), '')
      assert.throws(() => as(TEACHER_A, `delete from public.plans where id = '${PLAN_A}'`), ONLY_ADMIN_DELETES)
      assert.throws(() => as(TEACHER_A, `delete from public.enrollments where id = '${ENROLLMENT_A}'`), ONLY_ADMIN_DELETES)

      // Aluno: lê as dele (do plano e avulsa) e mais nada.
      assert.deepEqual(visible(STUDENT_A, 'charges'), [BY_PLAN, LOOSE])
      assert.deepEqual(visible(CLASSMATE_A, 'charges'), [CLASSMATE])
      assert.throws(() => as(STUDENT_A, insertCharge(id(506), SCHOOL_A, STUDENT_A)), RLS)
      assert.equal(trying(STUDENT_A, `update public.charges set status = 'paid' returning id`), '')
      assert.equal(trying(STUDENT_A, 'delete from public.charges returning id'), '')

      // Superadmin: tudo, em qualquer escola.
      assert.deepEqual(visible(SUPERADMIN, 'charges'), [BY_PLAN, LOOSE, CLASSMATE, OTHER_SCHOOL])
      assert.equal(trying(SUPERADMIN, `${insertCharge(id(507), SCHOOL_B, STUDENT_B)} returning id`), id(507))
      assert.equal(trying(SUPERADMIN, `update public.charges set status = 'paid' where id = '${OTHER_SCHOOL}' returning id`), OTHER_SCHOOL)
      assert.equal(trying(SUPERADMIN, `delete from public.charges where id = '${OTHER_SCHOOL}' returning id`), OTHER_SCHOOL)

      // Sem login: nada.
      assert.equal(as(null, 'select id from public.charges', 'anon'), '')
      assert.throws(() => as(null, insertCharge(id(508), SCHOOL_A, STUDENT_A), 'anon'), RLS)
      assert.equal(sql(`select has_function_privilege('authenticated', 'public.enforce_charge_delete_admin()', 'execute')`), 'f')

      // Nenhuma tentativa acima deixou rastro.
      assert.equal(count('charges'), 4)
      assert.equal(count('charges', `status <> 'pending' or amount = 1`), 0)

      // Servidor: webhook e cron gravam, e excluir a conta do aluno leva as cobranças dele.
      as(null, `update public.charges set status = 'paid' where id = '${BY_PLAN}'`, 'service_role')
      as(null, `delete from public.charges where id = '${CLASSMATE}'`, 'service_role')
      as(null, `delete from auth.users where id = '${STUDENT_A}'`, 'supabase_auth_admin')
      assert.equal(count('charges'), 1)
    })
  })
}
