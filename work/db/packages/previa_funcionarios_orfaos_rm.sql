-- Previa (somente leitura) do que PK_ESCALA_INTELIGENTE.PKB_LIMPA_FUNC_ORFAO_RM faria agora.
-- Rodar como ESCALAINT (ou o dono da package). Mesmo criterio da procedure:
--   funcionario sem linha em RM.PFUNC@RM pela chapa + coligada, ainda nao inativado por ela;
--   ACAO_PREVISTA = EXCLUIR quando nao ha historico na Escala, INATIVAR (STATUS = 'D') quando ha.
-- A procedure nao faz nada se RM.PFUNC tiver menos de 10000 linhas ou se houver mais de 100 casos.
-- Antes da migration 20261217_funcionario_orfao_rm.sql, remova o filtro de SGN_ESC_FUNC_ORFAO_RM.
select (select count(*) from RM.PFUNC@RM) as total_rm_pfunc from dual;

select f.escfunc_id, f.loja, f.chapa, f.nome, f.status,
       to_char(f.dt_admiss, 'DD/MM/YYYY') as dt_admiss,
       to_char(f.dt_hr_incl, 'DD/MM/YYYY') as incluido_escala,
       (select count(*) from SGN_ESC_PROG x where x.escfunc_id = f.escfunc_id) as escalas,
       (select count(*) from SGN_ESC_RM_ENVIO x where x.escfunc_id = f.escfunc_id) as envios_rm,
       (select count(*) from SGN_ESC_EVENTO x where x.escfunc_id = f.escfunc_id) as eventos,
       case
         when exists (select 1 from SGN_ESC_PROG x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_RM_ENVIO x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_RM_LOG x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_EVENTO x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_FIXO_ESCALA x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_PENDENCIA_FUNC x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_REGIME_FUNC x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_HORARIO_BASE_MES x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_TRANSFER_SUB x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_SIM_12X36 x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_V2_OPERACAO x where x.escfunc_id = f.escfunc_id)
           or exists (select 1 from SGN_ESC_V2_SESSAO_REV x where x.escfunc_id = f.escfunc_id)
         then 'INATIVAR' else 'EXCLUIR'
       end as acao_prevista
  from SGN_ESC_FUNCIONARIO f
 where not exists (select 1 from RM.PFUNC@RM p
                    where p.chapa = f.chapa and p.codcoligada = f.codcoligada)
   and not exists (select 1 from SGN_ESC_FUNC_ORFAO_RM o
                    where o.escfunc_id = f.escfunc_id and o.acao = 'INATIVADO'
                      and o.chapa = f.chapa and nvl(f.status, 'A') = 'D')
 order by acao_prevista, f.loja, f.chapa;

-- Depois do job: o que a procedure fez.
-- select * from SGN_ESC_FUNC_ORFAO_RM order by escorfao_id desc;
