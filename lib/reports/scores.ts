// Notas do relatório da aula vão de 1 a 5. O formulário grava 0 no quesito que
// o professor deixou sem marcar: isso é "não avaliado", nunca nota zero.

export interface ReportScores {
  technique_score: number | null
  theory_score: number | null
  repertoire_score: number | null
  practice_score: number | null
}

export function isRatedScore(value: number | null | undefined): value is number {
  return typeof value === 'number' && value > 0
}

// Média só dos quesitos avaliados; null quando nenhum foi.
export function reportScoreAverage(report: ReportScores): number | null {
  const rated = [report.technique_score, report.theory_score, report.repertoire_score, report.practice_score].filter(isRatedScore)
  if (rated.length === 0) return null
  return rated.reduce((sum, n) => sum + n, 0) / rated.length
}
