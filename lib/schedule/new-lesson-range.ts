// Campos de horário da "Nova aula" (input datetime-local, "YYYY-MM-DDTHH:mm").

// Horário sugerido quando a pessoa escolhe só o dia (visão de mês da agenda).
export const DEFAULT_LESSON_START_TIME = '09:00'

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Recebe "YYYY-MM-DDTHH:mm" e devolve +N horas no mesmo formato.
export function addHours(value: string, hours: number): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  d.setHours(d.getHours() + hours)
  return toLocalInput(d)
}

// Semeia Início e Fim a partir do intervalo escolhido na agenda. Nas visões de
// semana e dia o FullCalendar manda data e hora; na de mês, só a data (e o fim é
// o dia seguinte). Nesse caso a aula começa no horário sugerido e dura o padrão.
export function seedLessonRange(
  range: { start?: string; end?: string } | undefined,
  durationHours: number,
): { start: string; end: string } {
  const rawStart = range?.start ?? ''
  if (DATE_ONLY.test(rawStart)) {
    const start = `${rawStart}T${DEFAULT_LESSON_START_TIME}`
    return { start, end: addHours(start, durationHours) }
  }
  const start = rawStart.slice(0, 16)
  const end = range?.end?.slice(0, 16) || addHours(start, durationHours)
  return { start, end }
}
