// Postgres descartável com as migrations de verdade, para testar regras de acesso.
// Não acessa .env nem Supabase. Requer os binários do PostgreSQL instalados.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Sem locale fixo, o Postgres do macOS se recusa a subir.
const env = { ...process.env, LC_ALL: 'C' }
// Só dá nome ao socket, que é privado de cada banco: nenhuma porta TCP é aberta.
const PORT = '55449'

// O que o Supabase já traz pronto: papéis, auth.users, auth.uid() e as permissões padrão.
const SUPABASE = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role supabase_auth_admin;
  create schema auth;
  create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  grant usage on schema auth to supabase_auth_admin;
  grant select, delete on auth.users to supabase_auth_admin;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`

export const RLS = /row-level security/

export const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

export const migration = (name) => readFileSync(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8')

export const person = (key, role, school) => `
  insert into auth.users(id, email) values ('${key}', '${key}@teste.local');
  update public.users set role = '${role}', school_id = ${school ? `'${school}'` : 'null'} where id = '${key}';`

/** Sobe um banco com as migrations e o seed, entrega os atalhos ao cenário e apaga tudo no fim. */
export function withDatabase({ migrations, seed }, scenario) {
  const bin = execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim()
  const dir = mkdtempSync(path.join(tmpdir(), 'sonorum-rls-'))
  const run = (command, args, input) =>
    execFileSync(path.join(bin, command), args, { input, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  let started = false
  try {
    run('initdb', ['-D', path.join(dir, 'data'), '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-l', path.join(dir, 'server.log'), '-o', `-k ${dir} -p ${PORT} -c listen_addresses=''`, '-w', 'start'])
    started = true
    const sql = (input) => run('psql', ['-h', dir, '-p', PORT, '-d', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], input).trim()
    const as = (uid, query, role = 'authenticated') =>
      sql(`set role ${role}; set request.jwt.claims = '${JSON.stringify(uid ? { sub: uid } : {})}'; ${query}`)
    sql(SUPABASE)
    for (const name of migrations) sql(migration(name))
    sql(seed)
    scenario({
      sql,
      as,
      // Desfeito no fim: cada tentativa parte do mesmo banco.
      trying: (uid, query) => as(uid, `begin; ${query}; rollback;`),
      visible: (uid, table) => as(uid, `select id from public.${table} order by id`).split('\n').filter(Boolean),
      count: (table, where = 'true') => Number(sql(`select count(*) from public.${table} where ${where}`)),
    })
  } finally {
    if (started) run('pg_ctl', ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop'])
    rmSync(dir, { recursive: true, force: true })
  }
}
