// Chamada HTTP à API do Asaas, usada pela cobrança dos alunos (subcontas).
// A chave vem sempre por parâmetro: cada escola tem a sua.

const DEFAULT_TIMEOUT_MS = 15_000
const PRODUCTION_URL = 'https://api.asaas.com/v3'
const SANDBOX_URL = 'https://api-sandbox.asaas.com/v3'

interface AsaasErrorBody {
  errors?: { code?: string; description?: string }[]
}

/** Falha numa chamada ao Asaas. `status` 0 = sem resposta (rede ou tempo esgotado). */
export class AsaasError extends Error {
  readonly status: number
  readonly code: string | null
  /** Descrição do Asaas, em português. Pode citar dados enviados: só para quem preencheu. */
  readonly description: string | null

  constructor(message: string, status: number, code: string | null = null, description: string | null = null) {
    super(message)
    this.name = 'AsaasError'
    this.status = status
    this.code = code
    this.description = description
  }
}

export function asaasApiBase(): string {
  // Endereço alternativo só para testes locais com um servidor de mentira.
  const override = process.env.ASAAS_API_BASE
  if (override && process.env.NODE_ENV !== 'production') return override.replace(/\/$/, '')
  return process.env.ASAAS_ENV === 'sandbox' ? SANDBOX_URL : PRODUCTION_URL
}

async function readError(res: Response): Promise<{ code: string | null; description: string | null }> {
  try {
    const body = (await res.json()) as AsaasErrorBody
    return { code: body.errors?.[0]?.code ?? null, description: body.errors?.[0]?.description ?? null }
  } catch {
    return { code: null, description: null }
  }
}

export async function asaasRequest<T>(
  apiKey: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  // O caminho sem a busca vai para a mensagem de erro; a busca pode ter dado pessoal.
  const label = `${method} ${path.split('?')[0]}`
  // Arquivo (envio de documento) vai como multipart: o fetch monta o cabeçalho.
  const isForm = body instanceof FormData
  const headers: Record<string, string> = { access_token: apiKey, 'User-Agent': 'Sonorum' }
  if (!isForm) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`${asaasApiBase()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    })
  } catch {
    throw new AsaasError(`Asaas ${label} sem resposta`, 0)
  }

  if (!res.ok) {
    const { code, description } = await readError(res)
    throw new AsaasError(`Asaas ${label} falhou (${res.status}${code ? `, ${code}` : ''})`, res.status, code, description)
  }
  try {
    return (await res.json()) as T
  } catch {
    throw new AsaasError(`Asaas ${label} devolveu uma resposta ilegível`, 0)
  }
}
