import type { SchoolPlanType } from '@/lib/types/app'

// Fonte única da verdade dos limites/funções por plano.
// Espelha o check_school_plan do código Laravel antigo.
export interface PlanFeatures {
  label: string
  price: number // preço de tabela mensal (R$). 0 = não vendido por auto-serviço.
  studentLimit: number // Infinity = ilimitado
  teacherLimit: number
  financial: boolean // planos, matrículas, cobranças
  reports: boolean // módulo de relatórios
  transcription: boolean // transcrição de cifra por IA (exclusivo Premium)
  branding: boolean // logo e cores da marca personalizados (exclusivo Premium)
  whatsappOfficial: boolean // envio automático pelo WhatsApp oficial (exclusivo Premium)
  // Recebimento automático pela conta da escola no Asaas. Nenhum plano libera:
  // o superadmin ativa escola por escola (o Asaas limita o período de avaliação).
  studentBilling: boolean
}

export const PLAN_FEATURES: Record<SchoolPlanType, PlanFeatures> = {
  free: {
    label: 'Essencial',
    price: 0,
    studentLimit: 5,
    teacherLimit: 1, // o admin já pode lecionar; ajuste aqui se quiser outro teto
    financial: false, // módulo financeiro indisponível no Essencial (requer Solo ou Profissional)
    reports: false, // relatórios seguem diferencial pago (Profissional+)
    transcription: false,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  basic: {
    label: 'Básico',
    price: 0,
    studentLimit: Infinity,
    teacherLimit: Infinity,
    financial: true,
    reports: false,
    transcription: false,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  // Planos do professor autônomo (sem escola/equipe): "escola de 1 pessoa só".
  // solo_free é a porta de entrada gratuita (espelha o 'free' da escola:
  // mesmo studentLimit, mesmas features) — fora de SELLABLE_PLANS, como o
  // 'free'; atribuído por padrão no cadastro, não por checkout.
  solo_free: {
    label: 'Solo Essencial',
    price: 0,
    studentLimit: 5,
    teacherLimit: 1,
    financial: false, // módulo financeiro indisponível no Solo Essencial (requer Solo ou Solo Pro)
    reports: false,
    transcription: false,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  // Preço fixo, sem depender de quantidade de aluno — teto real é a agenda do
  // professor, não um limite artificial. Diferencial entre os dois segue o
  // mesmo critério do Profissional→Premium: relatórios + transcrição por IA.
  solo: {
    label: 'Solo',
    price: 79,
    studentLimit: Infinity,
    teacherLimit: 1,
    financial: true,
    reports: false,
    transcription: false,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  solo_pro: {
    label: 'Solo Pro',
    price: 99.9,
    studentLimit: Infinity,
    teacherLimit: 1,
    financial: true,
    reports: true,
    transcription: true,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  professional: {
    label: 'Profissional',
    price: 149,
    studentLimit: Infinity,
    teacherLimit: Infinity,
    financial: true,
    reports: true,
    transcription: false,
    branding: false,
    whatsappOfficial: false,
    studentBilling: false,
  },
  premium: {
    label: 'Premium',
    price: 199,
    studentLimit: Infinity,
    teacherLimit: Infinity,
    financial: true,
    reports: true,
    transcription: true,
    branding: true,
    whatsappOfficial: true,
    studentBilling: false,
  },
  // Plano "Sob medida": herda tudo do Premium; preço é negociado por escola
  // (schools.monthly_price). Fora de SELLABLE_PLANS — atribuído só pelo superadmin.
  enterprise: {
    label: 'Sob medida',
    price: 0,
    studentLimit: Infinity,
    teacherLimit: Infinity,
    financial: true,
    reports: true,
    transcription: true,
    branding: true,
    whatsappOfficial: true,
    studentBilling: false,
  },
}

// Planos vendáveis por auto-serviço (na ordem exibida).
export const SELLABLE_PLANS: SchoolPlanType[] = ['professional', 'premium', 'solo', 'solo_pro']

// Venda dos planos pagos pelo Asaas: fechada no lançamento (04/12/2026), aberta
// em 30/12/2026. Com false, as telas avisam que abrem depois, o cadastro cria
// conta gratuita e as actions de cobrança recusam. Acompanha PAID_PLANS_ENABLED
// do site (components/landing/links.ts no site-sonorum).
export const PAID_PLANS_ENABLED: boolean = true
export const PAID_PLANS_SOON_MESSAGE = 'Os planos pagos abrem em breve.'

// Planos do professor autônomo (pagos ou não).
export function isSoloPlanId(planType: string | null | undefined): boolean {
  return planType === 'solo_free' || planType === 'solo' || planType === 'solo_pro'
}

// Preço efetivo: override negociado da escola (monthly_price>0) tem prioridade
// sobre o preço de tabela do plano.
export function planPrice(planType: string, schoolMonthlyPrice?: number | null): number {
  const custom = Number(schoolMonthlyPrice ?? 0)
  if (custom > 0) return custom
  return PLAN_FEATURES[(planType as SchoolPlanType)]?.price ?? 0
}

// Recursos que o superadmin pode sobrescrever por escola (schools.feature_overrides).
// Usado sobretudo pelo plano enterprise ("Sob medida"), mas vale para qualquer plano.
export const OVERRIDABLE_FEATURES = [
  'financial', 'reports', 'transcription', 'branding', 'whatsappOfficial', 'studentBilling',
] as const
export type OverridableFeature = (typeof OVERRIDABLE_FEATURES)[number]

// Aplica os overrides da escola (jsonb) sobre os recursos do plano. Só chaves
// conhecidas e booleanas valem; o resto é ignorado (entrada não confiável).
export function applyFeatureOverrides(base: PlanFeatures, overrides: unknown): PlanFeatures {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return base
  const raw = overrides as Record<string, unknown>
  const merged: PlanFeatures = { ...base }
  for (const key of OVERRIDABLE_FEATURES) {
    if (typeof raw[key] === 'boolean') merged[key] = raw[key] as boolean
  }
  return merged
}

// `overrides` é o schools.feature_overrides (jsonb). null/ausente = só o plano.
export function planFeatures(planType: string | null | undefined, overrides?: unknown): PlanFeatures {
  const base = PLAN_FEATURES[(planType as SchoolPlanType) ?? 'free'] ?? PLAN_FEATURES.free
  return overrides == null ? base : applyFeatureOverrides(base, overrides)
}

export type PlanFeatureKey = 'financial' | 'reports' | 'transcription' | 'branding'

// Conta estruturalmente presa a 1 professor (Essencial, Solo, Solo Pro) — quem
// dá aula é sempre o próprio admin, então UI de "equipe" (nav de professores,
// CRUD completo, rankings/destaques) não se aplica. Diferente de "só tem 1
// professor no momento" (uma escola Profissional pode crescer); aqui o teto do
// plano é 1 pra sempre, a menos que faça upgrade.
export function isSingleTeacherAccount(features: PlanFeatures): boolean {
  return features.teacherLimit === 1
}
