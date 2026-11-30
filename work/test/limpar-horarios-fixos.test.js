const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { _private: { prepararDiasSemHorariosFixos } } = require('../src/services/escalaService');

const fixo = {
  ESCFIXO_ID: 5, ESCFUNC_ID: 10, DT: '2026-12-02', PROGRAMACAO: 'TRB',
  HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:34',
  JORNADA_MINUTOS: 504, INTERVALO_MINUTOS: 70
};

test('limpeza preserva horario existente e materializa fixo ainda sem dia', () => {
  const existing = { ...fixo, JORNADA_MINUTOS: 504, JUSTIFICATIVA: 'Ajuste validado' };
  const preserved = prepararDiasSemHorariosFixos([existing], [fixo], '2026-12-01');
  assert.equal(preserved.length, 1);
  assert.equal(preserved[0].programacao, 'TRB');
  assert.equal(preserved[0].hrSai2, '17:34');
  assert.equal(preserved[0].justificativa, 'Ajuste validado');
  const added = prepararDiasSemHorariosFixos([], [fixo], '2026-12-01');
  assert.equal(added.length, 1);
  assert.equal(added[0].jornadaMinutos, 504);
});

test('limpeza preserva edicao manual e converte folga fixa em folga comum', () => {
  const original = [{ ...fixo, PROGRAMACAO: 'F', HR_ENT1: 'F' }];
  const preserved = prepararDiasSemHorariosFixos(original, [fixo], '2026-12-01');
  assert.equal(preserved[0].programacao, 'F');
  assert.equal(original[0].PROGRAMACAO, 'F');
  const folgaFixa = { ...fixo, PROGRAMACAO: 'FXF', HR_ENT1: 'FXF', HR_SAI1: 'FXF', HR_ENT2: 'FXF', HR_SAI2: 'FXF' };
  assert.equal(prepararDiasSemHorariosFixos([folgaFixa], [folgaFixa], '2026-12-01')[0].programacao, 'F');
  assert.equal(prepararDiasSemHorariosFixos([], [folgaFixa], '2026-12-01')[0].programacao, 'F');
  assert.equal(prepararDiasSemHorariosFixos([], [{ ...fixo, DT: '2026-11-29' }], '2026-12-01').length, 0);
});

test('limpeza grava revisao e inativa fixo na mesma transacao', async () => {
  const filename = path.join(__dirname, '../src/services/escalaService.js');
  const serviceRequire = createRequire(filename);
  const statements = [];
  const saves = [];
  const events = [];
  let affected = 1;
  let fixedRows = [fixo];
  const connection = {
    async execute(sql) {
      statements.push(sql);
      if (/select escfixo_id, escfunc_id, dt, programacao/i.test(sql)) return { rows: fixedRows };
      if (/update sgn_esc_fixo_escala set status = 'I'/i.test(sql)) return { rowsAffected: affected };
      return { rows: [] };
    },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); }
  };
  const mod = { exports: {} };
  const context = vm.createContext({ module: mod, console, saves, require: (name) => {
    if (name === '../db/oracle') return { withConnection: (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } };
    if (name === './escalaEventService') return { createOperationId: () => 'clear-test', appendEvent: async (_db, event) => events.push(event) };
    return serviceRequire(name);
  } });
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context);
  context.currentDays = [];
  vm.runInContext(`lockFuncionariosEscala = async () => new Map();
    getEscalaFuncionarioAtualComConnection = async () => ({
      revisao: 4, header: { ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, CHAPA: '001.0010' }, dias: currentDays
    });
    saveEscalasFuncionariosRevisionComConnection = async (_connection, payload) => {
      saves.push(payload); return [{ revisao: 5 }];
    };`, context);
  const input = { lojaId: 1, mesRef: '2026-12-01', escsecaoId: 20, actor: { perfil: 'ADMIN' } };
  const result = await mod.exports.limparHorariosFixosSecao(input);
  assert.equal(result.fixos, 1);
  assert.equal(result.revisoes, 1);
  assert.ok(statements.some((sql) => /programacao in \('TRB', 'FXF'\)/i.test(sql)));
  assert.equal(saves[0].funcionarios[0].dias[0].hrEnt1, '08:00');
  assert.equal(saves[0].funcionarios[0].revisaoBase, 4);
  assert.equal(events.at(-1).acao, 'LIMPAR_HORARIOS_FIXOS_SECAO');
  assert.ok(statements.findIndex((sql) => /for update wait 5/i.test(sql))
    < statements.findIndex((sql) => /update sgn_esc_fixo_escala set status = 'I'/i.test(sql)));
  assert.equal(statements.at(-1), 'COMMIT');
  statements.length = 0;
  affected = 0;
  await assert.rejects(mod.exports.limparHorariosFixosSecao(input), /mudou durante a limpeza/);
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.equal(statements.includes('COMMIT'), false);

  statements.length = 0;
  affected = 1;
  context.currentDays = [fixo];
  const unchanged = await mod.exports.limparHorariosFixosSecao(input);
  assert.equal(unchanged.revisoes, 0);
  assert.equal(saves.length, 2);
  assert.equal(statements.at(-1), 'COMMIT');

  fixedRows = [{ ...fixo, PROGRAMACAO: 'FXF', HR_ENT1: 'FXF', HR_SAI1: 'FXF', HR_ENT2: 'FXF', HR_SAI2: 'FXF' }];
  context.currentDays = fixedRows;
  const rest = await mod.exports.limparHorariosFixosSecao(input);
  assert.equal(rest.revisoes, 1);
  assert.equal(saves[2].funcionarios[0].dias[0].programacao, 'F');

  vm.runInContext('getEscalaFuncionarioAtualComConnection = async () => null;', context);
  const orphan = await mod.exports.limparHorariosFixosSecao(input);
  assert.equal(orphan.fixos, 1);
  assert.equal(orphan.semEscala, 1);
  assert.equal(orphan.revisoes, 0);
  assert.equal(saves.length, 3);
  assert.equal(statements.at(-1), 'COMMIT');
});
