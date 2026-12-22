-- 22/12/2026: readmissao e transferencia no RM (PKB_INTEGRA_CADASTRO).
-- Problema: a pessoa tem dois vinculos em PFUNC (o antigo demitido e o atual). Quando a chapa do vinculo
-- antigo nao existe mais em SGN_ESC_FUNCIONARIO, a carga procura pelo CPF e sobrescreve o cadastro atual
-- com a chapa e a demissao antigas. A Escala entao inativa a programacao da pessoa.
-- Correcao: na busca por CPF, vinculo demitido e ignorado se houver outro vinculo que termina depois.
--
-- O script NAO substitui o corpo por um arquivo: le o corpo INSTALADO em USER_SOURCE e so acrescenta a
-- condicao, preservando o que estiver em uso (com ou sem Fase 3 / limpeza de orfaos) e os acentos.
--
-- Uso, conectado ao schema dono de PK_ESCALA_INTELIGENTE, fora do horario do job:
--   1. Exporte o PACKAGE BODY atual (backup) e revise previa_readmitidos_rm.sql.
--   2. Rode como esta (c_aplicar = false): so confere e mostra o que faria.
--   3. Troque c_aplicar para true e rode de novo.
-- Volta: c_desfazer = true e c_aplicar = true retira a condicao.
-- Se a compilacao falhar, o proprio script recompila o corpo que estava instalado.
set define off
set serveroutput on
whenever sqlerror exit failure rollback
declare
  c_aplicar  constant boolean := false;
  c_desfazer constant boolean := false;
  c_ancora   constant varchar2(100) := 'where cpf = rec1.cpf_func';
  c_condicao constant varchar2(1000) := ''
    || chr(10) || '                         -- Vinculo demitido nao toma o cadastro de quem tem outro vinculo que termina depois.'
    || chr(10) || '                         and (rec1.datademissao is null or not exists'
    || chr(10) || '                              (select 1 from PFUNC v'
    || chr(10) || '                                where v.cpf_func = rec1.cpf_func'
    || chr(10) || '                                  and (v.codcoligada <> rec1.codcoligada or v.chapa <> rec1.chapa)'
    || chr(10) || '                                  and (v.datademissao is null or v.datademissao > rec1.datademissao)))';
  v_original clob;
  v_novo     clob;
  v_de       varchar2(1200);
  v_para     varchar2(1200);
  v_erros    number;

  procedure compilar(p_fonte in clob) is
    e_compilacao exception;
    pragma exception_init(e_compilacao, -24344);
  begin
    execute immediate p_fonte;
  exception
    when e_compilacao then null; -- conferido em USER_ERRORS logo depois
  end compilar;
begin
  v_original := 'create or replace ';
  for rec in (select text from user_source
               where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY'
               order by line) loop
    v_original := v_original || rec.text;
  end loop;
  if dbms_lob.getlength(v_original) < 1000 then
    raise_application_error(-20003, 'PACKAGE BODY PK_ESCALA_INTELIGENTE nao encontrado neste schema.');
  end if;
  if dbms_lob.instr(v_original, c_ancora) = 0 or dbms_lob.instr(v_original, c_ancora, 1, 2) > 0 then
    raise_application_error(-20004, 'Busca por CPF diferente da esperada no corpo instalado. Revise manualmente.');
  end if;

  if c_desfazer then
    v_de := c_ancora || c_condicao;
    v_para := c_ancora;
    if dbms_lob.instr(v_original, v_de) = 0 then
      raise_application_error(-20005, 'A condicao de readmissao nao esta no corpo instalado.');
    end if;
  else
    v_de := c_ancora;
    v_para := c_ancora || c_condicao;
    if dbms_lob.instr(v_original, 'from PFUNC v') > 0 then
      dbms_output.put_line('Nada a fazer: a condicao de readmissao ja esta no corpo instalado.');
      return;
    end if;
  end if;
  v_novo := replace(v_original, v_de, v_para);
  dbms_output.put_line('Corpo instalado: ' || dbms_lob.getlength(v_original) ||
                       ' caracteres; novo: ' || dbms_lob.getlength(v_novo) || '.');

  if not c_aplicar then
    dbms_output.put_line('PREVIA: nada foi compilado. Troca prevista:' || chr(10) || v_para);
    return;
  end if;

  compilar(v_novo);
  select count(*) into v_erros from user_errors
   where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY' and attribute = 'ERROR';
  if v_erros > 0 then
    for rec in (select line, text from user_errors
                 where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY' and attribute = 'ERROR'
                 order by sequence) loop
      dbms_output.put_line('Linha ' || rec.line || ': ' || rec.text);
    end loop;
    compilar(v_original);
    raise_application_error(-20006, 'Correcao nao compilou; o corpo anterior foi recompilado. Confira o status.');
  end if;
  dbms_output.put_line('Corpo compilado com a mudanca.');
end;
/
whenever sqlerror continue
select object_name, object_type, status from user_objects where object_name = 'PK_ESCALA_INTELIGENTE';
