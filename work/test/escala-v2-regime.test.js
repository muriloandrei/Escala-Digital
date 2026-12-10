const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const db = require('../src/db/oracle');
const catalogService = require('../src/services/catalogService');
const escalaEventService = require('../src/services/escalaEventService');
const auditService = require('../src/services/auditService');
const monthlyReleaseService = require('../src/services/monthlyReleaseService');
const workRegimeService = require('../src/services/workRegimeService');
const funcionariosService = require('../src/services/escalaV2FuncionariosService');
const router = require('../src/routes/v2/v2Routes');

const MES = '2099-01-01';
const USER = { sub: 7, login: 'teste' };
const PLANTAO = { hrEnt1: '07:00', hrSai1: '13:00', hrEnt2: '14:00', hrSai2: '19:00' };
const HORAS = { HR_ENT1: '07:00', HR_SAI1: '13:00', HR_ENT2: '14:00', HR_SAI2: '19:00' };

// Conexao falsa: responde por padrao de SQL.
function conexao({ regimeMisto = 1, colunaAusente = false, oficializadas = {}, rascunhos = {}, regimes = [] } = {}) {
  const registro = { sqls: [], inserts: [], commits: 0, rollbacks: 0 };
  return {
    registro,
    async execute(sql, binds = {}) {
      registro.sqls.push(sql);
      if (/select regime_misto_habilitado from sgn_esc_loja/.test(sql)) {
        if (colunaAusente) throw Object.assign(new Error('ORA-00904: "REGIME_MISTO_HABILITADO": invalid identifier'), { errorNum: 904 });
        return { rows: [{ REGIME_MISTO_HABILITADO: regimeMisto }] };
      }
      if (/from sgn_esc_regime_func r/.test(sql)) return { rows: regimes };
      if (/from sgn_esc_funcionario/.test(sql)) return { rows: [{ ESCFUNC_ID: binds.escfuncId, CHAPA: 'C1', ESCSECAO_ID: 5, DT_DEMISS: null }] };
      if (/as rascunho/.test(sql)) {
        return { rows: [{ OFICIALIZADA: oficializadas[binds.escfuncId] ? 1 : 0, RASCUNHO: rascunhos[binds.escfuncId] ? 1 : 0 }] };
      }
      if (/select count\(\*\) total from sgn_esc_prog/.test(sql)) return { rows: [{ TOTAL: oficializadas[binds.escfuncId] ? 1 : 0 }] };
      if (/insert into sgn_esc_regime_func/.test(sql)) { registro.inserts.push({ sql, binds }); return { rowsAffected: 1 }; }
      return { rows: [], rowsAffected: 1 };
    },
    async commit() { registro.commits += 1; },
    async rollback() { registro.rollbacks += 1; }
  };
}

async function comStubs(stubs, fn) {
  const originais = stubs.map(([obj, nome]) => [obj, nome, obj[nome]]);
  stubs.forEach(([obj, nome, valor]) => { obj[nome] = valor; });
  try {
    return await fn();
  } finally {
    originais.forEach(([obj, nome, valor]) => { obj[nome] = valor; });
  }
}

test('regime so vale com o recurso da loja ligado e so le configuracoes da v2', async () => {
  const desligada = conexao({ regimeMisto: 0 });
  assert.equal((await workRegimeService.listEffective(desligada, { lojaId: 10, mesRef: MES })).size, 0);
  assert.equal(desligada.registro.sqls.some((sql) => /sgn_esc_regime_func/.test(sql)), false);

  const semColuna = conexao({ colunaAusente: true });
  assert.equal((await workRegimeService.listEffective(semColuna, { lojaId: 10, mesRef: MES })).size, 0);

  const ligada = conexao({ regimes: [{ ESCFUNC_ID: 3, REGIME: '12X36', DT_ANCORA: '2099-01-02' }] });
  const mapa = await workRegimeService.listEffective(ligada, { lojaId: 10, mesRef: MES });
  assert.equal(mapa.get(3).REGIME, '12X36');
  assert.match(ligada.registro.sqls.find((sql) => /sgn_esc_regime_func r/.test(sql)), /r\.origem = 'V2'/);
});

test('configurar grava com ORIGEM V2 e evento, e recusa loja desligada, oficializada e plantao invalido', async () => {
  const eventos = [];
  await comStubs([[escalaEventService, 'appendEvent', async (_conn, evento) => { eventos.push(evento); }]], async () => {
    const ok = conexao();
    const resultado = await workRegimeService.configurarComConnection(ok, { lojaId: 10, escfuncId: 1, mesInicio: MES,
      regime: '12X36', dtAncora: '2099-01-02', horas: HORAS, actor: USER });
    assert.equal(resultado.regime, '12X36');
    assert.match(ok.registro.inserts[0].sql, /'V2'\)/);
    assert.equal(ok.registro.inserts[0].binds.hrSai2, '19:00');
    assert.equal(eventos[0].acao, 'CONFIGURAR_REGIME');
    assert.equal(ok.registro.commits, 0, 'quem chama faz o commit');

    await assert.rejects(workRegimeService.configurarComConnection(conexao({ regimeMisto: 0 }), { lojaId: 10, escfuncId: 1,
      mesInicio: MES, regime: '5X2', actor: USER }), /nao habilitado/);
    await assert.rejects(workRegimeService.configurarComConnection(conexao({ oficializadas: { 1: true } }), { lojaId: 10, escfuncId: 1,
      mesInicio: MES, regime: '5X2', actor: USER }), /oficializadas/);
    await assert.rejects(workRegimeService.configurarComConnection(conexao(), { lojaId: 10, escfuncId: 1, mesInicio: MES,
      regime: '12X36', dtAncora: '2099-01-02', horas: { ...HORAS, HR_SAI2: '17:00' }, actor: USER }), (error) => error.statusCode === 422);
  });
});

const pessoa = (id, extra = {}) => ({ ESCFUNC_ID: id, NOME: `Pessoa ${id}`, CHAPA: `C${id}`, ESCSECAO_ID: 5, STATUS: 'A',
  REGIME_ESCALA: '5X2', FUNCAO_DESCR: 'OPERADOR', ...extra });
const FUNCIONARIOS = [
  pessoa(1),
  pessoa(2, { FUNCAO_DESCR: 'MENOR APRENDIZ' }),
  pessoa(3, { DT_DEMISS: '2099-01-20' }),
  pessoa(4, { REGIME_ESCALA: '12X36', DT_ANCORA_12X36: '2099-01-02', ...HORAS }),
  pessoa(5),
  pessoa(6)
];

async function cenario(opcoes, fn) {
  const connection = conexao(opcoes);
  const configurados = [];
  const resets = [];
  const auditorias = [];
  await comStubs([
    [db, 'withConnection', async (callback) => callback(connection)],
    [catalogService, 'listFuncionariosByLoja', async () => FUNCIONARIOS],
    [workRegimeService, 'configurarComConnection', async (_conn, args) => { configurados.push(args); return { regime: args.regime }; }],
    [monthlyReleaseService, 'resetarEscalaSecao', async (args) => {
      resets.push(args);
      if (opcoes.falhaReset) throw Object.assign(new Error('Escala oficializada nao pode ser resetada.'), { statusCode: 422 });
      return { resetada: true, funcionarios: args.escfuncIds.length };
    }],
    [auditService, 'registerAudit', async (item) => { auditorias.push(item); return {}; }]
  ], () => fn({ connection, configurados, resets, auditorias }));
}

const PEDIDO = { lojaId: 10, mesRef: MES, escsecaoId: 5, escfuncIds: [6, 5, 4, 3, 2, 1], regime: '12X36', dtAncora: '2099-01-02',
  horario: PLANTAO, user: USER };

test('previa do regime: aprendiz, desligado, mesmo regime e oficializada ficam de fora; rascunho e avisado', async () => {
  await cenario({ oficializadas: { 6: true }, rascunhos: { 1: true } }, async ({ configurados }) => {
    const previa = await funcionariosService.previaRegime(PEDIDO);
    const porId = Object.fromEntries(previa.itens.map((item) => [item.escfuncId, item]));
    assert.equal(porId[1].situacao, 'APLICAR');
    assert.equal(porId[1].possuiRascunho, true);
    assert.match(porId[2].motivo, /Aprendiz/);
    assert.match(porId[3].motivo, /desligado/);
    assert.equal(porId[4].situacao, 'SEM_MUDANCA');
    assert.equal(porId[5].situacao, 'APLICAR');
    assert.match(porId[6].motivo, /oficializada/);
    assert.deepEqual(previa.totais, { afetados: 2, comRascunho: 1, bloqueados: 3, semMudanca: 1 });
    assert.equal(configurados.length, 0);
  });
});

test('previa recusa loja sem regime misto e plantao fora da regra', async () => {
  await cenario({ regimeMisto: 0 }, async () => {
    await assert.rejects(funcionariosService.previaRegime(PEDIDO), (error) => error.codigo === 'REGIME_MISTO_DESLIGADO');
  });
  await cenario({}, async () => {
    await assert.rejects(funcionariosService.previaRegime({ ...PEDIDO, horario: { ...PLANTAO, hrSai2: '18:00' } }),
      (error) => error.statusCode === 422);
    await assert.rejects(funcionariosService.previaRegime({ ...PEDIDO, dtAncora: null }), (error) => error.statusCode === 422);
  });
});

test('aplicar grava numa transacao e so regera, se pedido, quem tinha rascunho', async () => {
  await cenario({ rascunhos: { 1: true } }, async ({ connection, configurados, resets, auditorias }) => {
    const resultado = await funcionariosService.aplicarRegime({ ...PEDIDO, escfuncIds: [5, 1], regerar: true });
    assert.equal(connection.registro.commits, 1);
    assert.deepEqual(configurados.map((item) => item.escfuncId), [1, 5]);
    assert.ok(configurados.every((item) => item.operacaoId === resultado.operacaoId && item.mesInicio === MES));
    assert.deepEqual(resets.map((item) => item.escfuncIds), [[1]]);
    assert.deepEqual(resultado.regeracao, { ok: true, funcionarios: 1, motivo: null });
    assert.deepEqual(auditorias.map((item) => item.action), ['CONFIGURAR_REGIME', 'CONFIGURAR_REGIME', 'RESETAR_ESCALA_SECAO']);
  });
  await cenario({ rascunhos: { 1: true } }, async ({ resets }) => {
    const resultado = await funcionariosService.aplicarRegime({ ...PEDIDO, escfuncIds: [1] });
    assert.equal(resets.length, 0);
    assert.equal(resultado.regeracao, null);
    assert.equal(resultado.totais.comRascunho, 1);
  });
});

test('falha na regeracao nao desfaz o regime gravado e volta no resultado', async () => {
  await cenario({ rascunhos: { 1: true }, falhaReset: true }, async ({ connection, configurados }) => {
    const resultado = await funcionariosService.aplicarRegime({ ...PEDIDO, escfuncIds: [1], regerar: true });
    assert.equal(connection.registro.commits, 1);
    assert.equal(configurados.length, 1);
    assert.equal(resultado.regeracao.ok, false);
    assert.match(resultado.regeracao.motivo, /oficializada/);
  });
});

test('rotas de regime exigem loja e edicao da v2; a chave da loja e so de ADMIN', () => {
  for (const rota of ['/escala/funcionarios/regime/previa', '/escala/funcionarios/regime']) {
    const layer = router.stack.find((item) => item.route?.path === rota && item.route.methods.post);
    assert.ok(layer, rota);
    const pilha = layer.route.stack.map((item) => item.handle.name);
    assert.deepEqual(pilha.slice(0, 2), ['resolveLojaRequest', 'requireLojaAccess'], rota);
    assert.equal(pilha.length, 4, rota);
  }
  const chave = router.stack.find((item) => item.route?.path === '/regime-misto/:lojaId' && item.route.methods.put);
  assert.equal(chave.route.stack[0].handle.name, 'requireAdmin');
});
