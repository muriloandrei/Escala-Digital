-- Previa (somente leitura): pessoas com um vinculo demitido e outro sem demissao em RM.PFUNC@RM que
-- dividem um unico cadastro na Escala. Rodar como ESCALAINT (ou o dono da package).
--   PRESO_NO_ANTIGO: ativa no RM, mas o cadastro esta na chapa antiga. Com a correcao, a proxima carga leva o
--                    cadastro para a chapa atual, salvo se a carga ignorar o vinculo atual (secao/funcao ausente).
--   EM_RISCO:        cadastro na chapa atual; sem a correcao, uma carga pode devolver a chapa e a demissao antigas.
-- O recorte de 01/06/2026 e o mesmo da PKB_INTEGRA_CADASTRO.
with v as (
  select codcoligada, chapa, codpessoa, dataadmissao, datademissao
    from RM.PFUNC@RM
   where datademissao is null or datademissao >= to_date('01/06/2026', 'dd/mm/yyyy')
)
select case when f.chapa = n.chapa and f.codcoligada = n.codcoligada
         then 'EM_RISCO' else 'PRESO_NO_ANTIGO' end as situacao,
       f.loja, f.escfunc_id, f.chapa as chapa_escala, f.status,
       to_char(f.dt_demiss, 'DD/MM/YYYY') as demissao_escala,
       o.chapa as chapa_antiga, to_char(o.datademissao, 'DD/MM/YYYY') as demissao_antiga,
       n.chapa as chapa_atual, to_char(n.dataadmissao, 'DD/MM/YYYY') as admissao_atual
  from v o
  join v n on n.codpessoa = o.codpessoa and n.datademissao is null
          and (n.chapa <> o.chapa or n.codcoligada <> o.codcoligada)
  join SGN_ESC_FUNCIONARIO f
    on (f.chapa = n.chapa and f.codcoligada = n.codcoligada)
    or (f.chapa = o.chapa and f.codcoligada = o.codcoligada)
 where o.datademissao is not null
   and not (exists (select 1 from SGN_ESC_FUNCIONARIO x where x.chapa = o.chapa and x.codcoligada = o.codcoligada)
        and exists (select 1 from SGN_ESC_FUNCIONARIO x where x.chapa = n.chapa and x.codcoligada = n.codcoligada))
 order by situacao desc, f.loja, f.chapa;
