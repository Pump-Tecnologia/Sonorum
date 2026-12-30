// Gerador do "Pix copia e cola" (BR Code / EMV-MPM estático com valor).
// Custo ZERO: usa a chave Pix da própria escola; nenhum gateway envolvido.
// Spec: EMV QRCPS-MPM + Manual do BR Code do Banco Central.

export type PixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'random'

export interface PixPayloadInput {
  key: string // chave Pix do recebedor (escola)
  merchantName: string // nome do recebedor (máx 25, sem acento)
  merchantCity: string // cidade do recebedor (máx 15, sem acento)
  amount?: number | null // valor em BRL; omitido = pagador digita
  txid?: string | null // identificador (máx 25 alfanumérico); default "***"
}

// Campo TLV: id (2) + tamanho (2, zero-padded) + valor.
function tlv(id: string, value: string): string {
  const len = value.length.toString().padStart(2, '0')
  return `${id}${len}${value}`
}

// Remove acentos e caracteres não-ASCII; o BR Code exige texto simples.
function sanitizeText(input: string, maxLen: number): string {
  const ascii = input
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '') // remove diacríticos combinantes
    .replace(/[^\x20-\x7E]/g, '') // mantém só ASCII imprimível
    .trim()
  return ascii.slice(0, maxLen)
}

// txid: só alfanumérico, máx 25. Vazio → "***" (válido no BR Code).
function sanitizeTxid(input?: string | null): string {
  const clean = (input ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25)
  return clean.length > 0 ? clean : '***'
}

// CRC16/CCITT-FALSE (poly 0x1021, init 0xFFFF), em hex maiúsculo de 4 dígitos.
// É exatamente o CRC exigido pelo BR Code (campo 63).
export function crc16(payload: string): string {
  let crc = 0xffff
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1
      crc &= 0xffff
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

// Monta o "copia e cola" completo (com CRC).
export function buildPixPayload(input: PixPayloadInput): string {
  const merchantName = sanitizeText(input.merchantName || 'RECEBEDOR', 25)
  const merchantCity = sanitizeText(input.merchantCity || 'BRASIL', 15)
  const txid = sanitizeTxid(input.txid)

  // Merchant Account Information (26): GUI + chave Pix.
  const mai = tlv('00', 'br.gov.bcb.pix') + tlv('01', input.key.trim())

  const fields: string[] = [
    tlv('00', '01'), // Payload Format Indicator
    tlv('26', mai), // Merchant Account Information (Pix)
    tlv('52', '0000'), // Merchant Category Code
    tlv('53', '986'), // Moeda: BRL
  ]

  if (input.amount != null && input.amount > 0) {
    fields.push(tlv('54', input.amount.toFixed(2))) // valor (ponto decimal, 2 casas)
  }

  fields.push(
    tlv('58', 'BR'), // País
    tlv('59', merchantName), // Nome do recebedor
    tlv('60', merchantCity), // Cidade do recebedor
    tlv('62', tlv('05', txid)), // Additional Data Field — txid
  )

  // CRC é calculado sobre tudo + "6304" (id+len do próprio CRC).
  const partial = `${fields.join('')}6304`
  return `${partial}${crc16(partial)}`
}

// ── Chave Pix: tipo e formato que o banco aceita ────────────────────────────
// O banco só encontra a chave no formato canônico: CPF e CNPJ sem pontuação,
// celular com +55, e-mail em minúsculas. Chave aleatória fica como veio.
export const PIX_KEY_TYPES: readonly PixKeyType[] = ['cpf', 'cnpj', 'email', 'phone', 'random']
const PIX_KEY_MAX_LENGTH = 77
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// DDD (dois dígitos, sem zero) + celular de 9 dígitos começando com 9.
const BR_MOBILE_RE = /^[1-9]{2}9\d{8}$/
// Pesos do dígito verificador do CNPJ (o 1º dígito usa os 12 últimos).
const CNPJ_WEIGHTS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

export function isPixKeyType(value: string): value is PixKeyType {
  return (PIX_KEY_TYPES as readonly string[]).includes(value)
}

function isValidCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false
  const checkDigit = (length: number) => {
    let sum = 0
    for (let i = 0; i < length; i++) sum += Number(digits[i]) * (length + 1 - i)
    const rest = (sum * 10) % 11
    return rest === 10 ? 0 : rest
  }
  return checkDigit(9) === Number(digits[9]) && checkDigit(10) === Number(digits[10])
}

// Aceita o CNPJ alfanumérico (letras nas 12 primeiras posições): cada caractere
// vale o código ASCII menos 48, então os números seguem a conta de sempre.
function isValidCnpj(value: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(value) || /^(.)\1{13}$/.test(value)) return false
  const checkDigit = (length: number) => {
    const weights = CNPJ_WEIGHTS.slice(CNPJ_WEIGHTS.length - length)
    let sum = 0
    for (let i = 0; i < length; i++) sum += (value.charCodeAt(i) - 48) * weights[i]
    const rest = sum % 11
    return rest < 2 ? 0 : 11 - rest
  }
  return checkDigit(12) === Number(value[12]) && checkDigit(13) === Number(value[13])
}

function normalizeCpf(raw: string): string | null {
  if (/[^\d.\-\s]/.test(raw)) return null
  const digits = raw.replace(/\D/g, '')
  return isValidCpf(digits) ? digits : null
}

function normalizeCnpj(raw: string): string | null {
  if (/[^0-9A-Za-z.\/\-\s]/.test(raw)) return null
  const compact = raw.replace(/[.\/\-\s]/g, '').toUpperCase()
  return isValidCnpj(compact) ? compact : null
}

/** CPF (11 números) ou CNPJ (14 caracteres) válido, só com dígitos/letras; senão null. */
export function normalizeCpfCnpj(raw: string): string | null {
  const value = raw.trim()
  return normalizeCpf(value) ?? normalizeCnpj(value)
}

function normalizePhone(raw: string): string | null {
  if (/[^\d\s()+.\-]/.test(raw)) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) {
    if (!digits.startsWith('55')) return null // a chave celular do Pix é de número do Brasil
    digits = digits.slice(2)
  } else if (digits.length === 13 && digits.startsWith('55')) {
    digits = digits.slice(2)
  } else if (digits.length === 12 && digits.startsWith('0')) {
    digits = digits.slice(1) // 0 da discagem interurbana
  }
  return BR_MOBILE_RE.test(digits) ? `+55${digits}` : null
}

function normalizeEmail(raw: string): string | null {
  const email = raw.toLowerCase()
  return EMAIL_RE.test(email) ? email : null
}

function normalizeRandom(raw: string): string | null {
  return UUID_RE.test(raw) ? raw : null
}

const NORMALIZERS: Record<PixKeyType, (raw: string) => string | null> = {
  cpf: normalizeCpf,
  cnpj: normalizeCnpj,
  email: normalizeEmail,
  phone: normalizePhone,
  random: normalizeRandom,
}

const INVALID_KEY_MESSAGE: Record<PixKeyType, string> = {
  cpf: 'CPF inválido. Confira os 11 números.',
  cnpj: 'CNPJ inválido. Confira os 14 caracteres.',
  email: 'E-mail inválido. Confira o endereço.',
  phone: 'Celular inválido. Use o DDD e os 9 números, como (11) 91234-5678.',
  random: 'Chave aleatória inválida. Copie a chave do app do banco, com os hífens.',
}

/**
 * Tipo provável da chave pelo jeito que foi digitada. "ambiguous" quando 11 números
 * podem ser tanto um CPF válido quanto um celular; null quando não parece chave Pix.
 */
export function detectPixKeyType(raw: string): PixKeyType | 'ambiguous' | null {
  const key = raw.trim()
  if (!key) return null
  if (key.includes('@')) return 'email'
  if (UUID_RE.test(key)) return 'random'
  if (key.startsWith('+') || key.includes('(')) return 'phone'
  if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(key)) return 'cpf'
  const compact = key.replace(/[\s.\/-]/g, '')
  if (/^[0-9A-Za-z]{12}\d{2}$/.test(compact)) return 'cnpj'
  if (/^\d{11}$/.test(compact)) {
    const looksLikeMobile = BR_MOBILE_RE.test(compact)
    if (looksLikeMobile && isValidCpf(compact)) return 'ambiguous'
    return looksLikeMobile ? 'phone' : 'cpf'
  }
  if (/^(0|55)[1-9]{2}9\d{8}$/.test(compact)) return 'phone'
  return null
}

export type PixKeyResult = { ok: true; key: string; type: PixKeyType } | { ok: false; error: string }

/**
 * Chave Pix no formato que o banco aceita. Com o tipo escolhido, valida por ele;
 * sem o tipo, descobre pelo formato. Recusa o que não é chave de nenhum tipo.
 */
export function normalizePixKey(raw: string, type?: PixKeyType | null): PixKeyResult {
  const key = raw.trim()
  if (!key) return { ok: false, error: 'Informe a chave Pix.' }
  const resolved = type ?? detectPixKeyType(key)
  if (resolved === 'ambiguous') {
    return { ok: false, error: 'Esse número pode ser CPF ou celular. Escolha o tipo da chave.' }
  }
  if (!resolved) {
    return { ok: false, error: 'Não reconhecemos essa chave Pix. Use CPF, CNPJ, celular com DDD, e-mail ou chave aleatória.' }
  }
  const normalized = NORMALIZERS[resolved](key)
  if (!normalized) return { ok: false, error: INVALID_KEY_MESSAGE[resolved] }
  if (normalized.length > PIX_KEY_MAX_LENGTH) return { ok: false, error: 'Chave Pix muito longa.' }
  return { ok: true, key: normalized, type: resolved }
}

export function pixKeyTypeLabel(type: PixKeyType): string {
  const map: Record<PixKeyType, string> = {
    cpf: 'CPF',
    cnpj: 'CNPJ',
    email: 'E-mail',
    phone: 'Celular',
    random: 'Chave aleatória',
  }
  return map[type]
}
