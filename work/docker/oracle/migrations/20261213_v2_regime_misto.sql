set define off

declare
  -- Escala v2, etapa 2b (escopo v2, secao 2.5): 5x2 e 12x36 na mesma escala, por funcionario.
  -- 1) SGN_ESC_LOJA.REGIME_MISTO_HABILITADO: recurso por loja, criado desligado (comportamento atual).
  -- 2) SGN_ESC_REGIME_FUNC.ORIGEM: so linhas gravadas pela v2 (ORIGEM = 'V2') entram na escala.
  --    As linhas antigas, isoladas em 11/11/2026, ficam com ORIGEM nula e continuam fora (cuidado 1).
  -- Nao altera nem apaga linha existente.
  v_total number;
begin
  select count(*) into v_total from user_tables where table_name in ('SGN_ESC_LOJA', 'SGN_ESC_REGIME_FUNC');
  if v_total <> 2 then
    raise_application_error(-20001, 'SGN_ESC_LOJA ou SGN_ESC_REGIME_FUNC ausente: aplique 20261109_regime_12x36_funcionario antes.');
  end if;

  select count(*) into v_total from user_tab_columns where table_name = 'SGN_ESC_LOJA' and column_name = 'REGIME_MISTO_HABILITADO';
  if v_total = 0 then
    execute immediate 'alter table sgn_esc_loja add (regime_misto_habilitado number(1) default 0 not null)';
  end if;
  select count(*) into v_total from user_constraints where table_name = 'SGN_ESC_LOJA' and constraint_name = 'SGN_ESC_LOJA_REGIME_MISTO_CK';
  if v_total = 0 then
    execute immediate 'alter table sgn_esc_loja add constraint sgn_esc_loja_regime_misto_ck check (regime_misto_habilitado in (0, 1))';
  end if;

  select count(*) into v_total from user_tab_columns where table_name = 'SGN_ESC_REGIME_FUNC' and column_name = 'ORIGEM';
  if v_total = 0 then
    execute immediate 'alter table sgn_esc_regime_func add (origem varchar2(10 char))';
  end if;
  select count(*) into v_total from user_constraints where table_name = 'SGN_ESC_REGIME_FUNC' and constraint_name = 'SGN_ESC_REGIME_FUNC_ORIGEM_CK';
  if v_total = 0 then
    execute immediate 'alter table sgn_esc_regime_func add constraint sgn_esc_regime_func_origem_ck check (origem is null or origem = ''V2'')';
  end if;
end;
/
