set define off

declare
  -- Escala v2, etapa 4 parte 2 (escopo v2, secao 3.2): meta de produtividade por loja e secao, que converte
  -- movimento de vendas em pessoas (necessidade = max(minimo, ceil(pico por hora / meta))). Vigencia por
  -- competencia, como o minimo de cobertura. So cria objetos novos.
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
  executar_se_ausente('SEQUENCE', 'SGN_ESC_PRODUTIVIDADE_SEQ',
    'create sequence sgn_esc_produtividade_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_PRODUTIVIDADE',
    'create table sgn_esc_produtividade (
       produtividade_id number(15) not null,
       loja number(10) not null,
       cod_secao_base varchar2(20 char) not null,
       unidade varchar2(20 char) default ''CUPONS_HORA'' not null,
       meta_por_pessoa number(8, 2) not null,
       mes_ini date not null,
       mes_fim date,
       usuario_alter varchar2(60 char),
       dt_hr_incl date default sysdate not null,
       dt_hr_alter date,
       constraint sgn_esc_produtividade_pk primary key (produtividade_id),
       constraint sgn_esc_produtividade_un_ck check (unidade in (''CUPONS_HORA'')),
       constraint sgn_esc_produtividade_mt_ck check (meta_por_pessoa > 0 and meta_por_pessoa <= 1000),
       constraint sgn_esc_produtividade_ms_ck check (mes_ini = trunc(mes_ini, ''MM'') and (mes_fim is null or (mes_fim = trunc(mes_fim, ''MM'') and mes_fim >= mes_ini)))
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_PRODUTIVIDADE_UK';
  if v_total = 0 then
    execute immediate 'create unique index sgn_esc_produtividade_uk on sgn_esc_produtividade (loja, cod_secao_base, unidade, mes_ini)';
  end if;
end;
/
