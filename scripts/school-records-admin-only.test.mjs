// SQL real em cluster PostgreSQL temporário. Não acessa .env nem Supabase.
// Requer binários PostgreSQL instalados: node --test scripts/school-records-admin-only.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { RLS, id, migration, person, withDatabase } from './support/temp-postgres.mjs'

const SCHOOL_A = id(101)
const SCHOOL_B = id(102)
const SUPERADMIN = id(1)
const ADMIN_A = id(2)
const TEACHER_A = id(3)
const COLLEAGUE_A = id(4)
const STUDENT_A = id(5)
const CLASSMATE_A = id(6)
const NEWCOMER_A = id(7) // aluno ainda sem matrícula
const ADMIN_B = id(8)
const STUDENT_B = id(9)

const PLAN_A = id(201)
const UNUSED_PLAN_A = id(202)
const PLAN_B = id(203)
const ENROLLMENT_A = id(301)
const ENROLLMENT_CLASSMATE = id(302)
const ENROLLMENT_B = id(303)
const TEACHER_ROW = id(401)
const COLLEAGUE_ROW = id(402)
const TEACHER_ROW_B = id(403)
const ROOM_A = id(501)
const ROOM_B = id(502)

const BASE = [
  '0001_schema', '0002_rls', '0003_auth_hook', '0004_harden_functions', '0009_rooms', '0015_plan_billing',
  '0016_charges_unique', '0017_enrollment_cancelled_at', '0018_saas_payments', '0020_pix_avulsa', '0029_teacher_membership',
  '0031_atomic_saas_payment_approval', '0041_student_records_same_school',
]
const CHARGES_ONLY = '0045_charges_admin_only'
const ADMIN_ONLY = '0046_school_records_admin_only'

const SEED = `
  insert into public.schools(id, name, slug) values ('${SCHOOL_A}', 'Escola A', 'a'), ('${SCHOOL_B}', 'Escola B', 'b');
  ${person(SUPERADMIN, 'superadmin')}
  ${person(ADMIN_A, 'admin', SCHOOL_A)}
  ${person(TEACHER_A, 'teacher', SCHOOL_A)}
  ${person(COLLEAGUE_A, 'teacher', SCHOOL_A)}
  ${person(STUDENT_A, 'student', SCHOOL_A)}
  ${person(CLASSMATE_A, 'student', SCHOOL_A)}
  ${person(NEWCOMER_A, 'student', SCHOOL_A)}
  ${person(ADMIN_B, 'admin', SCHOOL_B)}
  ${person(STUDENT_B, 'student', SCHOOL_B)}
  insert into public.plans(id, school_id, name, amount) values
    ('${PLAN_A}', '${SCHOOL_A}', 'Mensal', 200), ('${UNUSED_PLAN_A}', '${SCHOOL_A}', 'Sem aluno', 90),
    ('${PLAN_B}', '${SCHOOL_B}', 'Mensal', 300);
  insert into public.enrollments(id, school_id, student_id, plan_id, due_day) values
    ('${ENROLLMENT_A}', '${SCHOOL_A}', '${STUDENT_A}', '${PLAN_A}', 10),
    ('${ENROLLMENT_CLASSMATE}', '${SCHOOL_A}', '${CLASSMATE_A}', '${PLAN_A}', 10),
    ('${ENROLLMENT_B}', '${SCHOOL_B}', '${STUDENT_B}', '${PLAN_B}', 10);
  insert into public.teachers(id, user_id, school_id) values
    ('${TEACHER_ROW}', '${TEACHER_A}', '${SCHOOL_A}'), ('${COLLEAGUE_ROW}', '${COLLEAGUE_A}', '${SCHOOL_A}'),
    ('${TEACHER_ROW_B}', '${ADMIN_B}', '${SCHOOL_B}');
  insert into public.rooms(id, school_id, name) values
    ('${ROOM_A}', '${SCHOOL_A}', 'Sala 1'), ('${ROOM_B}', '${SCHOOL_B}', 'Sala 1');`

const DATABASE = { migrations: BASE, seed: SEED }

// Uma linha nova e uma mudança de cada tabela, para repetir as mesmas tentativas com cada papel.
const TABLES = {
  enrollments: {
    ofSchoolA: [ENROLLMENT_A, ENROLLMENT_CLASSMATE],
    ofSchoolB: ENROLLMENT_B,
    create: (key, school) => `insert into public.enrollments(id, school_id, student_id, plan_id, due_day)
      values ('${key}', '${school}', '${school === SCHOOL_A ? NEWCOMER_A : STUDENT_B}', '${school === SCHOOL_A ? PLAN_A : PLAN_B}', 5)`,
    change: 'custom_amount = 1',
  },
  plans: {
    ofSchoolA: [PLAN_A, UNUSED_PLAN_A],
    ofSchoolB: PLAN_B,
    create: (key, school) => `insert into public.plans(id, school_id, name, amount) values ('${key}', '${school}', 'Novo', 10)`,
    change: 'amount = 1',
  },
  teachers: {
    ofSchoolA: [TEACHER_ROW, COLLEAGUE_ROW],
    ofSchoolB: TEACHER_ROW_B,
    create: (key, school) => `insert into public.teachers(id, school_id, user_id)
      values ('${key}', '${school}', '${school === SCHOOL_A ? ADMIN_A : STUDENT_B}')`,
    change: `status = 'inactive'`,
  },
  rooms: {
    ofSchoolA: [ROOM_A],
    ofSchoolB: ROOM_B,
    create: (key, school) => `insert into public.rooms(id, school_id, name) values ('${key}', '${school}', 'Nova')`,
    change: 'active = false',
  },
}

test('antes da migration, o professor mudava matrículas e apagava planos, professores e salas', () => {
  withDatabase(DATABASE, ({ trying }) => {
    const { create } = TABLES.enrollments
    assert.equal(trying(TEACHER_A, `update public.enrollments set custom_amount = 1 where id = '${ENROLLMENT_A}' returning custom_amount`), '1.00')
    assert.equal(trying(TEACHER_A, `update public.enrollments set student_id = '${NEWCOMER_A}' where id = '${ENROLLMENT_A}' returning student_id`), NEWCOMER_A)
    assert.equal(trying(TEACHER_A, `${create(id(601), SCHOOL_A)} returning id`), id(601))
    const removable = { enrollments: ENROLLMENT_A, plans: UNUSED_PLAN_A, teachers: COLLEAGUE_ROW, rooms: ROOM_A }
    for (const [table, key] of Object.entries(removable)) {
      assert.equal(trying(TEACHER_A, `delete from public.${table} where id = '${key}' returning id`), key, table)
    }
  })
})

// A 0045 ainda não foi aplicada em produção: a ordem entre as duas não pode importar.
for (const order of [[ADMIN_ONLY], [CHARGES_ONLY, ADMIN_ONLY], [ADMIN_ONLY, CHARGES_ONLY]]) {
  test(`só o admin da escola mexe nos cadastros (${order.map((name) => name.slice(0, 4)).join(' e ')})`, () => {
    withDatabase(DATABASE, ({ sql, as, trying, visible, count }) => {
      for (const name of order) sql(migration(name))
      sql(migration(ADMIN_ONLY)) // reaplicar é seguro

      for (const [table, { ofSchoolA, ofSchoolB, create, change }] of Object.entries(TABLES)) {
        const newRow = id(602)
        const changeAll = `update public.${table} set ${change} returning id`
        const removeAll = `delete from public.${table} returning id`
        const lines = (keys) => [...keys].sort().join('\n')
        const sorted = (text) => lines(text.split('\n'))

        // Admin: tudo, e só na escola dele. Um UPDATE ou DELETE sem filtro não passa dela.
        assert.deepEqual(visible(ADMIN_A, table), ofSchoolA, table)
        assert.equal(trying(ADMIN_A, `${create(newRow, SCHOOL_A)} returning id`), newRow, table)
        assert.equal(sorted(trying(ADMIN_A, changeAll)), lines(ofSchoolA), table)
        assert.equal(sorted(trying(ADMIN_A, removeAll)), lines(ofSchoolA), table)
        assert.throws(() => as(ADMIN_A, create(newRow, SCHOOL_B)), RLS, table)
        assert.throws(() => as(ADMIN_A, `update public.${table} set school_id = '${SCHOOL_B}' where id = '${ofSchoolA[0]}'`), RLS, table)

        // Admin de outra escola: só a dele.
        assert.deepEqual(visible(ADMIN_B, table), [ofSchoolB], table)
        assert.equal(trying(ADMIN_B, changeAll), ofSchoolB, table)
        assert.equal(trying(ADMIN_B, removeAll), ofSchoolB, table)
        assert.throws(() => as(ADMIN_B, create(newRow, SCHOOL_A)), RLS, table)

        // Professor e aluno: não gravam nem apagam nada.
        for (const uid of [TEACHER_A, STUDENT_A]) {
          assert.throws(() => as(uid, create(newRow, SCHOOL_A)), RLS, table)
          assert.equal(trying(uid, changeAll), '', table)
          assert.equal(trying(uid, removeAll), '', table)
        }

        // Superadmin: todas as escolas. Sem login: nada.
        assert.deepEqual(visible(SUPERADMIN, table), [...ofSchoolA, ofSchoolB], table)
        assert.equal(trying(SUPERADMIN, `${create(newRow, SCHOOL_A)} returning id`), newRow, table)
        assert.equal(as(null, `select id from public.${table}`, 'anon'), '', table)
      }

      // O que as telas do professor leem continua: salas, planos da escola e colegas.
      assert.deepEqual(visible(TEACHER_A, 'rooms'), [ROOM_A])
      assert.deepEqual(visible(TEACHER_A, 'teachers'), [TEACHER_ROW, COLLEAGUE_ROW])
      assert.deepEqual(visible(TEACHER_A, 'plans'), [PLAN_A, UNUSED_PLAN_A])
      // Quanto cada aluno paga não aparece em nenhuma tela dele.
      assert.deepEqual(visible(TEACHER_A, 'enrollments'), [])

      // O aluno lê a própria matrícula, com o nome do plano e a sala, e não vê os professores.
      assert.deepEqual(visible(STUDENT_A, 'enrollments'), [ENROLLMENT_A])
      assert.deepEqual(visible(STUDENT_A, 'plans'), [PLAN_A, UNUSED_PLAN_A])
      assert.deepEqual(visible(STUDENT_A, 'rooms'), [ROOM_A])
      assert.deepEqual(visible(STUDENT_A, 'teachers'), [])

      // Nenhuma tentativa acima deixou rastro.
      assert.deepEqual(Object.keys(TABLES).map((table) => count(table)), [3, 3, 3, 2])

      // A matrícula pelo app passa por uma função do banco, que também é só do admin.
      const enroll = `select public.replace_active_enrollment('${NEWCOMER_A}', '${PLAN_A}', 5, null) ->> 'ok'`
      assert.equal(trying(ADMIN_A, enroll), 'true')
      assert.equal(trying(TEACHER_A, enroll), 'false')

      // Servidor: cadastra e remove professor, e excluir a conta leva a matrícula junto.
      as(null, `delete from public.teachers where id = '${COLLEAGUE_ROW}'`, 'service_role')
      as(null, `delete from auth.users where id = '${STUDENT_A}'`, 'supabase_auth_admin')
      assert.equal(count('teachers'), 2)
      assert.equal(count('enrollments'), 2)
    })
  })
}
