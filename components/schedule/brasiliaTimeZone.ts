import { createPlugin } from '@fullcalendar/core'
import { NamedTimeZoneImpl } from '@fullcalendar/core/internal'

/** Fuso da agenda: o mesmo do resto do app (formulários, avisos e banco). */
export const SCHEDULE_TIME_ZONE = 'America/Sao_Paulo'

// Brasília está sem horário de verão desde 2019: -3 h fixo, como em lib/timezone.ts.
const BRASILIA_OFFSET_MINUTES = -180
const MS_PER_MINUTE = 60_000

/**
 * Fuso nomeado para o FullCalendar sem plugin externo (luxon, moment): a grade,
 * a seleção e o arrastar passam a usar o horário de Brasília, e não o do navegador.
 */
export class BrasiliaTimeZone extends NamedTimeZoneImpl {
  offsetForArray(): number {
    return BRASILIA_OFFSET_MINUTES
  }

  timestampToArray(ms: number): number[] {
    const wall = new Date(ms + BRASILIA_OFFSET_MINUTES * MS_PER_MINUTE)
    return [
      wall.getUTCFullYear(),
      wall.getUTCMonth(),
      wall.getUTCDate(),
      wall.getUTCHours(),
      wall.getUTCMinutes(),
      wall.getUTCSeconds(),
      wall.getUTCMilliseconds(),
    ]
  }
}

export const brasiliaTimeZonePlugin = createPlugin({
  name: 'sonorum-brasilia-time-zone',
  namedTimeZonedImpl: BrasiliaTimeZone,
})
