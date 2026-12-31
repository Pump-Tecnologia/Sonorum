'use server'

import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { subscriptionCheckout } from '@/lib/actions/billing'
import { PAID_PLANS_ENABLED, PAID_PLANS_SOON_MESSAGE, SELLABLE_PLANS, isSoloPlanId } from '@/lib/constants/plans'
import { safeInternalRedirect } from '@/lib/auth/redirects'
import { normalizeCpfCnpj } from '@/lib/payments/pix'
import { copyCatalogToSchool } from '@/lib/resources/catalog'
import { isDuplicateEmailError } from '@/lib/users/duplicate-email'
import { updatePasswordErrorMessage } from '@/lib/auth/password-errors'
import { clientIp, rateLimit, RATE_LIMIT_MESSAGE } from '@/lib/security/rate-limit'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { addDaysToBRDate, dateInBR } from '@/lib/timezone'

import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  type ActionState,
} from './schemas'

function fieldErrors(error: { flatten: () => { fieldErrors: Record<string, string[]> } }) {
  const flat = error.flatten().fieldErrors
  return Object.fromEntries(
    Object.entries(flat).map(([k, v]) => [k, v?.[0] ?? 'Inválido']),
  )
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')

// ── Login ───────────────────────────────────────────────────────────────────
export async function signIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = loginSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  })
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) }

  // Freia brute force: 10 tentativas / 5 min por IP+e-mail.
  const ip = await clientIp()
  const rl = await rateLimit(`signin:${ip}:${parsed.data.email}`, 10, 5 * 60 * 1000)
  if (!rl.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }

  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword(parsed.data)
  if (error) return { ok: false, error: 'E-mail ou senha incorretos.' }

  revalidatePath('/', 'layout')
  redirect(safeInternalRedirect(formData.get('next')))
}

// ── Registro (cria escola + usuário admin) ──────────────────────────────────
export async function signUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // Não existe cadastro grátis: a conta nasce de um plano à venda e só abre
  // depois do pagamento. Grátis só por parceria, liberado no superadmin.
  if (!PAID_PLANS_ENABLED) return { ok: false, error: PAID_PLANS_SOON_MESSAGE }
  const plan = String(formData.get('plan') || '')
  if (!SELLABLE_PLANS.includes(plan as (typeof SELLABLE_PLANS)[number])) {
    return { ok: false, error: 'Escolha um plano para continuar.' }
  }

  const parsed = registerSchema.safeParse({
    schoolName: formData.get('schoolName'),
    name: formData.get('name'),
    email: formData.get('email'),
    password: formData.get('password'),
  })
  // CPF ou CNPJ de quem paga: a Asaas não gera a cobrança sem ele.
  const document = normalizeCpfCnpj(String(formData.get('cpfCnpj') ?? ''))
  if (!parsed.success || !document) {
    return {
      ok: false,
      fieldErrors: {
        ...(parsed.success ? {} : fieldErrors(parsed.error)),
        ...(document ? {} : { cpfCnpj: 'CPF ou CNPJ inválido. Confira os números.' }),
      },
    }
  }

  // Freia criação de escolas em massa: 10 cadastros / hora por IP.
  const ip = await clientIp()
  const rl = await rateLimit(`signup:${ip}`, 10, 60 * 60 * 1000)
  if (!rl.ok) return { ok: false, error: RATE_LIMIT_MESSAGE }

  const { schoolName, name, email, password } = parsed.data
  const admin = await createAdminClient()

  // 1. Cria a escola já vencida (ontem): até o pagamento ser confirmado, quem
  //    entra só vê a tela de assinatura. O webhook da Asaas troca o plano e a
  //    validade quando o pagamento entra (lib/payments/reconcile.ts).
  const { data: school, error: schoolError } = await admin
    .from('schools')
    .insert({
      name: schoolName,
      slug: slugify(schoolName),
      plan_type: isSoloPlanId(plan) ? 'solo_free' : 'free',
      student_limit: 5,
      expiration_date: addDaysToBRDate(dateInBR(), -1),
      cnpj: document,
    })
    .select('id')
    .single()

  if (schoolError || !school) {
    const dup = schoolError?.code === '23505'
    return {
      ok: false,
      fieldErrors: dup ? { schoolName: 'Já existe uma escola com esse nome.' } : undefined,
      error: dup ? undefined : 'Não foi possível criar a escola. Tente novamente.',
    }
  }

  const schoolId = school.id as string

  // 2. Cria o usuário admin. O trigger handle_new_user cria a linha base em
  //    public.users; app_metadata também guarda role/school_id (fonte segura).
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name },
    app_metadata: { role: 'admin', school_id: schoolId },
  })

  if (userError || !created.user) {
    // Rollback da escola órfã.
    await admin.from('schools').delete().eq('id', schoolId)
    const dup = isDuplicateEmailError(userError)
    return {
      ok: false,
      fieldErrors: dup ? { email: 'Este e-mail já está cadastrado.' } : undefined,
      error: dup ? undefined : 'Não foi possível criar o usuário. Tente novamente.',
    }
  }

  // 3. Garante role/school_id no perfil. O GoTrue só aplica o app_metadata custom
  //    DEPOIS do INSERT, então o trigger não o vê — setamos explicitamente aqui.
  const { error: profileError } = await admin
    .from('users')
    .update({ role: 'admin', school_id: schoolId, name })
    .eq('id', created.user.id)

  if (profileError) {
    await admin.auth.admin.deleteUser(created.user.id)
    await admin.from('schools').delete().eq('id', schoolId)
    return { ok: false, error: 'Não foi possível finalizar o cadastro. Tente novamente.' }
  }

  // 3.1. Toda conta nasce num plano de 1 professor (Essencial ou Solo
  //      Essencial), em que quem dá aula é o próprio admin e não existe a tela
  //      de Professores. Por isso o admin já nasce professor (linha em
  //      public.teachers); sem isso a escola não consegue marcar a primeira
  //      aula. Se o vínculo falhar, desfaz a criação inteira para não entregar
  //      uma conta incompleta. Quem não dá aula desliga em Perfil.
  const { error: teacherError } = await admin
    .from('teachers')
    .insert({ user_id: created.user.id, school_id: schoolId, status: 'active' })
  if (teacherError) {
    await admin.auth.admin.deleteUser(created.user.id)
    await admin.from('schools').delete().eq('id', schoolId)
    return { ok: false, error: 'Não foi possível finalizar o cadastro. Tente novamente.' }
  }

  // 3.2. A escola nasce com a biblioteca de recursos do catálogo, como as
  //      criadas pelo superadmin. Falha aqui não impede o cadastro: o botão
  //      "Restaurar biblioteca" copia de novo.
  await copyCatalogToSchool(schoolId).catch((err: unknown) => {
    console.error('[cadastro] não copiou o catálogo', schoolId, err)
  })

  // 4. Loga o admin recém-criado (seta cookies de sessão).
  const supabase = await createClient()
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
  if (signInError) redirect('/login')

  revalidatePath('/', 'layout')

  // Segue direto para o pagamento. Se o gateway falhar, a tela de assinatura
  // mostra o plano e deixa tentar de novo.
  const checkout = await subscriptionCheckout(plan, undefined, 'assinatura')
  redirect(checkout.ok && checkout.url ? checkout.url : `/assinatura?plan=${plan}`)
}

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  // Limpa o cookie de impersonação se estiver pendente — evita banner stale
  // no próximo login.
  const jar = await cookies()
  jar.delete('sonorum_impersonator')
  revalidatePath('/', 'layout')
  redirect('/login')
}

// ── Esqueci a senha ─────────────────────────────────────────────────────────
export async function requestPasswordReset(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = forgotPasswordSchema.safeParse({ email: formData.get('email') })
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) }

  // Freia abuso do disparo de e-mails: 5 pedidos / 15 min por IP.
  // Resposta neutra mesmo no limite — não revela nada sobre o e-mail.
  const ip = await clientIp()
  const rl = await rateLimit(`pwreset:${ip}`, 5, 15 * 60 * 1000)
  if (!rl.ok) return { ok: true }

  const supabase = await createClient()
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? ''
  await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${appUrl}/auth/callback?next=/reset-password`,
  })

  // Resposta neutra: não revela se o e-mail existe.
  return { ok: true }
}

// ── Redefinir senha (após clicar no link do e-mail) ─────────────────────────
export async function updatePassword(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = resetPasswordSchema.safeParse({
    password: formData.get('password'),
    passwordConfirmation: formData.get('passwordConfirmation'),
  })
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) }

  const supabase = await createClient()
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password })
  if (error) return { ok: false, error: updatePasswordErrorMessage(error) }

  redirect('/dashboard')
}
