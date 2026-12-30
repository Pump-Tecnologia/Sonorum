-- Sonorum — só o admin da escola mexe em matrículas, planos, professores e salas.
--
-- As policies *_staff (0002 e 0009) valiam para admin e professor. Pela API, com a própria
-- sessão, um professor conseguia:
--   • mudar a matrícula (valor, vencimento, plano ou aluno), e a próxima cobrança do mês
--     saía com o que ele gravou;
--   • apagar planos, professores e salas. O with check dessas três já exigia admin, mas
--     DELETE só avalia o using, que aceitava professor.
-- O app só deixa o admin fazer isso.
--
-- Leitura do professor: salas e planos seguem pelas policies *_member_select, e os colegas
-- pela teachers_staff_select, criada aqui. Matrículas ele deixa de ler: nenhuma tela dele
-- usa, no site ou no app, e elas mostram quanto cada aluno paga.
--
-- Policies de aluno e de superadmin ficam como estavam. A matrícula feita pelo app passa
-- por replace_active_enrollment, que já confere o admin e não depende destas policies.
--
-- Não depende da 0044, da 0045 nem do deploy do app; reaplicar é seguro.

begin;
set local lock_timeout = '5s';

drop policy if exists enrollments_staff on public.enrollments;
drop policy if exists enrollments_admin on public.enrollments;
create policy enrollments_admin on public.enrollments
  for all to authenticated
  using (school_id = public.current_school_id() and public.is_admin())
  with check (school_id = public.current_school_id() and public.is_admin());

drop policy if exists plans_staff on public.plans;
drop policy if exists plans_admin on public.plans;
create policy plans_admin on public.plans
  for all to authenticated
  using (school_id = public.current_school_id() and public.is_admin())
  with check (school_id = public.current_school_id() and public.is_admin());

drop policy if exists rooms_staff on public.rooms;
drop policy if exists rooms_admin on public.rooms;
create policy rooms_admin on public.rooms
  for all to authenticated
  using (school_id = public.current_school_id() and public.is_admin())
  with check (school_id = public.current_school_id() and public.is_admin());

drop policy if exists teachers_staff on public.teachers;
drop policy if exists teachers_admin on public.teachers;
create policy teachers_admin on public.teachers
  for all to authenticated
  using (school_id = public.current_school_id() and public.is_admin())
  with check (school_id = public.current_school_id() and public.is_admin());

-- teachers não tem policy de leitura para a escola toda: sem esta, o professor só veria
-- a própria linha.
drop policy if exists teachers_staff_select on public.teachers;
create policy teachers_staff_select on public.teachers
  for select to authenticated
  using (school_id = public.current_school_id() and public.is_staff());

commit;
