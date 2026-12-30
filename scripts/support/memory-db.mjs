// Banco em memória com o pedaço da API do supabase-js usado na cobrança dos alunos.
// Cobre filtros e gravações; regras de acesso (RLS) são testadas no Postgres.

function splitTop(text) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else current += char
  }
  return [...parts, current]
}

function compare(op, left, right) {
  if (op === 'is') return right === 'null' ? left == null : left === right
  if (op === 'eq') return String(left) === right
  if (op === 'in') return right.slice(1, -1).split(',').includes(String(left))
  if (op === 'lt') return left != null && String(left) < right
  throw new Error(`Operador sem suporte: ${op}`)
}

function condition(text) {
  if (text.startsWith('and(')) {
    const all = splitTop(text.slice(4, -1)).map(condition)
    return (row) => all.every((check) => check(row))
  }
  const [, column, op, value] = text.match(/^([a-z_]+)\.([a-z]+)\.(.*)$/)
  return (row) => compare(op, row[column], value.replace(/^"|"$/g, ''))
}

class Query {
  constructor(rows, keyColumn) {
    this.rows = rows
    this.keyColumn = keyColumn
    this.filters = []
    this.write = null
    this.max = Infinity
    this.single_ = false
  }
  select() { return this }
  where(check) { this.filters.push(check); return this }
  eq(column, value) { return this.where((row) => row[column] === value) }
  neq(column, value) { return this.where((row) => row[column] !== value) }
  is(column, value) { return this.where((row) => (value === null ? row[column] == null : row[column] === value)) }
  in(column, values) { return this.where((row) => values.includes(row[column])) }
  lt(column, value) { return this.where((row) => row[column] != null && row[column] < value) }
  or(text) {
    const any = splitTop(text).map(condition)
    return this.where((row) => any.some((check) => check(row)))
  }
  order() { return this }
  limit(max) { this.max = max; return this }
  maybeSingle() { this.single_ = true; return this }
  update(values) { this.write = { kind: 'update', values }; return this }
  upsert(values) { this.write = { kind: 'upsert', values }; return this }

  run() {
    if (this.write?.kind === 'upsert') {
      const { values } = this.write
      const current = this.rows.find((row) => row[this.keyColumn] === values[this.keyColumn])
      if (current) Object.assign(current, values)
      else this.rows.push({ ...values })
      return { data: null, error: null }
    }
    const matched = this.rows.filter((row) => this.filters.every((check) => check(row))).slice(0, this.max)
    if (this.write) {
      for (const row of matched) Object.assign(row, { updated_at: new Date().toISOString() }, this.write.values)
    }
    const data = matched.map((row) => structuredClone(row))
    return { data: this.single_ ? (data[0] ?? null) : data, error: null }
  }
  // Como na rede: a consulta só roda quando alguém espera por ela.
  then(resolve, reject) {
    return new Promise((done) => setImmediate(done)).then(() => this.run()).then(resolve, reject)
  }
}

const KEYS = { school_asaas_credentials: 'school_id', student_payers: 'student_id' }

export function createMemoryDb(tables) {
  return {
    tables,
    client: { from: (name) => new Query((tables[name] ??= []), KEYS[name] ?? 'id') },
  }
}
