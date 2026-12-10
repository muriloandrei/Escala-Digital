const test = require('node:test');
const assert = require('node:assert/strict');
const { createDismissalReconciliationJob } = require('../src/services/dismissalReconciliationJob');

const silencioso = () => { const linhas = []; return { linhas, log: (linha) => linhas.push(JSON.parse(linha)) }; };

test('job desligado nao consulta nem agenda nada', async () => {
  let consultas = 0;
  const job = createDismissalReconciliationJob({ config: { enabled: false },
    service: { listarEscoposReconciliacao: async () => { consultas += 1; return []; } }, logger: silencioso() });
  assert.deepEqual(await job.runCycle(), { skipped: 'desabilitado' });
  assert.equal(job.start(), null);
  assert.equal(consultas, 0);
});

test('job reconcilia cada loja e competencia e segue mesmo com erro em uma delas', async () => {
  const logger = silencioso();
  const chamadas = [];
  const job = createDismissalReconciliationJob({ config: { enabled: true }, logger, service: {
    listarEscoposReconciliacao: async () => [
      { lojaId: 1, mesRef: '2026-11-01' }, { lojaId: 1, mesRef: '2026-12-01' }, { lojaId: 18, mesRef: '2026-12-01' }
    ],
    reconciliarDesligamentos: async (escopo) => {
      chamadas.push(escopo);
      if (escopo.lojaId === 18) throw new Error('lock');
      return escopo.mesRef === '2026-12-01' ? { funcionarios: 2, dias: 9, oficializadas: 1 } : { funcionarios: 0, dias: 0 };
    }
  } });
  const resultado = await job.runCycle();
  assert.equal(chamadas.length, 3);
  assert.deepEqual({ ...resultado }, { escopos: 3, funcionarios: 2, dias: 9, oficializadas: 1, erros: 1 });
  assert.ok(logger.linhas.some((linha) => linha.event === 'reconciliacao_desligamentos_erro' && linha.lojaId === 18));
  assert.equal(job.getStatus().ultimoResultado.erros, 1);
});

test('job nao sobrepoe ciclos no mesmo processo', async () => {
  let liberar;
  const job = createDismissalReconciliationJob({ config: { enabled: true }, logger: silencioso(), service: {
    listarEscoposReconciliacao: () => new Promise((resolve) => { liberar = () => resolve([]); }),
    reconciliarDesligamentos: async () => ({})
  } });
  const primeiro = job.runCycle();
  assert.deepEqual(await job.runCycle(), { skipped: 'ciclo_em_andamento' });
  liberar();
  assert.equal((await primeiro).escopos, 0);
});
