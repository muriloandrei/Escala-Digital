-- 17/12/2026: limpeza de funcionarios que nao existem mais em RM.PFUNC (PKB_LIMPA_FUNC_ORFAO_RM).
-- Base: corpo EM USO copiado de USER_SOURCE em 04/12/2026 (PK_ESCALA_INTELIGENTE.body.em-uso-20261204.sql),
-- SEM a Fase 3. Unica mudanca: a procedure privada PKB_LIMPA_FUNC_ORFAO_RM e a chamada dela no fim de
-- PKB_INTEGRA_CADASTRO, antes de PKB_INTEGRA_USUARIOS. O package specification nao muda.
-- Pre-requisitos, nesta ordem:
--   1. Migration 20261217_funcionario_orfao_rm.sql aplicada no ESCALAINT.
--   2. Como ESCALAINT, 20261217_grants_limpeza_orfaos_escalaint.sql (grants diretos ao dono da package).
--   3. Previa revisada: previa_funcionarios_orfaos_rm.sql.
-- Antes de compilar: confira que USER_SOURCE ainda e igual ao arquivo em-uso (ninguem mudou desde a copia).
-- Compilar conectado ao schema dono de PK_ESCALA_INTELIGENTE. O bloco abaixo para o script se faltar acesso
-- a alguma tabela (o corpo ficaria INVALID e o job diario pararia).
-- Volta: compilar de novo o corpo em uso (create or replace + arquivo em-uso sem as 2 linhas de comentario).
-- ATENCAO A CODIFICACAO: abra como UTF-8. A ultima consulta precisa devolver FERIAS = 1, DEPOSITO = 2, ACENTOS = 4.
set define off
whenever sqlerror exit failure rollback
declare
  v_faltando varchar2(4000);
begin
  for t in (select column_value as nome from table(sys.odcivarchar2list(
              'SGN_ESC_FUNCIONARIO', 'SGN_ESC_AUSENCIA', 'SGN_ESC_FUNC_ORFAO_RM', 'SGN_ESC_PROG',
              'SGN_ESC_RM_ENVIO', 'SGN_ESC_RM_LOG', 'SGN_ESC_EVENTO', 'SGN_ESC_FIXO_ESCALA',
              'SGN_ESC_PENDENCIA_FUNC', 'SGN_ESC_REGIME_FUNC', 'SGN_ESC_HORARIO_BASE_MES',
              'SGN_ESC_TRANSFER_SUB', 'SGN_ESC_SIM_12X36', 'SGN_ESC_V2_OPERACAO', 'SGN_ESC_V2_SESSAO_REV'))) loop
    declare
      v_n number;
    begin
      select count(*) into v_n from all_tables where owner = 'ESCALAINT' and table_name = t.nome;
      if v_n = 0 then v_faltando := v_faltando || ' ' || t.nome; end if;
    end;
  end loop;
  if v_faltando is not null then
    raise_application_error(-20002, 'Sem acesso a ESCALAINT:' || v_faltando || '. Rode os grants antes.');
  end if;
end;
/
whenever sqlerror continue
create or replace package body PK_ESCALA_INTELIGENTE is

  procedure PKB_INTEGRA_USUARIOS is
    v_login              varchar2(50);
    v_loja_texto         varchar2(10);
    v_loja               number;
    v_perfil             varchar2(30);
    v_usuario_id         number;
    v_existe_id          number;
    v_perfil_atual       varchar2(30);
    v_hash_atual         varchar2(100);
    v_data_senha_atual   date;
    v_data_inclusao      date;
    v_total              number;
    v_secao_id           number;
    v_secao_total        number;
    v_trocar_senha       number;
    v_setor_login        varchar2(50);
    v_setor_norm         varchar2(50);
    v_eh_frente_caixa    number := 0;
    v_eh_deposito        number := 0;
    v_eh_mercearia       number := 0;
    v_tem_regra_secao    number := 0;
    v_inseridos          number := 0;
    v_atualizados        number := 0;
    v_senhas             number := 0;
    v_ignorados          number := 0;
    v_escsecao_id        number;
  begin
    for rec in (
      select usuario_id, login, nome, senha, dt_hr_ult_senha, codcoligada, chapa,
             count(*) over (partition by upper(trim(login))) as qtd_login,
             count(*) over (partition by usuario_id) as qtd_id
        from SGN_USUARIO
       order by usuario_id
    ) loop
      v_login := upper(trim(rec.login));

      -- Extrai os últimos números do login, ignorando letras/espaços no fim.
      v_loja_texto := regexp_substr(v_login, '([0-9]+)[^0-9]*$', 1, 1, null, 1);

      if v_login is null or rec.qtd_login <> 1 or rec.qtd_id <> 1
         or v_loja_texto is null or rec.senha is null
         or not regexp_like(rec.senha, '^[0-9A-Fa-f]{32}$') then
        v_ignorados := v_ignorados + 1;
        dbms_output.put_line('USUARIO IGNORADO: ' || rec.login || ' - login sem loja, MD5 invalido ou duplicado.');
        continue;
      end if;

      v_loja := to_number(v_loja_texto);
      select count(*) into v_total from ESCALAINT.SGN_ESC_LOJA where loja = v_loja;
      if v_total <> 1 then
        v_ignorados := v_ignorados + 1;
        dbms_output.put_line('USUARIO IGNORADO: ' || v_login || ' - loja ' || v_loja || ' nao cadastrada.');
        continue;
      end if;

      v_perfil := case
        when substr(v_login, 1, 7) = 'GERENTE' then 'GERENTE'
        when substr(v_login, 1, 5) = 'LIDER' then 'LIDER'
        when substr(v_login, 1, 3) = 'ADM' then 'RH'
        else 'OPERADOR'
      end;

      v_secao_id        := null;
      v_secao_total     := 0;
      v_setor_login     := null;
      v_setor_norm      := null;
      v_eh_frente_caixa := 0;
      v_eh_deposito     := 0;
      v_eh_mercearia    := 0;
      v_tem_regra_secao := 0;

      -- Identificação da seção do Líder pelo formato do login (Ex: LIDER.DEPOSITO64)
      if v_perfil = 'LIDER' then
        v_setor_login := regexp_substr(v_login, '^LIDER[._-]*([A-ZÀ-Ú-]+?)[._-]*[0-9]+[^0-9]*$', 1, 1, null, 1);

        -- Normalização nativa direta (remove acentos, espaços e caracteres especiais)
        v_setor_norm  := regexp_replace(
                           translate(upper(trim(v_setor_login)), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'AAAAAEEEEIIIIOOOOOUUUUCN'),
                           '[^A-Z0-9]', ''
                         );

        -- 1º Caso: Líder de Frente de Caixa / Caixa / Portaria
        if (instr(v_login, 'FRENTE') > 0 or instr(v_login, 'CAIXA') > 0) then
          v_eh_frente_caixa := 1;
          select count(*) into v_secao_total
            from ESCALAINT.SGN_ESC_SECAO
           where codfilial = v_loja and nvl(status, 'A') = 'A'
             and regexp_like(upper(descr), 'FRENTE.*CAIXA|SERVI.*CLIENT|TRANSP|PORTARIA|ESTACIONAMENTO');
          if v_secao_total > 0 then
            v_tem_regra_secao := 1;
          end if;
        -- 2º Caso: Líder de Depósito
          elsif instr(v_login, 'DEPOSITO') > 0 then
          v_eh_deposito := 1;
          select count(*) into v_secao_total
            from ESCALAINT.SGN_ESC_SECAO
           where codfilial = v_loja and nvl(status, 'A') = 'A'
             and regexp_like(upper(descr), 'DEP[ÓO]SITO'); -- Captura "DEPOSITO", "DEPÓSITO", "DEPÓSITO LIDERANÇA", etc.
          if v_secao_total > 0 then v_tem_regra_secao := 1; end if;

        -- 4º Caso: Líder de Mercearia
        elsif instr(v_login, 'MERCEARIA') > 0 then
          v_eh_mercearia := 1;
          select count(*) into v_secao_total
            from ESCALAINT.SGN_ESC_SECAO
           where codfilial = v_loja and nvl(status, 'A') = 'A'
             and regexp_like(upper(descr), 'MERCEARIA'); -- Captura tudo de Mercearia
          if v_secao_total > 0 then v_tem_regra_secao := 1; end if;

        -- 3º Caso: Identifica a seção pelo nome do SETOR no login
        elsif v_setor_norm is not null and length(v_setor_norm) >= 2 then
          select count(*) into v_secao_total
            from ESCALAINT.SGN_ESC_SECAO
           where codfilial = v_loja and nvl(status, 'A') = 'A'
             and instr(
                   regexp_replace(translate(upper(descr), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'AAAAAEEEEIIIIOOOOOUUUUCN'), '[^A-Z0-9]', ''),
                   v_setor_norm
                 ) > 0;
          if v_secao_total > 0 then
            v_tem_regra_secao := 1;
          end if;
        end if;
      end if;

      v_usuario_id := rec.usuario_id;

      select count(*)
        into v_total
        from ESCALAINT.SGN_ESC_USUARIO
       where upper(trim(login)) = v_login
         and usuario_id <> v_usuario_id;

      if v_total > 0 then
        v_ignorados := v_ignorados + 1;
        dbms_output.put_line('USUARIO IGNORADO: ' || v_login || ' - login ja vinculado a outro usuario_id no destino.');
        continue;
      end if;

      select count(*)
        into v_existe_id
        from ESCALAINT.SGN_ESC_USUARIO
       where usuario_id = v_usuario_id;

      if v_existe_id = 0 then
        insert into ESCALAINT.SGN_ESC_USUARIO
          (usuario_id, login, nome, senha_hash, perfil, status, loja_principal,
           origem_usuario_id, dt_hr_ult_senha_origem, dt_hr_incl)
        values
          (v_usuario_id, v_login, rec.nome, lower(rec.senha), v_perfil, 'A', v_loja,
           v_usuario_id, rec.dt_hr_ult_senha, sysdate);
        v_inseridos := v_inseridos + 1;
      else
        select perfil, senha_hash, dt_hr_ult_senha_origem, dt_hr_incl
          into v_perfil_atual, v_hash_atual, v_data_senha_atual, v_data_inclusao
          from ESCALAINT.SGN_ESC_USUARIO
         where usuario_id = v_usuario_id;

        if upper(v_perfil_atual) in ('ADMIN', 'CONTROLADORIA') then
          v_ignorados := v_ignorados + 1;
          dbms_output.put_line('USUARIO IGNORADO: ' || v_login || ' - perfil global preservado.');
          continue;
        end if;

        v_trocar_senha := 0;
        if regexp_like(v_hash_atual, '^[0-9A-Fa-f]{32}$') then
          if lower(v_hash_atual) <> lower(rec.senha) then v_trocar_senha := 1; end if;
        elsif rec.dt_hr_ult_senha is not null
          and rec.dt_hr_ult_senha > nvl(v_data_senha_atual, v_data_inclusao) then
          v_trocar_senha := 1;
        end if;

        update ESCALAINT.SGN_ESC_USUARIO
           set login = v_login,
               nome = rec.nome,
               perfil = v_perfil,
               loja_principal = v_loja,
               origem_usuario_id = v_usuario_id,
               dt_hr_ult_senha_origem = rec.dt_hr_ult_senha,
               senha_hash = case when v_trocar_senha = 1 then lower(rec.senha) else senha_hash end
         where usuario_id = v_usuario_id;
        v_atualizados := v_atualizados + 1;
        v_senhas := v_senhas + v_trocar_senha;
      end if;

      select count(*), min(loja)
        into v_total, v_secao_total
        from ESCALAINT.SGN_ESC_USUARIO_LOJA
       where usuario_id = v_usuario_id;
      if v_total <> 1 or v_secao_total <> v_loja then
        delete from ESCALAINT.SGN_ESC_USUARIO_LOJA where usuario_id = v_usuario_id;
        insert into ESCALAINT.SGN_ESC_USUARIO_LOJA (usuario_id, loja) values (v_usuario_id, v_loja);
      end if;

      if v_perfil = 'LIDER' and v_tem_regra_secao = 1 then
       /* delete from ESCALAINT.SGN_ESC_USUARIO_SECAO
         where usuario_id = v_usuario_id
           and escsecao_id not in (
             select escsecao_id from ESCALAINT.SGN_ESC_SECAO
              where (v_eh_frente_caixa = 1 and codfilial = v_loja and nvl(status, 'A') = 'A'
                     and regexp_like(upper(descr), 'FRENTE.*CAIXA|SERVI.*CLIENT|TRANSP|PORTARIA'))
                 or (v_eh_frente_caixa = 0 and v_setor_norm is not null
                     and codfilial = v_loja and nvl(status, 'A') = 'A'
                     and instr(
                           regexp_replace(translate(upper(descr), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'AAAAAEEEEIIIIOOOOOUUUUCN'), '[^A-Z0-9]', ''),
                           v_setor_norm
                         ) > 0)
           );*/

        for sec in (
          select escsecao_id from ESCALAINT.SGN_ESC_SECAO
           where (v_eh_frente_caixa = 1 and codfilial = v_loja and nvl(status, 'A') = 'A'
                  and regexp_like(upper(descr), 'FRENTE.*CAIXA|SERVI.*CLIENT|TRANSP|PORTARIA'))

              or (v_eh_deposito = 1 and codfilial = v_loja and nvl(status, 'A') = 'A'
                  and regexp_like(upper(descr), 'DEP[ÓO]SITO'))

              or (v_eh_mercearia = 1 and codfilial = v_loja and nvl(status, 'A') = 'A'
                  and regexp_like(upper(descr), 'MERCEARIA'))

              or (v_eh_frente_caixa = 0 and v_eh_deposito = 0 and v_eh_mercearia = 0
                  and v_setor_norm is not null
                  and codfilial = v_loja and nvl(status, 'A') = 'A'
                  and instr(
                        regexp_replace(translate(upper(descr), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'AAAAAEEEEIIIIOOOOOUUUUCN'), '[^A-Z0-9]', ''),
                        v_setor_norm
                      ) > 0)
        ) loop
          v_escsecao_id := sec.escsecao_id;

          merge into ESCALAINT.SGN_ESC_USUARIO_SECAO dest
          using (select v_usuario_id as usuario_id, v_escsecao_id as escsecao_id from dual) src
             on (dest.usuario_id = src.usuario_id and dest.escsecao_id = src.escsecao_id)
          when matched then update set dest.status = 'A' where dest.status <> 'A'
          when not matched then insert (usuario_id, escsecao_id, status, dt_hr_incl)
             values (src.usuario_id, src.escsecao_id, 'A', sysdate);
        end loop;
      end if;
    end loop;

    commit;
    dbms_output.put_line('USUARIOS: inseridos=' || v_inseridos || ', atualizados=' || v_atualizados ||
                         ', senhas=' || v_senhas || ', ignorados=' || v_ignorados);
  exception
    when others then
      rollback;
      dbms_output.put_line('ERRO NA INTEGRACAO DE USUARIOS: ' || sqlerrm);
      raise;
  end PKB_INTEGRA_USUARIOS;

  -- Funcionario que existe em SGN_ESC_FUNCIONARIO mas nao existe mais em RM.PFUNC (cadastro errado
  -- no RM e depois excluido). Roda no fim de PKB_INTEGRA_CADASTRO, depois que transferencias e trocas
  -- de chapa por CPF ja foram atualizadas.
  --   Sem historico na Escala: exclui a linha e as ausencias (que a carga recria do RM).
  --   Com historico (escala, eventos, envios RM, fixos, pendencias...): nao apaga nada; muda STATUS
  --   para 'D' para sair da geracao e preserva os dias gravados.
  -- Cada acao fica em ESCALAINT.SGN_ESC_FUNC_ORFAO_RM. Funcionario ja inativado por esta rotina
  -- nao e reprocessado. Falha aqui nao interrompe a carga de usuarios.
  procedure PKB_LIMPA_FUNC_ORFAO_RM is
    c_minimo_rm      constant number := 10000; -- abaixo disso a leitura do RM e tratada como falha
    c_maximo_orfaos  constant number := 100;   -- acima disso nada e feito: exige analise manual
    v_total_rm       number;
    v_total_orfaos   number;
    v_historico      number;
    v_acao           varchar2(10);
    v_excluidos      number := 0;
    v_inativados     number := 0;
    v_erros          number := 0;
  begin
    select count(*) into v_total_rm from RM.PFUNC@RM;
    if v_total_rm < c_minimo_rm then
      dbms_output.put_line('ORFAOS RM: limpeza ignorada, RM.PFUNC devolveu ' || v_total_rm || ' registros.');
      return;
    end if;

    select count(*)
      into v_total_orfaos
      from ESCALAINT.SGN_ESC_FUNCIONARIO f
     where not exists (select 1 from RM.PFUNC@RM p
                        where p.chapa = f.chapa and p.codcoligada = f.codcoligada)
       and not exists (select 1 from ESCALAINT.SGN_ESC_FUNC_ORFAO_RM o
                        where o.escfunc_id = f.escfunc_id and o.acao = 'INATIVADO'
                          and o.chapa = f.chapa and nvl(f.status, 'A') = 'D');
    if v_total_orfaos > c_maximo_orfaos then
      dbms_output.put_line('ORFAOS RM: limpeza ignorada, ' || v_total_orfaos ||
                           ' funcionarios sem RM.PFUNC (limite ' || c_maximo_orfaos || '). Confira antes.');
      return;
    end if;

    for rec in (select f.escfunc_id, f.codcoligada, f.loja, f.chapa, f.nome, f.escsecao_id, f.status
                  from ESCALAINT.SGN_ESC_FUNCIONARIO f
                 where not exists (select 1 from RM.PFUNC@RM p
                                    where p.chapa = f.chapa and p.codcoligada = f.codcoligada)
                   and not exists (select 1 from ESCALAINT.SGN_ESC_FUNC_ORFAO_RM o
                                    where o.escfunc_id = f.escfunc_id and o.acao = 'INATIVADO'
                                      and o.chapa = f.chapa and nvl(f.status, 'A') = 'D')
                 order by f.escfunc_id) loop
      begin
        savepoint sp_orfao_rm;

        select case
                 when exists (select 1 from ESCALAINT.SGN_ESC_PROG x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_RM_ENVIO x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_RM_LOG x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_EVENTO x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_FIXO_ESCALA x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_PENDENCIA_FUNC x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_REGIME_FUNC x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_HORARIO_BASE_MES x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_TRANSFER_SUB x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_SIM_12X36 x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_V2_OPERACAO x where x.escfunc_id = rec.escfunc_id)
                   or exists (select 1 from ESCALAINT.SGN_ESC_V2_SESSAO_REV x where x.escfunc_id = rec.escfunc_id)
                 then 1 else 0 end
          into v_historico
          from dual;

        if v_historico = 0 then
          delete from ESCALAINT.SGN_ESC_AUSENCIA a where a.escfunc_id = rec.escfunc_id;
          delete from ESCALAINT.SGN_ESC_FUNCIONARIO f where f.escfunc_id = rec.escfunc_id;
          v_acao := 'EXCLUIDO';
          v_excluidos := v_excluidos + 1;
        else
          update ESCALAINT.SGN_ESC_FUNCIONARIO f set f.status = 'D' where f.escfunc_id = rec.escfunc_id;
          v_acao := 'INATIVADO';
          v_inativados := v_inativados + 1;
        end if;

        insert into ESCALAINT.SGN_ESC_FUNC_ORFAO_RM
          (escorfao_id, escfunc_id, codcoligada, loja, chapa, nome, escsecao_id, status_anterior, acao, dt_hr_incl)
        values
          (ESCALAINT.SGN_ESC_FUNC_ORFAO_RM_SEQ.nextval, rec.escfunc_id, rec.codcoligada, rec.loja, rec.chapa,
           rec.nome, rec.escsecao_id, rec.status, v_acao, sysdate);
      exception
        when others then
          rollback to sp_orfao_rm;
          v_erros := v_erros + 1;
          dbms_output.put_line('ORFAOS RM: erro na chapa ' || rec.chapa || ': ' || sqlerrm);
      end;
    end loop;

    commit;
    dbms_output.put_line('ORFAOS RM: excluidos=' || v_excluidos || ', inativados=' || v_inativados ||
                         ', erros=' || v_erros);
  exception
    when others then
      rollback;
      dbms_output.put_line('ORFAOS RM: limpeza interrompida: ' || sqlerrm);
  end PKB_LIMPA_FUNC_ORFAO_RM;

  procedure PKB_INTEGRA_CADASTRO is
    v_reg_func        ESCALAINT.SGN_ESC_FUNCIONARIO%rowtype;
    v_total_lidos     number := 0;
    v_ignora_transf   number := 0;
    v_ignora_funcao   number := 0;
    v_ignora_secao    number := 0;
    v_inseridos       number := 0;
    v_atualizados     number := 0;
  begin
    MERGE INTO ESCALAINT.SGN_ESC_LOJA dest
    USING (
      SELECT l.nro as loja,
             MAX(nvl(b.nro_func_total, 0)) as qtde_brigadista_exigido,
             MAX(nvl(b.nro_func_dia, 0)) as qtde_brigadista_exigido_dia,
             MAX(l.codcoligada) as codcoligada
        FROM V_LOJAS l
        LEFT JOIN SGN_BRIGADA_INCENDIO b ON b.loja_id = l.loja_id
       WHERE l.nro IS NOT NULL
       GROUP BY l.nro
    ) src
    ON (dest.loja = src.loja)
    WHEN MATCHED THEN
      UPDATE SET
        dest.qtde_brigadista_exigido = src.qtde_brigadista_exigido,
        dest.qtde_brigadista_exigido_dia = src.qtde_brigadista_exigido_dia,
        dest.codcoligada = src.codcoligada
    WHEN NOT MATCHED THEN
      INSERT (loja, qtde_brigadista_exigido, qtde_brigadista_exigido_dia, codcoligada)
      VALUES (src.loja, src.qtde_brigadista_exigido, src.qtde_brigadista_exigido_dia, src.codcoligada);

    commit;

    for rec1 in (select a.codcoligada, a.codigo, a.nome,
                        decode(a.inativa, 0, 'ATIVO', 'INATIVO') status
                   from RM.PFUNCAO@RM a
                  where exists (select 1 from RM.PFUNC@RM b
                                 where b.codcoligada = a.codcoligada
                                   and b.codfuncao = a.codigo
                                   and b.datademissao is null)) loop
      update ESCALAINT.SGN_ESC_FUNCAO a
         set a.descr = rec1.nome, a.status = rec1.status
       where a.codcoligada = rec1.codcoligada and a.cod_funcao = rec1.codigo;
      if sql%rowcount = 0 and rec1.status = 'ATIVO' then
        insert into ESCALAINT.SGN_ESC_FUNCAO
          (codcoligada, cod_funcao, descr, status, dt_hr_incl)
        values (rec1.codcoligada, rec1.codigo, rec1.nome, rec1.status, sysdate);
      end if;
    end loop;
    commit;

    for rec1 in (select a.codcoligada, a.codfilial, a.codigo, a.descricao
                   from RM.PSECAO@RM a
                  where exists (select 1 from RM.PFUNC@RM b
                                 where b.codcoligada = a.codcoligada
                                   and b.codsecao = a.codigo
                                   and b.datademissao is null)) loop
      update ESCALAINT.SGN_ESC_SECAO a set a.descr = rec1.descricao
       where a.codfilial = rec1.codfilial
         and a.cod_secao = rec1.codigo
         and a.codcoligada = rec1.codcoligada;
      if sql%rowcount = 0 then
        insert into ESCALAINT.SGN_ESC_SECAO
          (cod_secao, descr, dt_hr_incl, codcoligada, codfilial)
        values (rec1.codigo, rec1.descricao, sysdate, rec1.codcoligada, rec1.codfilial);
      end if;
    end loop;
    commit;

    dbms_output.put_line('--- INICIANDO PROCESSAMENTO DE FUNCIONARIOS ---');
    for rec1 in (select a.codcoligada, a.nroempresa loja, a.chapa, a.nome, a.dataadmissao,
                        a.datademissao, a.codsecao, a.codfuncao, a.codfilial, a.cpf_func,
                        a.codsituacao
                   from PFUNC a
                  where a.datademissao is null or a.datademissao >= to_date('01/06/2026', 'dd/mm/yyyy')) loop
      v_total_lidos := v_total_lidos + 1;
      v_reg_func := null;
      v_reg_func.codcoligada := rec1.codcoligada;
      v_reg_func.loja := rec1.loja;
      v_reg_func.chapa := rec1.chapa;
      v_reg_func.nome := rec1.nome;
      v_reg_func.dt_admiss := rec1.dataadmissao;
      v_reg_func.dt_demiss := rec1.datademissao;
      v_reg_func.dt_hr_incl := sysdate;
      v_reg_func.codfilial := rec1.codfilial;
      v_reg_func.cpf := rec1.cpf_func;
      v_reg_func.status := rec1.codsituacao;

      begin
        select a.coligadaanteriortransf, a.chapaanteriortransf, b.sexo
          into v_reg_func.codcoligada_ant, v_reg_func.chapa_ant, v_reg_func.sexo
          from RM.PPESSOA@RM b, RM.PFUNC@RM a
         where b.codigo = a.codpessoa and a.chapa = rec1.chapa
           and a.codcoligada = rec1.codcoligada;
      exception
        when no_data_found then
          v_ignora_transf := v_ignora_transf + 1;
          dbms_output.put_line('ERRO: Chapa ' || rec1.chapa || ' ignorada. Cadastro nao encontrado em ppessoa/pfunc@rm.');
          continue;
      end;

      begin
        select escfuncao_id into v_reg_func.escfuncao_id from ESCALAINT.SGN_ESC_FUNCAO
         where codcoligada = rec1.codcoligada and cod_funcao = rec1.codfuncao;
      exception
        when no_data_found then
          v_ignora_funcao := v_ignora_funcao + 1;
          dbms_output.put_line('ERRO: Chapa ' || rec1.chapa || ' ignorada. Funcao nao encontrada.');
          continue;
      end;

      begin
        select escsecao_id into v_reg_func.escsecao_id from ESCALAINT.SGN_ESC_SECAO
         where codcoligada = rec1.codcoligada and cod_secao = rec1.codsecao
           and codfilial = rec1.codfilial;
      exception
        when no_data_found then
          v_ignora_secao := v_ignora_secao + 1;
          dbms_output.put_line('ERRO: Chapa ' || rec1.chapa || ' ignorada. Secao nao encontrada.');
          continue;
      end;

      begin
        select 'S' into v_reg_func.brigadista
          from RM.VBIBRIGADA@RM a, RM.VBIBRIGADISTA@RM b
         where b.chapa = rec1.chapa
           and sysdate between a.dtiniciovigencia and a.dtfimvigencia
           and b.codbrigada = a.codbrigada
           and a.codcoligada = a.codcoligada
           and a.codcoligada = rec1.codcoligada
           and rownum = 1;
      exception
        when no_data_found then v_reg_func.brigadista := 'N';
      end;

      -- 1. Tenta achar primeiro pela chave única (chapa, codcoligada, loja)
      v_reg_func.escfunc_id := null;
      begin
        select escfunc_id
          into v_reg_func.escfunc_id
          from ESCALAINT.SGN_ESC_FUNCIONARIO
         where chapa = rec1.chapa
           and codcoligada = rec1.codcoligada
           and loja = rec1.loja;
      exception
        when no_data_found then
          -- 2. Fallback: se não existe essa chave única, busca pelo CPF (mais recente)
          if rec1.cpf_func is not null then
            begin
              select escfunc_id
                into v_reg_func.escfunc_id
                from (select escfunc_id
                        from ESCALAINT.SGN_ESC_FUNCIONARIO
                       where cpf = rec1.cpf_func
                         -- Vinculo demitido nao toma o cadastro de quem tem outro vinculo que termina depois.
                         and (rec1.datademissao is null or not exists
                              (select 1 from PFUNC v
                                where v.cpf_func = rec1.cpf_func
                                  and (v.codcoligada <> rec1.codcoligada or v.chapa <> rec1.chapa)
                                  and (v.datademissao is null or v.datademissao > rec1.datademissao)))
                       order by escfunc_id desc)
               where rownum = 1;
            exception
              when no_data_found then
                v_reg_func.escfunc_id := null;
            end;
          end if;
      end;

      if v_reg_func.escfunc_id is not null then
        -- Encontrou o funcionário! Atualiza a seção E também a nova chapa/loja
        update ESCALAINT.SGN_ESC_FUNCIONARIO a
           set a.chapa = v_reg_func.chapa,
               a.loja = v_reg_func.loja,
               a.codcoligada = v_reg_func.codcoligada,
               a.nome = v_reg_func.nome,
               a.sexo = v_reg_func.sexo,
               a.dt_admiss = v_reg_func.dt_admiss,
               a.brigadista = v_reg_func.brigadista,
               a.escsecao_id = v_reg_func.escsecao_id,
               a.escfuncao_id = v_reg_func.escfuncao_id,
               a.codcoligada_ant = v_reg_func.codcoligada_ant,
               a.chapa_ant = v_reg_func.chapa_ant,
               a.dt_demiss = v_reg_func.dt_demiss,
               a.codfilial = v_reg_func.codfilial,
               a.cpf = v_reg_func.cpf,
               a.status = v_reg_func.status
         where a.escfunc_id = v_reg_func.escfunc_id;

        v_atualizados := v_atualizados + 1;
      else
        -- Só insere um novo se realmente não existir no banco e não estiver demitido
        if rec1.datademissao is null then
          insert into ESCALAINT.SGN_ESC_FUNCIONARIO
            (codcoligada, loja, chapa, nome, sexo, dt_admiss, brigadista, escsecao_id,
             escfuncao_id, codcoligada_ant, chapa_ant, hr_ent1, hr_sai1, hr_ent2, hr_sai2,
             dt_hr_incl, dt_demiss, codfilial, cpf, status)
          values
            (v_reg_func.codcoligada, v_reg_func.loja, v_reg_func.chapa, v_reg_func.nome,
             v_reg_func.sexo, v_reg_func.dt_admiss, v_reg_func.brigadista, v_reg_func.escsecao_id,
             v_reg_func.escfuncao_id, v_reg_func.codcoligada_ant, v_reg_func.chapa_ant,
             v_reg_func.hr_ent1, v_reg_func.hr_sai1, v_reg_func.hr_ent2, v_reg_func.hr_sai2,
             v_reg_func.dt_hr_incl, v_reg_func.dt_demiss, v_reg_func.codfilial, v_reg_func.cpf,
             v_reg_func.status)
          returning escfunc_id into v_reg_func.escfunc_id;

          v_inseridos := v_inseridos + 1;
        end if;
      end if;

      if v_reg_func.escfunc_id is not null and rec1.datademissao is null then
        delete from ESCALAINT.SGN_ESC_AUSENCIA a where a.escfunc_id = v_reg_func.escfunc_id;

        for rec2 in (select afa.dtinicio, nvl(afa.dtfinal, FG_GET_DATE('31/12/2099')) dtfinal
                       from RM.PFHSTAFT@RM afa
                      where afa.chapa = rec1.chapa and afa.codcoligada = rec1.codcoligada) loop
          insert into ESCALAINT.SGN_ESC_AUSENCIA
            (escfunc_id, chapa, dt_inic, dt_fim, motivo, id_erp, dt_hr_incl, codcoligada, loja, codfilial)
          values
            (v_reg_func.escfunc_id, v_reg_func.chapa, rec2.dtinicio, rec2.dtfinal,
             'AFASTAMENTO', 'AFA', sysdate, rec1.codcoligada, rec1.loja, rec1.codfilial);
        end loop;

        for rec2 in (select fer.datainicio, nvl(fer.datafim, FG_GET_DATE('31/12/2099')) datafim
                       from RM.PFUFERIASPER@RM fer
                      where fer.chapa = rec1.chapa and fer.codcoligada = rec1.codcoligada) loop
          insert into ESCALAINT.SGN_ESC_AUSENCIA
            (escfunc_id, chapa, dt_inic, dt_fim, motivo, id_erp, dt_hr_incl, codcoligada, loja, codfilial)
          values
            (v_reg_func.escfunc_id, v_reg_func.chapa, rec2.datainicio, rec2.datafim,
             'FÉRIAS', 'FER', sysdate, rec1.codcoligada, rec1.loja, rec1.codfilial);
        end loop;
      end if;
      commit;
    end loop;

    dbms_output.put_line('--- RESUMO DA EXECUCAO (FUNCIONARIOS) ---');
    dbms_output.put_line('Total lidos da view pfunc: ' || v_total_lidos);
    dbms_output.put_line('Ignorados (Sem dados Transferencia): ' || v_ignora_transf);
    dbms_output.put_line('Ignorados (Funcao nao encontrada): ' || v_ignora_funcao);
    dbms_output.put_line('Ignorados (Secao nao encontrada): ' || v_ignora_secao);
    dbms_output.put_line('Funcionarios Atualizados: ' || v_atualizados);
    dbms_output.put_line('Funcionarios Inseridos: ' || v_inseridos);
    dbms_output.put_line('-------------------------------------------');
    commit;

    PKB_LIMPA_FUNC_ORFAO_RM;

    PKB_INTEGRA_USUARIOS;
  exception
    when others then
      rollback;
      dbms_output.put_line('ERRO GERAL FATAL: ' || sqlerrm);
      if sqlcode <> -20001 then
        raise_application_error(-20001, sqlerrm);
      end if;
      raise;
  end PKB_INTEGRA_CADASTRO;

end PK_ESCALA_INTELIGENTE;
/
show errors package body PK_ESCALA_INTELIGENTE
select object_name, object_type, status from user_objects where object_name = 'PK_ESCALA_INTELIGENTE';
-- Conferencia dos acentos: o esperado e FERIAS = 1, DEPOSITO = 2, ACENTOS = 4.
select (select count(*) from user_source where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY'
           and text like '%''FÉRIAS''%') as ferias,
       (select count(*) from user_source where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY'
           and text like '%DEP[ÓO]SITO%') as deposito,
       (select count(*) from user_source where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY'
           and text like '%ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ%') as acentos
  from dual;
