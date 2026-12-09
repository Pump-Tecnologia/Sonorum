import { brDayBounds, dateInBR, hourInBR, longDateInBR } from '@/lib/timezone'

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function formatBRL(value: number | null | undefined): string {
  return BRL.format(value ?? 0)
}

export function monthRange(ref = new Date()): { start: string; end: string } {
  const [year, month] = dateInBR(ref).split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return {
    start: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`,
    end: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  }
}

export function dayRange(ref = new Date()): { start: string; end: string } {
  const bounds = brDayBounds(ref)
  return { start: bounds.startISO, end: bounds.endISO }
}

/** "1 presença", "3 presenças": número com a palavra no singular ou no plural. */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "quinta-feira, 10 de dezembro, às 14:00" em Brasília. Formato único das datas de aula nos avisos e nas telas. */
export function lessonWhenText(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  return `${longDateInBR(d)}, às ${hourInBR(d.toISOString())}`
}
