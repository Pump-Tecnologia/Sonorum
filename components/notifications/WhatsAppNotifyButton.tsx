'use client'

import { useActionState } from 'react'

import { buttonClass } from '@/components/ds/buttonClass'
import type { NotifyActionState } from '@/lib/actions/notifications'
import { cn } from '@/lib/cn'

type Action = (prev: NotifyActionState, formData: FormData) => Promise<NotifyActionState>
type WaLink = NonNullable<NotifyActionState['whatsappLinks']>[number]

// Estado do botão: o retorno do servidor e o que aconteceu com o WhatsApp no navegador.
type ButtonState = NotifyActionState & { opened?: number; blocked?: WaLink[] }

const initial: ButtonState = { ok: false }

interface Props {
  action: Action
  hidden: Record<string, string>
  label?: string
  className?: string
  title?: string
  /** Layout do form (o padrão empilha o botão e o retorno, alinhados à direita). */
  formClassName?: string
  /** Estilo do retorno (enviado, por qual canal ou por que não). */
  feedbackClassName?: string
}

// Abre cada conversa do WhatsApp numa aba nova. Sem "noopener" para saber se o
// navegador barrou a janela; o vínculo com esta página é cortado logo em seguida.
function openWhatsApp(links: WaLink[]): WaLink[] {
  const blocked: WaLink[] = []
  for (const link of links) {
    const tab = window.open(link.url, '_blank')
    if (tab) tab.opener = null
    else blocked.push(link)
  }
  return blocked
}

function openLabel(link: WaLink, total: number): string {
  if (total === 1) return 'Abrir WhatsApp'
  return link.to === 'responsável' ? 'Abrir WhatsApp do responsável' : 'Abrir WhatsApp do aluno'
}

// Envia o aviso pela server action e conta o que aconteceu: enviado por e-mail,
// pelo WhatsApp, ou por que nada saiu. Quando o aviso vai pelo link do WhatsApp,
// abre a conversa com a mensagem pronta; se o navegador barrar, mostra o link.
export function WhatsAppNotifyButton({
  action,
  hidden,
  label = 'Lembrar via WhatsApp',
  className,
  title,
  formClassName,
  feedbackClassName,
}: Props) {
  const [state, formAction, pending] = useActionState<ButtonState, FormData>(async (prev, formData) => {
    const result = await action(prev, formData)
    const links = result.whatsappLinks ?? []
    if (!result.ok || links.length === 0) return result
    const blocked = openWhatsApp(links)
    return { ...result, opened: links.length - blocked.length, blocked }
  }, initial)

  const blocked = state.blocked ?? []
  const sentences = [
    state.ok ? state.message : null,
    state.opened ? 'WhatsApp aberto com a mensagem pronta.' : null,
    blocked.length > 0 ? 'O navegador bloqueou a janela do WhatsApp.' : null,
  ].filter(Boolean)

  return (
    <form action={formAction} className={formClassName ?? 'inline-flex max-w-full flex-col items-end gap-1'}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <button
        type="submit"
        disabled={pending}
        title={title ?? label}
        className={buttonClass('soft', 'sm', className)}
      >
        {/* WhatsApp icon (24x24 simplified) */}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M17.5 14.4c-.3-.1-1.7-.8-2-.9-.3-.1-.5-.1-.7.1-.2.3-.7.9-.9 1.1-.2.2-.3.2-.6.1-.3-.1-1.2-.4-2.3-1.4-.9-.8-1.4-1.7-1.6-2-.2-.3 0-.5.1-.6.1-.1.3-.3.4-.5.1-.2.2-.3.3-.5.1-.2 0-.4 0-.5-.1-.1-.7-1.6-.9-2.2-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.4 0 1.4 1 2.7 1.2 2.9.1.2 2 3 4.8 4.2.7.3 1.2.5 1.6.6.7.2 1.3.2 1.8.1.5-.1 1.7-.7 1.9-1.4.2-.7.2-1.2.2-1.4-.1-.1-.3-.2-.5-.3ZM12 3a9 9 0 0 0-7.6 13.7L3 21l4.5-1.2A9 9 0 1 0 12 3Zm0 16.3a7.3 7.3 0 0 1-3.7-1l-.3-.2-2.6.7.7-2.6-.2-.3a7.3 7.3 0 1 1 6.1 3.4Z" />
        </svg>
        {pending ? 'Enviando…' : label}
      </button>
      {!pending && state.error && (
        <p className={cn('sn-error max-w-64 text-right text-xs leading-snug', feedbackClassName)} role="alert">
          {state.error}
        </p>
      )}
      {!pending && state.ok && (sentences.length > 0 || blocked.length > 0) && (
        <p className={cn('m-0 max-w-64 text-right text-xs leading-snug text-(--sn-text-muted)', feedbackClassName)} role="status">
          {sentences.join(' ')}
          {blocked.map((link) => (
            <a
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-1 font-semibold text-(--sn-ink) underline underline-offset-2"
            >
              {openLabel(link, blocked.length)}
            </a>
          ))}
        </p>
      )}
    </form>
  )
}
