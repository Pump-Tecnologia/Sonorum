import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'

// Copia para a escola os templates ativos do catálogo que ela ainda não tem.
// Usa a service role e não confere quem chama: cada action autoriza antes e decide
// qual escola passar. Por isso fica fora dos arquivos "use server".
export async function copyCatalogToSchool(schoolId: string): Promise<number> {
  const admin = await createAdminClient()

  const [templates, existing] = await Promise.all([
    admin.from('resource_templates').select('*').eq('active', true),
    admin.from('pedagogical_resources').select('template_id').eq('school_id', schoolId).not('template_id', 'is', null),
  ])
  // Sem saber o que a escola já tem, copiar duplicaria a biblioteca inteira.
  const readError = templates.error ?? existing.error
  if (readError) {
    console.error('[biblioteca] não leu o catálogo', schoolId, readError.message)
    return 0
  }

  const have = new Set((existing.data ?? []).map((r) => r.template_id))
  const toCopy = (templates.data ?? []).filter((t) => !have.has(t.id))
  if (!toCopy.length) return 0

  const rows = toCopy.map((t) => ({
    school_id: schoolId,
    title: t.title,
    description: t.description,
    category: t.category ?? 'Aquecimento',
    instrument_category: t.instrument_category,
    instrument: t.instrument,
    difficulty: t.difficulty ?? 'Iniciante',
    content_type: t.content_type,
    body: t.body,
    file_path: t.file_path,
    content_link: t.content_link,
    template_id: t.id,
    template_version: t.version,
    customized: false,
  }))
  const { error } = await admin.from('pedagogical_resources').insert(rows)
  if (error) {
    console.error('[biblioteca] não copiou o catálogo', schoolId, error.message)
    return 0
  }
  return rows.length
}
