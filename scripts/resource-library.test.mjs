// Regressão local sem rede: executa as actions reais da biblioteca com um banco falso.
// Rode com: node --test scripts/resource-library.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

// Carrega o arquivo real; os imports "@/..." que não forem simulados também vêm do projeto.
function load(path, mocks, logs = []) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    FormData,
    File,
    console: { error: (...args) => logs.push(args) },
    require: (id) => {
      if (id in mocks) return mocks[id]
      if (id.startsWith('@/')) return load(`${id.slice(2)}.ts`, mocks, logs)
      return require(id)
    },
  })
  return exports
}

const template = (id, extra = {}) => ({
  id,
  title: `Modelo ${id}`,
  description: null,
  category: 'Teoria',
  instrument_category: null,
  instrument: null,
  difficulty: 'Iniciante',
  content_type: 'Texto',
  body: 'conteúdo',
  file_path: null,
  content_link: null,
  version: 3,
  active: true,
  ...extra,
})

function fakeDb({ failRead, failInsert } = {}) {
  const tables = {
    resource_templates: [template('t1'), template('t2'), template('t3', { active: false })],
    pedagogical_resources: [
      { school_id: 'escola-a', template_id: 't1' },
      { school_id: 'escola-a', template_id: null },
      { school_id: 'escola-b', template_id: 't2' },
    ],
    schools: [{ id: 'escola-a' }, { id: 'escola-b' }],
  }
  const inserted = []
  const from = (table) => {
    const filters = []
    const query = {
      select: () => query,
      eq: (column, value) => { filters.push((row) => row[column] === value); return query },
      not: (column) => { filters.push((row) => row[column] !== null); return query },
      maybeSingle: async () => ({ data: tables[table].filter((row) => filters.every((keep) => keep(row)))[0] ?? null, error: null }),
      insert: (rows) => {
        const list = [].concat(rows)
        const failed = failInsert && table === 'pedagogical_resources'
        if (table === 'pedagogical_resources' && !failed) {
          inserted.push(...list)
          tables[table].push(...list)
        }
        const reply = { data: { id: 'escola-nova' }, error: failed ? { message: 'falha' } : null }
        return { select: () => ({ single: async () => reply }), then: (resolve, reject) => Promise.resolve(reply).then(resolve, reject) }
      },
      then: (resolve, reject) => {
        const reply = failRead === table
          ? { data: null, error: { message: 'falha' } }
          : { data: tables[table].filter((row) => filters.every((keep) => keep(row))), error: null }
        return Promise.resolve(reply).then(resolve, reject)
      },
    }
    return query
  }
  return { client: { from }, inserted }
}

function setup(me, options) {
  const db = fakeDb(options)
  const logs = []
  const revalidated = []
  const mocks = {
    'server-only': {},
    'next/cache': { revalidatePath: (path) => revalidated.push(path) },
    'next/navigation': { redirect: () => assert.fail('Não deve redirecionar') },
    '@/lib/auth/session': { getCurrentUser: async () => me },
    '@/lib/auth/access': { getActiveUser: async () => me, isAccountLocked: async () => false },
    '@/lib/supabase/server': { createAdminClient: async () => db.client, createClient: async () => db.client },
    '@/lib/storage/resources': {},
  }
  return {
    ...db,
    logs,
    revalidated,
    restoreLibrary: () => load('lib/actions/resources.ts', mocks, logs).restoreLibrary(),
    resources: load('lib/actions/resources.ts', mocks, logs),
    templates: load('lib/actions/resource-templates.ts', mocks, logs),
    schools: () => load('lib/actions/schools.ts', {
      ...mocks,
      '@/lib/notifications/credentials': { sendCredentialsEmail: async () => ({ ok: true }) },
      '@/lib/users/admin': { createUserWithProfile: async () => ({ ok: true, userId: 'u' }), generatePassword: () => 'x' },
    }, logs),
  }
}

for (const role of ['admin', 'teacher']) {
  test(`${role} restaura só as cópias que faltam na própria escola`, async () => {
    const app = setup({ id: 'u', role, schoolId: 'escola-a' })
    await app.restoreLibrary()
    assert.equal(app.inserted.length, 1)
    const [copy] = app.inserted
    assert.equal(copy.school_id, 'escola-a')
    assert.equal(copy.template_id, 't2')
    assert.equal(copy.template_version, 3)
    assert.equal(copy.customized, false)
    assert.deepEqual(app.revalidated, ['/resources'])
  })
}

test('restaurar de novo não duplica', async () => {
  const app = setup({ id: 'u', role: 'admin', schoolId: 'escola-a' })
  await app.restoreLibrary()
  await app.restoreLibrary()
  assert.equal(app.inserted.length, 1)
})

for (const [label, me] of [
  ['sem sessão', null],
  ['aluno', { role: 'student', schoolId: 'escola-a' }],
  ['sem escola', { role: 'admin', schoolId: null }],
  ['superadmin sem escola', { role: 'superadmin', schoolId: null }],
]) {
  test(`${label} não restaura nada`, async () => {
    const app = setup(me)
    await app.restoreLibrary()
    assert.equal(app.inserted.length, 0)
  })
}

for (const table of ['pedagogical_resources', 'resource_templates']) {
  test(`falha ao ler ${table} não grava nada e fica registrada`, async () => {
    const app = setup({ id: 'u', role: 'admin', schoolId: 'escola-a' }, { failRead: table })
    await app.restoreLibrary()
    assert.equal(app.inserted.length, 0)
    assert.equal(app.logs.length, 1)
    assert.ok(app.logs[0].includes('escola-a'))
  })
}

test('falha ao gravar fica registrada', async () => {
  const app = setup({ id: 'u', role: 'admin', schoolId: 'escola-a' }, { failInsert: true })
  await app.restoreLibrary()
  assert.equal(app.inserted.length, 0)
  assert.equal(app.logs.length, 1)
})

test('superadmin completa o catálogo em todas as escolas', async () => {
  const app = setup({ role: 'superadmin', schoolId: null })
  await app.templates.provisionAllSchools()
  assert.deepEqual(
    app.inserted.map((row) => `${row.school_id}:${row.template_id}`).sort(),
    ['escola-a:t2', 'escola-b:t1'],
  )
})

test('admin de escola não empurra o catálogo para as escolas', async () => {
  const app = setup({ role: 'admin', schoolId: 'escola-a' })
  await app.templates.provisionAllSchools()
  assert.equal(app.inserted.length, 0)
})

test('escola nova nasce com a biblioteca do catálogo', async () => {
  const app = setup({ role: 'superadmin', schoolId: null })
  const form = new FormData()
  for (const [key, value] of Object.entries({ name: 'Escola Nova', adminEmail: 'qa@sonorum.test', planType: 'professional', monthlyPrice: '10' })) form.set(key, value)
  const result = await app.schools().createSchool({ ok: false }, form)
  assert.equal(result.ok, true)
  assert.deepEqual(app.inserted.map((row) => `${row.school_id}:${row.template_id}`).sort(), ['escola-nova:t1', 'escola-nova:t2'])
})

// Toda função exportada de um arquivo "use server" pode ser chamada de fora com qualquer argumento.
for (const role of ['admin', 'teacher']) {
  test(`${role} não cria item na biblioteca de outra escola, mesmo forjando os argumentos`, async () => {
    const app = setup({ id: 'u', role, schoolId: 'escola-a' })
    const forged = new FormData()
    for (const [key, value] of Object.entries({
      schoolId: 'escola-b', school_id: 'escola-b', title: 'Forjado', category: 'Teoria', difficulty: 'Iniciante', contentType: 'Texto',
    })) forged.set(key, value)
    const actions = [...Object.entries(app.resources), ...Object.entries(app.templates)]
    for (const [name, action] of actions) {
      for (const args of [['escola-b', forged], [forged], [{ ok: false }, forged]]) {
        // Recusas e redirecionamentos viram exceção aqui; o que importa é o que foi gravado.
        await Promise.resolve().then(() => action(...args)).catch(() => {})
        assert.ok(app.inserted.every((row) => row.school_id === 'escola-a'), name)
      }
    }
    // Prova que as chamadas chegaram a gravar, e não só falharam antes.
    assert.ok(app.inserted.some((row) => row.title === 'Forjado'))
    assert.ok(app.inserted.some((row) => row.template_id === 't2'))
  })
}

test('a cópia do catálogo fica fora das actions', () => {
  const source = readFileSync(new URL('../lib/resources/catalog.ts', import.meta.url), 'utf8')
  assert.match(source, /^import 'server-only'$/m)
  assert.doesNotMatch(source, /^\s*['"]use server['"]/m)
  assert.equal('copyCatalogToSchool' in setup(null).templates, false)
})
