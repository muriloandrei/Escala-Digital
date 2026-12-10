set define off

declare
  -- Escala v2, etapa 2 (escopo v2, secao 2.4): sessao de edicao, revisao criada pela sessao e operacao
  -- idempotente do auto-save. So cria objetos novos; a v1 nao le estas tabelas.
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
  executar_se_ausente('SEQUENCE', 'SGN_ESC_V2_SESSAO_SEQ',
    'create sequence sgn_esc_v2_sessao_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_V2_SESSAO',
    'create table sgn_esc_v2_sessao (
       sessao_id number(15) not null,
       loja number(10) not null,
       mes_ref date not null,
       escsecao_id number(15) not null,
       usuario_id number(15),
       login varchar2(100 char),
       dt_ini date default sysdate not null,
       dt_ult_atividade date default sysdate not null,
       dt_fim date,
       status varchar2(10 char) default ''ABERTA'' not null,
       justificativa varchar2(500 char),
       constraint sgn_esc_v2_sessao_pk primary key (sessao_id),
       constraint sgn_esc_v2_sessao_st_ck check (status in (''ABERTA'', ''CONCLUIDA'', ''EXPIRADA''))
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_V2_SESSAO_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_v2_sessao_ix on sgn_esc_v2_sessao (loja, mes_ref, escsecao_id, status)';
  end if;

  -- Revisao que a sessao criou para cada funcionario: as gravacoes seguintes da sessao atualizam essa
  -- mesma revisao enquanto ela nao for oficializada nem enviada ao RM.
  executar_se_ausente('TABLE', 'SGN_ESC_V2_SESSAO_REV',
    'create table sgn_esc_v2_sessao_rev (
       sessao_id number(15) not null,
       escfunc_id number(15) not null,
       escprog_id number(15) not null,
       revisao number(10) not null,
       dt_hr_incl date default sysdate not null,
       constraint sgn_esc_v2_sessao_rev_pk primary key (sessao_id, escfunc_id),
       constraint sgn_esc_v2_sessao_rev_fk foreign key (sessao_id) references sgn_esc_v2_sessao (sessao_id)
     )');

  executar_se_ausente('SEQUENCE', 'SGN_ESC_V2_OPERACAO_SEQ',
    'create sequence sgn_esc_v2_operacao_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_V2_OPERACAO',
    'create table sgn_esc_v2_operacao (
       operacao_v2_id number(15) not null,
       client_op_id varchar2(36 char) not null,
       sessao_id number(15) not null,
       escfunc_id number(15) not null,
       dt date not null,
       status varchar2(10 char) not null,
       motivo varchar2(300 char),
       revisao number(10),
       operacao_id varchar2(36 char),
       dt_hr_incl date default sysdate not null,
       constraint sgn_esc_v2_operacao_pk primary key (operacao_v2_id),
       constraint sgn_esc_v2_operacao_uk unique (client_op_id),
       constraint sgn_esc_v2_operacao_st_ck check (status in (''APLICADA'', ''CONFLITO'', ''BLOQUEADA'')),
       constraint sgn_esc_v2_operacao_fk foreign key (sessao_id) references sgn_esc_v2_sessao (sessao_id)
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_V2_OPERACAO_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_v2_operacao_ix on sgn_esc_v2_operacao (sessao_id)';
  end if;
end;
/
