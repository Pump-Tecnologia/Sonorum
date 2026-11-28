import { LinkButton } from '@/components/ds/Button'
import { InfoButton } from '@/components/ds/InfoButton'
import { StatusPill } from '@/components/ds/StatusPill'
import { Card } from '@/components/ui/Card'

interface Props {
  // Plano tem o envio automático por WhatsApp oficial (Premium).
  whatsappOfficial: boolean
  // Canal Cloud API configurado pelo Sonorum (credenciais presentes).
  whatsappActive: boolean
}

// Mostra como as notificações (aulas, cobranças, relatórios) saem por plano:
// Premium → WhatsApp oficial automático; demais → e-mail opt-in por aluno.
export function NotificationChannelCard({ whatsappOfficial, whatsappActive }: Props) {
  return (
    <Card>
      <div className="mb-4 flex items-center gap-1">
        <h2 className="sn-card-title">Notificações</h2>
        <InfoButton label="Sobre as notificações" align="end">
          Como aulas, cobranças e relatórios chegam aos alunos.{' '}
          {whatsappOfficial
            ? 'O envio é automático, pelo número do Sonorum no WhatsApp oficial. O e-mail continua disponível como canal opcional, ligado na conta de cada aluno.'
            : 'O e-mail vai só para os alunos que ligarem o recebimento, na edição do aluno, em “Receber notificações por e-mail”.'}
        </InfoButton>
      </div>

      {whatsappOfficial ? (
        <div className="sn-subpanel flex items-center justify-between gap-2">
          <p className="m-0 text-[15px] font-medium text-(--sn-ink)">WhatsApp oficial</p>
          <StatusPill tone={whatsappActive ? 'success' : 'warning'}>{whatsappActive ? 'Ativo' : 'Em ativação'}</StatusPill>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="sn-subpanel flex items-center justify-between gap-2">
            <p className="m-0 text-[15px] font-medium text-(--sn-ink)">E-mail</p>
            <StatusPill tone="neutral">Por aluno</StatusPill>
          </div>
          <p className="m-0 flex flex-wrap items-center justify-between gap-2 text-sm text-(--sn-text-muted)">
            WhatsApp oficial automático no Premium
            <LinkButton href="/upgrade" variant="soft" size="sm">Ver planos</LinkButton>
          </p>
        </div>
      )}
    </Card>
  )
}
