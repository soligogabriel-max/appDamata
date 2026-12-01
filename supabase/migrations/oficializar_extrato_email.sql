-- Promove a linha de extrato que veio do aviso por e-mail a linha oficial,
-- quando o arquivo do C6 traz o mesmo lancamento.
--
-- Sem isto o importador trata o lancamento do arquivo como novo (o codigo
-- dele nao existe na base; a linha do e-mail tem codigo EMAIL_...) e o
-- assistente sugere conciliar de novo um Pix que ja foi conciliado pela
-- linha do e-mail. Em contrato de parcelas iguais a sugestao cai na parcela
-- seguinte: baixa em dobro, sem erro.
--
-- Promover em vez de apagar-e-reinserir preserva o que foi feito na linha:
-- e' a MESMA linha, com o codigo oficial. titulo_a_pagar, socio e qualquer
-- coluna futura ficam onde estao.
--
-- O rateio acompanha pela chave estrangeira. Ela era so ON DELETE CASCADE e
-- barrava a troca de codigo de linha conciliada (23503); ganha ON UPDATE
-- CASCADE. Nenhum outro codigo altera id_extrato_c6, entao nada muda para
-- os fluxos existentes. A cascata dispara os gatilhos de conciliacao_receber
-- ja com a linha no codigo novo, que e' o que o _valida procura.
--
-- (Um indice unico extrato_bancario_id_c6_idx chegou a ser criado nesta
-- branch por engano: a coluna ja tinha o extrato_bancario_id_c6_uk, que nao
-- aparece em pg_constraint por ser indice e nao constraint. O drop abaixo
-- desfaz a duplicata onde ela existir.)

drop index if exists public.extrato_bancario_id_c6_idx;

alter table public.conciliacao_receber
  drop constraint conciliacao_receber_extrato_id_fkey,
  add constraint conciliacao_receber_extrato_id_fkey
    foreign key (extrato_id) references public.extrato_bancario(id_extrato_c6)
    on update cascade on delete cascade;

-- security invoker de proposito: quem importa extrato e' admin, e a politica
-- da tabela ja libera so admin. Para qualquer outro papel o update nao
-- alcanca linha nenhuma e a funcao devolve 0.
--
-- p_pares: [{ "email_id": "EMAIL_...", "id_extrato_c6": "W_...",
--             "descricao": ..., "data_contabil": ..., "saldo_do_dia": ... }]
-- Devolve quantas linhas foram promovidas.

create or replace function public.oficializar_extrato_email(p_pares jsonb)
returns int
language plpgsql security invoker set search_path = public as $$
declare
  par jsonb; n int := 0; v_email text; v_ofic text;
begin
  for par in select * from jsonb_array_elements(coalesce(p_pares, '[]'::jsonb)) loop
    v_email := par->>'email_id';
    v_ofic  := par->>'id_extrato_c6';
    if v_email is null or v_ofic is null or left(v_email, 6) <> 'EMAIL_' or left(v_ofic, 6) = 'EMAIL_' then
      continue;
    end if;
    -- O oficial ja esta na base (importado antes desta funcao existir):
    -- nao ha o que promover, e renomear por cima bateria no indice unico.
    if exists (select 1 from extrato_bancario where id_extrato_c6 = v_ofic) then
      continue;
    end if;

    update extrato_bancario
       set id_extrato_c6 = v_ofic,
           descricao     = coalesce(nullif(par->>'descricao', ''), descricao),
           data_contabil = coalesce((par->>'data_contabil')::date, data_contabil),
           saldo_do_dia  = coalesce((par->>'saldo_do_dia')::numeric, saldo_do_dia)
     where id_extrato_c6 = v_email;
    if not found then continue; end if;
    n := n + 1;   -- os vinculos seguem pelo ON UPDATE CASCADE
  end loop;
  return n;
end $$;

revoke all on function public.oficializar_extrato_email(jsonb) from public, anon;
grant execute on function public.oficializar_extrato_email(jsonb) to authenticated;
