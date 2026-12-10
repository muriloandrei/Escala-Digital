set define off

declare
  -- Indices de consulta por funcionario (escopo v2, item P4). So cria indice; nao altera dados.
  -- Se ja existir indice cujas primeiras colunas sejam as mesmas, nada e criado.
  -- CREATE INDEX bloqueia escrita na tabela enquanto roda: aplicar fora do horario de pico.
  procedure garantir_indice(p_tabela varchar2, p_nome varchar2, p_colunas varchar2) is
    v_total number;
  begin
    select count(*) into v_total
      from (select i.index_name,
                   listagg(c.column_name, ',') within group (order by c.column_position) as colunas
              from user_indexes i
              join user_ind_columns c on c.index_name = i.index_name
             where i.table_name = p_tabela
             group by i.index_name)
     where colunas = p_colunas or colunas like p_colunas || ',%';
    if v_total > 0 then
      return;
    end if;
    select count(*) into v_total from user_objects where object_name = p_nome;
    if v_total > 0 then
      raise_application_error(-20001, 'Nome ' || p_nome || ' ja usado por outro objeto; revisar antes de aplicar.');
    end if;
    execute immediate 'create index ' || lower(p_nome) || ' on ' || lower(p_tabela)
      || ' (' || lower(replace(p_colunas, ',', ', ')) || ')';
  end;
begin
  garantir_indice('SGN_ESC_PROG', 'SGN_ESC_PROG_FUNC_MES_IX', 'ESCFUNC_ID,MES_REF');
  garantir_indice('SGN_ESC_AUSENCIA', 'SGN_ESC_AUSENCIA_FUNC_IX', 'ESCFUNC_ID');
  garantir_indice('SGN_ESC_RM_ENVIO', 'SGN_ESC_RM_ENVIO_FUNC_IX', 'ESCFUNC_ID');
end;
/
