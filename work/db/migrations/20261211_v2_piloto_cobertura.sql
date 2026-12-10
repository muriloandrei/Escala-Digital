set define off

declare
  -- Escala v2, etapa 1 (escopo v2, secoes 1.3 e 3.2): piloto por loja/usuario e cobertura minima manual.
  -- So cria objetos novos; a v1 nao le estas tabelas.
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
  executar_se_ausente('SEQUENCE', 'SGN_ESC_V2_PILOTO_SEQ',
    'create sequence sgn_esc_v2_piloto_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_V2_PILOTO',
    'create table sgn_esc_v2_piloto (
       piloto_id number(15) not null,
       loja number(10) not null,
       usuario_id number(15),
       recurso varchar2(20 char) not null,
       dt_ini date not null,
       dt_fim date,
       ativo number(1) default 1 not null,
       usuario_alter varchar2(60 char),
       dt_hr_incl date default sysdate not null,
       dt_hr_alter date,
       constraint sgn_esc_v2_piloto_pk primary key (piloto_id),
       constraint sgn_esc_v2_piloto_rec_ck check (recurso in (''VISUALIZAR'', ''EDITAR'', ''VENDAS'', ''AUTO_OFICIALIZAR'')),
       constraint sgn_esc_v2_piloto_ativo_ck check (ativo in (0, 1)),
       constraint sgn_esc_v2_piloto_dt_ck check (dt_fim is null or dt_fim >= dt_ini)
     )');
  executar_se_ausente('INDEX', 'SGN_ESC_V2_PILOTO_UK',
    'create unique index sgn_esc_v2_piloto_uk on sgn_esc_v2_piloto (loja, nvl(usuario_id, 0), recurso)');

  executar_se_ausente('SEQUENCE', 'SGN_ESC_COBERTURA_MIN_SEQ',
    'create sequence sgn_esc_cobertura_min_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_COBERTURA_MIN',
    'create table sgn_esc_cobertura_min (
       cobmin_id number(15) not null,
       loja number(10) not null,
       cod_secao_base varchar2(20 char) not null,
       dia_semana number(1) not null,
       hora_ini number(2) not null,
       hora_fim number(2) not null,
       qtde_min number(4) not null,
       origem varchar2(10 char) default ''MANUAL'' not null,
       mes_ini date not null,
       mes_fim date,
       usuario_alter varchar2(60 char),
       dt_hr_incl date default sysdate not null,
       dt_hr_alter date,
       constraint sgn_esc_cobertura_min_pk primary key (cobmin_id),
       constraint sgn_esc_cob_min_dia_ck check (dia_semana between 1 and 7),
       constraint sgn_esc_cob_min_hora_ck check (hora_ini between 0 and 23 and hora_fim between 1 and 24 and hora_fim > hora_ini),
       constraint sgn_esc_cob_min_qtde_ck check (qtde_min between 0 and 999),
       constraint sgn_esc_cob_min_origem_ck check (origem in (''MANUAL'', ''SUGERIDA'')),
       constraint sgn_esc_cob_min_mes_ck check (mes_ini = trunc(mes_ini, ''MM'') and (mes_fim is null or (mes_fim = trunc(mes_fim, ''MM'') and mes_fim >= mes_ini))),
       constraint sgn_esc_cobertura_min_uk unique (loja, cod_secao_base, dia_semana, hora_ini, mes_ini)
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_COBERTURA_MIN_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_cobertura_min_ix on sgn_esc_cobertura_min (loja, mes_ini, mes_fim)';
  end if;
end;
/
