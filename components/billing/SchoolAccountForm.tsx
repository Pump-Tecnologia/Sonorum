'use client'

import { useActionState, useState } from 'react'

import { SubmitButton } from '@/components/ds/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import { registerBillingAccount, type BillingActionState } from '@/lib/actions/student-billing'

interface SchoolAccountFormProps {
  defaults: { name: string; email: string; document: string }
}

const COMPANY_TYPES = [
  { value: 'MEI', label: 'MEI' },
  { value: 'LIMITED', label: 'Empresa limitada' },
  { value: 'INDIVIDUAL', label: 'Empresa individual' },
  { value: 'ASSOCIATION', label: 'Associação' },
]

const initial: BillingActionState = { ok: false }

export function SchoolAccountForm({ defaults }: SchoolAccountFormProps) {
  const [state, action] = useActionState(registerBillingAccount, initial)
  const [personType, setPersonType] = useState<'cnpj' | 'cpf'>('cnpj')
  const fe = state.fieldErrors ?? {}
  const isCompany = personType === 'cnpj'

  return (
    <Card className="max-w-3xl">
      <form action={action} onReset={(event) => event.preventDefault()} className="space-y-5">
        {state.error && <p className="sn-alert" role="alert">{state.error}</p>}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Receber como" htmlFor="personType">
            <Select
              id="personType"
              name="personType"
              value={personType}
              onChange={(event) => setPersonType(event.target.value === 'cpf' ? 'cpf' : 'cnpj')}
            >
              <option value="cnpj">Empresa (CNPJ)</option>
              <option value="cpf">Pessoa física (CPF)</option>
            </Select>
          </Field>
          <Field label={isCompany ? 'CNPJ' : 'CPF'} htmlFor="document" error={fe.document}>
            <Input
              key={personType}
              id="document"
              name="document"
              autoComplete="off"
              defaultValue={isCompany ? defaults.document : ''}
              maxLength={18}
              required
            />
          </Field>
          <Field label={isCompany ? 'Razão social' : 'Nome completo'} htmlFor="name" error={fe.name}>
            <Input id="name" name="name" defaultValue={defaults.name} maxLength={255} required />
          </Field>
          {isCompany ? (
            <Field label="Tipo da empresa" htmlFor="companyType" error={fe.companyType}>
              <Select id="companyType" name="companyType" defaultValue="" required>
                <option value="" disabled>Selecione…</option>
                {COMPANY_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label="Data de nascimento" htmlFor="birthDate" error={fe.birthDate}>
              <Input id="birthDate" name="birthDate" type="date" autoComplete="bday" required />
            </Field>
          )}
          <Field
            label="E-mail"
            htmlFor="email"
            error={fe.email}
            info="É o e-mail da conta de recebimento. Precisa ser um que ainda não tenha conta na instituição de pagamento."
          >
            <Input id="email" name="email" type="email" defaultValue={defaults.email} maxLength={255} required />
          </Field>
          <Field label="Celular com DDD" htmlFor="mobilePhone" error={fe.mobilePhone}>
            <Input id="mobilePhone" name="mobilePhone" type="tel" inputMode="tel" autoComplete="tel" maxLength={20} required />
          </Field>
          <Field
            label="Faturamento mensal"
            htmlFor="incomeValue"
            error={fe.incomeValue}
            info="Uma média do que você recebe por mês. A instituição de pagamento exige essa informação para abrir a conta."
          >
            <Input id="incomeValue" name="incomeValue" inputMode="decimal" placeholder="R$ 5.000,00" autoComplete="off" maxLength={20} required />
          </Field>
          <Field label="CEP" htmlFor="postalCode" error={fe.postalCode}>
            <Input id="postalCode" name="postalCode" inputMode="numeric" autoComplete="postal-code" maxLength={9} required />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
          <Field label="Rua" htmlFor="address" error={fe.address}>
            <Input id="address" name="address" autoComplete="address-line1" maxLength={255} required />
          </Field>
          <Field label="Número" htmlFor="addressNumber" error={fe.addressNumber}>
            <Input id="addressNumber" name="addressNumber" autoComplete="off" maxLength={20} required />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bairro" htmlFor="province" error={fe.province}>
            <Input id="province" name="province" autoComplete="address-level3" maxLength={100} required />
          </Field>
          <Field label="Complemento (opcional)" htmlFor="complement" error={fe.complement}>
            <Input id="complement" name="complement" autoComplete="address-line2" maxLength={100} />
          </Field>
        </div>

        <div>
          <label className="sn-checkrow">
            <input type="checkbox" name="consent" required aria-describedby={fe.consent ? 'consent-error' : undefined} />
            Autorizo o Sonorum a abrir uma conta de recebimento na instituição de pagamento parceira com estes dados
          </label>
          {fe.consent && <p id="consent-error" className="sn-alert mt-2" role="alert">{fe.consent}</p>}
        </div>

        <SubmitButton className="w-full" pendingLabel="Abrindo a conta…">Abrir conta para receber</SubmitButton>
      </form>
    </Card>
  )
}
