'use client'

import { useActionState } from 'react'

import { SubmitButton } from '@/components/ds/Button'
import { InfoButton } from '@/components/ds/InfoButton'
import { Card } from '@/components/ui/Card'
import { Field, Input } from '@/components/ui/Field'
import { saveStudentPayer, type BillingActionState } from '@/lib/actions/student-billing'

interface StudentPayerFormProps {
  studentId: string
  payer: { name: string; email: string | null; docHint: string } | null
}

const initial: BillingActionState = { ok: false }

/** Quem paga a mensalidade: sem isso o Asaas não emite a cobrança do aluno. */
export function StudentPayerForm({ studentId, payer }: StudentPayerFormProps) {
  const [state, action] = useActionState(saveStudentPayer, initial)
  const fe = state.fieldErrors ?? {}

  return (
    <Card id="pagador" className="mt-6 max-w-3xl scroll-mt-6">
      <div className="mb-5 flex items-center gap-1">
        <h2 className="sn-card-title">Quem paga a mensalidade</h2>
        <InfoButton label="Sobre quem paga a mensalidade">
          O próprio aluno ou o responsável. O CPF vai direto para a instituição de pagamento, que exige esse dado para emitir a cobrança. O Sonorum guarda só os três últimos dígitos.
        </InfoButton>
      </div>
      <form action={action} onReset={(event) => event.preventDefault()} className="space-y-5">
        <input type="hidden" name="studentId" value={studentId} />
        {state.ok && <p className="sn-notice-ok" role="status">Dados salvos</p>}
        {state.error && <p className="sn-alert" role="alert">{state.error}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo" htmlFor="payerName" error={fe.name}>
            <Input id="payerName" name="payerName" autoComplete="off" defaultValue={payer?.name ?? ''} maxLength={255} required />
          </Field>
          <Field label="CPF ou CNPJ" htmlFor="payerDocument" error={fe.document}>
            <Input
              id="payerDocument"
              name="payerDocument"
              autoComplete="off"
              maxLength={18}
              placeholder={payer ? `Termina em ${payer.docHint}` : undefined}
              required={!payer}
            />
          </Field>
          <Field label="E-mail (opcional)" htmlFor="payerEmail" error={fe.email}>
            <Input id="payerEmail" name="payerEmail" type="email" autoComplete="off" defaultValue={payer?.email ?? ''} maxLength={255} />
          </Field>
        </div>
        <SubmitButton pendingLabel="Salvando…">Salvar quem paga</SubmitButton>
      </form>
    </Card>
  )
}
