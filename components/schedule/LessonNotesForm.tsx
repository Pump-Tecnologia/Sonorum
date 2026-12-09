'use client'

import { useActionState } from 'react'

import { SubmitButton } from '@/components/ds/Button'
import { Field, Textarea } from '@/components/ds/Field'
import styles from '@/components/schedule/planner.module.css'
import { updateLesson, type LessonActionState } from '@/lib/actions/lessons'

const INITIAL: LessonActionState = { ok: false }

interface LessonNotesFormProps {
  lessonId: string
  notes: string
  privateNotes: string
}

/** Recado que o aluno lê e notas que só a equipe vê. */
export function LessonNotesForm({ lessonId, notes, privateNotes }: LessonNotesFormProps) {
  const [state, action, pending] = useActionState(
    (_prev: LessonActionState, formData: FormData) => updateLesson(formData),
    INITIAL,
  )

  return (
    // O React limpa o form depois da action, inclusive com erro: o texto digitado fica.
    <form action={action} onReset={(event) => event.preventDefault()} className={styles.notesForm}>
      <input type="hidden" name="lessonId" value={lessonId} />
      <Field label="Recado para o aluno" htmlFor="notes">
        <Textarea id="notes" name="notes" defaultValue={notes} rows={4} />
      </Field>
      <Field label="Notas da equipe (o aluno não vê)" htmlFor="private_notes">
        <Textarea id="private_notes" name="private_notes" defaultValue={privateNotes} rows={4} />
      </Field>
      <div className={styles.reportFoot}>
        <SubmitButton pendingLabel="Salvando…">Salvar anotações</SubmitButton>
        {state.ok && !pending && <p className={styles.ok} role="status">Anotações salvas</p>}
        {state.error && !pending && <p className={styles.bad} role="alert">{state.error}</p>}
      </div>
    </form>
  )
}
