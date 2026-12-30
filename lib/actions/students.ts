'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentUser } from '@/lib/auth/session'
import { effectivePlanFeatures } from '@/lib/auth/plan'
import { releaseCalendarAccess } from '@/lib/calendar/sync'
import { closeStudentPayments } from '@/lib/payments/student-billing/charges'
import { isActiveTeacherOfSchool } from '@/lib/queries/teachers'
import { sendCredentialsEmail } from '@/lib/notifications/credentials'
import { createUserWithProfile, generatePassword } from '@/lib/users/admin'
import { planLimitMessage, studentCount } from '@/lib/plan-limit-messages'

const createStudentSchema = z.object({
  name: z.string().min(2, 'Informe o nome').max(255),
  email: z.string().email('E-mail inválido').max(255),
  phone: z.string().max(20, 'Use no máximo 20 caracteres').optional(),
  parentContact: z.string().max(255).optional(),
  instrumentCategory: z.string().max(255).optional(),
  instrument: z.string().optional(),
  status: z.enum(['active', 'paused', 'inactive']).default('active'),
  notifyTo: z.enum(['student', 'parent', 'both']).default('both'),
  notifyEmail: z.boolean().default(false),
  defaultTeacherId: z.string().uuid().optional().or(z.literal('')),
  objectives: z.string().optional(),
})

export type StudentActionState = {
  ok: boolean
  error?: string
  fieldErrors?: Record<string, string>
  createdEmail?: string
}

export async function createStudent(
  _prev: StudentActionState,
  formData: FormData,
): Promise<StudentActionState> {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return { ok: false, error: 'Acesso negado.' }

  const admin = await createAdminClient()

  // Limite de alunos conforme o plano (Essencial = 5; pagos = ilimitado).
  const { data: school } = await admin
    .from('schools')
    .select('plan_type, feature_overrides, expiration_date, name, custom_name')
    .eq('id', me.schoolId)
    .single()

  const features = effectivePlanFeatures(school?.plan_type, school?.expiration_date, school?.feature_overrides)
  if (Number.isFinite(features.studentLimit)) {
    const { count } = await admin
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('school_id', me.schoolId)
      .eq('role', 'student')
    if ((count ?? 0) >= features.studentLimit) {
      return {
        ok: false,
        error: planLimitMessage(features.label, studentCount(features.studentLimit)),
      }
    }
  }

  const parsed = createStudentSchema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
    phone: formData.get('phone') || undefined,
    parentContact: formData.get('parentContact') || undefined,
    instrumentCategory: formData.get('instrumentCategory') || undefined,
    instrument: formData.get('instrument') || undefined,
    status: formData.get('status') || 'active',
    notifyTo: formData.get('notifyTo') || 'both',
    notifyEmail: formData.get('notifyEmail') === 'on',
    defaultTeacherId: formData.get('defaultTeacherId') || '',
    objectives: formData.get('objectives') || undefined,
  })
  if (!parsed.success) {
    const flat = parsed.error.flatten().fieldErrors
    return {
      ok: false,
      fieldErrors: Object.fromEntries(
        Object.entries(flat).map(([k, v]) => [k, v?.[0] ?? 'Inválido']),
      ),
    }
  }

  const d = parsed.data
  const instrumentList = (d.instrument ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  // Professor fixo (opcional) precisa ser um professor da mesma escola.
  if (d.defaultTeacherId) {
    const adminCheck = await createAdminClient()
    const isTeacher = await isActiveTeacherOfSchool(adminCheck, d.defaultTeacherId, me.schoolId)
    if (!isTeacher) return { ok: false, fieldErrors: { defaultTeacherId: 'Professor não encontrado nesta escola.' } }
  }

  const tempPassword = generatePassword()
  const result = await createUserWithProfile({
    email: d.email,
    password: tempPassword,
    name: d.name,
    role: 'student',
    schoolId: me.schoolId,
    profile: {
      phone: d.phone ?? null,
      parent_contact: d.parentContact ?? null,
      instrument_category: d.instrumentCategory ?? null,
      instrument: instrumentList.length ? instrumentList : null,
      status: d.status,
      notify_to: d.notifyTo,
      notify_email: d.notifyEmail,
      default_teacher_id: d.defaultTeacherId || null,
    },
  })

  if (!result.ok) {
    return {
      ok: false,
      fieldErrors: result.isDuplicate ? { email: result.error } : undefined,
      error: result.isDuplicate ? undefined : result.error,
    }
  }

  // Objetivos viram metas (uma por linha).
  const goals = (d.objectives ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => ({ student_id: result.userId, school_id: me.schoolId, text, completed: false }))

  if (goals.length) {
    await admin.from('student_goals').insert(goals)
  }

  const setupEmail = await sendCredentialsEmail({
    admin,
    to: d.email,
    name: d.name,
    schoolName: school?.custom_name || school?.name || null,
    kind: 'new',
  })
  if (!setupEmail.ok) {
    await admin.auth.admin.deleteUser(result.userId)
    return { ok: false, error: 'Não foi possível enviar o link de definição de senha. O aluno não foi criado.' }
  }

  revalidatePath('/admin/students')
  return { ok: true, createdEmail: d.email }
}

// Exclui um aluno (apaga o auth user → cascata em perfil, metas e notas).
export async function deleteStudent(formData: FormData) {
  const me = await getCurrentUser()
  if (me?.role !== 'admin' || !me.schoolId) return

  const studentId = String(formData.get('studentId') ?? '')
  if (!studentId) return

  const admin = await createAdminClient()
  const { data: target } = await admin
    .from('users')
    .select('id, role, school_id')
    .eq('id', studentId)
    .single()

  // Só apaga aluno da própria escola.
  if (!target || target.role !== 'student' || target.school_id !== me.schoolId) return

  await releaseCalendarAccess(studentId)
  await closeStudentPayments(studentId)
  await admin.auth.admin.deleteUser(studentId)
  revalidatePath('/admin/students')
  redirect('/admin/students')
}
