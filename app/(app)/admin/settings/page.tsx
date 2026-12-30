import { redirect } from 'next/navigation'

import { PageHeader } from '@/components/app/PageHeader'
import { NotificationChannelCard } from '@/components/admin/NotificationChannelCard'
import { RoomsManager } from '@/components/admin/RoomsManager'
import { BillingAccountCard } from '@/components/billing/BillingAccountCard'
import { SchoolSettingsForm, PlanSummaryCard } from '@/components/admin/SchoolSettingsForm'
import { getCurrentUser } from '@/lib/auth/session'
import { effectivePlanFeatures } from '@/lib/auth/plan'
import { isWhatsAppCloudEnabled } from '@/lib/notifications/whatsapp-cloud'
import { isStudentBillingEnabled } from '@/lib/payments/student-billing/config'
import type { AccountStatus } from '@/lib/payments/student-billing/rules'
import { createClient } from '@/lib/supabase/server'

export const metadata = { title: 'Configurações' }

export default async function SettingsPage() {
  const user = await getCurrentUser()
  if (!user?.schoolId) redirect('/admin')

  const supabase = await createClient()
  const [{ data: school }, { data: rooms }] = await Promise.all([
    supabase
      .from('schools')
      .select('name, custom_name, brand_primary, brand_secondary, logo_path, plan_type, student_limit, pix_key, pix_key_type, pix_city, feature_overrides, expiration_date, asaas_status')
      .eq('id', user.schoolId)
      .single(),
    supabase.from('rooms').select('id, name').eq('school_id', user.schoolId).order('name'),
  ])

  if (!school) redirect('/admin')
  const features = effectivePlanFeatures(school.plan_type, school.expiration_date, school.feature_overrides)

  return (
    <>
      <PageHeader title="Configurações" />
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Form principal */}
        <div className="lg:col-span-2">
          <SchoolSettingsForm
            school={{
              name: school.name,
              customName: school.custom_name,
              brandPrimary: school.brand_primary,
              logoUrl: school.logo_path,
              planType: school.plan_type,
              studentLimit: school.student_limit,
              pixKey: school.pix_key,
              pixKeyType: school.pix_key_type,
              pixCity: school.pix_city,
            }}
            canBrand={features.branding}
          />
        </div>

        {/* Lateral: cards pequenos */}
        <div className="space-y-6">
          <PlanSummaryCard planType={school.plan_type} />
          {isStudentBillingEnabled() && features.financial && (
            <BillingAccountCard status={school.asaas_status as AccountStatus} />
          )}
          <NotificationChannelCard
            whatsappOfficial={features.whatsappOfficial}
            whatsappActive={isWhatsAppCloudEnabled()}
          />
          <RoomsManager rooms={(rooms ?? []) as { id: string; name: string }[]} />
        </div>
      </div>
    </>
  )
}
