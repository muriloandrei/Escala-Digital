set define off

declare
  -- Fila do worker assincrono do RM: so acrescenta colunas e indice em SGN_ESC_RM_ENVIO.
  -- O codigo anterior ignora essas colunas; pode ser aplicada antes de ligar RM_WORKER_ENABLED.
  procedure adicionar_coluna(p_coluna varchar2, p_tipo varchar2) is
    v_total number;
  begin
    select count(*) into v_total from user_tab_columns
     where table_name = 'SGN_ESC_RM_ENVIO' and column_name = p_coluna;
    if v_total = 0 then
      execute immediate 'alter table sgn_esc_rm_envio add (' || lower(p_coluna) || ' ' || p_tipo || ')';
    end if;
  end;
  v_total number;
begin
  adicionar_coluna('PROXIMA_TENTATIVA', 'date');
  adicionar_coluna('WORKER_ID', 'varchar2(64 char)');
  adicionar_coluna('DT_HR_CLAIM', 'date');
  select count(*) into v_total from user_indexes where index_name = 'SGN_ESC_RM_ENVIO_FILA_IX';
  if v_total = 0 then
    execute immediate 'create index sgn_esc_rm_envio_fila_ix on sgn_esc_rm_envio (status, proxima_tentativa)';
  end if;
end;
/
