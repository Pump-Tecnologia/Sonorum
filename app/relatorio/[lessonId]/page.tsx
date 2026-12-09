import { PrintButton } from '@/components/app/PrintButton'
import { SCHOOL_BRAND_COLOR_ENABLED } from '@/lib/constants/branding'
import { createAdminClient } from '@/lib/supabase/server'

import styles from './report.module.css'

export const metadata = { title: 'Relatório de aula' }

const SKILLS: { key: string; label: string }[] = [
  { key: 'technique_score', label: 'Técnica' },
  { key: 'theory_score', label: 'Teoria' },
  { key: 'repertoire_score', label: 'Repertório' },
  { key: 'practice_score', label: 'Dedicação' },
]

type Report = Record<string, number | string | null>

// Página pública (sem login) do relatório de aula — formatada e baixável (PDF).
// Lê com service-role; expõe só o que o aluno já pode ver (notas, música, BPM,
// recado do professor). O id da aula é um UUID não adivinhável.
export default async function ReportPage({ params }: { params: Promise<{ lessonId: string }> }) {
  const { lessonId } = await params
  const admin = await createAdminClient()

  const { data: lesson } = await admin
    .from('lessons')
    .select('id, title, start_datetime, notes, student_id, school_id, report:lesson_reports(technique_score, theory_score, repertoire_score, practice_score, current_song, initial_bpm, reached_bpm)')
    .eq('id', lessonId)
    .maybeSingle()

  const report = (Array.isArray(lesson?.report) ? lesson?.report[0] : lesson?.report) as Report | null

  if (!lesson || !report) {
    return (
      <Shell>
        <p className={styles.missing}>Relatório não encontrado ou ainda não preenchido.</p>
      </Shell>
    )
  }

  const [{ data: school }, { data: student }] = await Promise.all([
    admin.from('schools').select('name, custom_name, brand_primary, logo_path').eq('id', lesson.school_id ?? '').maybeSingle(),
    lesson.student_id ? admin.from('users').select('name').eq('id', lesson.student_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const schoolName = school?.custom_name || school?.name || 'Escola'
  const accent = (SCHOOL_BRAND_COLOR_ENABLED && school?.brand_primary) || '#25463c'
  const dateLabel = new Date(lesson.start_datetime).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
  const initialBpm = report.initial_bpm as number | null
  const reachedBpm = report.reached_bpm as number | null

  return (
    <Shell accent={accent}>
      <header className={styles.header}>
        <div className={styles.school}>
          {school?.logo_path && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={school.logo_path} alt="" width={40} height={40} className={styles.logo} />
          )}
          <span className={styles.schoolName}>{schoolName}</span>
        </div>
        <div className={styles.print}>
          <PrintButton />
        </div>
      </header>

      <h1 className={styles.title}>Relatório de aula</h1>
      <p className={styles.meta}>
        {lesson.title}{student?.name ? ` de ${student.name}` : ''}
        <span>{dateLabel}</span>
      </p>

      <div className={styles.grid}>
        {SKILLS.map((s) => {
          const v = Number(report[s.key] ?? 0)
          return (
            <div key={s.key} className={styles.tile}>
              <div className={styles.tileHead}>
                <span>{s.label}</span>
                <span className={styles.score}>{v > 0 ? `${v}/5` : 'Não avaliado'}</span>
              </div>
              <div className={styles.bar} aria-hidden="true">
                {[1, 2, 3, 4, 5].map((n) => <span key={n} data-on={n <= v || undefined} />)}
              </div>
            </div>
          )
        })}
      </div>

      {(report.current_song || (initialBpm && reachedBpm) || lesson.notes) && (
        <div className={styles.grid}>
          {report.current_song && (
            <div className={styles.tile}>
              <p className={styles.label}>Música atual</p>
              <p className={styles.value}>{String(report.current_song)}</p>
            </div>
          )}
          {initialBpm && reachedBpm && (
            <div className={styles.tile}>
              <p className={styles.label}>BPM</p>
              <p className={styles.value}>{initialBpm} → {reachedBpm}</p>
            </div>
          )}
          {lesson.notes && (
            <div className={`${styles.tile} ${styles.tileWide}`}>
              <p className={styles.label}>Recado do professor</p>
              <p className={styles.notes}>{lesson.notes}</p>
            </div>
          )}
        </div>
      )}

      <p className={styles.footer}>Gerado pelo Sonorum para {schoolName}</p>
    </Shell>
  )
}

function Shell({ accent = '#25463c', children }: { accent?: string; children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <article className={styles.card} style={{ '--accent': accent } as React.CSSProperties}>
        {children}
      </article>
    </main>
  )
}
