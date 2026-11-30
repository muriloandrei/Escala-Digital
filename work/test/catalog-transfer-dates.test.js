const test = require('node:test');
const assert = require('node:assert/strict');
const { listTransferDatesByLojaMes } = require('../src/services/catalogService');

test('transfer dates include completed scheduled and immediate subsection changes', async () => {
  let query;
  const connection = { execute: async (sql, binds) => {
    query = { sql, binds };
    return { rows: [{ ESCFUNC_ID: 42, DT_TRANSFERENCIA: '2026-11-25' }] };
  } };
  const dates = await listTransferDatesByLojaMes(1, '2026-11-01', connection);
  assert.equal(dates.get(42), '2026-11-25');
  assert.equal(query.binds.lojaId, 1);
  assert.equal(query.binds.inicio, '2026-11-01');
  assert.equal(query.binds.fim, '2026-11-29');
  assert.match(query.sql, /t\.status = 'C'/);
  assert.match(query.sql, /e\.acao = 'TRANSFERIR_SUBSECAO'/);
});
