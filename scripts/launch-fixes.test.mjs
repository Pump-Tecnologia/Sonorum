// Regressão local sem rede: correções do pacote do lançamento (dez/2026).
// Rode com: node --test scripts/launch-fixes.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)

function load(path, mocks = {}) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, process, require: (id) => (id in mocks ? mocks[id] : require(id)) })
  return exports
}

test('e-mail repetido é reconhecido pelo código e pelas duas formas da mensagem', () => {
  const { isDuplicateEmailError } = load('../lib/users/duplicate-email.ts')
  assert.equal(isDuplicateEmailError({ code: 'email_exists', message: 'x' }), true)
  assert.equal(isDuplicateEmailError({ message: 'A user with this email address has already been registered' }), true)
  assert.equal(isDuplicateEmailError({ message: 'User already registered' }), true)
  assert.equal(isDuplicateEmailError({ message: 'Database error creating new user' }), false)
  assert.equal(isDuplicateEmailError(null), false)
})

test('clicar num dia da visão de mês preenche Início e Fim', () => {
  const { seedLessonRange } = load('../lib/schedule/new-lesson-range.ts')
  assert.deepEqual({ ...seedLessonRange({ start: '2026-12-10', end: '2026-12-11' }, 1) }, { start: '2026-12-10T09:00', end: '2026-12-10T10:00' })
  assert.deepEqual(
    { ...seedLessonRange({ start: '2026-12-10T14:00:00-03:00', end: '2026-12-10T15:30:00-03:00' }, 1) },
    { start: '2026-12-10T14:00', end: '2026-12-10T15:30' },
  )
  assert.deepEqual({ ...seedLessonRange(undefined, 1) }, { start: '', end: '' })
})

test('nova senha separa senha repetida, fraca e link vencido', () => {
  const { updatePasswordErrorMessage } = load('../lib/auth/password-errors.ts')
  assert.match(updatePasswordErrorMessage({ code: 'same_password' }), /diferente da atual/)
  assert.match(updatePasswordErrorMessage({ code: 'weak_password' }), /fraca/)
  assert.match(updatePasswordErrorMessage({ name: 'AuthSessionMissingError' }), /venceu/)
  assert.match(updatePasswordErrorMessage({ code: 'unexpected_failure' }), /Tente de novo/)
})

test('média do relatório ignora quesito não avaliado', () => {
  const { reportScoreAverage } = load('../lib/reports/scores.ts')
  assert.equal(reportScoreAverage({ technique_score: 5, theory_score: 0, repertoire_score: 0, practice_score: 0 }), 5)
  assert.equal(reportScoreAverage({ technique_score: 4, theory_score: 2, repertoire_score: null, practice_score: 0 }), 3)
  assert.equal(reportScoreAverage({ technique_score: 0, theory_score: 0, repertoire_score: 0, practice_score: 0 }), null)
})
