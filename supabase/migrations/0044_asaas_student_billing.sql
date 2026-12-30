-- Cobrança das mensalidades pela subconta Asaas de cada escola.
--
-- As colunas schools.asaas_* e charges.asaas_* já existem em produção (migration
-- remota 20260617200620). Aqui:
--   1. a chave da subconta sai de `schools`, que qualquer membro da escola lê
--      (inclusive aluno), e vai para uma tabela que só o servidor acessa;
--   2. nasce o cadastro de quem paga (responsável), sem guardar o CPF inteiro;
--   3. só o servidor grava os campos do Asaas em `charges`. A policy charges_staff
--      deixa professor alterar a cobrança pela API, e sem esta trava ele poderia
--      trocar o link de pagamento do aluno por um dele.
--
-- Aplique ANTES de publicar o código que usa estes campos.
--
-- Aditiva, fora a remoção de schools.asaas_api_key_enc, que nunca foi usada. Se
-- houver alguma chave gravada ali, a migration para antes de mudar qualquer coisa.
begin;

alter table public.schools
  add column if not exists asaas_account_id text,
  add column if not exists asaas_wallet_id text,
  add column if not exists asaas_status text not null default 'none',
  add column if not exists asaas_pass_fee boolean not null default false;

alter table public.charges
  add column if not exists asaas_charge_id text,
  add column if not exists asaas_status text,
  add column if not exists asaas_invoice_url text;

-- 1. Chave da subconta (cifrada pelo app com SECRETS_ENC_KEY).
create table if not exists public.school_asaas_credentials (
  school_id uuid primary key references public.schools(id) on delete cascade,
  api_key_enc text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- RLS ligada e nenhuma policy: só a service role (servidor) lê e grava.
alter table public.school_asaas_credentials enable row level security;
revoke all on table public.school_asaas_credentials from public, anon, authenticated;
grant select, insert, update, delete on table public.school_asaas_credentials to service_role;

drop trigger if exists school_asaas_credentials_updated_at on public.school_asaas_credentials;
create trigger school_asaas_credentials_updated_at
  before update on public.school_asaas_credentials
  for each row execute function public.set_updated_at();

do $$
declare
  has_column boolean;
  has_key boolean := false;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'schools' and column_name = 'asaas_api_key_enc'
  ) into has_column;

  if has_column then
    execute 'select exists (select 1 from public.schools where asaas_api_key_enc is not null)' into has_key;
    if has_key then
      raise exception 'Há chave Asaas em schools.asaas_api_key_enc. Mova para school_asaas_credentials antes.';
    end if;
    alter table public.schools drop column asaas_api_key_enc;
  end if;
end;
$$;

-- 2. Quem paga a mensalidade do aluno. O CPF/CNPJ vai direto para o Asaas; aqui
-- ficam só o cliente criado lá e os últimos dígitos, para a escola conferir.
create table if not exists public.student_payers (
  student_id uuid primary key references public.users(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  asaas_customer_id text not null,
  name text not null check (char_length(name) between 2 and 255),
  doc_hint text not null check (char_length(doc_hint) between 1 and 4),
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists student_payers_school_idx on public.student_payers (school_id);

-- Só o admin da escola lê (professor e aluno não). Quem grava é o servidor.
alter table public.student_payers enable row level security;
revoke all on table public.student_payers from public, anon, authenticated;
grant select on table public.student_payers to authenticated;
grant select, insert, update, delete on table public.student_payers to service_role;

drop policy if exists student_payers_admin_select on public.student_payers;
create policy student_payers_admin_select on public.student_payers
  for select to authenticated
  using (school_id = public.current_school_id() and public.is_admin());

drop trigger if exists student_payers_updated_at on public.student_payers;
create trigger student_payers_updated_at
  before update on public.student_payers
  for each row execute function public.set_updated_at();

drop trigger if exists student_payers_same_school on public.student_payers;
create trigger student_payers_same_school
  after insert or update on public.student_payers
  for each row execute function public.enforce_student_school();

-- 3. Campos do Asaas em `charges`: escrita só do servidor. SECURITY INVOKER de
-- propósito, para current_user ser o papel de quem fez o pedido.
create or replace function public.protect_charge_gateway_fields()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if current_user not in ('anon', 'authenticated') then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.asaas_charge_id is not null and old.status in ('pending', 'overdue') then
      raise exception 'Cobrança aberta no Asaas: cancele antes de apagar.' using errcode = 'insufficient_privilege';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.asaas_charge_id is not null or new.asaas_status is not null or new.asaas_invoice_url is not null then
      raise exception 'Os dados do Asaas são gravados só pelo servidor.' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if new.asaas_charge_id is distinct from old.asaas_charge_id
     or new.asaas_status is distinct from old.asaas_status
     or new.asaas_invoice_url is distinct from old.asaas_invoice_url then
    raise exception 'Os dados do Asaas são gravados só pelo servidor.' using errcode = 'insufficient_privilege';
  end if;
  -- Já emitida: valor e vencimento precisam continuar iguais aos do Asaas.
  if old.asaas_charge_id is not null
     and (new.amount is distinct from old.amount
          or new.early_pay_amount is distinct from old.early_pay_amount
          or new.due_date is distinct from old.due_date) then
    raise exception 'Cobrança já emitida no Asaas: cancele e crie outra.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

drop trigger if exists charges_protect_gateway_fields on public.charges;
create trigger charges_protect_gateway_fields
  before insert or update or delete on public.charges
  for each row execute function public.protect_charge_gateway_fields();

-- Um pagamento do Asaas pertence a uma única cobrança.
create unique index if not exists charges_asaas_charge_id_key
  on public.charges (asaas_charge_id)
  where asaas_charge_id is not null;

notify pgrst, 'reload schema';
commit;
