import { addDaysToBRDate, dateInBR } from '@/lib/timezone'

// Regra do bloqueio por falta de pagamento, sem depender de banco nem de
// request: usada pelas telas, pelas ações e pelo proxy. A migration
// 0049_school_access_lock.sql repete a mesma regra no banco (school_is_locked).

// Prazo de carência (5 dias) concedido após o vencimento da assinatura antes de
// bloquear os serviços e rebaixar a escola para os limites do plano gratuito.
export const GRACE_PERIOD_DAYS = 5

// Indica se o período de carência encerrou definitivamente (hoje > data de vencimento + 5 dias).
export function isPlanGraceExpired(
  expirationDate: string | null | undefined,
  today = dateInBR(),
): boolean {
  if (!expirationDate) return false
  const cutoff = addDaysToBRDate(expirationDate, GRACE_PERIOD_DAYS)
  return today > cutoff
}

// Planos grátis: só existem por parceria (liberada à mão no superadmin) ou
// como estado da conta que ainda não pagou.
const FREE_PLAN_TYPES = new Set(['free', 'solo_free'])

// Conta bloqueada: quem entra só vê a tela de assinatura.
// - Sem vencimento: nunca bloqueia (parceria ou plano sem data).
// - Plano grátis com vencimento: bloqueia no dia seguinte, sem carência. É o
//   caso da conta nova que ainda não pagou (nasce vencida) e das contas grátis
//   antigas depois do prazo para escolher um plano.
// - Plano pago: bloqueia quando acaba a carência de 5 dias.
export function isAccessLocked(
  planType: string | null | undefined,
  expirationDate: string | null | undefined,
  today = dateInBR(),
): boolean {
  if (!expirationDate) return false
  if (FREE_PLAN_TYPES.has(planType ?? 'free')) return expirationDate < today
  return isPlanGraceExpired(expirationDate, today)
}
