const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadService({ dismissal = '2026-10-15', inactive = false, status = 'A', officialized = 1, days = ['2026-10-14', '2026-10-16'], failEvent = false } = {}) {
  const calls = [];
  const events = [];
  const state = { days: [...days], active: true, revision: 7 };
  const connection = {
    async execute(sql, binds) {
      calls.push({ sql, binds });
      if (/select distinct p\.escfunc_id/i.test(sql)) {
        assert.match(sql, /trunc\(f\.dt_demiss\) <= to_date\(:hojeIso/i);
        assert.match(sql, /p\.revisao = \(/i);
        if (binds.secaoPermitida0) {
          assert.match(sql, /p\.escsecao_id in \(:secaoPermitida0\)/i);
          assert.equal(binds.secaoPermitida0, 20);
        }
        assert.match(sql, /upper\(trim\(nvl\(f\.status, 'A'\)\)\) not in \('A', 'F', 'P', 'Y', 'Z'\)/i);
        const funcionarioStatus = inactive ? 'I' : status;
        const hasCut = (dismissal && dismissal <= binds.hojeIso && dismissal <= binds.periodoFim)
          || state.days.some((day) => !['A', 'F', 'P', 'Y', 'Z'].includes(funcionarioStatus) && day >= binds.hojeIso);
        return { rows: state.active && hasCut ? [{ ESCFUNC_ID: 90, FUNCIONARIO_STATUS: funcionarioStatus }] : [] };
      }
      if (/update sgn_esc_rm_envio/i.test(sql)) return { rowsAffected: 1 };
      if (/update sgn_esc_prog set ativa = 0/i.test(sql)) {
        assert.equal(binds.escfuncId, 90);
        state.active = false;
        return { rowsAffected: 1 };
      }
      throw new Error(`SQL inesperado: ${sql}`);
    },
    async commit() { calls.push({ sql: 'COMMIT' }); },
    async rollback() { calls.push({ sql: 'ROLLBACK' }); }
  };
  const module = { exports: {} };
  const context = vm.createContext({
    module, console,
    require(name) {
      if (name === '../db/oracle') return { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } };
      if (name === './escalaEventService') return {
        createOperationId: () => 'op-demissao',
        appendEvent: async (_, event) => {
          if (failEvent) throw new Error('auditoria indisponivel');
          events.push(event);
        }
      };
      if (name === '../utils/scheduleDiff') return require('../src/utils/scheduleDiff');
      if (name === '../domain/shiftValidation') return require('../src/domain/shiftValidation');
      if (name === '../domain/portariaSection') return require('../src/domain/portariaSection');
      if (name === '../domain/employeeStatus') return require('../src/domain/employeeStatus');
      if (name === '../domain/sectionRollout') return require('../src/domain/sectionRollout');
      if (name === '../domain/officializationDates') return require('../src/domain/officializationDates');
      if (name === '../domain/fixedCarry') return require('../src/domain/fixedCarry');
      if (name === '../domain/operationalPeriod') return require('../src/domain/operationalPeriod');
      if (['./catalogService', '../rules/escalaRules'].includes(name)) return {};
      throw new Error(`Dependencia inesperada: ${name}`);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8'), context);
  context.connection = connection;
  context.state = state;
  context.dismissal = dismissal;
  context.officialized = officialized;
  vm.runInContext(`
    getAtivaSql = async () => 'nvl(p.ativa, 1) = 1';
    lockFuncionariosEscala = async () => new Map([[90, dismissal]]);
    getEscalaFuncionarioAtualComConnection = async () => state.active ? ({
      revisao: state.revision,
      header: { ESCPROG_ID: 100, ESCFUNC_ID: 90, REVISAO: state.revision, OFICIALIZADA: officialized },
      dias: state.days.map((data) => ({
        ESCPROG_ID: 100, ESCFUNC_ID: 90, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
        CHAPA: '000090', OFICIALIZADA: officialized, DT: data,
        PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00',
        HR_ENT2: '13:10', HR_SAI2: '17:58'
      }))
    }) : null;
    getLatestFuncionarioRevision = async () => state.revision;
    insertEscalaOracle = async (_, payload) => {
      state.days = payload.dias.map((dia) => dia.data);
      state.revision = payload.revisao;
      connection.inserted = payload;
      return { escprogId: 101, revisao: payload.revisao };
    };
    hasProgAtivaColumn = async () => true;
  `, context);
  return { service: module.exports, connection, calls, events, state };
}

test('confirmed dismissal inactivates the entire schedule while preserving the audit history', async () => {
  const { service, connection, calls, events, state } = loadService();
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-10-01', secoesPermitidas: [20], hojeIso: '2026-10-20'
  });
  assert.equal(result.funcionarios, 1);
  assert.equal(result.dias, 2);
  assert.equal(result.oficializadas, 1);
  assert.deepEqual(Array.from(state.days), ['2026-10-14', '2026-10-16']);
  assert.equal(state.active, false);
  assert.equal(state.revision, 7);
  assert.equal(connection.inserted, undefined);
  assert.equal(events[0].acao, 'INATIVAR_ESCALA_DEMISSAO_RM');
  assert.equal(events[0].situacao, 'POS_OFICIALIZACAO');
  assert.equal(events[0].detalhe.alteracoes[0].data, '2026-10-14');
  assert.equal(events[0].detalhe.alteracoes[0].novo, null);
  assert.ok(calls.some(({ sql }) => /status = 'SUPERADO'/i.test(sql)));
  assert.equal(calls.filter(({ sql }) => sql === 'COMMIT').length, 1);

  const repeated = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-10-01', secoesPermitidas: [20], hojeIso: '2026-10-20'
  });
  assert.equal(repeated.funcionarios, 0);
  assert.equal(events.length, 1);
  assert.equal(calls.filter(({ sql }) => sql === 'COMMIT').length, 1);
});

test('RM dismissal before the period inactivates only the dismissed employee', async () => {
  const { service, connection, calls, state } = loadService({ dismissal: '2026-10-01', days: ['2026-10-05', '2026-10-06'] });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-10-01', hojeIso: '2026-10-20'
  });
  assert.equal(result.dias, 2);
  assert.equal(state.active, false);
  assert.equal(connection.inserted, undefined);
  assert.ok(calls.some(({ sql }) => /update sgn_esc_prog set ativa = 0/i.test(sql)));
  assert.ok(calls.some(({ sql }) => sql === 'COMMIT'));
});

test('RM inactive status removes only current and future days without a dismissal date', async () => {
  const { service, connection, events, state } = loadService({
    dismissal: null, inactive: true, days: ['2026-10-14', '2026-10-15', '2026-10-16']
  });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-10-01', hojeIso: '2026-10-15'
  });
  assert.equal(result.dias, 2);
  assert.equal(result.inativos, 1);
  assert.deepEqual(Array.from(state.days), ['2026-10-14']);
  assert.equal(connection.inserted.oficializada, 0);
  assert.equal(events[0].acao, 'AJUSTAR_INATIVACAO_RM');
  assert.equal(events[0].detalhe.dataInativacao, '2026-10-15');
  assert.equal(events[0].detalhe.alteracoes.length, 2);
  const repeated = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-10-01', hojeIso: '2026-10-15'
  });
  assert.equal(repeated.dias, 0);
});

test('inactive employee cannot receive new days but historical days remain valid', () => {
  const { service } = loadService();
  const validate = service._private.assertSemDiasFuturosParaInativo;
  assert.doesNotThrow(() => validate([{ data: '2026-10-14' }], 'I', '2026-10-15'));
  assert.throws(() => validate([{ data: '2026-10-15' }], 'I', '2026-10-15'),
    (error) => error.statusCode === 422 && /inativo/i.test(error.message));
  assert.doesNotThrow(() => validate([{ data: '2026-10-15' }], 'A', '2026-10-15'));
  assert.doesNotThrow(() => validate([{ data: '2026-10-15' }], 'F', '2026-10-15'));
  assert.doesNotThrow(() => validate([{ data: '2026-10-15' }], 'P', '2026-10-15'));
  assert.doesNotThrow(() => validate([{ data: '2026-10-15' }], 'Z', '2026-10-15'));
  assert.throws(() => validate([{ data: '2026-10-15' }], 'S', '2026-10-15'), /inativo/i);
});

test('vacation status F does not remove existing future schedule days', async () => {
  const { service, connection, state, calls } = loadService({
    dismissal: null, status: 'F', days: ['2026-11-02', '2026-11-03']
  });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-11-01', hojeIso: '2026-10-15'
  });
  assert.equal(result.funcionarios, 0);
  assert.deepEqual(state.days, ['2026-11-02', '2026-11-03']);
  assert.equal(calls.some(({ sql }) => /^update/i.test(sql)), false);
});

test('status P does not remove existing future schedule days', async () => {
  const { service, connection, state, calls } = loadService({
    dismissal: null, status: 'P', days: ['2026-11-02', '2026-11-03']
  });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-11-01', hojeIso: '2026-10-15'
  });
  assert.equal(result.funcionarios, 0);
  assert.deepEqual(state.days, ['2026-11-02', '2026-11-03']);
  assert.equal(calls.some(({ sql }) => /^update/i.test(sql)), false);
});

test('status Y (afastamento com retorno) does not remove existing future schedule days', async () => {
  const { service, connection, state, calls } = loadService({
    dismissal: null, status: 'Y', days: ['2026-11-02', '2026-11-03']
  });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-11-01', hojeIso: '2026-10-15'
  });
  assert.equal(result.funcionarios, 0);
  assert.deepEqual(state.days, ['2026-11-02', '2026-11-03']);
  assert.equal(calls.some(({ sql }) => /^update/i.test(sql)), false);
});

test('status Z does not remove existing future schedule days', async () => {
  const { service, connection, state, calls } = loadService({
    dismissal: null, status: 'Z', days: ['2026-11-02', '2026-11-03']
  });
  const result = await service._private.reconciliarDesligamentosComConnection(connection, {
    lojaId: 10, mesRef: '2026-11-01', hojeIso: '2026-10-15'
  });
  assert.equal(result.funcionarios, 0);
  assert.deepEqual(state.days, ['2026-11-02', '2026-11-03']);
  assert.equal(calls.some(({ sql }) => /^update/i.test(sql)), false);
});

test('future inactive header is hidden while historical days remain visible', () => {
  const { service } = loadService();
  const rows = [
    { ESCFUNC_ID: 90, FUNCIONARIO_STATUS: 'I', ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 91, FUNCIONARIO_STATUS: 'S', ESCPROGDIA_ID: 12 },
    { ESCFUNC_ID: 92, FUNCIONARIO_STATUS: 'F', ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 93, FUNCIONARIO_STATUS: 'P', ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 94, FUNCIONARIO_STATUS: 'Z', ESCPROGDIA_ID: null }
  ];
  const visible = service._private.filtrarCabecalhosInativosSemDias(rows);
  assert.deepEqual(visible.map((row) => row.ESCFUNC_ID), [91, 92, 93, 94]);
});

test('empty header from a previous section is hidden after an employee changes section', () => {
  const { service } = loadService();
  const rows = [
    { ESCFUNC_ID: 24597, ESCSECAO_ID: 4673, CADASTRO_SECAO_ID: 4678,
      FUNCIONARIO_STATUS: 'A', ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 50, ESCSECAO_ID: 4673, CADASTRO_SECAO_ID: 4673,
      FUNCIONARIO_STATUS: 'A', ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 51, ESCSECAO_ID: 4673, CADASTRO_SECAO_ID: 4678,
      FUNCIONARIO_STATUS: 'A', ESCPROGDIA_ID: 100 }
  ];
  const visible = service._private.filtrarCabecalhosInativosSemDias(rows);
  assert.deepEqual(visible.map((row) => row.ESCFUNC_ID), [50, 51]);
});

test('empty orphan header is hidden while historical days remain visible', () => {
  const { service } = loadService();
  const rows = [
    { ESCFUNC_ID: 30093, CADASTRO_ESCFUNC_ID: null, FUNCIONARIO_STATUS: null,
      ESCPROGDIA_ID: null },
    { ESCFUNC_ID: 30094, CADASTRO_ESCFUNC_ID: null, FUNCIONARIO_STATUS: null,
      ESCPROGDIA_ID: 100 },
    { ESCFUNC_ID: 30095, CADASTRO_ESCFUNC_ID: 30095, FUNCIONARIO_STATUS: 'A',
      ESCPROGDIA_ID: null }
  ];
  const visible = service._private.filtrarCabecalhosInativosSemDias(rows);
  assert.deepEqual(visible.map((row) => row.ESCFUNC_ID), [30094, 30095]);
});

test('audit failure rolls back the automatic dismissal adjustment', async () => {
  const { service, connection, calls } = loadService({ failEvent: true });
  await assert.rejects(
    service._private.reconciliarDesligamentosComConnection(connection, { lojaId: 10, mesRef: '2026-10-01' }),
    /auditoria indisponivel/
  );
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
  assert.equal(calls.some(({ sql }) => sql === 'COMMIT'), false);
});
