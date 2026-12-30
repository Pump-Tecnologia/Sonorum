import { notFound, redirect } from 'next/navigation'

import { PageHeader } from '@/components/app/PageHeader'
import { PayoutCard } from '@/components/billing/PayoutCard'
import { SchoolAccountForm } from '@/components/billing/SchoolAccountForm'
import { SchoolAccountStatus } from '@/components/billing/SchoolAccountStatus'
import { getPlanContext } from '@/lib/auth/plan'
import { getCurrentUser } from '@/lib/auth/session'
import { getBillingAccount, getPendingDocuments } from '@/lib/payments/student-billing/accounts'
import { schoolHasStudentBilling } from '@/lib/payments/student-billing/config'
import { getPayoutSummary } from '@/lib/payments/student-billing/payouts'
import { httpsUrl } from '@/lib/payments/student-billing/rules'
import { createClient } from '@/lib/supabase/server'

export const metadata = { title: 'Recebimento automático' }

export default async function BillingAccountPage() {
  const [user, plan] = await Promise.all([getCurrentUser(), getPlanContext()])
  if (!schoolHasStudentBilling(plan.features)) notFound()
  if (user?.role !== 'admin' || !user.schoolId) redirect('/admin')

  const account = await getBillingAccount(user.schoolId)
  const header = (
    <PageHeader
      title="Recebimento automático"
      info="O aluno paga por Pix, boleto ou cartão e a cobrança muda para paga sozinha. O dinheiro fica no saldo da escola, aqui mesmo, até o saque. A instituição de pagamento desconta uma tarifa por pagamento recebido."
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

  const [documents, payout] = await Promise.all([
    account.status === 'pending' ? getPendingDocuments(user.schoolId) : [],
    account.status === 'active' ? getPayoutSummary(user.schoolId) : null,
  ])
  return (
    <>
      {header}
      <SchoolAccountStatus
        status={account.status}
        documents={documents?.map((doc) => ({ id: doc.id, title: doc.title, status: doc.status, url: httpsUrl(doc.onboardingUrl) })) ?? null}
      />
      {account.status === 'active' && <PayoutCard summary={payout} />}
    </>
  )
}
