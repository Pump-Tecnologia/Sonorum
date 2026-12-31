// Só o admin da escola manda aviso de cobrança. A action lê com a service role, então a
// checagem de papel dela é a única barreira.
// Rode com: node --test scripts/notify-charge.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoader } from './support/load-module.mjs'
import { createMemoryDb } from './support/memory-db.mjs'

const CHARGE = 'charge-1'
const LINK = { to: '5533999990000', name: 'Aluno', url: 'https://wa.me/5533999990000' }

function setup(user) {
  const notices = []
  const db = createMemoryDb({
    charges: [{ id: CHARGE, school_id: 'school-1', student_id: 'student-1', amount: 200, due_date: '2026-12-20', description: 'Mensalidade', enrollment: null }],
  })
  const load = createLoader({
    'next/cache': { revalidatePath: () => {} },
    '@/lib/auth/session': { getCurrentUser: async () => user },
    '@/lib/auth/access': { getActiveUser: async () => user, isAccountLocked: async () => false },
    '@/lib/data/progress': {},
    '@/lib/notifications/notify': {
      notify: async (event, studentId) => {
        notices.push({ event, studentId })
        return {
          recipients: 1,
          email: { sent: 0, failed: 0, skipped: 1 },
          whatsapp: { links: [LINK], sent: 0, failed: 0, skipped: 0 },
          reasons: { emailOff: 1, noEmail: 0, noPhone: 0 },
        }
      },
    },
    '@/lib/payments': { appBaseUrl: () => 'https://app.teste.local' },
    '@/lib/reports/lesson-report': {},
    '@/lib/supabase/server': { createAdminClient: async () => db.client },
  })
  const send = (kind = 'charge.paid') => {
    const form = new FormData()
    form.set('chargeId', CHARGE)
    form.set('kind', kind)
    return load('@/lib/actions/notifications').notifyCharge({ ok: false }, form)
  }
  return { send, notices }
}

test('admin da escola manda o aviso e recebe o link do WhatsApp', async () => {
  const { send, notices } = setup({ role: 'admin', schoolId: 'school-1' })
  const result = await send('charge.overdue')
  assert.equal(result.ok, true)
  assert.deepEqual(result.whatsappLinks, [LINK])
  assert.deepEqual(notices, [{ event: 'charge.overdue', studentId: 'student-1' }])
})

for (const [who, user] of [
  ['professor da escola', { role: 'teacher', schoolId: 'school-1' }],
  ['aluno', { role: 'student', schoolId: 'school-1' }],
  ['admin sem escola', { role: 'admin', schoolId: null }],
  ['quem não entrou', null],
]) {
  test(`${who} não manda aviso nem recebe o valor da cobrança`, async () => {
    const { send, notices } = setup(user)
    assert.deepEqual(await send(), { ok: false, error: 'Acesso negado.' })
    assert.deepEqual(notices, [])
  })
}

test('admin de outra escola não alcança a cobrança', async () => {
  const { send, notices } = setup({ role: 'admin', schoolId: 'school-2' })
  assert.deepEqual(await send(), { ok: false, error: 'Cobrança não encontrada.' })
  assert.deepEqual(notices, [])
})
