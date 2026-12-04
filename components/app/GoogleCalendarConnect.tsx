import { disconnectGoogleCalendar } from '@/lib/actions/calendar'
import { SubmitButton } from '@/components/ds/Button'
import { buttonClass } from '@/components/ds/buttonClass'
import { ExternalLink } from '@/components/ds/ExternalLink'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'

// Resultado de conectar/desconectar que precisa ser dito na tela. O sucesso já
// aparece no selo "Conectado".
const NOTICES: Record<string, string> = {
  error: 'Não foi possível conectar. Tente de novo.',
  denied: 'A permissão da agenda não foi marcada no Google. Conecte de novo.',
  revoke_failed: 'Desconectado, mas o Google não confirmou a remoção do acesso.',
}

interface GoogleCalendarConnectProps {
  enabled: boolean
  connected: boolean
  /** Valor de `?gcal=` na volta do Google ou da desconexão. */
  result?: string
}

// Card de conexão com o Google Calendar (no perfil). Enquanto a integração não
// estiver configurada (sem credenciais), mostra "em breve".
export function GoogleCalendarConnect({ enabled, connected, result }: GoogleCalendarConnectProps) {
  const notice = result ? NOTICES[result] : undefined

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <h2 className="sn-card-title">Google Agenda</h2>
          {enabled && !connected && (
            <InfoButton label="Sobre o Google Agenda">
              Suas aulas aparecem no Google Agenda, inclusive no celular. Usamos a conexão só para criar e atualizar
              suas aulas. <a href="https://sonorum.com.br/privacidade" className="underline underline-offset-2">Política de privacidade</a>
            </InfoButton>
          )}
        </div>

        {!enabled ? (
          <StatusPill tone="neutral">Em breve</StatusPill>
        ) : connected ? (
          <div className="flex items-center gap-2">
            <StatusPill tone="success">Conectado</StatusPill>
            <form action={disconnectGoogleCalendar}>
              <SubmitButton variant="ghost" size="sm" pendingLabel="Desconectando…">Desconectar</SubmitButton>
            </form>
          </div>
        ) : (
          <a href="/api/google/connect" className={buttonClass('primary')}>Conectar</a>
        )}
      </div>

      {notice && (
        <p className="sn-alert mt-4" role="alert">
          {notice}
          {result === 'revoke_failed' && (
            <>
              {' '}
              <ExternalLink href="https://myaccount.google.com/permissions" className="font-medium underline underline-offset-2">Remover no Google</ExternalLink>
            </>
          )}
        </p>
      )}
    </Card>
  )
}
