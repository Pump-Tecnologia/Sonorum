'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'

import { Button, LinkButton } from '@/components/ds/Button'
import { buttonClass } from '@/components/ds/buttonClass'
import { Dialog, DialogFooter } from '@/components/ds/Dialog'
import { IconArrowRight, IconClock, IconDoor, IconNote } from '@/components/ds/icons'
import { StatusPill } from '@/components/ds/StatusPill'
import { useArmed } from '@/components/ds/useArmed'
import { RescheduleForm } from '@/components/schedule/RescheduleForm'
import styles from '@/components/schedule/schedule.module.css'
import { lessonStatus } from '@/lib/constants/lessons'
import { cancelLesson } from '@/lib/actions/lessons'
import { lessonRangeText } from '@/lib/schedule/lesson-text'

export interface SelectedLesson {
  id: string
  title: string
  start: string
  end: string
  status: string
  notes: string
  studentName: string
  studentId: string
  room: string
  roomId: string
  seriesId: string
  /** Horário sugerido ao arrastar a aula; abre direto em "Remarcar". */
  proposal?: { start: string; end: string }
}

const CANCEL_ERROR = 'Não foi possível cancelar a aula agora. Tente de novo em instantes.'

interface LessonDetailDialogProps {
  lesson: SelectedLesson
  canManage: boolean
  isAdmin: boolean
  rooms: ReadonlyArray<{ id: string; name: string }>
  onClose: () => void
  onChanged: () => void
}

export function LessonDetailDialog({ lesson, canManage, isAdmin, rooms, onClose, onChanged }: LessonDetailDialogProps) {
  // Remarcar e cancelar só valem para aula agendada (não para a já realizada ou com falta).
  const canChange = canManage && lesson.status === 'scheduled'
  const [rescheduling, setRescheduling] = useState(Boolean(lesson.proposal) && canChange)
  // Cancelamento em duas etapas (sem window.confirm): 1º clique arma, 2º executa.
  const { armed, arm, disarm, hold, triggerRef, confirmRef } = useArmed()
  const [canceling, setCanceling] = useState(false)
  const [error, setError] = useState('')

  const status = lessonStatus(lesson.status)
  const title = isAdmin && lesson.studentId
    ? <Link href={`/admin/students/${lesson.studentId}`} className={styles.titleLink}>{lesson.studentName}</Link>
    : lesson.studentName

  const handleSaved = useCallback(() => onChanged(), [onChanged])

  async function handleCancel() {
    hold()
    setCanceling(true)
    setError('')
    let failure = CANCEL_ERROR
    try {
      const fd = new FormData()
      fd.set('lessonId', lesson.id)
      const result = await cancelLesson(fd)
      if (result.ok) {
        onChanged()
        return
      }
      failure = result.error ?? CANCEL_ERROR
    } catch {
      // Falha de rede: fica a mensagem padrão.
    } finally {
      setCanceling(false)
    }
    setError(failure)
    disarm()
  }

  if (rescheduling) {
    return (
      <Dialog open onClose={onClose} title={title} subtitle="Remarcar aula" size="sm">
        <RescheduleForm
          lesson={{ id: lesson.id, start: lesson.start, end: lesson.end, roomId: lesson.roomId, inSeries: Boolean(lesson.seriesId) }}
          rooms={rooms}
          proposal={lesson.proposal}
          onBack={() => setRescheduling(false)}
          onSaved={handleSaved}
        />
      </Dialog>
    )
  }

  return (
    <Dialog open onClose={onClose} title={title} subtitle={lesson.title} size="sm">
      <StatusPill tone={status.tone}>{status.label}</StatusPill>

      <dl className={styles.details}>
        <div>
          <dt><IconClock /><span className={styles.srOnly}>Quando</span></dt>
          <dd className={styles.capitalize}>{lessonRangeText(lesson.start, lesson.end)}</dd>
        </div>
        {lesson.room && (
          <div>
            <dt><IconDoor /><span className={styles.srOnly}>Sala</span></dt>
            <dd>{lesson.room}</dd>
          </div>
        )}
        {lesson.notes && (
          <div>
            <dt><IconNote /><span className={styles.srOnly}>Recado para o aluno</span></dt>
            <dd>{lesson.notes}</dd>
          </div>
        )}
      </dl>

      {error && <p className={styles.inlineError} role="alert">{error}</p>}

      <DialogFooter>
        {canChange && (
          armed ? (
            <>
              <Button variant="ghost" onClick={disarm} disabled={canceling}>Voltar</Button>
              <button ref={confirmRef} type="button" className={buttonClass('danger')} onClick={handleCancel} disabled={canceling} aria-busy={canceling}>
                {canceling ? 'Cancelando…' : 'Confirmar cancelamento'}
              </button>
            </>
          ) : (
            <button ref={triggerRef} type="button" className={buttonClass('ghost', 'md', styles.cancelTrigger)} onClick={arm}>Cancelar aula</button>
          )
        )}
        {!armed && canChange && (
          <Button variant="soft" onClick={() => setRescheduling(true)}>Remarcar</Button>
        )}
        {!armed && (
          <LinkButton href={`/lessons/${lesson.id}/planner`}>
            Abrir aula <IconArrowRight />
          </LinkButton>
        )}
      </DialogFooter>
    </Dialog>
  )
}
