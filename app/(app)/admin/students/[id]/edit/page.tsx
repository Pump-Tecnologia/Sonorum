import { notFound } from 'next/navigation'

import { PageHeader } from '@/components/app/PageHeader'
import { EditStudentForm } from '@/components/admin/EditStudentForm'
import { StudentPayerForm } from '@/components/admin/StudentPayerForm'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { getBillingAccount } from '@/lib/payments/student-billing/accounts'
import { isStudentBillingEnabled } from '@/lib/payments/student-billing/config'
import { createClient } from '@/lib/supabase/server'

export const metadata = { title: 'Editar aluno' }

export default async function EditStudentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: student } = await supabase
    .from('users')
    .select('id, name, email, phone, parent_contact, instrument_category, instrument, status, notify_to, notify_email, permanent_notes')
    .eq('id', id)
    .eq('role', 'student')
    .maybeSingle()

  if (!student) notFound()
  const payer = await loadPayer(student.id)

  return (
    <>
      <PageHeader
        title="Editar aluno"
        subtitle={student.name}
        info="A mensalidade vem da matrícula em um plano, na ficha do aluno. Para trocar a senha, use “Redefinir senha” no menu da lista de alunos."
        back={{ href: `/admin/students/${student.id}`, label: 'Ficha do aluno' }}
      />
      <EditStudentForm student={student} />
      {payer.visible && <StudentPayerForm studentId={student.id} payer={payer.data} />}
    </>
  )
}

// Só aparece quando a escola já tem conta no Asaas, que é para onde o CPF vai.
async function loadPayer(studentId: string) {
  const hidden = { visible: false, data: null }
  if (!isStudentBillingEnabled()) return hidden
  const [user, plan] = await Promise.all([getCurrentUser(), getPlanContext()])
  if (user?.role !== 'admin' || !user.schoolId || !plan.features.financial) return hidden
  if (!(await getBillingAccount(user.schoolId)).hasAccount) return hidden

  const supabase = await createClient()
  const { data } = await supabase
    .from('student_payers')
    .select('name, email, doc_hint')
    .eq('student_id', studentId)
    .maybeSingle()
  return { visible: true, data: data && { name: data.name, email: data.email, docHint: data.doc_hint } }
}
