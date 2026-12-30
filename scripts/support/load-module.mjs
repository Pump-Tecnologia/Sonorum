// Carrega um módulo TypeScript do app nos testes, seguindo os imports "@/..." e
// trocando por mocks o que for pedido. Sem rede e sem build.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const nodeRequire = createRequire(import.meta.url)

function resolveAlias(id) {
  const base = join(ROOT, id.slice(2))
  const found = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(existsSync)
  if (!found) throw new Error(`Módulo não encontrado: ${id}`)
  return found
}

/** Devolve um `load(id)` que compartilha os módulos já carregados entre chamadas. */
export function createLoader(mocks = {}) {
  const cache = new Map()
  function load(id) {
    if (id === 'server-only') return {}
    if (id in mocks) return mocks[id]
    if (!id.startsWith('@/')) return nodeRequire(id)
    const file = resolveAlias(id)
    if (cache.has(file)) return cache.get(file).exports
    const loaded = { exports: {} }
    cache.set(file, loaded)
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    vm.runInThisContext(`(function (exports, module, require) {${code}\n})`, { filename: file })(loaded.exports, loaded, load)
    return loaded.exports
  }
  return load
}
