import type { SchoolPlanType } from '@/lib/types/app'

// O que aparece no resumo do cadastro com plano pago. Mesmos textos da tabela
// de preços do site (components/landing/Pricing.tsx no site-sonorum), para a
// pessoa ver aqui o que acabou de escolher lá. "Tudo do Essencial" e "Tudo do
// Solo" foram abertos nos itens que eles incluem.
export const PLAN_SUMMARY_ITEMS: Partial<Record<SchoolPlanType, readonly string[]>> = {
  professional: [
    'Alunos e professores sem limite',
    'Mensalidades e cobranças',
    'Relatório da aula enviado ao aluno',
    'Agenda e portal do aluno',
    'Biblioteca de materiais',
  ],
  premium: ['Tudo do Profissional', 'Logo e nome da escola no app', 'Suporte prioritário', 'Onboarding dedicado'],
  solo: ['Alunos sem limite', 'Agenda e portal do aluno', 'Mensalidades e cobranças', 'Biblioteca de materiais'],
  solo_pro: [
    'Alunos sem limite',
    'Agenda e portal do aluno',
    'Mensalidades e cobranças',
    'Biblioteca de materiais',
    'Relatório da aula enviado ao aluno',
  ],
}
