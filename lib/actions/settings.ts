'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth/session'
import { getPlanContext } from '@/lib/auth/plan'
import { SCHOOL_BRAND_COLOR_ENABLED } from '@/lib/constants/branding'
import { normalizePixKey } from '@/lib/payments/pix'
import { deleteSchoolLogo, uploadSchoolLogo } from '@/lib/storage/branding'

const settingsSchema = z.object({
  customName: z.string().max(255).optional(),
  brandPrimary: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida (use #rrggbb)')
    .optional()
    .or(z.literal('')),
  // Chave Pix da escola (recebedora). O formato final sai de normalizePixKey.
  pixKey: z.string().max(77, 'Chave Pix muito longa.').optional().or(z.literal('')),
  pixKeyType: z.enum(['cpf', 'cnpj', 'email', 'phone', 'random']).optional().or(z.literal('')),
  pixCity: z.string().max(30, 'Cidade muito longa').optional().or(z.literal('')),
})

export type SettingsActionState = {
  ok: boolean
  error?: string
  message?: string
  fieldErrors?: Record<string, string>
}

export async function updateSchoolSettings(
  _prev: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { ok: false, error: 'Acesso negado.' }

  const parsed = settingsSchema.safeParse({
    customName: formData.get('customName') || undefined,
    brandPrimary: formData.get('brandPrimary') || '',
    pixKey: formData.get('pixKey') || '',
    pixKeyType: formData.get('pixKeyType') || '',
    pixCity: formData.get('pixCity') || '',
  })
  if (!parsed.success) {
    const flat = parsed.error.flatten().fieldErrors
    return {
      ok: false,
      fieldErrors: Object.fromEntries(Object.entries(flat).map(([k, v]) => [k, v?.[0] ?? 'Inválido'])),
    }
  }

  const d = parsed.data

  // Chave Pix no formato que o banco aceita (CPF só com números, celular com +55...).
  // Sem o tipo escolhido, ele sai do formato da chave.
  const typedKey = (d.pixKey ?? '').trim()
  const pix = typedKey ? normalizePixKey(typedKey, d.pixKeyType || null) : null
  if (pix && !pix.ok) return { ok: false, fieldErrors: { pixKey: pix.error } }

  const supabase = await createAdminClient()

  // Nome exibido é livre; logo e cores são exclusivos do Premium (branding).
  type SchoolUpdate = {
    custom_name: string | null
    pix_key: string | null
    pix_key_type: string | null
    pix_city: string | null
    brand_primary?: string | null
    brand_secondary?: string | null
    logo_path?: string | null
  }
  // A cor secundária foi descontinuada (modelo de acento único) — zera no save.
  const update: SchoolUpdate = {
    custom_name: d.customName || null,
    pix_key: pix?.ok ? pix.key : null,
    pix_key_type: pix?.ok ? pix.type : null,
    pix_city: d.pixCity || null,
  }

  const { features } = await getPlanContext()
  if (features.branding) {
    // Com a cor da marca em backlog o campo some do formulário; não zera a cor salva.
    if (SCHOOL_BRAND_COLOR_ENABLED) {
      update.brand_primary = d.brandPrimary || null
      update.brand_secondary = null
    }

    const { data: cur } = await supabase.from('schools').select('logo_path').eq('id', me.schoolId).maybeSingle()
    const file = formData.get('logo')
    const hasNewFile = file instanceof File && file.size > 0
    const removingLogo = formData.get('removeLogo') === 'on'
    // Estado final da logo após esta submissão.
    const willHaveLogo = hasNewFile || (!removingLogo && Boolean(cur?.logo_path))

    const brandName = (d.customName ?? '').trim()
    update.custom_name = brandName || null

    // Nome da marca: máximo 10 caracteres (aparece ao lado da logo na sidebar).
    if (brandName.length > 10) {
      return { ok: false, fieldErrors: { customName: 'O nome da marca deve ter no máximo 10 caracteres.' } }
    }

    // Marca personalizada exige logo E nome JUNTOS — não salva só um dos dois.
    const hasName = brandName.length > 0
    if (hasName !== willHaveLogo) {
      const fieldErrors: Record<string, string> = {}
      if (!hasName) fieldErrors.customName = 'Informe o nome da marca (a logo precisa de um nome).'
      if (!willHaveLogo) fieldErrors.logo = 'Envie a logo da marca (o nome precisa de uma logo).'
      return {
        ok: false,
        fieldErrors,
        error: 'Para a marca personalizada, informe a logo e o nome juntos (ou deixe os dois em branco).',
      }
    }

    if (hasNewFile && file instanceof File) {
      const up = await uploadSchoolLogo(file, me.schoolId)
      if (!up.ok) return { ok: false, fieldErrors: { logo: up.error } }
      if (cur?.logo_path) await deleteSchoolLogo(cur.logo_path)
      update.logo_path = up.url
    } else if (removingLogo && cur?.logo_path) {
      await deleteSchoolLogo(cur.logo_path)
      update.logo_path = null
    }
  }

  const { error } = await supabase.from('schools').update(update).eq('id', me.schoolId)
  if (error) return { ok: false, error: 'Não foi possível salvar as configurações.' }

  revalidatePath('/admin/settings')
  revalidatePath('/financial')
  revalidatePath('/', 'layout')
  // Mostra como a chave ficou quando ela mudou de formato ao salvar.
  if (pix?.ok && pix.key !== typedKey) {
    return { ok: true, message: `Configurações salvas. A chave Pix ficou assim: ${pix.key}` }
  }
  return { ok: true }
}
