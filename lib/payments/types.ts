// Abstração de gateway de pagamento (Escola → Sonorum, assinatura do SaaS).
// Provider plugável: mock (dev, sem credencial) | asaas (real).

export type PaymentStatus = 'approved' | 'pending' | 'rejected' | 'cancelled' | 'refunded' | 'unknown'

export interface CheckoutRequest {
  schoolId: string
  planType: string
  amount: number
  title: string
  payerEmail?: string | null
  externalReference: string
  successUrl: string
  failureUrl: string
  pendingUrl: string
  notificationUrl: string
}

export interface CheckoutResult {
  checkoutUrl: string
  preferenceId: string | null
}

export interface ProviderPayment {
  paymentId: string
  status: PaymentStatus
  externalReference: string | null
  amount: number | null
  subscriptionId?: string | null
}

export type SubscriptionStatus = 'authorized' | 'pending' | 'paused' | 'cancelled' | 'unknown'

export interface SubscriptionRequest {
  schoolId: string
  planType: string
  amount: number
  reason: string
  payerEmail: string
  // Nome e CPF/CNPJ de quem paga: a Asaas só gera a cobrança com o documento.
  customerName: string
  cpfCnpj: string
  // Com token (Bricks, transparente, sem redirect) OU vazio (hospedado: o MP
  // devolve init_point pra cadastrar o cartão).
  cardTokenId?: string
  externalReference: string
  backUrl: string
}

export interface SubscriptionResult {
  subscriptionId: string
  status: SubscriptionStatus
  // Preenchido no fluxo HOSPEDADO (sem card token): URL pra cadastrar o cartão.
  initPoint?: string | null
}

export interface ProviderSubscription {
  subscriptionId: string
  status: SubscriptionStatus
  externalReference: string | null
  nextChargeDate: string | null
}

export interface PaymentProvider {
  readonly name: string
  // Cria o checkout hospedado e devolve a URL pra redirecionar o pagador (avulso).
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>
  // Consulta um pagamento pela id do gateway (fonte da verdade no webhook).
  getPayment(paymentId: string): Promise<ProviderPayment | null>
  // Cria a assinatura recorrente (cartão recorrente, sem redirect).
  createSubscription(req: SubscriptionRequest): Promise<SubscriptionResult>
  // Consulta o estado de uma assinatura.
  getSubscription(subscriptionId: string): Promise<ProviderSubscription | null>
  // Remove a assinatura: encerra a recorrência e apaga as cobranças pendentes.
  cancelSubscription(subscriptionId: string): Promise<void>
  // Resolve a id da assinatura a partir de uma cobrança recorrente (webhook).
  subscriptionIdFromCharge(chargeId: string): Promise<string | null>
  // A cobrança mais recente da assinatura que já venceu (ou vence hoje): devolve
  // a id dela se já foi paga. Confirma o pagamento sem esperar o webhook.
  paidCurrentSubscriptionCharge(subscriptionId: string): Promise<string | null>
  // Todas as cobranças da assinatura, de qualquer mês, seguem em aberto
  // (pendentes ou vencidas). Paga, em análise, estornada ou contestada envolve
  // dinheiro: uma assinatura assim não é encerrada sozinha.
  hasOnlyUnpaidCharges(subscriptionId: string): Promise<boolean>
  // Acha a assinatura pela referência gravada na criação, quando a id dela não
  // chegou a ser gravada aqui.
  findSubscriptionByReference(externalReference: string): Promise<string | null>
}
