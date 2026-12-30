// Asaas de mentira, por HTTP, com as respostas no formato da documentação oficial
// (conferida em 15/12/2026). Serve só para testes locais, via ASAAS_API_BASE.
import { createServer } from 'node:http'

export const PARENT_KEY = 'chave-principal-de-teste'

// Só o necessário para conferir o envio de documento: os campos de texto e se veio arquivo.
function multipart(raw) {
  const fields = {}
  let hasFile = false
  for (const part of raw.split(/--[^\r\n]+/)) {
    const name = part.match(/name="([^"]+)"/)?.[1]
    if (!name) continue
    if (/filename="/.test(part)) hasFile = true
    else fields[name] = part.split('\r\n\r\n')[1]?.replace(/\r\n$/, '') ?? ''
  }
  return { multipart: true, fields, hasFile }
}

export async function startFakeAsaas() {
  const state = {
    accounts: [], customers: [], payments: [], requests: [], documents: [], transfers: [],
    /** Próximas respostas forçadas: { match: 'POST /payments', status, body, afterWork }. */
    failures: [],
    nextId: 1,
  }
  const newId = (prefix) => `${prefix}_${String(state.nextId++).padStart(6, '0')}`
  const problem = (code, description) => ({ errors: [{ code, description }] })

  function handle(method, path, query, body, key) {
    const account = state.accounts.find((item) => item.apiKey === key)
    if (path === '/accounts' && method === 'POST') {
      if (key !== PARENT_KEY) return [401, problem('invalid_access_token', 'Chave inválida')]
      const missing = ['name', 'email', 'cpfCnpj', 'mobilePhone', 'incomeValue', 'address', 'addressNumber', 'province', 'postalCode'].find((field) => !body[field])
      if (missing) return [400, problem('invalid_object', `O campo ${missing} deve ser informado.`)]
      const hook = body.webhooks?.[0]
      const missingHook = ['name', 'url', 'email', 'enabled', 'interrupted', 'events', 'sendType'].find((field) => hook?.[field] === undefined)
      if (missingHook) return [400, problem('invalid_webhook', `O campo ${missingHook} do webhook deve ser informado.`)]
      if (state.accounts.some((item) => item.cpfCnpj === body.cpfCnpj)) return [400, problem('invalid_cpfCnpj', 'O CPF/CNPJ já está em uso.')]
      const created = { id: newId('acc'), walletId: newId('wal'), apiKey: `chave-${newId('sub')}`, general: 'PENDING', ...body }
      state.accounts.push(created)
      return [200, { id: created.id, walletId: created.walletId, accessToken: { apiKey: created.apiKey } }]
    }
    if (!account) return [401, problem('invalid_access_token', 'Chave inválida')]
    if (path === '/myAccount/status') return [200, { id: account.id, general: account.general }]
    if (path === '/myAccount/documents') return [200, { rejectReasons: null, data: state.documents }]
    const documentId = path.match(/^\/myAccount\/documents\/([^/]+)$/)?.[1]
    if (documentId && method === 'POST') {
      const group = state.documents.find((item) => item.id === documentId)
      if (!group) return [404, {}]
      if (!body?.multipart || !body.fields.type || !body.hasFile) return [400, problem('invalid_document', 'Envie o arquivo.')]
      group.status = 'PENDING'
      group.sentType = body.fields.type
      return [200, { id: documentId, status: 'PENDING' }]
    }
    if (path === '/myAccount/commercialInfo/' || path === '/myAccount/commercialInfo') {
      return [200, { cpfCnpj: account.cpfCnpj, name: account.name, personType: account.cpfCnpj.length === 11 ? 'FISICA' : 'JURIDICA' }]
    }
    if (path === '/finance/balance') return [200, { balance: account.balance ?? 0 }]
    if (path === '/transfers' && method === 'POST') {
      const balance = account.balance ?? 0
      if (!(body.value > 0) || body.value > balance) return [400, problem('insufficient_balance', 'Saldo insuficiente para a transferência.')]
      if (account.missingPixKey) return [400, problem('invalid_pixAddressKey', 'Chave Pix não encontrada.')]
      account.balance = Math.round((balance - body.value) * 100) / 100
      const transfer = { id: newId('tra'), owner: account.id, status: 'PENDING', value: body.value, netValue: body.value, transferFee: 0, dateCreated: '2026-12-15', failReason: null, ...body }
      state.transfers.push(transfer)
      return [200, transfer]
    }
    if (path === '/transfers') {
      const limit = Number(query.get('limit') ?? 10)
      return [200, { object: 'list', data: state.transfers.filter((item) => item.owner === account.id).slice(-limit).reverse() }]
    }

    if (path === '/customers' && method === 'POST') {
      if (!body.name || !body.cpfCnpj) return [400, problem('invalid_cpfCnpj', 'O CPF/CNPJ deve ser informado.')]
      const customer = { id: newId('cus'), owner: account.id, ...body }
      state.customers.push(customer)
      return [200, customer]
    }
    const customerId = path.match(/^\/customers\/([^/]+)$/)?.[1]
    if (customerId && method === 'PUT') {
      const customer = state.customers.find((item) => item.id === customerId && item.owner === account.id)
      if (!customer) return [404, {}]
      Object.assign(customer, body)
      return [200, customer]
    }

    const mine = state.payments.filter((item) => item.owner === account.id)
    if (path === '/payments' && method === 'POST') {
      if (!state.customers.some((item) => item.id === body.customer && item.owner === account.id)) return [400, problem('invalid_customer', 'Cliente inválido.')]
      const id = newId('pay')
      const payment = { id, owner: account.id, status: 'PENDING', deleted: false, invoiceUrl: `https://www.asaas.com/i/${id}`, ...body }
      state.payments.push(payment)
      return [200, payment]
    }
    if (path === '/payments') return [200, { object: 'list', data: mine.filter((item) => item.externalReference === query.get('externalReference')) }]

    const [, paymentId, action] = path.match(/^\/payments\/([^/]+)(?:\/(\w+))?$/) ?? []
    const payment = mine.find((item) => item.id === paymentId)
    if (!payment) return [404, {}]
    if (action === 'pixQrCode') return [200, { encodedImage: 'iVBORw0KGgo=', payload: `000201-${payment.id}`, expirationDate: '2027-01-01 23:59:59' }]
    if (method === 'DELETE') {
      if (payment.status !== 'PENDING' && payment.status !== 'OVERDUE') return [400, problem('invalid_action', 'Cobrança recebida não pode ser removida.')]
      payment.deleted = true
      return [200, { deleted: true, id: payment.id }]
    }
    return [200, payment]
  }

  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const url = new URL(req.url, 'http://localhost')
    const body = !raw ? undefined : String(req.headers['content-type']).startsWith('multipart/') ? multipart(raw) : JSON.parse(raw)
    state.requests.push({ call: `${req.method} ${url.pathname}`, body })
    const index = state.failures.findIndex((item) => `${req.method} ${url.pathname}`.startsWith(item.match))
    const failure = index >= 0 ? state.failures.splice(index, 1)[0] : null
    let answer = failure && !failure.afterWork ? null : handle(req.method, url.pathname, url.searchParams, body, req.headers.access_token)
    if (failure) answer = [failure.status, failure.body ?? {}]
    res.writeHead(answer[0], { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(answer[1]))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))

  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    calls: (call) => state.requests.filter((item) => item.call === call),
    close: () => new Promise((done) => server.close(done)),
  }
}
