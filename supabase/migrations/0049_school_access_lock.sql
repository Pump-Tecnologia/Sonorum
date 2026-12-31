-- Bloqueio da conta sem pagamento também no banco.
--
-- NÃO APLICAR sem o ok do Davi. Aplicar depois do deploy do app que grava a
-- sessão do suporte (impersonation_events.session_id, em
-- lib/actions/impersonate.ts); até lá o app funciona sem ela. Quem estiver em
-- suporte na hora de aplicar precisa sair e entrar de novo.
--
-- O app mobile lê e grava as tabelas direto, com o token do usuário, então o
-- bloqueio das telas e das ações do site não chega nele. Aqui a mesma regra de
-- lib/auth/lock.ts (isAccessLocked) vira política de RLS:
-- - escola sem vencimento (parceria) nunca bloqueia;
-- - plano grátis (free, solo_free) bloqueia no dia seguinte ao vencimento;
-- - plano pago bloqueia depois dos 5 dias de carência.
-- Superadmin nunca bloqueia. O suporte do superadmin entrando como alguém da
-- escola também não: a sessão aberta para isso fica em
-- impersonation_events.session_id (gravado por lib/actions/impersonate.ts) e
-- vale pela mesma 1 hora do cookie de impersonação.
--
-- Ficam de fora schools e o próprio perfil em users, para o login e a tela de
-- assinatura continuarem funcionando. O cliente admin (service role) não passa
-- por RLS: nas ações e rotas do site o bloqueio é feito no código.

begin;

alter table public.impersonation_events
  add column if not exists session_id uuid;

create index if not exists impersonation_events_support_session_idx
  on public.impersonation_events (target_id, session_id)
  where session_id is not null;

-- Mesma regra de isAccessLocked. Datas no fuso de São Paulo, como dateInBR.
create or replace function public.school_is_locked(p_school_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when s.expiration_date is null then false
      when s.plan_type in ('free', 'solo_free')
        then s.expiration_date < (now() at time zone 'America/Sao_Paulo')::date
      else s.expiration_date + 5 < (now() at time zone 'America/Sao_Paulo')::date
    end
    from public.schools s
    where s.id = p_school_id
  ), false)
$$;

revoke all on function public.school_is_locked(uuid) from public, anon, authenticated;
grant execute on function public.school_is_locked(uuid) to service_role;

-- A sessão atual está bloqueada? Usada nas políticas abaixo.
create or replace function public.current_account_locked()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select u.role <> 'superadmin' and public.school_is_locked(u.school_id)
    from public.users u
    where u.id = (select auth.uid())
  ), false)
  and not exists (
    select 1
    from public.impersonation_events e
    where e.action = 'start'
      and e.impersonator_role = 'superadmin'
      and e.target_id = (select auth.uid())
      and e.session_id::text = (select auth.jwt()) ->> 'session_id'
      and e.created_at > now() - interval '1 hour'
  )
$$;

revoke all on function public.current_account_locked() from public, anon;
grant execute on function public.current_account_locked() to authenticated, service_role;

-- Tabelas da escola: política restritiva (soma com as que já existem, nunca
-- libera nada a mais). O (select ...) faz a conta uma vez por consulta.
do $$
declare
  t text;
begin
  foreach t in array array[
    'charges',
    'enrollments',
    'google_calendar_connections',
    'lesson_calendar_events',
    'lesson_pedagogical_resource',
    'lesson_plan_templates',
    'lesson_plans',
    'lesson_reports',
    'lessons',
    'materials',
    'notifications',
    'pedagogical_resources',
    'plans',
    'rooms',
    'student_goals',
    'student_notes',
    'student_payers',
    'teachers',
    'transcription_jobs'
  ] loop
    execute format('drop policy if exists account_unlocked on public.%I', t);
    execute format(
      'create policy account_unlocked on public.%I as restrictive for all to authenticated '
      'using (not (select public.current_account_locked())) '
      'with check (not (select public.current_account_locked()))',
      t
    );
  end loop;
end;
$$;

-- users: com a conta bloqueada, só o próprio perfil (login e tela de assinatura).
drop policy if exists account_unlocked on public.users;
create policy account_unlocked on public.users
  as restrictive
  for all
  to authenticated
  using (id = (select auth.uid()) or not (select public.current_account_locked()))
  with check (id = (select auth.uid()) or not (select public.current_account_locked()));

-- Arquivos dos materiais e áudios das aulas.
drop policy if exists account_unlocked_files on storage.objects;
create policy account_unlocked_files on storage.objects
  as restrictive
  for select
  to authenticated
  using (bucket_id not in ('audio', 'resources') or not (select public.current_account_locked()));

-- Funções security definer não passam por RLS: cada uma confere o bloqueio.
-- Corpo igual ao de 0036, com o bloqueio no acesso negado.
create or replace function public.get_lesson_private_notes(p_lesson_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null
    or not (public.is_staff() or public.is_superadmin())
    or public.current_account_locked() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  return (
    select l.private_notes
    from public.lessons l
    where l.id = p_lesson_id
      and (
        public.is_superadmin()
        or (public.is_staff() and l.school_id = public.current_school_id())
      )
  );
end;
$$;

-- Corpo igual ao de 0039, só com as aulas de quem não está bloqueado.
create or replace function public.student_lesson_teachers()
returns table (lesson_id uuid, teacher_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.id, u.name
  from public.lessons l
  join public.users u on u.id = l.teacher_id
  where l.student_id = (select auth.uid())
    and not (select public.current_account_locked())
$$;

-- Corpo igual ao de 0031, com o bloqueio no acesso negado.
create or replace function public.replace_active_enrollment(
  p_student_id uuid,
  p_plan_id uuid,
  p_due_day integer,
  p_custom_amount numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_school_id uuid := public.current_school_id();
begin
  if not public.is_admin() or v_school_id is null or public.current_account_locked() then
    return jsonb_build_object('ok', false, 'reason', 'access_denied');
  end if;

  if p_due_day < 1 or p_due_day > 31 or p_custom_amount < 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_input');
  end if;

  perform 1 from public.users
  where id = p_student_id and school_id = v_school_id and role = 'student'
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'student_not_found');
  end if;

  perform 1 from public.plans
  where id = p_plan_id and school_id = v_school_id and active = true
  for share;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'plan_not_found');
  end if;

  update public.enrollments
  set status = 'cancelled', cancelled_at = now(), updated_at = now()
  where school_id = v_school_id and student_id = p_student_id and status = 'active';

  insert into public.enrollments (school_id, student_id, plan_id, due_day, custom_amount, status)
  values (v_school_id, p_student_id, p_plan_id, p_due_day, p_custom_amount, 'active');

  return jsonb_build_object('ok', true);
end;
$$;

notify pgrst, 'reload schema';
commit;
