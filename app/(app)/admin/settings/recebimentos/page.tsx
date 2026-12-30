import { notFound, redirect } from 'next/navigation'

import { PageHeader } from '@/components/app/PageHeader'
import { SchoolAccountForm } from '@/components/billing/SchoolAccountForm'
import { SchoolAccountStatus } from '@/components/billing/SchoolAccountStatus'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { getBillingAccount, getPendingDocuments } from '@/lib/payments/student-billing/accounts'
import { isStudentBillingEnabled } from '@/lib/payments/student-billing/config'
import { httpsUrl } from '@/lib/payments/student-billing/rules'
import { createClient } from '@/lib/supabase/server'

export const metadata = { title: 'Recebimento automático' }

export default async function BillingAccountPage() {
  if (!isStudentBillingEnabled()) notFound()
  const [user, plan] = await Promise.all([getCurrentUser(), getPlanContext()])
  if (user?.role !== 'admin' || !user.schoolId) redirect('/admin')
  // O Financeiro já explica o que muda de plano.
  if (!plan.features.financial) redirect('/financial')

  const account = await getBillingAccount(user.schoolId)
  const header = (
    <PageHeader
      title="Recebimento automático"
      info="O aluno paga por Pix, boleto ou cartão e a cobrança muda para paga sozinha. O dinheiro cai na conta da escola no Asaas, que desconta uma tarifa por pagamento recebido."
      back={{ href: '/admin/settings', label: 'Configurações' }}
    />
  )

  if (!account.hasAccount || account.status === 'none') {
    const supabase = await createClient()
    const { data: school } = await supabase.from('schools').select('name, cnpj').eq('id', user.schoolId).maybeSingle()
    return (
      <>
        {header}
        <SchoolAccountForm defaults={{ name: school?.name ?? '', email: user.email ?? '', document: school?.cnpj ?? '' }} />
      </>
    )
  }

  const documents = account.status === 'pending' ? await getPendingDocuments(user.schoolId) : []
  return (
    <>
      {header}
      <SchoolAccountStatus
        status={account.status}
        documents={documents?.map((doc) => ({ id: doc.id, title: doc.title, status: doc.status, url: httpsUrl(doc.onboardingUrl) })) ?? null}
      />
    </>
  )
}
