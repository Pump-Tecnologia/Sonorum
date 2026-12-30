import type { SchoolPlanType } from '@/lib/types/app'

// O que cada plano inclui, no "i" da escolha de plano. Mesmos textos da tabela
// de preços do site (components/landing/Pricing.tsx no site-sonorum). "Tudo do
// Essencial" e "Tudo do Solo" foram abertos nos itens que eles incluem.
export const PLAN_ITEMS: Partial<Record<SchoolPlanType, readonly string[]>> = {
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
