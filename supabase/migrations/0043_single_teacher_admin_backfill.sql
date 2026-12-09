-- Sonorum — o admin de conta de 1 professor passa a ser o professor da escola.
--
-- Nos planos de 1 professor sem tela de Professores (Essencial e Solo Essencial),
-- quem dá aula é o próprio admin. O cadastro só criava a linha em public.teachers
-- para os planos Solo; no Essencial o admin ficava sem professor e a "Nova aula"
-- exigia um professor que não havia onde cadastrar. O app passou a criar a linha
-- no cadastro; esta migration corrige as escolas que já existem.
--
-- Só toca escola desses planos que não tem professor nenhum e escolhe um admin por
-- escola (o mais antigo), porque o limite é de 1 professor. Reaplicar é seguro:
-- depois da primeira vez a escola já tem professor e fica de fora.

insert into public.teachers (user_id, school_id, status)
select distinct on (u.school_id) u.id, u.school_id, 'active'
from public.users u
join public.schools s on s.id = u.school_id
where u.role = 'admin'
  and s.plan_type in ('free', 'solo_free')
  and not exists (select 1 from public.teachers t where t.school_id = s.id)
order by u.school_id, u.created_at;
