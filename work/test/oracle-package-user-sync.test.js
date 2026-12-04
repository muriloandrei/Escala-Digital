const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packageBody = fs.readFileSync(path.join(__dirname, '../db/packages/PK_ESCALA_INTELIGENTE.body.sql'), 'utf8');
const prepare = fs.readFileSync(path.join(__dirname, '../db/packages/20261014_preparar_sync_usuario_escalaint.sql'), 'utf8');

test('package existente chama a integracao de usuarios apos funcionarios sem mudar a assinatura do job', () => {
  assert.match(packageBody, /procedure PKB_INTEGRA_CADASTRO is/i);
  assert.match(packageBody, /end PKB_INTEGRA_CADASTRO;/i);
  assert.match(packageBody, /commit;\s*PKB_INTEGRA_USUARIOS;/i);
  assert.match(packageBody, /from SGN_USUARIO\b/i);
  assert.doesNotMatch(packageBody, /from SGN_USUARIO\s+where\s+status/i);
  assert.match(packageBody, /rec\.senha is null/i);
  assert.match(packageBody, /v_usuario_id := rec\.usuario_id;/i);
  assert.match(packageBody, /where usuario_id = v_usuario_id;/i);
  assert.match(packageBody, /set login = v_login,/i);
  assert.doesNotMatch(packageBody, /SGN_ESC_USUARIO_SEQ\.nextval/i);
  assert.match(packageBody, /SGN_ESC_USUARIO_SECAO/i);
  assert.ok((packageBody.match(/\(\^\|\[\.\]\)02\[\.\]012\$/g) || []).length >= 1);
  assert.match(packageBody, /max\(todas_secoes_habilitadas\)/i);
  assert.match(packageBody, /v_secoes_ampliadas = 1/i);
  assert.match(packageBody, /upper\(trim\(nvl\(f\.status, 'A'\)\)\) in \('A', 'F', 'P'(?:, 'Z')?\)/i);
  assert.match(packageBody, /if v_perfil = 'LIDER' and v_preservar_vinculos = 0 and v_perfil_manual = 0 then/i);
  assert.match(packageBody, /'FÉRIAS', 'FER'/);
});

test('sincronizacao preserva perfil e vinculos definidos na tela', () => {
  const sync = packageBody.slice(packageBody.indexOf('procedure PKB_INTEGRA_USUARIOS'), packageBody.indexOf('end PKB_INTEGRA_USUARIOS;'));
  assert.match(sync, /perfil = case when v_perfil_manual = 1 then perfil else v_perfil end/i);
  assert.match(sync, /v_perfil_manual := 0;/i);
  // Nunca apaga todas as lojas do usuario: so as criadas pela propria sincronizacao.
  assert.doesNotMatch(sync, /delete from ESCALAINT\.SGN_ESC_USUARIO_LOJA where usuario_id = v_usuario_id;/i);
  assert.match(sync, /delete from ESCALAINT\.SGN_ESC_USUARIO_LOJA\s+where usuario_id = v_usuario_id and origem = 'SYNC' and loja <> v_loja;/i);
  assert.match(sync, /insert into ESCALAINT\.SGN_ESC_USUARIO_LOJA \(usuario_id, loja, origem\) values \(v_usuario_id, v_loja, 'SYNC'\)/i);
  assert.match(sync, /delete from ESCALAINT\.SGN_ESC_USUARIO_SECAO\s+where usuario_id = v_usuario_id\s+and origem = 'SYNC'/i);
  assert.match(sync, /values \(src\.usuario_id, src\.escsecao_id, 'A', sysdate, 'SYNC'\)/i);
  assert.match(packageBody, /Exige a migration 20261204_regionais_regras_secao_usuario\.sql/);
});

test('script da Fase 3 parte do corpo em uso e so muda a sincronizacao de usuarios', () => {
  const emUso = fs.readFileSync(path.join(__dirname, '../db/packages/PK_ESCALA_INTELIGENTE.body.em-uso-20261204.sql'), 'utf8').replace(/\r\n/g, '\n');
  const script = fs.readFileSync(path.join(__dirname, '../db/packages/compilar_pk_escala_inteligente_origem_20261204.sql'), 'utf8').replace(/\r\n/g, '\n');
  const cadastro = (texto) => texto.slice(texto.indexOf('  procedure PKB_INTEGRA_CADASTRO is'), texto.indexOf('end PK_ESCALA_INTELIGENTE;'));
  assert.ok(cadastro(emUso).length > 1000);
  assert.equal(cadastro(script), cadastro(emUso));
  assert.match(script, /^create or replace package body PK_ESCALA_INTELIGENTE is$/m);
  assert.match(script, /end PK_ESCALA_INTELIGENTE;\n\/\n/);
  const sync = script.slice(script.indexOf('procedure PKB_INTEGRA_USUARIOS'), script.indexOf('end PKB_INTEGRA_USUARIOS;'));
  assert.match(sync, /v_perfil_manual   := 0;/);
  assert.match(sync, /perfil = case when v_perfil_manual = 1 then perfil else v_perfil end/);
  assert.doesNotMatch(sync, /delete from ESCALAINT\.SGN_ESC_USUARIO_LOJA where usuario_id = v_usuario_id;/);
  // So o que foi feito na tela (MANUAL) e preservado; SYNC e LEGADO seguem a loja do login, como hoje.
  assert.match(sync, /where usuario_id = v_usuario_id and origem <> 'MANUAL' and loja <> v_loja;/);
  assert.match(sync, /values \(v_usuario_id, v_loja, 'SYNC'\)/);
  assert.match(sync, /if v_perfil = 'LIDER' and v_tem_regra_secao = 1 and v_perfil_manual = 0 then/);
  assert.match(sync, /values \(src\.usuario_id, src\.escsecao_id, 'A', sysdate, 'SYNC'\)/);
  // Regras do corpo em uso preservadas.
  assert.match(sync, /regexp_like\(upper\(descr\), 'DEP\[ÓO\]SITO'\)/);
  assert.match(sync, /instr\(v_login, 'MERCEARIA'\) > 0/);
  assert.match(script, /FERIAS = 1, DEPOSITO = 2, ACENTOS = 4/);
});

test('preparo SQL preserva contas e cria somente os metadados de origem necessarios', () => {
  assert.match(prepare, /ORIGEM_USUARIO_ID/);
  assert.match(prepare, /DT_HR_ULT_SENHA_ORIGEM/);
  assert.doesNotMatch(prepare, /\b(delete|truncate|drop)\b/i);
  assert.doesNotMatch(prepare, /AUTH_VERSION/);
});

test('carga preserva lojas do corpo em uso e associa Porteiro a Frente de Caixa', () => {
  assert.match(packageBody, /from SGN_BRIGADA_INCENDIO b, V_LOJAS l\s+where l\.loja_id = b\.loja_id/i);
  assert.match(packageBody, /regexp_like\(trim\(rec1\.codsecao\), '\(\^\|\[\.\]\)02\[\.\]012\$'\)/i);
  assert.match(packageBody, /upper\(ss\.descr\) = 'PORTEIRO'/i);
  assert.match(packageBody, /regexp_like\(trim\(s\.cod_secao\), '\(\^\|\[\.\]\)02\[\.\]002\$'\)/i);
  assert.match(packageBody, /select escfuncao_id,\s+case when upper\(trim\(descr\)\) = 'PORTEIRO' then 1 else 0 end\s+into v_reg_func\.escfuncao_id, v_funcao_porteiro/i);
  assert.match(packageBody, /if rec1\.codfilial <> 999\s+and regexp_like\(trim\(rec1\.codsecao\)[\s\S]*?and v_funcao_porteiro = 1 then/i);
  assert.doesNotMatch(packageBody, /and exists\s*\(select 1 from ESCALAINT\.SGN_ESC_FUNCAO fn/i);
  assert.match(packageBody, /a\.escsubsecao_id = case/i);
  assert.match(packageBody, /when rec1\.datademissao is null and v_funcao_porteiro = 0 and exists \([\s\S]*?upper\(trim\(sub\.descr\)\) = 'PORTEIRO'\) then null/i);
  assert.match(packageBody, /a\.codsituacao/i);
  assert.match(packageBody, /v_reg_func\.status := rec1\.codsituacao;/i);
  assert.match(packageBody, /a\.status = v_reg_func\.status/i);
  assert.match(packageBody, /cpf, status, escsubsecao_id\)/i);
  assert.doesNotMatch(packageBody, /SGN_ESC_LOJA_SEQ\.nextval/i);
});

test('limpeza da subsecao Porteiro preserva a programacao e a loja 999', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../db/migrations/20261019_limpar_porteiro_funcao_divergente.sql'), 'utf8');
  assert.match(migration, /update sgn_esc_funcionario f set f\.escsubsecao_id = null/i);
  assert.match(migration, /where f\.dt_demiss is null/i);
  assert.match(migration, /upper\(trim\(sub\.descr\)\) = 'PORTEIRO'/i);
  assert.match(migration, /not exists \([\s\S]*?upper\(trim\(fn\.descr\)\) = 'PORTEIRO'/i);
  assert.match(migration, /sec\.codfilial <> 999/i);
  assert.doesNotMatch(migration, /\b(update|delete)\s+sgn_esc_prog\b/i);
});
