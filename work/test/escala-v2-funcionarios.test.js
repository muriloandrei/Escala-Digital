const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const db = require('../src/db/oracle');
const catalogService = require('../src/services/catalogService');
const sundayAlternationService = require('../src/services/sundayAlternationService');
const escalaService = require('../src/services/escalaService');
const auditService = require('../src/services/auditService');
const funcionariosService = require('../src/services/escalaV2FuncionariosService');
const router = require('../src/routes/v2/v2Routes');

const MES = '2099-01-01';
const USER = { sub: 7, login: 'teste' };
const HORARIO = { hrEnt1: '08:00', hrSai1: '12:00', hrEnt2: '13:10', hrSai2: '17:58', jornadaMinutos: 528, intervaloMinutos: 70 };
const pessoa = (id, extra = {}) => ({ ESCFUNC_ID: id, NOME: `Pessoa ${id}`, CHAPA: `C${id}`, ESCSECAO_ID: 5, STATUS: 'A',
  REGIME_ESCALA: '5X2', FUNCAO_DESCR: 'OPERADOR', HR_ENT1: '07:00', HR_SAI1: '11:00', HR_ENT2: '12:10', HR_SAI2: '16:58', ...extra });

// Troca as dependencias com banco por falsos durante um teste e devolve o que foi chamado.
async function cenario({ funcionarios, impactos = {}, falhaUpdate = null }, fn) {
  const registro = { commits: 0, rollbacks: 0, updates: [], auditorias: [] };
  const connection = { async commit() { registro.commits += 1; }, async rollback() { registro.rollbacks += 1; } };
  const originais = {
    withConnection: db.withConnection, listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    getAllowedProfileKeys: catalogService.getAllowedProfileKeys, getStoreEnabled: sundayAlternationService.getStoreEnabled,
    preview: escalaService.previewHorarioFuncionarioEscalaComConnection, update: escalaService.updateHorarioFuncionarioEscalaComConnection,
    registerAudit: auditService.registerAudit
  };
  db.withConnection = async (callback) => callback(connection);
  catalogService.listFuncionariosByLoja = async () => funcionarios;
  catalogService.getAllowedProfileKeys = async (_loja, _conn, opcoes = {}) => new Set(opcoes.apprentice ? [] : ['528:70']);
  sundayAlternationService.getStoreEnabled = async () => false;
  escalaService.previewHorarioFuncionarioEscalaComConnection = async (_conn, { escfuncId }) => ({ diasAlterados: 0, diasFixos: 0,
    possuiEscala: true, revisao: 1, oficializada: false, ...(impactos[escfuncId] || {}) });
  escalaService.updateHorarioFuncionarioEscalaComConnection = async (_conn, args) => {
    if (falhaUpdate) throw falhaUpdate;
    registro.updates.push(args);
    const id = Number(args.funcionario.ESCFUNC_ID);
    return { saved: { revisao: 2, escprogId: 100 + id }, diasAlterados: impactos[id]?.diasAlterados || 0, mesesAtualizados: [MES] };
  };
  auditService.registerAudit = async (item) => { registro.auditorias.push(item); return {}; };
  try {
    return await fn(registro);
  } finally {
    db.withConnection = originais.withConnection;
    catalogService.listFuncionariosByLoja = originais.listFuncionariosByLoja;
    catalogService.getAllowedProfileKeys = originais.getAllowedProfileKeys;
    sundayAlternationService.getStoreEnabled = originais.getStoreEnabled;
    escalaService.previewHorarioFuncionarioEscalaComConnection = originais.preview;
    escalaService.updateHorarioFuncionarioEscalaComConnection = originais.update;
    auditService.registerAudit = originais.registerAudit;
  }
}

const FUNCIONARIOS = [
  pessoa(1),
  pessoa(2, { REGIME_ESCALA: '12X36' }),
  pessoa(3, { ESCSECAO_ID: 9 }),
  pessoa(4),
  pessoa(5, { HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' }),
  pessoa(6, { STATUS: 'D', DT_DEMISS: '2026-01-10' })
];
const IMPACTOS = { 1: { diasAlterados: 12, diasFixos: 2 }, 4: { diasAlterados: 3, oficializada: true } };

test('previa separa quem muda, quem ja tem o horario e quem esta bloqueado, sem gravar', async () => {
  await cenario({ funcionarios: FUNCIONARIOS, impactos: IMPACTOS }, async (registro) => {
    const previa = await funcionariosService.previaHorario({ lojaId: 1, mesRef: MES, escsecaoId: 5,
      escfuncIds: [6, 5, 4, 3, 2, 1, 1], horario: HORARIO, user: USER });
    const porId = Object.fromEntries(previa.itens.map((item) => [item.escfuncId, item]));
    assert.deepEqual(previa.itens.map((item) => item.escfuncId), [1, 2, 3, 4, 5, 6]);
    assert.equal(porId[1].situacao, 'APLICAR');
    assert.match(porId[2].motivo, /12x36/);
    assert.match(porId[3].motivo, /fora desta secao/);
    assert.match(porId[4].motivo, /oficializada/);
    assert.equal(porId[5].situacao, 'SEM_MUDANCA');
    assert.equal(porId[6].situacao, 'BLOQUEADO');
    assert.deepEqual(previa.totais, { afetados: 1, diasAlterados: 12, diasFixosPreservados: 2, bloqueados: 4, semMudanca: 1,
      competenciasParaReoficializar: [] });
    assert.equal(previa.itens.some((item) => 'funcionario' in item), false);
    assert.equal(registro.updates.length, 0);
    assert.equal(registro.commits, 0);
  });
});

test('horario fora das jornadas da loja fica bloqueado com o motivo da regra', async () => {
  await cenario({ funcionarios: [pessoa(1)] }, async () => {
    const previa = await funcionariosService.previaHorario({ lojaId: 1, mesRef: MES, escsecaoId: 5, escfuncIds: [1],
      horario: { ...HORARIO, jornadaMinutos: 480, intervaloMinutos: 60 }, user: USER });
    assert.equal(previa.itens[0].situacao, 'BLOQUEADO');
    assert.match(previa.itens[0].motivo, /Jornada nao atribuida/);
  });
});

test('aplicar grava so os liberados numa transacao, com uma operacao e auditoria por funcionario', async () => {
  await cenario({ funcionarios: FUNCIONARIOS, impactos: IMPACTOS }, async (registro) => {
    const resultado = await funcionariosService.aplicarHorario({ lojaId: 1, mesRef: MES, escsecaoId: 5,
      escfuncIds: [1, 2, 3, 4, 5, 6], horario: HORARIO, user: USER });
    assert.equal(registro.commits, 1);
    assert.deepEqual(registro.updates.map((item) => Number(item.funcionario.ESCFUNC_ID)), [1]);
    assert.equal(registro.updates[0].acaoEvento, 'EDITAR_HORARIO_BASE_V2');
    assert.equal(registro.updates[0].operacaoId, resultado.operacaoId);
    assert.deepEqual(registro.updates[0].horario, { HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58',
      jornadaMinutos: 528, intervaloMinutos: 70 });
    assert.equal(registro.auditorias.length, 1);
    assert.equal(registro.auditorias[0].details.origem, 'V2_FUNCIONARIOS');
    assert.equal(resultado.totais.afetados, 1);
    assert.equal(resultado.itens.find((item) => item.escfuncId === 1).revisao, 2);
  });
});

test('falha no meio desfaz o lote inteiro e nao audita nada', async () => {
  await cenario({ funcionarios: FUNCIONARIOS, impactos: IMPACTOS, falhaUpdate: Object.assign(new Error('lock'), { statusCode: 409 }) },
    async (registro) => {
      await assert.rejects(funcionariosService.aplicarHorario({ lojaId: 1, mesRef: MES, escsecaoId: 5, escfuncIds: [1],
        horario: HORARIO, user: USER }), (error) => error.statusCode === 409);
      assert.equal(registro.rollbacks, 1);
      assert.equal(registro.commits, 0);
      assert.equal(registro.auditorias.length, 0);
    });
});

test('competencia passada nao aceita alteracao de horario', async () => {
  await cenario({ funcionarios: FUNCIONARIOS }, async () => {
    await assert.rejects(funcionariosService.previaHorario({ lojaId: 1, mesRef: '2020-01-01', escsecaoId: 5, escfuncIds: [1],
      horario: HORARIO, user: USER }), (error) => error.statusCode === 422);
  });
});

test('rotas da aba Funcionarios exigem loja, acesso a loja e a permissao de edicao da v2', () => {
  for (const rota of ['/escala/funcionarios/horario/previa', '/escala/funcionarios/horario']) {
    const layer = router.stack.find((item) => item.route?.path === rota && item.route.methods.post);
    assert.ok(layer, rota);
    const pilha = layer.route.stack.map((item) => item.handle.name);
    assert.deepEqual(pilha.slice(0, 2), ['resolveLojaRequest', 'requireLojaAccess'], rota);
    assert.equal(pilha.length, 4, rota);
  }
});
