'use client'

import { useActionState, useEffect } from 'react'
import { useRouter } from 'next/navigation'

import { SubmitButton } from '@/components/ds/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import { createTemplate, updateTemplate, type TemplateActionState } from '@/lib/actions/resource-templates'
import { CATEGORIES, DIFFICULTIES, CONTENT_TYPES } from '@/lib/constants/resources'
import { InstrumentFields } from '@/components/ui/InstrumentFields'

interface TemplateData {
  id: string
  title: string
  description: string | null
  category: string | null
  instrument_category: string | null
  instrument: string | null
  difficulty: string | null
  content_type: string
  body: string | null
  content_link: string | null
}

const initial: TemplateActionState = { ok: false }

export function TemplateForm({ template }: { template?: TemplateData }) {
  const isEdit = Boolean(template?.id)
  const action = isEdit ? updateTemplate : createTemplate
  const [state, formAction] = useActionState(action, initial)
  const fe = state.fieldErrors ?? {}
  const router = useRouter()

  useEffect(() => {
    if (state.ok) router.push('/superadmin/biblioteca')
  }, [state.ok, router])

  return (
    <Card className="max-w-3xl">
      <form action={formAction} onReset={(event) => event.preventDefault()} className="space-y-5">
        {isEdit && <input type="hidden" name="templateId" value={template!.id} />}
        {state.error && <p className="sn-alert" role="alert">{state.error}</p>}

        <Field label="Título" htmlFor="title" error={fe.title}>
          <Input id="title" name="title" defaultValue={template?.title ?? ''} required />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Categoria" htmlFor="category" error={fe.category}>
            <Select id="category" name="category" defaultValue={template?.category ?? 'Aquecimento'}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Dificuldade" htmlFor="difficulty" error={fe.difficulty}>
            <Select id="difficulty" name="difficulty" defaultValue={template?.difficulty ?? 'Iniciante'}>
              {DIFFICULTIES.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
          </Field>
          <InstrumentFields
            defaultCategory={template?.instrument_category}
            defaultInstrument={template?.instrument}
            categoryError={fe.instrumentCategory}
            instrumentError={fe.instrument}
          />
        </div>

        <Field label="Tipo de conteúdo" htmlFor="contentType" error={fe.contentType}>
          <Select id="contentType" name="contentType" defaultValue={template?.content_type ?? 'Texto'}>
            {CONTENT_TYPES.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>

        <Field label="Link do conteúdo (opcional)" htmlFor="contentLink" error={fe.contentLink}>
          <Input id="contentLink" name="contentLink" type="url" defaultValue={template?.content_link ?? ''} placeholder="https://…" />
        </Field>

        <Field label="Descrição curta" htmlFor="description" error={fe.description}>
          <Textarea id="description" name="description" rows={2} defaultValue={template?.description ?? ''} />
        </Field>

        <Field label="Conteúdo (texto / cifra / tablatura)" htmlFor="body" error={fe.body}>
          <Textarea id="body" name="body" rows={6} defaultValue={template?.body ?? ''} className="font-mono" />
        </Field>

        <SubmitButton className="w-full" pendingLabel="Salvando…">{isEdit ? 'Salvar alterações' : 'Criar recurso'}</SubmitButton>
      </form>
    </Card>
  )
}
