-- Prazo das contas grátis antigas, para o checkout novo.
--
-- NÃO APLICAR antes de publicar o checkout novo, e só com o ok do Davi.
-- Aplicar no dia da publicação: os 30 dias contam a partir da data em que este
-- update roda.
--
-- Desde o checkout novo não existe plano grátis aberto ao público: o grátis só
-- existe por parceria, liberado à mão no superadmin. As escolas que estavam no
-- plano grátis sem vencimento ganham 30 dias para escolher um plano. Depois
-- disso, quem entra só vê a tela de assinatura (isAccessLocked, em
-- lib/auth/plan.ts). Nada é apagado nem rebaixado: o plano continua 'free'.
--
-- Em 30/12/2026 eram 3 escolas no plano 'free', nenhuma em 'solo_free'.
-- Parceria liberada depois de aplicar isto fica sem vencimento e não é afetada.

update public.schools
   set expiration_date = (now() at time zone 'America/Sao_Paulo')::date + 30,
       updated_at = now()
 where plan_type in ('free', 'solo_free')
   and expiration_date is null;
