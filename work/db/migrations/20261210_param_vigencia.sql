set define off

declare
  -- Parametros de regra com vigencia por competencia (escopo v2, item S1).
  -- Cria a tabela e grava os valores que hoje estao no codigo; com eles, o comportamento nao muda.
  -- LOJA e ESCSECAO_ID nulos = vale para todas. MES_INI/MES_FIM sao competencias (dia 1).
  v_total number;
  procedure executar_se_ausente(p_tipo varchar2, p_nome varchar2, p_sql varchar2) is
    v_existe number;
  begin
    select count(*) into v_existe from user_objects where object_type = p_tipo and object_name = p_nome;
    if v_existe = 0 then
      execute immediate p_sql;
    end if;
  end;
  procedure carregar(p_parametro varchar2, p_mes_ini varchar2, p_valor varchar2, p_obs varchar2) is
    v_existe number;
  begin
    -- SQL dinamico: a tabela e criada neste mesmo bloco, depois da compilacao.
    execute immediate
      'select count(*) from sgn_esc_param_vigencia
        where parametro = :p and loja is null and escsecao_id is null
          and mes_ini = to_date(:m, ''YYYY-MM-DD'')'
      into v_existe using p_parametro, p_mes_ini;
    if v_existe = 0 then
      execute immediate
        'insert into sgn_esc_param_vigencia (paramvig_id, parametro, loja, escsecao_id, mes_ini, mes_fim, valor, obs, usuario)
         values (sgn_esc_param_vigencia_seq.nextval, :p, null, null, to_date(:m, ''YYYY-MM-DD''), null, :v, :o, ''MIGRACAO'')'
        using p_parametro, p_mes_ini, p_valor, p_obs;
    end if;
  end;
begin
  executar_se_ausente('SEQUENCE', 'SGN_ESC_PARAM_VIGENCIA_SEQ',
    'create sequence sgn_esc_param_vigencia_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_PARAM_VIGENCIA',
    'create table sgn_esc_param_vigencia (
       paramvig_id number(15) not null,
       parametro varchar2(60 char) not null,
       loja number(10),
       escsecao_id number(15),
       mes_ini date not null,
       mes_fim date,
       valor varchar2(400 char) not null,
       obs varchar2(400 char),
       usuario varchar2(60 char),
       dt_hr_incl date default sysdate not null,
       dt_hr_alter date,
       constraint sgn_esc_param_vigencia_pk primary key (paramvig_id),
       constraint sgn_esc_param_vig_nome_ck check (parametro = upper(trim(parametro))),
       constraint sgn_esc_param_vig_ini_ck check (mes_ini = trunc(mes_ini, ''MM'')),
       constraint sgn_esc_param_vig_fim_ck check (mes_fim is null or (mes_fim = trunc(mes_fim, ''MM'') and mes_fim >= mes_ini))
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_PARAM_VIGENCIA_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_param_vigencia_ix on sgn_esc_param_vigencia (parametro, loja, escsecao_id, mes_ini)';
  end if;

  carregar('JORNADA_PADRAO_MINUTOS', '2000-01-01', '528', 'Jornada 8h48 ate 11/2026');
  carregar('JORNADA_PADRAO_MINUTOS', '2026-12-01', '504', 'Jornada 8h24 a partir de 12/2026');
  carregar('GERENCIA_APRENDIZ_LOJAS', '2000-01-01', '400-499,700-799', 'Gerencia 01.001 com aprendiz');
  carregar('DOMINGO_ANTERIOR_HABILITADO', '2000-01-01', 'N', null);
  carregar('DOMINGO_ANTERIOR_HABILITADO', '2026-12-01', 'S', 'Domingo anterior conta nas regras de domingo');
  carregar('FIXOS_MATERIALIZACAO_HABILITADA', '2000-01-01', 'N', null);
  carregar('FIXOS_MATERIALIZACAO_HABILITADA', '2026-12-01', 'S', 'Fixos gravados ao liberar o mes');
  carregar('COBERTURA_MODO', '2000-01-01', 'AVISO', 'Cobertura so alerta (decisao de 09/12/2026)');
end;
/
