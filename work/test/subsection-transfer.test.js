const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { effectiveDate } = require('../src/services/subsectionTransferService');
const { _private: { aplicarHistoricoSubsecoes, corrigirPorteiroFuncaoDivergente, filtrarLinhasForaDoEscopoAtual } } = require('../src/services/escalaService');

test('transferencia imediata preserva escala oficializada em nova revisao pendente', async () => {
  const calls = [];
  const events = [];
  let failUpdate = false;
  let pendingRows = [];
  const connection = {
    async execute(sql, binds) {
      calls.push({ sql, binds });
      if (failUpdate && /update sgn_esc_funcionario set escsubsecao_id/i.test(sql)) throw new Error('Falha de gravacao');
      if (/from sgn_esc_funcionario\s+where loja.*for update/i.test(sql)) return { rows: [{
        ESCFUNC_ID: 91, ESCSECAO_ID: 2002, ESCSUBSECAO_ID: 5,
        ESCFUNCAO_ID: 40, CHAPA: '302.0479', STATUS: 'A', DT_DEMISS: null
      }] };
      if (/from sgn_esc_subsecao/i.test(sql)) return { rows: [{ ESCSUBSECAO_ID: 6 }] };
      if (/from sgn_esc_transfer_sub/i.test(sql)) return { rows: pendingRows };
      if (/select distinct to_char\(p.mes_ref/i.test(sql)) return { rows: [{ MES_REF: '2099-11-01' }] };
      if (/from user_tab_columns/i.test(sql)) return { rows: [
        { COLUMN_NAME: 'ATIVA', DATA_TYPE: 'NUMBER' },
        { COLUMN_NAME: 'REVISAO', DATA_TYPE: 'NUMBER' },
        { COLUMN_NAME: 'OFICIALIZADA', DATA_TYPE: 'NUMBER' }
      ] };
      if (/select max\(p.revisao\)/i.test(sql)) return { rows: [{ REVISAO: 4 }] };
      if (/left join sgn_esc_prog_dia/i.test(sql)) return { rows: [{
        ESCPROG_ID: 100, ESCFUNC_ID: 91, ESCSECAO_ID: 2012, ESCFUNCAO_ID: 40,
        CHAPA: '302.0479', REVISAO: 4, OFICIALIZADA: 1,
        ESCPROGDIA_ID: 400, DT: '2099-11-09', PROGRAMACAO: 'TRB',
        HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
      }] };
      if (/select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario/i.test(sql)) return { rows: [{ ESCFUNC_ID: 91, DT_DEMISS: null, STATUS: 'A' }] };
      if (/select escfunc_id, loja, chapa, escsecao_id, escfuncao_id, status\s+from sgn_esc_funcionario/i.test(sql)) return { rows: [{
        ESCFUNC_ID: 91, LOJA: 302, CHAPA: '302.0479', ESCSECAO_ID: 2002, ESCFUNCAO_ID: 40, STATUS: 'A'
      }] };
      if (/join sgn_esc_funcao/i.test(sql)) return { rows: [{ ESCFUNC_ID: 91, FUNCAO_DESCR: 'PORTEIRO' }] };
      if (/insert into sgn_esc_prog \(/i.test(sql)) return { outBinds: { escprogId: [500] } };
      return { rows: [], rowsAffected: 1 };
    },
    async executeMany(sql, binds) { calls.push({ sql, binds }); },
    async commit() { calls.push({ sql: 'COMMIT' }); },
    async rollback() { calls.push({ sql: 'ROLLBACK' }); }
  };
  const loaded = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const dependencies = {
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, NUMBER: 2, BIND_OUT: 3 } },
    './catalogService': { getAllowedProfileKeys: async () => new Set(['528:70']) },
    './escalaEventService': { createOperationId: () => 'transfer-test', appendEvent: async (_connection, event) => events.push(event) }
  };
  vm.runInNewContext(source, {
    module: loaded, require: (name) => dependencies[name] || require(require.resolve(name, { paths: [path.join(__dirname, '../src/services')] })),
    Date, Intl, Set, Map, JSON, Number, String, Error
  });
  const result = await loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: 6, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  });
  assert.equal(result.revisaoPendente, true);
  assert.equal(result.revisoesPendentes[0].revisao, 5);
  const insert = calls.find(({ sql }) => /insert into sgn_esc_prog \(/i.test(sql));
  assert.equal(insert.binds.escsecaoId, 2002);
  assert.ok(calls.findIndex(({ sql }) => /insert into sgn_esc_prog \(/i.test(sql))
    < calls.findIndex(({ sql }) => /update sgn_esc_funcionario set escsubsecao_id/i.test(sql)));
  assert.equal(events[0].acao, 'TRANSFERIR_SUBSECAO');
  assert.equal(calls.at(-1).sql, 'COMMIT');
  calls.length = 0;
  pendingRows = [{ TRANSF_ID: 17, STATUS: 'P', TENTATIVAS: 0, MESES_GERADOS: '[]' }];
  const substituida = await loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: 6, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  });
  assert.equal(substituida.agendamentosSubstituidos[0], 17);
  assert.ok(calls.findIndex(({ sql }) => /set status = 'X'/.test(sql))
    < calls.findIndex(({ sql }) => /update sgn_esc_funcionario set escsubsecao_id/i.test(sql)));
  assert.equal(events.at(-1).detalhe.agendamentosSubstituidos[0], 17);
  assert.equal(calls.at(-1).sql, 'COMMIT');
  calls.length = 0;
  const removida = await loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: null, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  });
  assert.equal(removida.agendamentosSubstituidos[0], 17);
  assert.equal(calls.some(({ sql }) => /from sgn_esc_subsecao/i.test(sql)), false);
  assert.equal(calls.find(({ sql }) => /update sgn_esc_funcionario set escsubsecao_id/i.test(sql)).binds.destinoId, null);
  assert.equal(events.at(-1).detalhe.novo.escsubsecaoId, null);
  assert.equal(calls.at(-1).sql, 'COMMIT');
  calls.length = 0;
  failUpdate = true;
  await assert.rejects(loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: 6, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  }), /Falha de gravacao/);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
  assert.equal(calls.some(({ sql }) => sql === 'COMMIT'), false);
  calls.length = 0;
  failUpdate = false;
  pendingRows = [{ TRANSF_ID: 17, STATUS: 'F', TENTATIVAS: 1, MESES_GERADOS: '[]' }];
  await assert.rejects(loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: 6, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  }), (error) => error.statusCode === 409);
  assert.equal(calls.some(({ sql }) => /set status = 'X'/.test(sql)), false);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
  calls.length = 0;
  pendingRows = [{ TRANSF_ID: 17, STATUS: 'P', TENTATIVAS: 1, MESES_GERADOS: '[]' }];
  await assert.rejects(loaded.exports.transferirSubsecaoFuncionario({
    lojaId: 302, mesRef: '2099-11-01', escfuncId: 91, escsecaoId: 2002,
    destinoId: 6, actor: { sub: 1, perfil: 'LIDER', login: 'LIDER.FRENTE302' }
  }), (error) => error.statusCode === 409);
  assert.equal(calls.some(({ sql }) => /set status = 'X'/.test(sql)), false);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
});

test('open months hide stale operational days after a move to Deposito', () => {
  const rows = [
    { ESCFUNC_ID: 1, CADASTRO_COD_SECAO: '052.02.001', CADASTRO_SECAO_DESCR: 'Deposito' },
    { ESCFUNC_ID: 2, CADASTRO_COD_SECAO: '052.02.012', CADASTRO_SECAO_DESCR: 'Estacionamento' },
    { ESCFUNC_ID: 3, CADASTRO_COD_SECAO: '052.02.002', CADASTRO_SECAO_DESCR: 'Frente de Caixa' }
  ];
  assert.deepEqual(filtrarLinhasForaDoEscopoAtual(rows, '2099-11-01', 52).map((row) => row.ESCFUNC_ID), [2, 3]);
  assert.deepEqual(filtrarLinhasForaDoEscopoAtual(rows, '2099-11-01', 52, true).map((row) => row.ESCFUNC_ID), [1, 2, 3]);
  assert.equal(filtrarLinhasForaDoEscopoAtual(rows, '2026-10-01', 52).length, 3);
});

test('proxima semana comeca na segunda seguinte, inclusive se hoje ja for segunda', () => {
  assert.equal(effectiveDate('PROXIMA_SEMANA', '2026-10-01'), '2026-10-05');
  assert.equal(effectiveDate('PROXIMA_SEMANA', '2026-10-05'), '2026-10-12');
});

test('proximo mes usa o inicio operacional, inclusive o domingo excepcional de novembro', () => {
  assert.equal(effectiveDate('PROXIMO_MES', '2026-10-01'), '2026-11-01');
  assert.equal(effectiveDate('PROXIMO_MES', '2026-12-31'), '2027-01-04');
});

test('dias anteriores a vigencia mantem a subsecao de origem', () => {
  const rows = [
    { ESCFUNC_ID: 91, DT: '2026-10-04', ESCSUBSECAO_ID: 6 },
    { ESCFUNC_ID: 91, DT: '2026-10-05', ESCSUBSECAO_ID: 6 },
    { ESCFUNC_ID: 91, DT: '2026-10-12', ESCSUBSECAO_ID: 6 }
  ];
  aplicarHistoricoSubsecoes(rows, [
    { ESCFUNC_ID: 91, VIGENCIA: '2026-10-05', ORIGEM_ID: 5, DESTINO_ID: 6, ORIGEM_NOME: 'Caixa', DESTINO_NOME: 'Padaria Caixa' },
    { ESCFUNC_ID: 91, VIGENCIA: '2026-10-12', ORIGEM_ID: 6, DESTINO_ID: 7, ORIGEM_NOME: 'Padaria Caixa', DESTINO_NOME: 'Balcão' }
  ]);
  assert.deepEqual(rows.map((row) => row.ESCSUBSECAO_ID), [5, 6, 7]);
});

test('funcao atual diferente de Porteiro nao aparece na subsecao em mes aberto', () => {
  const catalogo = [
    { ESCFUNC_ID: 91, SECAO_DESCR: 'Frente de Caixa', FUNCAO_DESCR: 'OPERADOR DE SUPERMERCADO', ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' },
    { ESCFUNC_ID: 92, SECAO_DESCR: 'Frente de Caixa', FUNCAO_DESCR: 'PORTEIRO', ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' }
  ];
  const rows = [
    { ESCFUNC_ID: 91, ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' },
    { ESCFUNC_ID: 92, ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' }
  ];
  corrigirPorteiroFuncaoDivergente(rows, catalogo, '2099-11-01');
  assert.equal(catalogo[0].ESCSUBSECAO_ID, null);
  assert.equal(rows[0].ESCSUBSECAO_ID, null);
  assert.equal(catalogo[1].ESCSUBSECAO_ID, 6);
  assert.equal(rows[1].ESCSUBSECAO_ID, 6);
});

test('vinculo antigo no historico nao devolve outra funcao para Porteiro', () => {
  const catalogo = [{ ESCFUNC_ID: 91, SECAO_DESCR: 'Frente de Caixa', FUNCAO_DESCR: 'OPERADOR DE SUPERMERCADO', ESCSUBSECAO_ID: null, SUBSECAO_DESCR: null }];
  const rows = [{ ESCFUNC_ID: 91, ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' }];
  corrigirPorteiroFuncaoDivergente(rows, catalogo, '2099-11-01');
  assert.equal(rows[0].ESCSUBSECAO_ID, null);
});

test('mes encerrado preserva historico da subsecao', () => {
  const catalogo = [{ ESCFUNC_ID: 91, SECAO_DESCR: 'Frente de Caixa', FUNCAO_DESCR: 'OPERADOR DE SUPERMERCADO', ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' }];
  const rows = [{ ESCFUNC_ID: 91, ESCSUBSECAO_ID: 6, SUBSECAO_DESCR: 'Porteiro' }];
  corrigirPorteiroFuncaoDivergente(rows, catalogo, '2020-09-01');
  assert.equal(rows[0].ESCSUBSECAO_ID, 6);
});

test('agendamento persiste evento e nao muda o vinculo atual', async () => {
  const statements = [];
  const connection = {
    async execute(sql, binds) {
      statements.push({ sql, binds });
      if (/from sgn_esc_funcionario/i.test(sql)) return { rows: [{ ESCFUNC_ID: 91, ESCSECAO_ID: 2003, ESCSUBSECAO_ID: 5, DT_DEMISS: null }] };
      if (/from sgn_esc_subsecao/i.test(sql)) return { rows: [{ ESCSUBSECAO_ID: 6 }] };
      if (/from sgn_esc_transfer_sub/i.test(sql)) return { rows: [] };
      if (/returning transf_id/i.test(sql)) return { outBinds: { transfId: [7] } };
      return { rowsAffected: 1 };
    },
    async commit() { statements.push({ sql: 'COMMIT' }); },
    async rollback() { throw new Error('Unexpected rollback'); }
  };
  const loaded = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/subsectionTransferService.js'), 'utf8');
  const dependencies = {
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, NUMBER: 2, BIND_OUT: 3, CLOB: 4 } },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: '2026-11-02' }) },
    './catalogService': {}, './escalaService': {}, './monthlyReleaseService': {},
    './escalaEventService': { createOperationId: () => 'test-op', appendEvent: async (_connection, event) => statements.push({ sql: 'EVENT', event }) }
  };
  vm.runInNewContext(source, { module: loaded, require: (name) => dependencies[name], Intl, Date, JSON, Set });
  const result = await loaded.exports.agendar({
    lojaId: 35, escfuncId: 91, escsecaoId: 2003, destinoId: 6,
    vigencia: 'PROXIMA_SEMANA', actor: { sub: 1, login: 'lider35' }
  });
  assert.equal(result.status, 'PENDENTE');
  assert.equal(statements.some(({ sql }) => /update sgn_esc_funcionario/i.test(sql)), false);
  assert.equal(statements.find(({ sql }) => sql === 'EVENT').event.acao, 'AGENDAR_TRANSFERENCIA_SUBSECAO');
  assert.equal(statements.at(-1).sql, 'COMMIT');
});

for (const officialized of [false, true]) {
  test(`processador ${officialized ? 'recusa escala oficializada' : 'regera apenas futuro'}`, async () => {
    const calls = [];
    const connection = {
      async execute(sql, binds) {
        calls.push({ sql, binds });
        if (/from sgn_esc_transfer_sub where transf_id/i.test(sql)) return { rows: [{
          TRANSF_ID: 7, LOJA: 35, ESCFUNC_ID: 91, ESCSECAO_ID: 2003,
          ORIGEM_ID: 5, DESTINO_ID: 6, VIGENCIA: '2099-10-05',
          STATUS: 'E', TENTATIVAS: 1, USUARIO_ID: 1, LOGIN: 'lider35', MESES_GERADOS: '[]'
        }] };
        if (/user_tab_columns/i.test(sql)) return { rows: [{ TOTAL: 1 }] };
        if (/from sgn_esc_prog p/i.test(sql)) return { rows: [{ MES_REF: '2099-10-01' }] };
        return { rowsAffected: 1 };
      }
    };
    const loaded = { exports: {} };
    const source = fs.readFileSync(path.join(__dirname, '../src/services/subsectionTransferService.js'), 'utf8');
    const dependencies = {
      '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, STRING: 2, CLOB: 3 } },
      '../domain/shiftValidation': require('../src/domain/shiftValidation'),
      '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: '2026-11-02' }) },
      './catalogService': {
        listFuncionariosByLoja: async () => [{ ESCFUNC_ID: 91, ESCSECAO_ID: 2003, ESCSUBSECAO_ID: 5 }],
        updateFuncionarioEscala: async (payload) => { calls.push({ sql: 'UPDATE_CATALOG', payload }); return {}; }
      },
      './escalaService': { isEscalaSecaoOficializada: async () => officialized },
      './monthlyReleaseService': {
        gerarEscalaSecao: async (payload) => { calls.push({ sql: 'GENERATE', payload }); return { criada: true }; }
      },
      './escalaEventService': {}
    };
    vm.runInNewContext(source, { module: loaded, require: (name) => dependencies[name], Intl, Date, JSON, Set, console });
    const result = await loaded.exports._private.processOne(7);
    if (officialized) {
      assert.equal(result.status, 'FALHA');
      assert.equal(calls.some(({ sql }) => sql === 'UPDATE_CATALOG'), false);
      assert.equal(calls.some(({ sql }) => sql === 'GENERATE'), false);
    } else {
      assert.equal(result.status, 'APLICADA');
      assert.equal(calls.find(({ sql }) => sql === 'GENERATE').payload.hojeIso, '2099-10-05');
      assert.equal(calls.filter(({ sql }) => sql === 'GENERATE').length, 1);
      assert.equal(calls.some(({ sql, binds }) => /status = 'C'/.test(sql) && binds.id === 7), true);
    }
  });
}

for (const status of ['F', 'P']) {
  test(`retomada administrativa ${status === 'F' ? 'preserva progresso parcial' : 'recusa transferencia ativa'}`, async () => {
    const calls = [];
    const connection = {
      async execute(sql, binds) {
        calls.push({ sql, binds });
        if (/select transf_id, escsecao_id, origem_id/i.test(sql)) return { rows: [{
          TRANSF_ID: 7, ESCSECAO_ID: 2003, ORIGEM_ID: 5, DESTINO_ID: 6,
          VIGENCIA: '2026-10-05', STATUS: status
        }] };
        return { rowsAffected: 1 };
      },
      async commit() { calls.push({ sql: 'COMMIT' }); },
      async rollback() { calls.push({ sql: 'ROLLBACK' }); }
    };
    const loaded = { exports: {} };
    const source = fs.readFileSync(path.join(__dirname, '../src/services/subsectionTransferService.js'), 'utf8');
    const dependencies = {
      '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
      '../domain/shiftValidation': require('../src/domain/shiftValidation'),
      '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: '2026-11-02' }) },
      './catalogService': {}, './escalaService': {}, './monthlyReleaseService': {},
      './escalaEventService': { createOperationId: () => 'retry-op', appendEvent: async (_connection, event) => calls.push({ sql: 'EVENT', event }) }
    };
    vm.runInNewContext(source, { module: loaded, require: (name) => dependencies[name], Intl, Date, JSON, Set });
    const retry = () => loaded.exports.retryFailed({ lojaId: 35, escfuncId: 91, transfId: 7, actor: { sub: 1, login: 'admin' } });
    if (status === 'F') {
      assert.equal((await retry()).status, 'PENDENTE');
      assert.equal(calls.some(({ sql }) => /meses_gerados\s*=/.test(sql)), false);
      assert.equal(calls.find(({ sql }) => sql === 'EVENT').event.acao, 'RETOMAR_TRANSFERENCIA_SUBSECAO');
      assert.equal(calls.at(-1).sql, 'COMMIT');
    } else {
      await assert.rejects(retry, (error) => error.statusCode === 409);
      assert.equal(calls.some(({ sql }) => /set status = 'P'/.test(sql)), false);
      assert.equal(calls.at(-1).sql, 'ROLLBACK');
    }
  });
}
