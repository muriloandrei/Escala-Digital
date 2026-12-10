const test = require('node:test');
const assert = require('node:assert/strict');
const { createRmOutboxWorker, _private } = require('../src/services/rmOutboxWorker');

function fakeService({ pendentes = [], travados = [], fila = true, resultados = {} } = {}) {
  const calls = { recuperar: [], listar: [], processar: [] };
  return {
    calls,
    async filaWorkerDisponivel() { return fila; },
    async recuperarProcessandoTravados(args) { calls.recuperar.push(args); return travados; },
    async listPendenciasWorker(args) { calls.listar.push(args); return pendentes; },
    async processarEnvioRm(envio, options) {
      calls.processar.push({ envio, options });
      const resultado = resultados[envio.ENVIO_ID];
      if (resultado instanceof Error) throw resultado;
      return resultado || { status: 'ENVIADO' };
    }
  };
}

const silencioso = () => { const linhas = []; return { linhas, log: (linha) => linhas.push(JSON.parse(linha)) }; };

test('configuracao invalida cai no modo sombra e em limites seguros', () => {
  const cfg = _private.normalizarConfig({ enabled: true, modo: 'qualquer', lojas: [18, '0', 'x', 18], intervalMs: 5, lote: 1000 });
  assert.equal(cfg.modo, 'sombra');
  assert.deepEqual(cfg.lojas, [18]);
  assert.equal(cfg.intervalMs, 10000);
  assert.equal(cfg.lote, 100);
  assert.equal(_private.normalizarConfig({}).enabled, false);
});

test('worker desligado nao consulta nada nem cobre loja nenhuma', async () => {
  const service = fakeService();
  const worker = createRmOutboxWorker({ config: { enabled: false, modo: 'ativo' }, getRmEnabled: () => true, service, logger: silencioso() });
  assert.deepEqual(await worker.runCycle(), { skipped: 'desabilitado' });
  assert.equal(worker.start(), null);
  assert.equal(worker.cobreLoja(18), false);
  assert.equal(service.calls.listar.length, 0);
});

test('modo sombra so registra o que enviaria e nao grava nem envia', async () => {
  const logger = silencioso();
  const service = fakeService({ pendentes: [{ ENVIO_ID: 1, LOJA: 18, ESCFUNC_ID: 9, REVISAO: 3 }], travados: [{ ENVIO_ID: 2, LOJA: 18 }] });
  const worker = createRmOutboxWorker({ config: { enabled: true, modo: 'sombra', lojas: [18] }, getRmEnabled: () => true, service, logger, workerId: 'w' });
  const resultado = await worker.runCycle();
  assert.equal(resultado.pendentes, 1);
  assert.equal(resultado.travados, 1);
  assert.equal(service.calls.processar.length, 0);
  assert.equal(service.calls.recuperar[0].aplicar, false);
  assert.ok(logger.linhas.some((linha) => linha.event === 'rm_worker_sombra_enviaria' && linha.envioId === 1));
  assert.ok(logger.linhas.some((linha) => linha.event === 'rm_worker_sombra_marcaria_incerto' && linha.envioId === 2));
  assert.equal(worker.cobreLoja(18), false, 'em sombra a oficializacao continua enviando na hora');
});

test('modo ativo processa a fila com o id do worker e conta os resultados', async () => {
  const service = fakeService({
    pendentes: [{ ENVIO_ID: 1, LOJA: 18 }, { ENVIO_ID: 2, LOJA: 18 }, { ENVIO_ID: 3, LOJA: 18 }, { ENVIO_ID: 4, LOJA: 18 }],
    resultados: { 2: { status: 'PENDENTE', reagendado: true, esperaMinutos: 2 }, 3: { status: 'INCERTO' }, 4: new Error('falhou') }
  });
  const worker = createRmOutboxWorker({ config: { enabled: true, modo: 'ativo', lojas: [18], maxTentativas: 5 }, getRmEnabled: () => true, service, logger: silencioso(), workerId: 'srv:7' });
  const resultado = await worker.runCycle();
  assert.equal(resultado.enviados, 1);
  assert.equal(resultado.reagendados, 1);
  assert.equal(resultado.incertos, 1);
  assert.equal(resultado.erros, 1);
  assert.deepEqual({ ...service.calls.processar[0].options.worker }, { id: 'srv:7', maxTentativas: 5 });
  assert.equal(service.calls.recuperar[0].aplicar, true);
  assert.equal(worker.cobreLoja(18), true);
  assert.equal(worker.cobreLoja(19), false);
});

test('modo ativo sem RM habilitado nao processa: pendencias ficam na fila', async () => {
  const service = fakeService({ pendentes: [{ ENVIO_ID: 1, LOJA: 18 }] });
  const worker = createRmOutboxWorker({ config: { enabled: true, modo: 'ativo' }, getRmEnabled: () => false, service, logger: silencioso() });
  const resultado = await worker.runCycle();
  assert.equal(resultado.skipped, 'rm_desabilitado');
  assert.equal(service.calls.processar.length, 0);
});

test('sem a migration da fila o worker para e informa o motivo', async () => {
  const service = fakeService({ fila: false });
  const worker = createRmOutboxWorker({ config: { enabled: true, modo: 'ativo' }, getRmEnabled: () => true, service, logger: silencioso() });
  assert.deepEqual(await worker.runCycle(), { skipped: 'sem_migration' });
  assert.match(worker.getStatus().ultimoErro, /20261209_rm_envio_worker/);
  assert.equal(service.calls.listar.length, 0);
});

test('dois ciclos ao mesmo tempo no mesmo processo nao se sobrepoem', async () => {
  let liberar;
  const service = fakeService({ pendentes: [{ ENVIO_ID: 1, LOJA: 18 }] });
  service.processarEnvioRm = () => new Promise((resolve) => { liberar = () => resolve({ status: 'ENVIADO' }); });
  const worker = createRmOutboxWorker({ config: { enabled: true, modo: 'ativo' }, getRmEnabled: () => true, service, logger: silencioso() });
  const primeiro = worker.runCycle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await worker.runCycle(), { skipped: 'ciclo_em_andamento' });
  liberar();
  assert.equal((await primeiro).enviados, 1);
});
