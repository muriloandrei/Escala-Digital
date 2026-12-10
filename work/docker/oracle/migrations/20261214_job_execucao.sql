set define off

declare
  -- Escala v2, etapa 5 (escopo v2, secao 4.2): registro das execucoes do fechamento mensal (dia 1).
  -- O indice unico por job, loja, competencia e secao garante que nada rode duas vezes.
  -- So cria objetos novos; nenhuma tabela existente e alterada.
  v_total number;
  procedure executar_se_ausente(p_tipo varchar2, p_nome varchar2, p_sql varchar2) is
    v_existe number;
  begin
    select count(*) into v_existe from user_objects where object_type = p_tipo and object_name = p_nome;
    if v_existe = 0 then
      execute immediate p_sql;
    end if;
  end;
begin
  executar_se_ausente('SEQUENCE', 'SGN_ESC_JOB_EXECUCAO_SEQ',
    'create sequence sgn_esc_job_execucao_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_JOB_EXECUCAO',
    'create table sgn_esc_job_execucao (
       execucao_id number(15) not null,
       job varchar2(30 char) not null,
       loja number(10) not null,
       mes_ref date not null,
       escsecao_id number(15),
       status varchar2(20 char) not null,
       detalhe clob,
       dt_ini date default sysdate not null,
       dt_fim date,
       usuario_alter varchar2(60 char),
       dt_hr_alter date,
       constraint sgn_esc_job_execucao_pk primary key (execucao_id),
       constraint sgn_esc_job_execucao_st_ck check (status in
         (''EM_EXECUCAO'', ''OFICIALIZADA'', ''PENDENTE_CRITICA'', ''SEM_ALTERACAO'', ''ERRO'', ''RESOLVIDA''))
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_JOB_EXECUCAO_UK';
  if v_total = 0 then
    execute immediate 'create unique index sgn_esc_job_execucao_uk on sgn_esc_job_execucao (job, loja, mes_ref, nvl(escsecao_id, 0))';
  end if;
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_JOB_EXECUCAO_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_job_execucao_ix on sgn_esc_job_execucao (status, loja, mes_ref)';
  end if;
end;
/
