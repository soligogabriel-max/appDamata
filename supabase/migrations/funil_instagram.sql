-- Funil estrito do Instagram: do clique no anuncio/bio ate o contrato.
--
-- Irmao do funil_vendas, com a premissa invertida de proposito. La cada etapa
-- conta quem CHEGOU nela, venha de onde vier, porque visita marcada por
-- telefone e resultado real e sumiria num funil estrito. Aqui a pergunta e
-- outra -- "o que o Instagram trouxe?" -- e so vale o que da para ATRIBUIR:
-- toda etapa e subconjunto da anterior, ligada pelo identificador do
-- navegador.
--
--   site_visits.session_id -> orcamentos.visitor_id -> agenda.orc_id
--
-- Consequencia a assumir: visita marcada no WhatsApp ou no telefone nao tem
-- visitor_id e NAO entra, mesmo que a pessoa tenha vindo do Instagram. Em 90
-- dias isso derruba as visitas de 19 para 3. O numero menor e o atribuivel,
-- nao o real -- a tela diz isso.
--
-- Instagram aparece com duas grafias no utm_source ('instagram' no trafego
-- pago e no link da bio, 'ig' em links antigos), por isso o IN em vez de
-- igualdade. 'fb' e 'th' ficam de fora: sao outros canais.
--
-- Mesma forma de retorno do funil_vendas, para a tela desenhar os dois com o
-- mesmo codigo. fechou_do_site repete fechou_contrato: aqui, por construcao,
-- todo fechamento veio de um orcamento do site.

create or replace function public.funil_instagram(p_dias int default 90)
returns table(
  acessos bigint, orcamentos bigint, visitas_marcadas bigint,
  visitas_realizadas bigint, em_jogo bigint, fechou_contrato bigint,
  contrato_assinado bigint, fechou_do_site bigint
)
language plpgsql stable security definer set search_path = public as $$
declare ini timestamptz;
begin
  if coalesce(get_my_role(), '') not in ('admin', 'equipe', 'trafego') then
    raise exception 'sem permissão para o funil' using errcode = '42501';
  end if;
  ini := now() - make_interval(days => greatest(1, least(coalesce(p_dias, 90), 365)));

  return query
  with
  ig as (
    select distinct s.session_id
      from site_visits s
     where s.visited_at >= ini
       and s.session_id is not null
       and lower(trim(coalesce(s.utm_source, ''))) in ('instagram', 'ig')),
  -- Pessoa, nao linha: o mesmo casal simula varias vezes. Mesma chave do
  -- funil_vendas, para os dois funis contarem orcamento do mesmo jeito.
  orc as (
    select distinct case
             when length(regexp_replace(coalesce(o.whatsapp, ''), '\D', '', 'g')) >= 10
               then 'w:' || right(regexp_replace(coalesce(o.whatsapp, ''), '\D', '', 'g'), 11)
             else 'v:' || o.visitor_id
           end pessoa
      from orcamentos o
      join ig on ig.session_id = o.visitor_id
     where o.created_at >= ini),
  vis as (
    select v.status, v.desfecho, v.feedback
      from visitas_comerciais v
      join ig on ig.session_id = v.visitor_id
     where v.created_at >= ini),
  fech as (
    select a.assinatura_status
      from agenda a
      join orcamentos o on o.id = a.orc_id
      join ig on ig.session_id = o.visitor_id
     where a.deleted_at is null and a.created_at >= ini)
  select
    (select count(*) from ig),
    (select count(*) from orc),
    (select count(*) from vis),
    (select count(*) from vis where status in ('visitado_alta','visitado_baixa','realizada')),
    (select count(*) from vis
      where status in ('visitado_alta','visitado_baixa','realizada')
        and coalesce(desfecho, '') not in ('fechou_outro', 'nao_responde')
        and coalesce(feedback, '') <> 'sem_interesse'),
    (select count(*) from fech),
    (select count(*) from fech where assinatura_status = 'assinado'),
    (select count(*) from fech);
end $$;

revoke all on function public.funil_instagram(int) from public, anon;
grant execute on function public.funil_instagram(int) to authenticated;
