// Textos de data das aulas (telas e avisos), sempre no horário de Brasília.
import { lessonWhenText } from '@/lib/format'
import { hourInBR, longDateInBR } from '@/lib/timezone'

const TZ = 'America/Sao_Paulo'

const toDate = (value: Date | string): Date => (typeof value === 'string' ? new Date(value) : value)

/** "Terça-feira, 3 de novembro": só a primeira letra maiúscula. */
export function capitalizeFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

/** "quinta-feira, 10 de dezembro, das 14:00 às 14:50". Sem o fim, igual a lessonWhenText. */
export function lessonRangeText(start: Date | string, end?: Date | string | null): string {
  if (!end) return lessonWhenText(start)
  const from = toDate(start)
  const to = toDate(end)
  return `${longDateInBR(from)}, das ${hourInBR(from.toISOString())} às ${hourInBR(to.toISOString())}`
}

/** "toda quinta-feira às 14:00" ou "todo sábado às 09:00": o horário semanal de uma série. */
export function weeklySlotText(start: Date | string): string {
  const date = toDate(start)
  const weekday = date.toLocaleDateString('pt-BR', { timeZone: TZ, weekday: 'long' })
  const every = weekday.endsWith('-feira') ? 'toda' : 'todo'
  return `${every} ${weekday} às ${hourInBR(date.toISOString())}`
}

/** "10 de dezembro", no horário de Brasília. */
export function dayMonthText(start: Date | string): string {
  return toDate(start).toLocaleDateString('pt-BR', { timeZone: TZ, day: 'numeric', month: 'long' })
}

/** "toda quinta-feira às 14:00 a partir de 10 de dezembro": as aulas da série desde essa data. */
export function seriesWhenText(start: Date | string): string {
  return `${weeklySlotText(start)} a partir de ${dayMonthText(start)}`
}

/** "quinta-feira, 10 de dezembro, às 14:00, toda semana por 3 meses": aula nova que se repete. */
export function recurringWhenText(start: Date | string, repeatLabel?: string | null): string {
  const when = lessonWhenText(start)
  return repeatLabel ? `${when}, ${lowerFirst(repeatLabel)}` : when
}
