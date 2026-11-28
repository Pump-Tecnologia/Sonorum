const TRAILING_NOTE = /\s*\([^)]*\)\s*$/

/**
 * Nome acessível do botão "i" a partir do rótulo ou título ao lado dele.
 * Tira a observação final entre parênteses e só baixa a primeira letra,
 * para não estragar siglas e nomes: "Valor por aula (R$)" vira "Sobre valor por aula".
 */
export function infoLabel(text: string): string {
  const base = text.replace(TRAILING_NOTE, '').trim() || text.trim()
  return `Sobre ${base.charAt(0).toLowerCase()}${base.slice(1)}`
}
