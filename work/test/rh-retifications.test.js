const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const router = require('../src/routes/escalaRoutes');
const { trocasEntreRevisoes } = require('../src/domain/trocasFolga');

const dia = (data, programacao = 'TRB', hrEnt1 = programacao === 'TRB' ? '08:00' : null) => ({ data, programacao, hrEnt1 });
const semana = (folgas, extras = {}) => ['07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20']
  .map((d) => extras[d] || dia(`2026-12-${d}`, folgas.includes(d) ? 'F' : 'TRB'));
const pares = (trocas) => trocas.map((t) => [t.retirada?.data.slice(8) ?? null, t.incluida.data.slice(8)]);

test('troca de folga conta uma vez, com a folga retirada e a nova', () => {
  assert.deepEqual(pares(trocasEntreRevisoes(semana(['08', '16']), semana(['10', '16']))), [['08', '10']]);
  assert.deepEqual(pares(trocasEntreRevisoes(semana(['08', '16']), semana(['10', '19']))), [['08', '10'], ['16', '19']]);
});

test('troca casa primeiro folgas da mesma semana e depois o que sobrar', () => {
  assert.deepEqual(pares(trocasEntreRevisoes(semana(['08', '09', '15']), semana(['10', '17', '18']))),
    [['08', '10'], ['09', '18'], ['15', '17']]);
});

test('folga adicionada sem retirada conta como troca', () => {
  assert.deepEqual(pares(trocasEntreRevisoes(semana(['08']), semana(['08', '10']))), [[null, '10']]);
  assert.deepEqual(pares(trocasEntreRevisoes(semana(['08']), semana(['10', '17']))), [['08', '10'], [null, '17']]);
  assert.equal(trocasEntreRevisoes(semana(['08']).slice(0, 3), semana(['08', '10'])).length, 0);
});

test('horario, FDO e folga so retirada nao contam como troca', () => {
  const base = semana(['08']);
  assert.equal(trocasEntreRevisoes(base, semana(['08'], { 10: dia('2026-12-10', 'TRB', '13:00') })).length, 0);
  assert.equal(trocasEntreRevisoes(base, semana([])).length, 0);
  assert.equal(trocasEntreRevisoes(base, semana([], { 10: dia('2026-12-10', 'FDO') })).length, 0);
  assert.equal(trocasEntreRevisoes(base, base.filter((item) => item.data !== '2026-12-08')).length, 0);
  assert.equal(trocasEntreRevisoes(semana(['08']), semana([], { '08': dia('2026-12-08', 'FXF') })).length, 0);
});

const alteracao = (d, de, para, justificativa = null) => ({ data: `2026-12-${d}`, anterior: { programacao: de },
  novo: { programacao: para }, justificativa });
// Revisao 1 oficial (folga 08); tentativas 2 a 4 (09, 11 e 10) e horario; revisao 5 oficial (folga 10).
const EVENTOS = [
  { EVENTO_ID: 50, REVISAO_NOVA: 6, alteracoes: [alteracao('10', 'F', 'TRB')] },
  { EVENTO_ID: 45, REVISAO_NOVA: 5, alteracoes: [alteracao('17', 'TRB', 'TRB')] },
  { EVENTO_ID: 44, REVISAO_NOVA: 4, alteracoes: [alteracao('11', 'F', 'TRB'), alteracao('10', 'TRB', 'F', 'Consulta medica')] },
  { EVENTO_ID: 43, REVISAO_NOVA: 3, alteracoes: [alteracao('09', 'F', 'TRB'), alteracao('11', 'TRB', 'F')] },
  { EVENTO_ID: 42, REVISAO_NOVA: 2, alteracoes: [alteracao('08', 'F', 'TRB'), alteracao('09', 'TRB', 'F')] }
].map(({ alteracoes, ...row }) => ({ ...row, ESCFUNC_ID: 10, LOGIN: 'LIDER35', DT_HR_INCL: '2026-12-05T12:00:00',
  DETALHE: JSON.stringify({ alteracoes }) }));

function loadService({ vistos = [], folgasNovas = ['10', '16'], eventos = EVENTOS, evento = { EVENTO_ID: 44, MES_REF: '2026-12-01', ESCSECAO_ID: 5, ESCFUNC_ID: 10 } } = {}) {
  const statements = [];
  // O Oracle devolve so os dias em que a folga entrou ou saiu entre as duas revisoes oficializadas.
  const antes = semana(['08', '16']);
  const mudancas = semana(folgasNovas).map((novo, index) => ({ ESCFUNC_ID: 10, REVISAO: 5, ANT_REVISAO: 1, DIA: novo.data,
    PROGRAMACAO: novo.programacao, HR_ENT1: novo.hrEnt1, ANT_PROGRAMACAO: antes[index].programacao, ANT_HR_ENT1: antes[index].hrEnt1 }))
    .filter((row) => row.PROGRAMACAO !== row.ANT_PROGRAMACAO);
  const connection = {
    async execute(sql, binds) {
      statements.push({ sql, binds });
      if (/join sgn_esc_prog_dia/i.test(sql)) return { rows: mudancas };
      if (/e\.revisao_nova is not null/i.test(sql)) return { rows: eventos };
      if (/as funcionario_nome/i.test(sql)) return { rows: [{ ESCFUNC_ID: 10, REVISAO: 5, ESCSECAO_ID: 5, CHAPA: '035.0001',
        FUNCIONARIO_NOME: 'ANA', SECAO_NOME: 'Frente de Caixa', FUNCAO_NOME: 'OPERADOR',
        DT_OFICIALIZACAO: '2026-12-05T14:00:00', OPERACAO_ID: 'op1' }] };
      if (/e\.acao = 'OFICIALIZAR_ESCALA'/.test(sql)) return { rows: [{ OPERACAO_ID: 'op1', LOGIN: 'RH35', JUSTIFICATIVA: 'Geral' }] };
      if (/from sgn_esc_rh_visto v/i.test(sql)) return { rows: vistos };
      if (/select status from sgn_esc_rh_visto/i.test(sql)) return { rows: vistos };
      if (/from sgn_esc_evento\s+where evento_id/i.test(sql)) return { rows: evento ? [evento] : [] };
      return { rowsAffected: 1 };
    },
    async commit() { statements.push({ sql: 'COMMIT' }); },
    async rollback() { statements.push({ sql: 'ROLLBACK' }); }
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/rhRetificationService.js'), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    require(name) {
      if (name === '../db/oracle') return {
        withConnection: async (work) => work(connection),
        oracledb: { OUT_FORMAT_OBJECT: 1, STRING: 2 }
      };
      if (name === './escalaEventService') return {
        appendEvent: async (_connection, event) => statements.push({ sql: 'EVENT', event }), createOperationId: () => 'op' };
      return require(path.join(__dirname, '../src/services', name));
    }
  });
  return { service: module.exports, statements };
}
const LISTA = { lojaId: 35, mesRef: '2026-12-01' };
const REVISAO = { lojaId: 35, items: [{ eventoId: 44, dia: '2026-12-10' }], actor: { sub: 7, login: 'RH35' } };

test('fila do RH mostra uma retificacao por troca, sem as tentativas', async () => {
  const { service, statements } = loadService();
  const { rows, summary } = await service.listRetifications({ ...LISTA, search: 'Ana' });
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...summary }, { total: 1, pendentes: 1, conferidas: 0, contestadas: 0, conferidas_hoje: 0 });
  assert.equal(rows[0].eventoId, 44);
  assert.equal(rows[0].dia, '2026-12-10');
  assert.equal(rows[0].retirada.data, '2026-12-08');
  assert.equal(rows[0].incluida.data, '2026-12-10');
  assert.equal(rows[0].autor, 'LIDER35');
  assert.equal(rows[0].oficializador, 'RH35');
  assert.equal(rows[0].justificativa, 'Consulta medica');
  assert.match(statements[0].sql, /posicao = ant_posicao \+ 1/);
  assert.match(statements[0].sql, /nvl\(p\.oficializada, 0\) = 1/);
  assert.equal((await service.listRetifications({ ...LISTA, search: 'Outro' })).summary.total, 0);
  assert.equal((await service.listRetifications({ ...LISTA, escsecaoId: 6 })).summary.total, 0);
  assert.equal((await service.listRetifications({ ...LISTA, offset: 1 })).rows.length, 0);
});

test('visto gravado tira a troca dos pendentes', async () => {
  const { service } = loadService({ vistos: [{ EVENTO_ID: 44, DIA: '2026-12-10', STATUS: 'CONFERIDO', VISTO_HOJE: 1 }] });
  const { rows, summary } = await service.listRetifications(LISTA);
  assert.equal(rows.length, 0);
  assert.equal(summary.conferidas_hoje, 1);
  assert.equal((await service.listRetifications({ ...LISTA, status: 'CONFERIDO', conferidasHoje: true })).rows.length, 1);
});

test('troca sem edicao registrada entra no total e nao fica pendente', async () => {
  const { service } = loadService({ eventos: [] });
  const { rows, summary } = await service.listRetifications({ ...LISTA, status: 'TODOS' });
  assert.equal(rows[0].status, 'SEM_REGISTRO');
  assert.equal(rows[0].eventoId, null);
  assert.equal(summary.total, 1);
  assert.equal(summary.pendentes, 0);
});

test('folga adicionada aparece na fila e aceita visto', async () => {
  const opcoes = { folgasNovas: ['08', '10', '16'] };
  const { rows, summary } = await loadService(opcoes).service.listRetifications(LISTA);
  assert.equal(summary.pendentes, 1);
  assert.equal(rows[0].retirada, null);
  assert.equal(rows[0].dia, '2026-12-10');
  assert.equal(rows[0].eventoId, 44);
  const { service, statements } = loadService(opcoes);
  await service.reviewRetifications({ ...REVISAO, status: 'CONTESTADO', motivo: 'OUTRO' });
  assert.equal(statements.find((item) => item.sql === 'EVENT').event.detalhe.folgaRetirada, null);
});

test('contestacao grava visto e evento para o lider na mesma transacao', async () => {
  const { service, statements } = loadService();
  const result = await service.reviewRetifications({ ...REVISAO, status: 'CONTESTADO', motivo: 'INTERJORNADA', observacao: 'Conferir descanso' });
  assert.equal(result.reviewed, 1);
  assert.equal(statements.filter((item) => item.sql === 'COMMIT').length, 1);
  assert.equal(statements.filter((item) => item.sql === 'EVENT').length, 1);
  assert.equal(statements.find((item) => item.sql === 'EVENT').event.detalhe.folgaRetirada, '2026-12-08');
  assert.equal(statements.find((item) => /insert into sgn_esc_rh_visto/i.test(item.sql)).binds.revisorLogin, 'RH35');
});

test('visto recusa troca ja analisada, tentativa intermediaria e evento de outra loja', async () => {
  const casos = [
    [loadService({ vistos: [{ STATUS: 'CONFERIDO' }] }), REVISAO, /ja foi analisada/],
    [loadService(), { ...REVISAO, items: [{ eventoId: 44, dia: '2026-12-11' }] }, /nao encontrada/],
    [loadService({ evento: null }), REVISAO, /nao encontrada/]
  ];
  for (const [{ service, statements }, payload, esperado] of casos) {
    await assert.rejects(service.reviewRetifications({ ...payload, status: 'CONFERIDO' }), esperado);
    assert.ok(statements.some((item) => item.sql === 'ROLLBACK'));
    assert.ok(!statements.some((item) => item.sql === 'COMMIT'));
    assert.ok(!statements.some((item) => /insert into sgn_esc_rh_visto/i.test(item.sql)));
  }
});

test('RH queue endpoints reject non-RH profiles', () => {
  for (const method of ['get', 'post']) {
    const route = router.stack.find((layer) => layer.route?.path === (method === 'get' ? '/retificacoes-rh' : '/retificacoes-rh/conferir')
      && layer.route.methods[method]).route;
    const guard = route.stack[0].handle;
    let nextCalled = false;
    const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    guard({ user: { perfil: 'LIDER' } }, response, () => { nextCalled = true; });
    assert.equal(response.code, 403);
    assert.equal(nextCalled, false);
    guard({ user: { perfil: 'RH' } }, response, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }
});
