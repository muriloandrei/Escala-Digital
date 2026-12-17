declare
  -- Log da limpeza de funcionarios que existem na Escala mas nao existem mais em RM.PFUNC
  -- (cadastro errado no RM e depois excluido). Preenchido por PK_ESCALA_INTELIGENTE.PKB_LIMPA_FUNC_ORFAO_RM.
  -- Sem FK para SGN_ESC_FUNCIONARIO: a linha excluida deixa de existir e o log precisa ficar.
  -- Nao guarda CPF.
  v_count number;
begin
  select count(*) into v_count from user_tables where table_name = 'SGN_ESC_FUNC_ORFAO_RM';
  if v_count = 0 then
    execute immediate '
      create table SGN_ESC_FUNC_ORFAO_RM (
        ESCORFAO_ID number(15) not null,
        ESCFUNC_ID number(15) not null,
        CODCOLIGADA number(10),
        LOJA number(10),
        CHAPA varchar2(8),
        NOME varchar2(100),
        ESCSECAO_ID number(15),
        STATUS_ANTERIOR varchar2(1),
        ACAO varchar2(10) not null,
        DT_HR_INCL date default sysdate not null,
        constraint SGN_ESC_FUNC_ORFAO_RM_PK primary key (ESCORFAO_ID),
        constraint SGN_ESC_FUNC_ORFAO_RM_ACAO_CK check (ACAO in (''EXCLUIDO'', ''INATIVADO''))
      )';
  end if;

  select count(*) into v_count from user_sequences where sequence_name = 'SGN_ESC_FUNC_ORFAO_RM_SEQ';
  if v_count = 0 then
    execute immediate 'create sequence SGN_ESC_FUNC_ORFAO_RM_SEQ start with 1 increment by 1 nocache';
  end if;

  select count(*) into v_count from user_indexes where index_name = 'SGN_ESC_FUNC_ORFAO_RM_FUNC_IDX';
  if v_count = 0 then
    execute immediate 'create index SGN_ESC_FUNC_ORFAO_RM_FUNC_IDX on SGN_ESC_FUNC_ORFAO_RM (ESCFUNC_ID, ACAO)';
  end if;
end;
/
