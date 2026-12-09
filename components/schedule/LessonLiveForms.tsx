'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { SubmitButton } from '@/components/ds/Button'
import { buttonClass } from '@/components/ds/buttonClass'
import dsStyles from '@/components/ds/ds.module.css'
import { Select } from '@/components/ds/Field'
import { IconPlay } from '@/components/ds/icons'
import { useArmed } from '@/components/ds/useArmed'
import styles from '@/components/schedule/planner.module.css'
import { cancelLessonSeries, markAttendance, startLesson, updateLesson, type LessonActionState } from '@/lib/actions/lessons'
import { LESSON_STATUS, type LessonStatus } from '@/lib/constants/lessons'

const INITIAL: LessonActionState = { ok: false }

type LessonAction = (formData: FormData) => Promise<LessonActionState>

// Fim da aula em andamento: um botão por resultado de presença.
const ATTENDANCE = [
  { value: 'completed', label: 'Presente', className: styles.livePresent },
  { value: 'late', label: 'Chegou atrasado', className: styles.liveLate },
  { value: 'missed', label: 'Faltou', className: styles.liveMissed },
] as const

// As actions da aula recebem só o FormData; o useActionState passa antes o estado anterior.
function useLessonAction(action: LessonAction) {
  return useActionState((_prev: LessonActionState, formData: FormData) => action(formData), INITIAL)
}

function ActionError({ state, pending = false }: { state: LessonActionState; pending?: boolean }) {
  if (!state.error || pending) return null
  return <p className={`sn-alert ${styles.formAlert}`} role="alert">{state.error}</p>
}

interface ChoiceSubmitProps {
  name: string
  value: string
  className: string
  pendingLabel: string
  children: React.ReactNode
}

/** Vários botões no mesmo formulário: cada um manda o seu valor, e só o clicado mostra a espera. */
function ChoiceSubmit({ name, value, className, pendingLabel, children }: ChoiceSubmitProps) {
  const { pending, data } = useFormStatus()
  const isMine = pending && data?.get(name) === value
  return (
    <button type="submit" name={name} value={value} className={className} disabled={pending} aria-busy={isMine}>
      {isMine ? pendingLabel : children}
    </button>
  )
}

/** Aula em andamento: Presente, Chegou atrasado ou Faltou. */
export function AttendanceForm({ lessonId }: { lessonId: string }) {
  const [state, action] = useLessonAction(markAttendance)
  return (
    <form action={action} onReset={(event) => event.preventDefault()} className={styles.actionButtons}>
      <input type="hidden" name="lessonId" value={lessonId} />
      {ATTENDANCE.map((b) => (
        <ChoiceSubmit key={b.value} name="status" value={b.value} className={`${styles.liveButton} ${b.className}`} pendingLabel="Registrando…">
          {b.label}
        </ChoiceSubmit>
      ))}
      <ActionError state={state} />
    </form>
  )
}

// "Iniciar aula" e "Aluno faltou" dividem o formulário: o botão clicado decide a action.
function startOrMarkMissed(formData: FormData): Promise<LessonActionState> {
  return formData.get('status') === 'missed' ? markAttendance(formData) : startLesson(formData)
}

/** Aula agendada: começar ou registrar a falta. */
export function StartLessonForm({ lessonId }: { lessonId: string }) {
  const [state, action] = useLessonAction(startOrMarkMissed)
  return (
    <form action={action} onReset={(event) => event.preventDefault()} className={styles.actionButtons}>
      <input type="hidden" name="lessonId" value={lessonId} />
      <ChoiceSubmit name="intent" value="start" className={buttonClass('primary')} pendingLabel="Iniciando…">
        <IconPlay /> Iniciar aula
      </ChoiceSubmit>
      <ChoiceSubmit name="status" value="missed" className={buttonClass('danger')} pendingLabel="Registrando…">
        Aluno faltou
      </ChoiceSubmit>
      <ActionError state={state} />
    </form>
  )
}

/** "Ajustar status": corrige um registro feito errado. "Cancelada" segue o mesmo caminho do botão Cancelar aula. */
export function ManualStatusForm({ lessonId, status }: { lessonId: string; status: string }) {
  const [state, action, pending] = useLessonAction(updateLesson)
  return (
    <>
      <form action={action} onReset={(event) => event.preventDefault()} className={styles.manualForm}>
        <input type="hidden" name="lessonId" value={lessonId} />
        <Select name="status" defaultValue={status} aria-label="Status da aula">
          {(Object.keys(LESSON_STATUS) as LessonStatus[]).map((value) => (
            <option key={value} value={value}>{LESSON_STATUS[value].label}</option>
          ))}
        </Select>
        <SubmitButton variant="soft" size="sm" pendingLabel="Salvando…">Salvar</SubmitButton>
      </form>
      <ActionError state={state} pending={pending} />
    </>
  )
}

interface ConfirmSubmitProps {
  ref: React.Ref<HTMLButtonElement>
  onClick: () => void
  children: React.ReactNode
}

function ConfirmSubmit({ ref, onClick, children }: ConfirmSubmitProps) {
  const { pending } = useFormStatus()
  return (
    <button ref={ref} type="submit" className={buttonClass('danger', 'sm')} disabled={pending} aria-busy={pending} onClick={onClick}>
      {pending ? 'Cancelando…' : children}
    </button>
  )
}

/** Cancela as próximas aulas agendadas da série. O 1º clique pergunta, o 2º envia. */
export function CancelSeriesForm({ lessonId }: { lessonId: string }) {
  const [state, action, pending] = useLessonAction(cancelLessonSeries)
  const { armed, arm, disarm, hold, triggerRef, confirmRef } = useArmed()

  return (
    <>
      <form action={action} onReset={(event) => event.preventDefault()} className={dsStyles.confirmForm}>
        <input type="hidden" name="lessonId" value={lessonId} />
        {armed ? (
          <span className={dsStyles.confirmRow} role="alert">
            <span>Cancelar esta aula e todas as próximas?</span>
            <ConfirmSubmit ref={confirmRef} onClick={hold}>Sim, cancelar</ConfirmSubmit>
            <button type="button" className={buttonClass('ghost', 'sm')} onClick={disarm} disabled={pending}>Voltar</button>
          </span>
        ) : (
          <button ref={triggerRef} type="button" className={buttonClass('danger', 'sm')} onClick={arm}>Cancelar a série</button>
        )}
      </form>
      <ActionError state={state} pending={pending} />
    </>
  )
}
