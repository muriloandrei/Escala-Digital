const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/autoOficializacaoService');
const monthlyReleaseService = require('../src/services/monthlyReleaseService');
const script = require('../scripts/fechamento-mensal');

const { classificarSecao } = service._private;

function secaoPronta(extra = {}) {
  return { escsecaoId: 10, secao: 'Frente de Caixa', completa: true, oficializada: false, criticasBloqueantes: 0,
    previstos: 30, preenchidos: 30, escfuncIds: [1, 2], diasPendentes: [], ...extra };
}

function criarDeps({ secoes = [secaoPronta()], habilitada = true, cobre = true, v2 = true, lojasPiloto = [1],
  reservados = new Set(), oficializar, requisitos = { errors: [] } } = {}) {
  const chamadas = { reservar: [], concluir: [], oficializar: [], progresso: [] };
  let proximoId = 1;
  const deps = {
    v2Habilitada: () => v2,
    v2PilotoService: { lojasComRecurso: async (recurso) => (recurso === 'AUTO_OFICIALIZAR' ? lojasPiloto : []) },
    worker: { cobreLoja: () => cobre },
    officializationService: { getProgress: async (args) => { chamadas.progresso.push(args); return { habilitada, secoes }; } },
    rmIntegrationService: { validarPreRequisitosRm: async () => requisitos },
    escalaService: { oficializarEscala: async (args) => {
      chamadas.oficializar.push(args);
      if (oficializar) return oficializar(args);
      return { affectedRows: args.escfuncIds.length, revisao: 3, operacaoId: 'op-1', statusRm: { PENDENTE: 2 } };
    } },
    reservar: async (args) => {
      chamadas.reservar.push(args);
      const chave = `${args.lojaId}|${args.mesRef}|${args.escsecaoId}`;
      if (reservados.has(chave)) return null;
      reservados.add(chave);
      return proximoId++;
    },
    concluir: async (execucaoId, status, detalhe) => { chamadas.concluir.push({ execucaoId, status, detalhe }); }
  };
  return { deps, chamadas, reservados };
}

test('fechamento classifies sections without relaxing any rule', () => {
  assert.equal(classificarSecao(secaoPronta()).status, 'OFICIALIZAR');
  assert.equal(classificarSecao(secaoPronta({ oficializada: true })).status, 'SEM_ALTERACAO');
  const incompleta = classificarSecao(secaoPronta({ completa: false, preenchidos: 27 }));
  assert.equal(incompleta.status, 'PENDENTE_CRITICA');
  assert.match(incompleta.motivo, /3 dia\(s\) sem programacao/);
  assert.equal(classificarSecao(secaoPronta({ completa: false, previstos: 0, preenchidos: 0 })).status, 'PENDENTE_CRITICA');
  const critica = classificarSecao(secaoPronta({ criticasBloqueantes: 2 }));
  assert.equal(critica.status, 'PENDENTE_CRITICA');
  assert.match(critica.motivo, /2 critica/);
  assert.equal(classificarSecao(secaoPronta({ escfuncIds: [] })).status, 'PENDENTE_CRITICA');
});

test('fechamento preview writes nothing and does not officialize', async () => {
  const { deps, chamadas } = criarDeps({ secoes: [secaoPronta(), secaoPronta({ escsecaoId: 11, criticasBloqueantes: 1 })] });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', deps });
  assert.equal(resultado.aplicar, false);
  assert.deepEqual(resultado.lojas[0].secoes.map((secao) => secao.previsto), ['OFICIALIZAR', 'PENDENTE_CRITICA']);
  assert.equal(chamadas.reservar.length, 0);
  assert.equal(chamadas.oficializar.length, 0);
  assert.equal(chamadas.concluir.length, 0);
});

test('fechamento officializes ready sections as SISTEMA and leaves the rest pending', async () => {
  const { deps, chamadas } = criarDeps({ secoes: [
    secaoPronta(),
    secaoPronta({ escsecaoId: 11, secao: 'Acougue', completa: false, preenchidos: 20 }),
    secaoPronta({ escsecaoId: 12, secao: 'Padaria', oficializada: true })
  ] });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01',
    aplicar: true, operador: 'SISTEMA', deps });
  assert.deepEqual(chamadas.progresso, [{ lojaId: 1, mesRef: '2027-01-01' }]);
  assert.equal(chamadas.oficializar.length, 1);
  const chamada = chamadas.oficializar[0];
  assert.equal(chamada.escsecaoId, 10);
  assert.deepEqual(chamada.escfuncIds, [1, 2]);
  assert.equal(chamada.actor.login, 'SISTEMA');
  assert.equal(chamada.actor.sub, null);
  assert.equal(chamada.origem, 'SISTEMA');
  assert.equal(chamada.origemDetalhe, 'AUTO_DIA1');
  assert.deepEqual(resultado.lojas[0].secoes.map((secao) => secao.status), ['OFICIALIZADA', 'PENDENTE_CRITICA', 'SEM_ALTERACAO']);
  assert.deepEqual(chamadas.concluir.map((item) => item.status), ['OFICIALIZADA', 'PENDENTE_CRITICA', 'SEM_ALTERACAO']);
  assert.equal(chamadas.concluir[0].detalhe.operacaoId, 'op-1');
  assert.match(chamadas.concluir[1].detalhe.motivo, /10 dia\(s\)/);
});

test('fechamento run twice does not officialize or enqueue again', async () => {
  const reservados = new Set();
  const primeira = criarDeps({ reservados });
  await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps: primeira.deps });
  assert.equal(primeira.chamadas.oficializar.length, 1);
  const segunda = criarDeps({ reservados });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true,
    deps: segunda.deps });
  assert.equal(segunda.chamadas.oficializar.length, 0);
  assert.equal(segunda.chamadas.concluir.length, 0);
  assert.equal(resultado.lojas[0].secoes[0].status, 'JA_PROCESSADA');
});

test('fechamento skips stores without the active RM worker, without registering them', async () => {
  const { deps, chamadas } = criarDeps({ cobre: false });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps });
  assert.match(resultado.lojas[0].ignorada, /Worker RM/);
  assert.equal(chamadas.progresso.length, 0);
  assert.equal(chamadas.reservar.length, 0);
});

test('fechamento preview still classifies sections when the RM worker is not active', async () => {
  const { deps, chamadas } = criarDeps({ cobre: false });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', deps });
  assert.match(resultado.lojas[0].aviso, /Worker RM/);
  assert.equal(resultado.lojas[0].ignorada, undefined);
  assert.equal(resultado.lojas[0].secoes[0].previsto, 'OFICIALIZAR');
  assert.equal(chamadas.reservar.length, 0);
});

test('fechamento skips stores whose officialization is not enabled', async () => {
  const { deps, chamadas } = criarDeps({ habilitada: false });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps });
  assert.match(resultado.lojas[0].ignorada, /nao habilitada/);
  assert.equal(chamadas.reservar.length, 0);
});

test('fechamento does nothing while the v2 key is off', async () => {
  const { deps, chamadas } = criarDeps({ v2: false });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps });
  assert.match(resultado.ignorado, /ESCALA_V2_ENABLED/);
  assert.equal(chamadas.progresso.length, 0);
});

test('fechamento uses only stores with AUTO_OFICIALIZAR unless stores are given', async () => {
  const piloto = criarDeps({ lojasPiloto: [5, 7] });
  const resultado = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', deps: piloto.deps });
  assert.deepEqual(resultado.lojas.map((loja) => loja.lojaId), [5, 7]);
  const explicito = criarDeps({ lojasPiloto: [5, 7] });
  const somente = await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', lojas: [9, 9],
    deps: explicito.deps });
  assert.deepEqual(somente.lojas.map((loja) => loja.lojaId), [9]);
  await assert.rejects(() => service.executarFechamentoMensal({ mesRef: '2027-01', deps: explicito.deps }), /Competencia invalida/);
});

test('fechamento keeps a section pending when RM prerequisites fail, without officializing', async () => {
  const { deps, chamadas } = criarDeps({ requisitos: { errors: ['Funcionario 1: CPF ausente no RM.'] } });
  await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps });
  assert.equal(chamadas.oficializar.length, 0);
  assert.equal(chamadas.concluir[0].status, 'PENDENTE_CRITICA');
  assert.deepEqual(chamadas.concluir[0].detalhe.erros, ['Funcionario 1: CPF ausente no RM.']);
});

test('fechamento turns validation errors under lock into pending and unexpected ones into ERRO', async () => {
  const critica = criarDeps({ oficializar: () => {
    const error = new Error('Resolva as criticas da secao/subsecao antes de oficializar.');
    error.statusCode = 422;
    error.details = [{ message: 'Funcionario 1: 7 dias seguidos.' }, 'Funcionario 2: sem folga semanal.'];
    throw error;
  } });
  await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps: critica.deps });
  assert.equal(critica.chamadas.concluir[0].status, 'PENDENTE_CRITICA');
  assert.deepEqual(critica.chamadas.concluir[0].detalhe.erros, ['Funcionario 1: 7 dias seguidos.', 'Funcionario 2: sem folga semanal.']);

  const falha = criarDeps({ oficializar: () => { throw new Error('ORA-03113: end-of-file on communication channel'); } });
  await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps: falha.deps });
  assert.equal(falha.chamadas.concluir[0].status, 'ERRO');

  const nada = criarDeps({ oficializar: () => ({ affectedRows: 0, revisao: 2 }) });
  await service.executarFechamentoMensal({ mesRef: '2027-01-01', hojeIso: '2027-01-01', aplicar: true, deps: nada.deps });
  assert.equal(nada.chamadas.concluir[0].status, 'SEM_ALTERACAO');
});

test('day 1 closes the current month and releases the next one', () => {
  const { competenciasDoDia, resumirFechamento } = monthlyReleaseService._private;
  assert.deepEqual(competenciasDoDia(new Date(2027, 0, 1, 1, 0)), { mesAtual: '2027-01-01', mesSeguinte: '2027-02-01' });
  assert.deepEqual(competenciasDoDia(new Date(2026, 11, 1, 1, 0)), { mesAtual: '2026-12-01', mesSeguinte: '2027-01-01' });
  assert.deepEqual(resumirFechamento({ lojas: [
    { lojaId: 1, secoes: [{ status: 'OFICIALIZADA' }, { status: 'PENDENTE_CRITICA' }, { status: 'OFICIALIZADA' }] },
    { lojaId: 2, ignorada: 'Worker RM nao esta ativo', secoes: [] }
  ] }).contagem, { OFICIALIZADA: 2, PENDENTE_CRITICA: 1, LOJA_IGNORADA: 1 });
});

test('fechamento script previews by default and requires the operator to apply', async () => {
  assert.deepEqual(script.parseArgs(['--mes=2027-01', '--loja=1', '--loja=35']),
    { mesRef: '2027-01-01', apply: false, by: null, lojas: [1, 35] });
  assert.throws(() => script.parseArgs(['--mes=2027-01', '--apply']), /--apply --by/);
  assert.throws(() => script.parseArgs(['--loja=1']), /--mes/);
  const recebidos = [];
  const log = console.log;
  console.log = () => {};
  try {
    await script.run(['--mes=2027-01', '--loja=1'], { executar: async (args) => { recebidos.push(args);
      return { mesRef: args.mesRef, aplicar: args.aplicar, lojas: [{ lojaId: 1, secoes: [{ previsto: 'OFICIALIZAR' }] }] }; } });
  } finally {
    console.log = log;
  }
  assert.equal(recebidos[0].aplicar, false);
  assert.deepEqual(recebidos[0].lojas, [1]);
});
