const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lerSql = (nome) => fs.readFileSync(path.join(__dirname, '../db/packages', nome), 'utf8').replace(/\r\n/g, '\n');
const packageBody = lerSql('PK_ESCALA_INTELIGENTE.body.sql');
const emUso = lerSql('PK_ESCALA_INTELIGENTE.body.em-uso-20261204.sql');
const script = lerSql('compilar_pk_escala_inteligente_origem_20261204.sql');
const scriptOrfaos = lerSql('compilar_pk_escala_inteligente_orfaos_20261217.sql');
const prepare = lerSql('20261014_preparar_sync_usuario_escalaint.sql');

const corpo = (texto) => texto.slice(texto.indexOf('create or replace package body'), texto.indexOf('end PK_ESCALA_INTELIGENTE;\n/\n') + 'end PK_ESCALA_INTELIGENTE;\n/\n'.length);
const cadastro = (texto) => texto.slice(texto.indexOf('  procedure PKB_INTEGRA_CADASTRO is'), texto.indexOf('end PK_ESCALA_INTELIGENTE;'));
const limpeza = (texto) => texto.slice(texto.indexOf('  -- Funcionario que existe em SGN_ESC_FUNCIONARIO'), texto.indexOf('  procedure PKB_INTEGRA_CADASTRO is'));
const semLimpezaOrfaos = (texto) => texto.replace(limpeza(texto), '').replace('    PKB_LIMPA_FUNC_ORFAO_RM;\n\n', '');
const readmissao = (texto) => {
  const inicio = texto.indexOf('where cpf = rec1.cpf_func') + 'where cpf = rec1.cpf_func'.length;
  return texto.slice(inicio, texto.indexOf('\n                       order by escfunc_id desc)', inicio));
};
const semReadmissao = (texto) => texto.replace(readmissao(texto), '');
const sync = (texto) => texto.slice(texto.indexOf('procedure PKB_INTEGRA_USUARIOS'), texto.indexOf('end PKB_INTEGRA_USUARIOS;'));

test('arquivo versionado e o mesmo corpo do script de compilacao da Fase 3', () => {
  assert.ok(corpo(packageBody).length > 10000);
  assert.equal(corpo(packageBody), corpo(script));
  assert.match(packageBody, /Exige a migration 20261204_regionais_regras_secao_usuario\.sql/);
});

test('package existente chama a integracao de usuarios apos funcionarios sem mudar a assinatura do job', () => {
  assert.match(packageBody, /procedure PKB_INTEGRA_CADASTRO is/i);
  assert.match(packageBody, /end PKB_INTEGRA_CADASTRO;/i);
  assert.match(packageBody, /commit;\s*PKB_LIMPA_FUNC_ORFAO_RM;\s*PKB_INTEGRA_USUARIOS;/i);
  assert.match(packageBody, /from SGN_USUARIO\b/i);
  assert.doesNotMatch(packageBody, /from SGN_USUARIO\s+where\s+status/i);
  assert.match(packageBody, /rec\.senha is null/i);
  assert.match(packageBody, /v_usuario_id := rec\.usuario_id;/i);
  assert.match(packageBody, /set login = v_login,/i);
  assert.doesNotMatch(packageBody, /SGN_ESC_USUARIO_SEQ\.nextval/i);
  assert.match(packageBody, /'FÉRIAS', 'FER'/);
});

test('corpo correto nao tem a logica antiga de Porteiro/subsecao nem de todas as secoes', () => {
  assert.doesNotMatch(packageBody, /v_funcao_porteiro/i);
  assert.doesNotMatch(packageBody, /escsubsecao_id/i);
  assert.doesNotMatch(packageBody, /todas_secoes_habilitadas/i);
  assert.doesNotMatch(packageBody, /v_secoes_ampliadas/i);
});

test('sincronizacao preserva perfil e lojas definidos na tela e as regras de secao do lider em uso', () => {
  const s = sync(packageBody);
  assert.match(s, /v_perfil_manual   := 0;/);
  assert.match(s, /perfil = case when v_perfil_manual = 1 then perfil else v_perfil end/);
  // Nunca apaga todas as lojas do usuario; so o que nao foi definido na tela (MANUAL).
  assert.doesNotMatch(s, /delete from ESCALAINT\.SGN_ESC_USUARIO_LOJA where usuario_id = v_usuario_id;/);
  assert.match(s, /where usuario_id = v_usuario_id and origem <> 'MANUAL' and loja <> v_loja;/);
  assert.match(s, /values \(v_usuario_id, v_loja, 'SYNC'\)/);
  assert.match(s, /if v_perfil = 'LIDER' and v_tem_regra_secao = 1 and v_perfil_manual = 0 then/);
  assert.match(s, /values \(src\.usuario_id, src\.escsecao_id, 'A', sysdate, 'SYNC'\)/);
  assert.match(s, /FRENTE\.\*CAIXA\|SERVI\.\*CLIENT\|TRANSP\|PORTARIA\|ESTACIONAMENTO/);
  assert.match(s, /regexp_like\(upper\(descr\), 'DEP\[ÓO\]SITO'\)/);
  assert.match(s, /instr\(v_login, 'MERCEARIA'\) > 0/);
});

test('script da Fase 3 parte do corpo em uso e so muda a sincronizacao de usuarios', () => {
  assert.ok(cadastro(emUso).length > 1000);
  assert.equal(semReadmissao(semLimpezaOrfaos(cadastro(script))), cadastro(emUso));
  assert.match(script, /^create or replace package body PK_ESCALA_INTELIGENTE is$/m);
  assert.match(script, /end PK_ESCALA_INTELIGENTE;\n\/\n/);
  assert.match(script, /FERIAS = 1, DEPOSITO = 2, ACENTOS = 4/);
});

test('carga de cadastro em uso: lojas com brigada opcional, status e fallback por CPF', () => {
  const c = cadastro(packageBody);
  assert.match(c, /LEFT JOIN SGN_BRIGADA_INCENDIO b ON b\.loja_id = l\.loja_id/);
  assert.doesNotMatch(c, /SGN_ESC_LOJA_SEQ\.nextval/i);
  assert.match(c, /a\.codsituacao/i);
  assert.match(c, /v_reg_func\.status := rec1\.codsituacao;/i);
  assert.match(c, /a\.status = v_reg_func\.status/i);
  assert.match(c, /where cpf = rec1\.cpf_func\s[\s\S]*?order by escfunc_id desc/i);
  assert.match(c, /dt_hr_incl, dt_demiss, codfilial, cpf, status\)/i);
});

test('preparo SQL preserva contas e cria somente os metadados de origem necessarios', () => {
  assert.match(prepare, /ORIGEM_USUARIO_ID/);
  assert.match(prepare, /DT_HR_ULT_SENHA_ORIGEM/);
  assert.doesNotMatch(prepare, /\b(delete|truncate|drop)\b/i);
  assert.doesNotMatch(prepare, /AUTH_VERSION/);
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

test('limpeza de orfaos do RM: script parte do corpo em uso e so acrescenta a limpeza', () => {
  const corpoEmUso = emUso.slice(emUso.indexOf('package body PK_ESCALA_INTELIGENTE is'));
  const corpoOrfaos = scriptOrfaos.slice(scriptOrfaos.indexOf('create or replace package body') + 'create or replace '.length,
    scriptOrfaos.indexOf('end PK_ESCALA_INTELIGENTE;\n/\n') + 'end PK_ESCALA_INTELIGENTE;\n'.length);
  assert.equal(semReadmissao(semLimpezaOrfaos(corpoOrfaos)), corpoEmUso);
  assert.ok(limpeza(scriptOrfaos).length > 1000);
  assert.equal(limpeza(scriptOrfaos), limpeza(packageBody));
  assert.equal(limpeza(script), limpeza(packageBody));
  assert.match(scriptOrfaos, /whenever sqlerror exit failure rollback/);
  assert.match(scriptOrfaos, /FERIAS = 1, DEPOSITO = 2, ACENTOS = 4/);
});

test('limpeza de orfaos do RM so exclui sem historico e tem travas de volume', () => {
  const l = limpeza(packageBody);
  assert.match(l, /if v_total_rm < c_minimo_rm then/);
  assert.match(l, /if v_total_orfaos > c_maximo_orfaos then/);
  for (const tabela of ['SGN_ESC_PROG', 'SGN_ESC_RM_ENVIO', 'SGN_ESC_RM_LOG', 'SGN_ESC_EVENTO', 'SGN_ESC_FIXO_ESCALA',
    'SGN_ESC_PENDENCIA_FUNC', 'SGN_ESC_REGIME_FUNC', 'SGN_ESC_HORARIO_BASE_MES', 'SGN_ESC_TRANSFER_SUB',
    'SGN_ESC_SIM_12X36', 'SGN_ESC_V2_OPERACAO', 'SGN_ESC_V2_SESSAO_REV']) {
    assert.match(l, new RegExp(`exists \\(select 1 from ESCALAINT\\.${tabela} x where x\\.escfunc_id = rec\\.escfunc_id\\)`));
  }
  assert.match(l, /if v_historico = 0 then\s+delete from ESCALAINT\.SGN_ESC_AUSENCIA/);
  assert.match(l, /set f\.status = 'D'/);
  assert.doesNotMatch(l, /delete from ESCALAINT\.SGN_ESC_(PROG|RM_|EVENTO|FIXO|PENDENCIA)/i);
  assert.match(l, /insert into ESCALAINT\.SGN_ESC_FUNC_ORFAO_RM/);
});

test('vinculo demitido no RM nao toma o cadastro de quem tem vinculo mais recente', () => {
  const condicao = readmissao(packageBody);
  assert.match(condicao, /rec1\.datademissao is null or not exists/);
  assert.match(condicao, /v\.codcoligada <> rec1\.codcoligada or v\.chapa <> rec1\.chapa/);
  assert.match(condicao, /v\.datademissao is null or v\.datademissao > rec1\.datademissao/);
  assert.equal(readmissao(script), condicao);
  assert.equal(readmissao(scriptOrfaos), condicao);
  assert.equal(readmissao(emUso), '');
});

test('script da readmissao acrescenta a mesma condicao ao corpo instalado e vem em previa', () => {
  const correcao = lerSql('corrigir_pk_escala_inteligente_readmissao_20261222.sql');
  assert.match(correcao, /c_aplicar  constant boolean := false;/);
  const declaracao = correcao.slice(correcao.indexOf('c_condicao constant'), correcao.indexOf('v_original clob;'));
  const condicao = [...declaracao.matchAll(/chr\(10\) \|\| '([^']*)'/g)].map((item) => `\n${item[1]}`).join('');
  assert.equal(condicao, readmissao(packageBody));
  assert.match(correcao, /from user_source/);
  assert.match(correcao, /compilar\(v_original\);/);
  assert.doesNotMatch(correcao, /\b(update|delete from|insert into|merge into)\b/i);
  assert.doesNotMatch(lerSql('previa_readmitidos_rm.sql'), /\b(update|delete|insert|merge)\b/i);
});
