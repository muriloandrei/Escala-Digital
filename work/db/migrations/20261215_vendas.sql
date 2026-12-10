set define off

declare
  -- Escala v2, etapa 4 (escopo v2, secao 3.2): movimento de vendas agregado por loja x dia x hora, carregado
  -- da view SGN_V_VENDA_LOJA_HORA (job D-1), e datas especiais que ajustam a projecao.
  -- So dados agregados, sem cliente ou cupom individual. So cria objetos novos.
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
  executar_se_ausente('TABLE', 'SGN_ESC_VENDA_HORA',
    'create table sgn_esc_venda_hora (
       loja number(10) not null,
       data date not null,
       hora number(2) not null,
       cod_secao_base varchar2(20 char),
       qtde_cupons number(12) default 0 not null,
       qtde_itens number(14, 3) default 0 not null,
       valor_venda number(16, 2) default 0 not null,
       dt_hr_carga date default sysdate not null,
       constraint sgn_esc_venda_hora_h_ck check (hora between 0 and 23),
       constraint sgn_esc_venda_hora_q_ck check (qtde_cupons >= 0)
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_VENDA_HORA_UK';
  if v_total = 0 then
    execute immediate 'create unique index sgn_esc_venda_hora_uk on sgn_esc_venda_hora (loja, data, hora, nvl(cod_secao_base, ''-''))';
  end if;

  executar_se_ausente('SEQUENCE', 'SGN_ESC_DATA_ESPECIAL_SEQ',
    'create sequence sgn_esc_data_especial_seq start with 1 increment by 1 nocache');
  executar_se_ausente('TABLE', 'SGN_ESC_DATA_ESPECIAL',
    'create table sgn_esc_data_especial (
       data_especial_id number(15) not null,
       loja number(10),
       data date not null,
       tipo varchar2(20 char) not null,
       fator number(5, 2) default 1 not null,
       descr varchar2(100 char),
       ativo number(1) default 1 not null,
       usuario_alter varchar2(60 char),
       dt_hr_incl date default sysdate not null,
       dt_hr_alter date,
       constraint sgn_esc_data_especial_pk primary key (data_especial_id),
       constraint sgn_esc_data_especial_tp_ck check (tipo in (''FERIADO'', ''VESPERA'', ''PAGAMENTO'', ''PROMOCAO'', ''OUTRO'')),
       constraint sgn_esc_data_especial_ft_ck check (fator > 0 and fator <= 10),
       constraint sgn_esc_data_especial_at_ck check (ativo in (0, 1))
     )');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_DATA_ESPECIAL_UK';
  if v_total = 0 then
    execute immediate 'create unique index sgn_esc_data_especial_uk on sgn_esc_data_especial (nvl(loja, 0), data, tipo)';
  end if;
end;
/
