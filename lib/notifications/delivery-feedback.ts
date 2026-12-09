// Resumo de um envio de aviso para quem clicou ("Lembrar", "Enviar relatório"):
// diz o que saiu e por qual canal ou, se nada saiu, por quê.
// O link do WhatsApp (wa.me) é aberto no navegador; quem mostra esse retorno é o botão.

export interface DeliveryCounts {
  recipients: number
  email: { sent: number; failed: number }
  whatsapp: { sent: number; failed: number; links: unknown[] }
  // Quantos destinatários ficaram sem cada canal, e por quê.
  reasons: { emailOff: number; noEmail: number; noPhone: number }
}

export type DeliveryFeedback = { ok: true; message?: string } | { ok: false; error: string }

function sentSentence(emailSent: boolean, whatsappSent: boolean): string | null {
  if (emailSent && whatsappSent) return 'Enviado por e-mail e pelo WhatsApp.'
  if (emailSent) return 'Enviado por e-mail.'
  if (whatsappSent) return 'Enviado pelo WhatsApp.'
  return null
}

function nothingSentReason(c: DeliveryCounts): string {
  if (c.recipients === 0) return 'Nada enviado: não há contato cadastrado para receber o aviso.'
  if (c.email.failed > 0 || c.whatsapp.failed > 0) return 'Não conseguimos enviar agora. Tente de novo em instantes.'
  if (c.reasons.noPhone > 0 && c.reasons.emailOff > 0) {
    return 'Nada enviado: falta o telefone e o e-mail de avisos está desligado na ficha do aluno.'
  }
  if (c.reasons.noPhone > 0 && c.reasons.noEmail > 0) return 'Nada enviado: falta o telefone e o e-mail na ficha do aluno.'
  return 'Nada enviado: falta um contato para avisos na ficha do aluno.'
}

export function deliveryFeedback(c: DeliveryCounts): DeliveryFeedback {
  const emailSent = c.email.sent > 0
  const whatsappSent = c.whatsapp.sent > 0
  if (!emailSent && !whatsappSent && c.whatsapp.links.length === 0) {
    return { ok: false, error: nothingSentReason(c) }
  }

  const parts = [sentSentence(emailSent, whatsappSent)]
  if (c.email.failed > 0) parts.push('O e-mail não saiu.')
  if (c.whatsapp.failed > 0) parts.push('A mensagem automática do WhatsApp não saiu.')
  const message = parts.filter(Boolean).join(' ')
  return message ? { ok: true, message } : { ok: true }
}
