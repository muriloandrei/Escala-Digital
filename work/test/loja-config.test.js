const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadService({ lojas = [{ LOJA: 64, ESCLOJA_ID: 9, TODAS_SECOES_HABILITADAS: 0, OFICIALIZACAO_HABILITADA: 1 }],
  handlers = [] } = {}) {
  const statements = [];
  const operations = [];
  const connection = {
    async execute(sql, binds, options) {
      statements.push({ sql, binds, options });
      for (const [pattern, result] of handlers) {
        if (pattern.test(sql)) return typeof result === 'function' ? result(sql, binds) : result;
      }
      if (/user_tab_columns/i.test(sql)) {
        return binds.tabela === 'SGN_ESC_SECAO'
          ? { rows: [{ COLUMN_NAME: 'CODFILIAL' }, { COLUMN_NAME: 'STATUS' }] }
          : { rows: [{ COLUMN_NAME: 'USUARIO_ID' }, { COLUMN_NAME: 'ESCSECAO_ID' }, { COLUMN_NAME: 'STATUS' }] };
      }
      if (/^\s*(delete|insert)/i.test(sql)) return { rowsAffected: 1 };
      return { rows: [] };
    },
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); }
  };
  const module = { exports: {} };
  const dependencies = {
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
    './catalogService': { listLojas: async () => lojas },
    '../domain/sectionRollout': require('../src/domain/sectionRollout'),
    '../domain/parametros': require('../src/domain/parametros'),
    '../domain/employeeStatus': require('../src/domain/employeeStatus'),
    './workRegimeService': require('../src/services/workRegimeService')
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/lojaConfigService.js'), 'utf8');
  vm.runInNewContext(source, { module, require: (name) => dependencies[name] });
  return { service: module.exports, statements, operations };
}

test('motivo explica por que cada secao entra ou nao na escala', () => {
  const { motivoSecao } = loadService().service._private;
  const base = { STATUS: 'A', ATIVA_EFETIVA: 1, FUNCIONARIOS_ATIVOS: 3 };
  assert.match(motivoSecao({ ...base, COD_SECAO: '64.02.002' }, { loja: 64, todasSecoes: false }), /Ativa no cadastro do RM/);
  assert.match(motivoSecao({ ...base, STATUS: 'I', COD_SECAO: '64.03.001' }, { loja: 64, todasSecoes: true }), /Todas as seções/);
  assert.match(motivoSecao({ ...base, STATUS: 'I', ATIVA_EFETIVA: 0, COD_SECAO: '64.03.001' }, { loja: 64, todasSecoes: false }), /Ligue "Todas as seções"/);
  assert.match(motivoSecao({ ...base, STATUS: 'I', ATIVA_EFETIVA: 0, COD_SECAO: '64.02.012' }, { loja: 64, todasSecoes: true }), /Portaria/);
  assert.match(motivoSecao({ ...base, STATUS: 'I', ATIVA_EFETIVA: 0, FUNCIONARIOS_ATIVOS: 0, COD_SECAO: '64.03.001' }, { loja: 64, todasSecoes: true }), /Sem funcionários/);
  assert.match(motivoSecao({ ...base, ATIVA_EFETIVA: 0, COD_SECAO: '64.01.001' }, { loja: 64, todasSecoes: false }), /400–499 e 700–799/);
  assert.match(motivoSecao({ ...base, ATIVA_EFETIVA: 0, COD_SECAO: '410.01.001' }, { loja: 410, todasSecoes: false }), /aprendiz ativo/);
  assert.match(motivoSecao({ ...base, COD_SECAO: '410.01.001' }, { loja: 410, todasSecoes: false }), /liberada para aprendizes/);
});

test('prontidao aponta loja sem horario e lider sem secao', () => {
  const { montarProntidao } = loadService().service._private;
  const itens = montarProntidao({ catalogada: true, funcionariosAtivos: 10, secoesAtivas: 2, horariosHabilitados: 0,
    oficializacaoHabilitada: false,
    usuarios: [{ LOGIN: 'LIDER64', PERFIL: 'LIDER', STATUS: 'A', SECOES: [] }, { LOGIN: 'GERENTE64', PERFIL: 'GERENTE', STATUS: 'A', SECOES: [] }] });
  const porChave = Object.fromEntries(itens.map((item) => [item.chave, item]));
  assert.equal(porChave.funcionarios.ok, true);
  assert.equal(porChave.horarios.ok, false);
  assert.equal(porChave.lideres.ok, false);
  assert.match(porChave.lideres.texto, /LIDER64/);
  assert.equal(porChave.usuarios.ok, true);
  assert.equal(porChave.oficializacao.alerta, true);
});

test('painel usa a regra oficial de secao ativa e ignora perfis globais na lista da loja', async () => {
  const { service, statements } = loadService({ handlers: [
    [/from sgn_esc_secao s\s+where s\.codfilial/i, { rows: [
      { ESCSECAO_ID: 1, COD_SECAO: '64.02.002', DESCR: 'FRENTE DE CAIXA', STATUS: 'A', ATIVA_EFETIVA: 1, FUNCIONARIOS_ATIVOS: 8 },
      { ESCSECAO_ID: 2, COD_SECAO: '64.03.001', DESCR: 'PADARIA', STATUS: 'I', ATIVA_EFETIVA: 0, FUNCIONARIOS_ATIVOS: 4 }] }],
    [/join sgn_esc_usuario_loja/i, { rows: [
      { USUARIO_ID: 10, LOGIN: 'LIDER64', NOME: 'Lider', PERFIL: 'LIDER', STATUS: 'A' },
      { USUARIO_ID: 11, LOGIN: 'ADMIN', NOME: 'Admin', PERFIL: 'ADMIN', STATUS: 'A' }] }],
    [/from sgn_esc_usuario_secao us/i, { rows: [{ USUARIO_ID: 10, COD_SECAO: '64.02.002', DESCR: 'FRENTE DE CAIXA' }] }],
    [/upper\(perfil\) in \('ADMIN', 'CONTROLADORIA'\)/i, { rows: [{ TOTAL: 2 }] }],
    [/from sgn_esc_horario_padrao h/i, { rows: [
      { ESCHORPAD_ID: 5, DESCR: '8h24', JORNADA_MINUTOS: 504, INTERVALO_MINUTOS: 70, STATUS: 'A', TOTAL_LOJAS: 30, HABILITADO: 1 }] }],
    [/select count\(\*\) as total from sgn_esc_funcionario f/i, { rows: [{ TOTAL: 12 }] }]
  ] });
  const painel = await service.getPainelLoja(9);
  assert.equal(painel.loja.LOJA, 64);
  assert.equal(painel.loja.REGIME_12X36, false);
  const secaoSql = statements.find(({ sql }) => /from sgn_esc_secao s\s+where s\.codfilial/i.test(sql)).sql;
  assert.match(secaoSql, /todas_secoes_habilitadas/i);
  assert.equal(painel.secoes[1].MOTIVO, 'Inativa no cadastro do RM. Ligue "Todas as seções" para liberar.');
  assert.deepEqual(painel.usuarios.map((usuario) => usuario.LOGIN), ['LIDER64']);
  assert.deepEqual([...painel.usuarios[0].SECOES], ['64.02.002 · FRENTE DE CAIXA']);
  assert.equal(painel.usuariosGlobais, 2);
  assert.equal(painel.prontidao.every((item) => item.ok || item.chave === 'oficializacao'), true);
});

test('loja fora do catalogo responde 404', async () => {
  const { service } = loadService({ lojas: [] });
  await assert.rejects(service.getPainelLoja(77), (error) => error.statusCode === 404);
});

test('salvar horarios altera so a loja informada, com inclusao e remocao pontuais', async () => {
  const { service, statements, operations } = loadService({ handlers: [
    [/select eschorpad_id from sgn_esc_horario_padrao$/i, { rows: [{ ESCHORPAD_ID: 1 }, { ESCHORPAD_ID: 2 }, { ESCHORPAD_ID: 3 }] }],
    [/from sgn_esc_horpad_loja where loja = :loja/i, { rows: [{ ESCHORPAD_ID: 1 }, { ESCHORPAD_ID: 2 }] }]
  ] });
  const resultado = await service.setHorariosLoja(64, [2, 3]);
  assert.deepEqual([...resultado.incluidos], [3]);
  assert.deepEqual([...resultado.removidos], [1]);
  const writes = statements.filter(({ sql }) => /^\s*(delete|insert)/i.test(sql));
  assert.equal(writes.length, 2);
  assert.ok(writes.every(({ binds }) => binds.loja === 64));
  assert.match(writes[0].sql, /delete from sgn_esc_horpad_loja where loja = :loja and eschorpad_id = :id/);
  assert.ok(writes.every(({ options }) => options.autoCommit === false));
  assert.deepEqual(operations, ['commit']);
});

test('horario inexistente e recusado sem gravar nada', async () => {
  const { service, statements, operations } = loadService({ handlers: [
    [/select eschorpad_id from sgn_esc_horario_padrao$/i, { rows: [{ ESCHORPAD_ID: 1 }] }]
  ] });
  await assert.rejects(service.setHorariosLoja(64, [1, 99]), (error) => error.statusCode === 422 && /99/.test(error.message));
  assert.equal(statements.filter(({ sql }) => /^\s*(delete|insert)/i.test(sql)).length, 0);
  assert.deepEqual(operations, []);
});

test('falha na gravacao desfaz a troca de horarios', async () => {
  const { service, operations } = loadService({ handlers: [
    [/select eschorpad_id from sgn_esc_horario_padrao$/i, { rows: [{ ESCHORPAD_ID: 1 }, { ESCHORPAD_ID: 2 }] }],
    [/from sgn_esc_horpad_loja where loja = :loja/i, { rows: [{ ESCHORPAD_ID: 1 }] }],
    [/^\s*insert into sgn_esc_horpad_loja/i, () => { throw new Error('ORA-00001'); }]
  ] });
  await assert.rejects(service.setHorariosLoja(64, [2]), /ORA-00001/);
  assert.deepEqual(operations, ['rollback']);
});
