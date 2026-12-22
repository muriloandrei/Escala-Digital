const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Loja na revisao 149; o funcionario nao tem revisao ativa no mes.
async function gerarSemRevisaoAtiva(maiorRevisaoFuncionario) {
  const inserts = [];
  const eventos = [];
  let commits = 0;
  const connection = {
    async execute(sql, binds) {
      if (/from user_tab_columns/i.test(sql)) return { rows: [
        { COLUMN_NAME: 'ATIVA', DATA_TYPE: 'NUMBER' },
        { COLUMN_NAME: 'REVISAO', DATA_TYPE: 'NUMBER' }
      ] };
      if (/select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario/i.test(sql)) {
        return { rows: [{ ESCFUNC_ID: 91, DT_DEMISS: null, DT_ADMISS: null, STATUS: 'A' }] };
      }
      if (/select escfunc_id, loja, chapa, escsecao_id, escfuncao_id, status\s+from sgn_esc_funcionario/i.test(sql)) {
        return { rows: [{ ESCFUNC_ID: 91, LOJA: 26, CHAPA: '026.0001', ESCSECAO_ID: 10, ESCFUNCAO_ID: 40, STATUS: 'A' }] };
      }
      if (/select max\(p.revisao\)/i.test(sql)) {
        if (!('escfuncId' in binds)) return { rows: [{ REVISAO: 149 }] };
        return { rows: [{ REVISAO: /ativa/i.test(sql) ? null : maiorRevisaoFuncionario }] };
      }
      if (/insert into sgn_esc_prog \(/i.test(sql)) {
        inserts.push(binds.revisao);
        return { outBinds: { escprogId: [500] } };
      }
      return { rows: [], rowsAffected: 1 };
    },
    async executeMany() {},
    async commit() { commits += 1; },
    async rollback() {}
  };
  const loaded = { exports: {} };
  const dependencies = {
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, NUMBER: 2, BIND_OUT: 3 } },
    './escalaEventService': { createOperationId: () => 'op', appendEvent: async (_connection, evento) => eventos.push(evento) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8'), {
    module: loaded, require: (name) => dependencies[name] || require(require.resolve(name, { paths: [path.join(__dirname, '../src/services')] })),
    Date, Intl, Set, Map, JSON, Number, String, Error
  });
  const [salvo] = await loaded.exports.saveEscalasBatch({
    lojaId: 26, mesRef: '2099-12-01', criarRevisao: false, acao: 'GERAR_ESCALA_SECAO',
    funcionarios: [{ escfuncId: 91, escsecaoId: 10, chapa: '026.0001', dias: [{
      data: '2099-12-10', programacao: 'TRB', hrEnt1: '08:00', hrSai1: '12:00', hrEnt2: '13:30', hrSai2: '17:54'
    }] }]
  });
  assert.deepEqual(inserts, [salvo.revisao]);
  assert.equal(eventos[0].revisaoNova, salvo.revisao);
  assert.equal(commits, 1);
  return salvo.revisao;
}

test('nova escala fica acima do historico inativo do funcionario', async () => {
  assert.equal(await gerarSemRevisaoAtiva(150), 151);
  assert.equal(await gerarSemRevisaoAtiva(149), 150);
});

test('nova escala mantem a revisao da loja quando ela esta livre', async () => {
  assert.equal(await gerarSemRevisaoAtiva(null), 149);
  assert.equal(await gerarSemRevisaoAtiva(2), 149);
});
