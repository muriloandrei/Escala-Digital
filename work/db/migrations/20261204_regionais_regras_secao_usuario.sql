set define off

declare
  v_count number;

  function existe_tabela(p_tabela varchar2) return boolean is
    v_total number;
  begin
    select count(*) into v_total from user_tables where table_name = p_tabela;
    return v_total > 0;
  end;

  function existe_coluna(p_tabela varchar2, p_coluna varchar2) return boolean is
    v_total number;
  begin
    select count(*) into v_total from user_tab_columns
     where table_name = p_tabela and column_name = p_coluna;
    return v_total > 0;
  end;
begin
  -- Regionais: grupos de lojas. Quem esta na regional ve todas as lojas dela, inclusive as que entrarem depois.
  if not existe_tabela('SGN_ESC_GRUPO_LOJA') then
    execute immediate '
      create table sgn_esc_grupo_loja (
        grupo_id number(15) not null,
        nome varchar2(60) not null,
        status varchar2(1) default ''A'' not null,
        dt_hr_incl date default sysdate not null,
        constraint sgn_esc_grupo_loja_pk primary key (grupo_id),
        constraint sgn_esc_grupo_loja_status_ck check (status in (''A'', ''I''))
      )';
    execute immediate 'create unique index sgn_esc_grupo_loja_nome_uk on sgn_esc_grupo_loja (upper(nome))';
  end if;

  select count(*) into v_count from user_sequences where sequence_name = 'SGN_ESC_GRUPO_LOJA_SEQ';
  if v_count = 0 then
    execute immediate 'create sequence sgn_esc_grupo_loja_seq start with 1 increment by 1 nocache';
  end if;

  if not existe_tabela('SGN_ESC_GRUPO_LOJA_ITEM') then
    execute immediate '
      create table sgn_esc_grupo_loja_item (
        grupo_id number(15) not null,
        loja number not null,
        constraint sgn_esc_grupo_loja_item_pk primary key (grupo_id, loja),
        constraint sgn_esc_grupo_loja_item_fk foreign key (grupo_id) references sgn_esc_grupo_loja (grupo_id)
      )';
    execute immediate 'create index sgn_esc_grupo_loja_item_ix on sgn_esc_grupo_loja_item (loja)';
  end if;

  if not existe_tabela('SGN_ESC_USUARIO_GRUPO') then
    execute immediate '
      create table sgn_esc_usuario_grupo (
        usuario_id number(15) not null,
        grupo_id number(15) not null,
        dt_hr_incl date default sysdate not null,
        constraint sgn_esc_usuario_grupo_pk primary key (usuario_id, grupo_id),
        constraint sgn_esc_usuario_grupo_usr_fk foreign key (usuario_id) references sgn_esc_usuario (usuario_id),
        constraint sgn_esc_usuario_grupo_grp_fk foreign key (grupo_id) references sgn_esc_grupo_loja (grupo_id)
      )';
    execute immediate 'create index sgn_esc_usuario_grupo_ix on sgn_esc_usuario_grupo (grupo_id)';
  end if;

  -- Regra de secao por codigo (ex.: 02.002) valendo em todas as lojas do usuario, inclusive futuras.
  if not existe_tabela('SGN_ESC_USUARIO_SECAO_REGRA') then
    execute immediate '
      create table sgn_esc_usuario_secao_regra (
        usuario_id number(15) not null,
        cod_secao_base varchar2(10) not null,
        dt_hr_incl date default sysdate not null,
        constraint sgn_esc_ususecregra_pk primary key (usuario_id, cod_secao_base),
        constraint sgn_esc_ususecregra_usr_fk foreign key (usuario_id) references sgn_esc_usuario (usuario_id),
        constraint sgn_esc_ususecregra_cod_ck check (regexp_like(cod_secao_base, ''^[0-9]{2}[.][0-9]{3}$''))
      )';
  end if;

  -- Origem dos vinculos. Linhas ja existentes ficam LEGADO (nunca removidas pela sincronizacao);
  -- novas linhas sem origem informada (package atual) ficam SYNC; a aplicacao grava MANUAL.
  if not existe_coluna('SGN_ESC_USUARIO_LOJA', 'ORIGEM') then
    execute immediate 'alter table sgn_esc_usuario_loja add (origem varchar2(10) default ''LEGADO'' not null)';
    execute immediate 'alter table sgn_esc_usuario_loja modify (origem default ''SYNC'')';
    execute immediate 'alter table sgn_esc_usuario_loja add constraint sgn_esc_usuario_loja_orig_ck
      check (origem in (''SYNC'', ''MANUAL'', ''LEGADO''))';
  end if;

  if not existe_coluna('SGN_ESC_USUARIO_SECAO', 'ORIGEM') then
    execute immediate 'alter table sgn_esc_usuario_secao add (origem varchar2(10) default ''LEGADO'' not null)';
    execute immediate 'alter table sgn_esc_usuario_secao modify (origem default ''SYNC'')';
    execute immediate 'alter table sgn_esc_usuario_secao add constraint sgn_esc_ususecao_orig_ck
      check (origem in (''SYNC'', ''MANUAL'', ''LEGADO''))';
  end if;

  -- Perfil definido na tela: a sincronizacao (package ajustada) deixa de sobrescrever.
  if not existe_coluna('SGN_ESC_USUARIO', 'PERFIL_MANUAL') then
    execute immediate 'alter table sgn_esc_usuario add (perfil_manual number(1) default 0 not null)';
    execute immediate 'alter table sgn_esc_usuario add constraint sgn_esc_usuario_perfman_ck
      check (perfil_manual in (0, 1))';
  end if;
end;
/
