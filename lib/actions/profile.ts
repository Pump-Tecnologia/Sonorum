'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth/session'
import { releaseCalendarAccess } from '@/lib/calendar/sync'
import { closeStudentPayments } from '@/lib/payments/student-billing/charges'

export type ProfileActionState = { ok: boolean; error?: string; fieldErrors?: Record<string, string> }

const profileSchema = z.object({
  name: z.string({ error: 'Informe seu nome' }).min(2, 'Informe seu nome').max(255, 'Use no máximo 255 caracteres'),
  email: z.string({ error: 'Informe o e-mail' }).email('E-mail inválido').max(255, 'Use no máximo 255 caracteres'),
  phone: z.string().max(20, 'Use no máximo 20 caracteres').optional(),
})

const passwordSchema = z
  .object({
    currentPassword: z.string({ error: 'Informe a senha atual' }).min(1, 'Informe a senha atual'),
    newPassword: z.string({ error: 'Informe a nova senha' }).min(8, 'Mínimo de 8 caracteres'),
    confirmation: z.string({ error: 'Confirme a nova senha' }),
  })
  .refine((d) => d.newPassword === d.confirmation, {
    message: 'As senhas não conferem',
    path: ['confirmation'],
  })

function fe(error: { flatten: () => { fieldErrors: Record<string, string[]> } }) {
  return Object.fromEntries(
    Object.entries(error.flatten().fieldErrors).map(([k, v]) => [k, v?.[0] ?? 'Inválido']),
  )
}

// Atualiza nome/email/telefone do próprio usuário
export async function updateProfile(_prev: ProfileActionState, formData: FormData): Promise<ProfileActionState> {
  const me = await getCurrentUser()
  if (!me) return { ok: false, error: 'Acesso negado.' }

  const parsed = profileSchema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
    phone: formData.get('phone') || undefined,
  })
  if (!parsed.success) return { ok: false, fieldErrors: fe(parsed.error) }

  const d = parsed.data
  const admin = await createAdminClient()

  if (d.email !== me.email) {
    const { error } = await admin.auth.admin.updateUserById(me.id, { email: d.email })
    if (error) {
      const dup = /already|exists/i.test(error.message)
      return {
        ok: false,
        fieldErrors: dup ? { email: 'Este e-mail já está em uso.' } : undefined,
        error: dup ? undefined : 'Erro ao atualizar e-mail.',
      }
    }
  }

  const { error: profileError } = await admin
    .from('users')
    .update({ name: d.name, email: d.email, phone: d.phone ?? null })
    .eq('id', me.id)
  if (profileError) return { ok: false, error: 'Não foi possível salvar o perfil.' }

  revalidatePath('/profile')
  revalidatePath('/', 'layout')
  return { ok: true }
}

// Atualiza a senha do próprio usuário (verifica a atual primeiro)
export async function updateOwnPassword(_prev: ProfileActionState, formData: FormData): Promise<ProfileActionState> {
  const me = await getCurrentUser()
  if (!me?.email) return { ok: false, error: 'Acesso negado.' }

  const parsed = passwordSchema.safeParse({
    currentPassword: formData.get('currentPassword'),
    newPassword: formData.get('newPassword'),
    confirmation: formData.get('confirmation'),
  })
  if (!parsed.success) return { ok: false, fieldErrors: fe(parsed.error) }

  // Valida a senha atual fazendo re-login (Supabase não tem verifyPassword direto)
  const supabase = await createClient()
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: me.email,
    password: parsed.data.currentPassword,
  })
  if (signInError) return { ok: false, fieldErrors: { currentPassword: 'Senha atual incorreta.' } }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.newPassword })
  if (error) return { ok: false, error: 'Erro ao atualizar senha.' }

  return { ok: true }
}

const DELETE_ACCOUNT_FAILED = 'Não foi possível excluir a conta. Tente de novo.'

// Apaga a própria conta — disponível para professores e alunos (administrador encerra via suporte)
export async function deleteOwnAccount(_prev: ProfileActionState, formData: FormData): Promise<ProfileActionState> {
  const me = await getCurrentUser()
  if (!me?.email) return { ok: false, error: 'Acesso negado.' }
  if (me.role === 'admin') return { ok: false, error: 'Para excluir a conta de administrador, fale com o suporte.' }

  const password = String(formData.get('password') ?? '')
  if (!password) return { ok: false, fieldErrors: { password: 'Informe a senha' } }

  // Valida senha. Senha errada volta como invalid_credentials (HTTP 400); limite
  // de tentativas e falha do servidor caem na mensagem genérica.
  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email: me.email, password })
  if (error) {
    const wrongPassword = error.code === 'invalid_credentials' || error.status === 400
    return wrongPassword
      ? { ok: false, fieldErrors: { password: 'Senha incorreta.' } }
      : { ok: false, error: DELETE_ACCOUNT_FAILED }
  }

  // Apaga via service-role (cascateia tudo)
  try {
    const admin = await createAdminClient()
    await releaseCalendarAccess(me.id)
    if (me.role === 'student') await closeStudentPayments(me.id)
    const { error: deleteError } = await admin.auth.admin.deleteUser(me.id)
    if (deleteError) throw deleteError
  } catch (e) {
    console.error(`Excluir conta: falha ao apagar o usuário ${me.id}:`, e instanceof Error ? e.message : e)
    return { ok: false, error: DELETE_ACCOUNT_FAILED }
  }
  await supabase.auth.signOut()

  redirect('/login')
}
