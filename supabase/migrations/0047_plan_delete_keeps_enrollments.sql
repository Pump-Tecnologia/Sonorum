-- Sonorum — apagar um plano não leva mais as matrículas e as cobranças junto.
--
-- enrollments.plan_id nasceu com "on delete cascade" (0001). Apagar um plano apagava
-- todas as matrículas dele e, pela cascata de charges.enrollment_id, as cobranças
-- dessas matrículas, inclusive as pagas. Com a cobrança pelo Asaas, uma cobrança aberta
-- lá sumiria daqui e o pagamento dela não teria mais onde dar baixa.
--
-- Agora o plano com matrícula (de qualquer status) não pode ser apagado: o app pede
-- para desativar. "No action" em vez de "restrict" de propósito: a conferência fica para
-- o fim do comando, e apagar a escola inteira (planos e matrículas na mesma cascata)
-- continua funcionando.
--
-- Não depende da 0044, da 0045, da 0046 nem do deploy do app; reaplicar é seguro.

begin;
set local lock_timeout = '5s';

do $$
declare
  fk record;
begin
  for fk in
    select con.conname
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
    where con.conrelid = 'public.enrollments'::regclass
      and con.confrelid = 'public.plans'::regclass
      and con.contype = 'f'
      and att.attname = 'plan_id'
  loop
    execute format('alter table public.enrollments drop constraint %I', fk.conname);
  end loop;
end;
$$;

alter table public.enrollments
  add constraint enrollments_plan_id_fkey
  foreign key (plan_id) references public.plans(id) on delete no action;

commit;
