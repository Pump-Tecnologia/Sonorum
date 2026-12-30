-- Sonorum — só o admin da escola mexe nas cobranças.
--
-- A policy charges_staff (0002) liberava tudo para admin e professor. O app só deixa o
-- admin criar, baixar e cancelar cobrança, mas um professor conseguia fazer isso, ler
-- e apagar qualquer cobrança da escola direto pela API, com a própria sessão.
--
-- O professor perde também a leitura: nenhuma tela dele, no site ou no app, usa
-- cobranças. Aluno (charges_student_select e charges_student_select_avulsa) e
-- superadmin (charges_superadmin) continuam como estavam. Cron, webhook e página de
-- pagamento usam a service role e não passam por policy.
--
-- Não depende da 0044 nem do deploy do app; reaplicar é seguro.

begin;
set local lock_timeout = '5s';

drop policy if exists charges_staff on public.charges;
drop policy if exists charges_admin on public.charges;
create policy charges_admin on public.charges
  for all to authenticated
  using (school_id = public.current_school_id() and public.is_admin())
  with check (school_id = public.current_school_id() and public.is_admin());

-- Apagar um plano ou uma matrícula apaga as cobranças em cascata, e a cascata não passa
-- pela RLS de charges. O professor ainda pode apagar planos e matrículas pela API, então
-- sem esta trava ele continuaria apagando cobranças por esse caminho.
-- auth.uid() é nulo no servidor (service role, cron, exclusão de conta), que segue livre.
create or replace function public.enforce_charge_delete_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_admin() and not public.is_superadmin() then
    raise exception 'Só o admin da escola pode apagar cobranças.' using errcode = 'insufficient_privilege';
  end if;
  return old;
end;
$$;

revoke all on function public.enforce_charge_delete_admin() from public, anon, authenticated;

drop trigger if exists charges_delete_admin_only on public.charges;
create trigger charges_delete_admin_only
  before delete on public.charges
  for each row execute function public.enforce_charge_delete_admin();

commit;
