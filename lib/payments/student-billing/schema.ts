import { z } from 'zod'

import { isValidCnpj, isValidCpf, isValidDocument, normalizeDocument } from '@/lib/payments/student-billing/rules'

const digits = (value: string): string => value.replace(/\D/g, '')
const ADULT_AGE = 18

/** "3.500,00" e "3500" viram 3500. Vazio ou texto vira NaN, que o schema recusa. */
function parseMoney(value: string): number {
  const clean = value.replace(/[R$\s]/g, '')
  if (!clean) return Number.NaN
  return Number(clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean.replace(/\.(?=\d{3}\b)/g, ''))
}

function isAdult(ymd: string): boolean {
  const born = new Date(`${ymd}T12:00:00Z`)
  if (Number.isNaN(born.getTime()) || born.toISOString().slice(0, 10) !== ymd) return false
  const limit = new Date()
  limit.setUTCFullYear(limit.getUTCFullYear() - ADULT_AGE)
  return born <= limit && born.getUTCFullYear() > 1900
}

const required = (message: string, max = 255) => z.string().trim().min(2, message).max(max, 'Texto muito longo')

const common = {
  name: required('Informe o nome completo ou a razão social'),
  email: z.string().trim().email('E-mail inválido').max(255),
  mobilePhone: z.string().transform(digits).pipe(z.string().regex(/^\d{2}9\d{8}$/, 'Informe o celular com DDD')),
  incomeValue: z
    .string()
    .transform(parseMoney)
    .pipe(z.number('Informe o faturamento mensal').positive('Informe o faturamento mensal').max(100_000_000, 'Valor muito alto')),
  postalCode: z.string().transform(digits).pipe(z.string().regex(/^\d{8}$/, 'CEP inválido')),
  address: required('Informe a rua'),
  addressNumber: z.string().trim().min(1, 'Informe o número').max(20, 'Número muito longo'),
  complement: z.string().trim().max(100, 'Texto muito longo').optional(),
  province: required('Informe o bairro', 100),
}

/** Cadastro da escola no Asaas. CPF pede nascimento; CNPJ pede o tipo da empresa. */
export const schoolAccountSchema = z.discriminatedUnion('personType', [
  z.object({
    ...common,
    personType: z.literal('cpf'),
    document: z.string().transform(normalizeDocument).refine(isValidCpf, 'CPF inválido'),
    birthDate: z.string().refine(isAdult, 'Informe a data de nascimento de um adulto'),
  }),
  z.object({
    ...common,
    personType: z.literal('cnpj'),
    document: z.string().transform(normalizeDocument).refine(isValidCnpj, 'CNPJ inválido'),
    companyType: z.enum(['MEI', 'LIMITED', 'INDIVIDUAL', 'ASSOCIATION'], 'Selecione o tipo da empresa'),
  }),
])

export type SchoolAccountInput = z.infer<typeof schoolAccountSchema>

/** Quem paga a mensalidade. O documento fica vazio ao editar sem trocar o CPF. */
export const payerSchema = z.object({
  studentId: z.string().uuid(),
  name: required('Informe o nome de quem paga'),
  document: z
    .string()
    .transform(normalizeDocument)
    .refine((doc) => doc === '' || isValidDocument(doc), 'CPF ou CNPJ inválido'),
  email: z.union([z.literal(''), z.string().trim().email('E-mail inválido').max(255)]),
})

export type PayerInput = z.infer<typeof payerSchema>
