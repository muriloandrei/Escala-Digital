const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const router = require('../src/routes/escalaRoutes');
const catalogRouter = require('../src/routes/catalogRoutes');
const accessService = require('../src/services/accessService');
const escalaService = require('../src/services/escalaService');
const catalogService = require('../src/services/catalogService');
const officializationService = require('../src/services/officializationService');
const previousSundayService = require('../src/services/previousSundayService');
const rmIntegrationService = require('../src/services/rmIntegrationService');
const auditService = require('../src/services/auditService');
const sundayShiftService = require('../src/services/sundayShiftService');
const sundayAlternationService = require('../src/services/sundayAlternationService');
const { currentMonth } = require('../src/domain/editableMonth');
sundayShiftService.getStoreEnabled = async () => false;
sundayAlternationService.getStoreEnabled = async () => true;
const serviceRequire = createRequire(path.join(__dirname, '../src/services/escalaService.js'));

function response() {
  return { code: 200, body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; } };
}

function route(pathname) {
  return router.stack.find((layer) => layer.route?.path === pathname &&
    layer.route.methods.get).route.stack.at(-1).handle;
}

function catalogRoute(pathname) {
  return catalogRouter.stack.find((layer) => layer.route?.path === pathname &&
    layer.route.methods.get).route.stack.at(-1).handle;
}

test('leader catalog lists and absences use only linked sections', async () => {
  const originals = {
    sections: accessService.getSecoesPermitidasUsuario,
    employees: catalogService.listFuncionariosByLojas,
    storeEmployees: catalogService.listFuncionariosByLoja,
    storeSections: catalogService.listSecoesByLoja,
    sectionsByStores: catalogService.listSecoesByLojas,
    absences: catalogService.listAusenciasByLojaMes
  };
  const user = { perfil: 'LIDER', login: 'LIDER.FRENTE10', lojas: [10], sub: 1 };
  accessService.getSecoesPermitidasUsuario = async (_user, lojaId) => {
    assert.ok(lojaId === null || lojaId === 10);
    return [20];
  };
  catalogService.listFuncionariosByLojas = async (lojas, options) => {
    assert.deepEqual(lojas, [10]);
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [{ ESCFUNC_ID: 42, ESCSECAO_ID: 20 }];
  };
  catalogService.listFuncionariosByLoja = async (lojaId, options) => {
    assert.equal(lojaId, 10);
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [{ ESCFUNC_ID: 42, ESCSECAO_ID: 20 }];
  };
  catalogService.listSecoesByLojas = async (lojas, options) => {
    assert.deepEqual(lojas, [10]);
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [{ ESCSECAO_ID: 20 }];
  };
  catalogService.listSecoesByLoja = async (lojaId, options) => {
    assert.equal(lojaId, 10);
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [{ ESCSECAO_ID: 20 }];
  };
  catalogService.listAusenciasByLojaMes = async (lojaId, _inicio, _fim, options) => {
    assert.equal(lojaId, 10);
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [];
  };
  try {
    for (const [path, req] of [
      ['/funcionarios', { query: {} }],
      ['/secoes', { query: {} }],
      ['/lojas/:lojaId/funcionarios', { params: { lojaId: '10' }, query: {} }],
      ['/lojas/:lojaId/secoes', { params: { lojaId: '10' }, query: {} }],
      ['/lojas/:lojaId/ausencias', { params: { lojaId: '10' }, query: { inicio: '2026-12-01', fim: '2026-12-31' } }]
    ]) {
      const res = response();
      await catalogRoute(path)({ user, ...req }, res, (error) => { throw error; });
      assert.equal(res.code, 200);
    }
  } finally {
    accessService.getSecoesPermitidasUsuario = originals.sections;
    catalogService.listFuncionariosByLojas = originals.employees;
    catalogService.listFuncionariosByLoja = originals.storeEmployees;
    catalogService.listSecoesByLoja = originals.storeSections;
    catalogService.listSecoesByLojas = originals.sectionsByStores;
    catalogService.listAusenciasByLojaMes = originals.absences;
  }
});

test('absence query restricts rows to the linked employee sections', async () => {
  const catalogPath = path.join(__dirname, '../src/services/catalogService.js');
  const catalogRequire = createRequire(catalogPath);
  const calls = [];
  const connection = { execute: async (sql, binds) => {
    calls.push({ sql, binds });
    return { rows: [] };
  } };
  const module = { exports: {} };
  const context = vm.createContext({ module, require: (name) => name === '../db/oracle'
    ? { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } }
    : catalogRequire(name) });
  vm.runInContext(fs.readFileSync(catalogPath, 'utf8'), context);
  vm.runInContext('resolveLojaCodigo = async () => 10;', context);

  await module.exports.listAusenciasByLojaMes(10, '2026-12-01', '2026-12-31', { secoesPermitidas: [20] });
  assert.match(calls[0].sql, /f\.escsecao_id in \(:secaoPermitida0\)/);
  assert.equal(calls[0].binds.secaoPermitida0, 20);

  calls.length = 0;
  await module.exports.listAusenciasByLojaMes(10, '2026-12-01', '2026-12-31', { secoesPermitidas: [] });
  assert.match(calls[0].sql, /and 1 = 0/);
});

test('leader sees released store and monthly data only for linked sections', async () => {
  const originals = {
    sections: accessService.getSecoesPermitidasUsuario,
    summary: escalaService.listEscalasResumo,
    monthly: escalaService.getEscalaMensal,
    progress: officializationService.getProgress,
    sunday: previousSundayService.getPriorSunday
  };
  const calls = [];
  accessService.getSecoesPermitidasUsuario = async () => [20];
  escalaService.listEscalasResumo = async (options) => {
    calls.push(['summary', options]);
    return [{ LOJA: 10, MES_REF: '2026-11-01' }];
  };
  escalaService.getEscalaMensal = async (options) => {
    calls.push(['monthly', options]);
    return { secoes: [{ ESCSECAO_ID: 20 }], funcionarios: [], dias: [] };
  };
  officializationService.getProgress = async (options) => {
    calls.push(['progress', options]);
    return { secoes: [] };
  };
  previousSundayService.getPriorSunday = async () => null;
  const user = { perfil: 'LIDER', login: 'LIDER.FRENTE10', lojas: [10], sub: 1 };
  try {
    const list = response();
    await route('/resumo')({ user, query: {} }, list, (error) => { throw error; });
    assert.equal(list.code, 200);
    assert.equal(list.body.escalas.length, 1);
    assert.equal(calls[0][1].escopoPorLoja, true);
    assert.deepEqual(calls[0][1].secoesPermitidas, [20]);
    assert.deepEqual(calls[0][1].lojasPermitidas, [10]);

    const month = response();
    await route('/mensal')({ user, query: { lojaId: '10', mesRef: '2026-11-01' } }, month,
      (error) => { throw error; });
    assert.equal(month.code, 200);
    assert.deepEqual(calls.find(([kind]) => kind === 'monthly')[1].secoesPermitidas, [20]);
    assert.deepEqual(calls.find(([kind]) => kind === 'progress')[1].secoesPermitidas, [20]);

    previousSundayService.getPriorSunday = async () => ({ data: '2026-11-29', dias: [] });
    const december = response();
    await route('/mensal')({ user, query: { lojaId: '10', mesRef: '2026-12-01' } }, december,
      (error) => { throw error; });
    assert.deepEqual(december.body.periodo, { inicio: '2026-11-30', fim: '2027-01-03' });
    assert.equal(december.body.diaAnterior.data, '2026-11-29');
  } finally {
    accessService.getSecoesPermitidasUsuario = originals.sections;
    escalaService.listEscalasResumo = originals.summary;
    escalaService.getEscalaMensal = originals.monthly;
    officializationService.getProgress = originals.progress;
    previousSundayService.getPriorSunday = originals.sunday;
  }
});

test('RH without a store in the login sees schedules from assigned stores', async () => {
  const originals = {
    summary: escalaService.listEscalasResumo,
    monthly: escalaService.getEscalaMensal,
    progress: officializationService.getProgress,
    sunday: previousSundayService.getPriorSunday
  };
  escalaService.listEscalasResumo = async (options) => {
    assert.deepEqual(options.lojasPermitidas, [301, 302]);
    assert.equal(options.secoesPermitidas, null);
    assert.equal(options.escopoPorLoja, false);
    return [{ LOJA: 301, MES_REF: '2026-12-01' }];
  };
  escalaService.getEscalaMensal = async (options) => {
    assert.equal(options.lojaId, 301);
    assert.equal(options.secoesPermitidas, null);
    return { secoes: [], funcionarios: [], dias: [] };
  };
  officializationService.getProgress = async (options) => {
    assert.equal(options.secoesPermitidas, null);
    return { secoes: [] };
  };
  previousSundayService.getPriorSunday = async () => null;
  const user = { perfil: 'RH', login: 'RH.CORPORATIVO', lojas: [301, 302], sub: 20 };
  try {
    const list = response();
    await route('/resumo')({ user, query: {} }, list, (error) => { throw error; });
    assert.equal(list.code, 200);
    assert.deepEqual(list.body.escalas.map((item) => item.LOJA), [301]);
    const month = response();
    await route('/mensal')({ user, query: { lojaId: '301', mesRef: '2026-12-01' } }, month,
      (error) => { throw error; });
    assert.equal(month.code, 200);
  } finally {
    escalaService.listEscalasResumo = originals.summary;
    escalaService.getEscalaMensal = originals.monthly;
    officializationService.getProgress = originals.progress;
    previousSundayService.getPriorSunday = originals.sunday;
  }
});

test('critiques response includes only the selected section', async () => {
  const originalSections = accessService.getSecoesPermitidasUsuario;
  const originalMonthly = escalaService.getEscalaMensal;
  const originalProfiles = catalogService.getAllowedProfileKeys;
  accessService.getSecoesPermitidasUsuario = async () => [20, 21];
  catalogService.getAllowedProfileKeys = async () => [];
  escalaService.getEscalaMensal = async () => ({
    secoes: [{ ESCSECAO_ID: 20, DESCR: 'Deposito' }, { ESCSECAO_ID: 21, DESCR: 'Frios' }],
    funcionarios: [
      { ESCFUNC_ID: 1, ESCSECAO_ID: 20, NOME: 'Pessoa A' },
      { ESCFUNC_ID: 2, ESCSECAO_ID: 21, NOME: 'Pessoa B' }
    ],
    dias: []
  });
  try {
    const res = response();
    await route('/criticas')({ user: { perfil: 'LIDER', lojas: [10], sub: 1 },
      query: { lojaId: '10', mesRef: '2026-11-01', escsecaoId: '20' } }, res,
    (error) => { throw error; });
    assert.equal(res.code, 200);
    assert.equal(res.body.grupos.length, 1);
    assert.equal(res.body.grupos[0].escsecaoId, 20);
    assert.ok(res.body.criticas.every((message) => message.includes('Pessoa A')));
  } finally {
    accessService.getSecoesPermitidasUsuario = originalSections;
    escalaService.getEscalaMensal = originalMonthly;
    catalogService.getAllowedProfileKeys = originalProfiles;
  }
});

test('store summary checks assigned active sections without requiring programs in those sections', async () => {
  const calls = [];
  const connection = { execute: async (sql, binds) => {
    calls.push({ sql, binds });
    return { rows: [] };
  } };
  const module = { exports: {} };
  const context = vm.createContext({ module, console, require: (name) => name === '../db/oracle'
    ? { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } }
    : serviceRequire(name) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8'), context);
  vm.runInContext("getAtivaSql = async () => 'nvl(p.ativa, 1) = 1'; getSecaoAtivaProgSql = async () => '1 = 1';", context);

  await module.exports.listEscalasResumo({ lojasPermitidas: [10], secoesPermitidas: [20], escopoPorLoja: true });
  assert.match(calls[0].sql, /exists \(\s*select 1 from sgn_esc_secao s_permitida/);
  assert.match(calls[0].sql, /s_permitida\.codfilial = p\.loja/);
  assert.match(calls[0].sql, /s_permitida\.escsecao_id in \(:secaoPermitida0\)/);
  assert.match(calls[0].sql, /nvl\(min\(case when p\.escsecao_id in \(:secaoPermitida0\) then nvl\(p\.oficializada, 0\) end\), 0\) as oficializada/);
  assert.match(calls[0].sql, /count\(distinct case when p\.escsecao_id in \(:secaoPermitida0\) then p\.escfunc_id end\) as funcionarios/);
  assert.match(calls[0].sql, /max\(case when p\.escsecao_id in \(:secaoPermitida0\) then p\.revisao end\) as revisao/);
  assert.match(calls[0].sql, /max\(case when p\.escsecao_id in \(:secaoPermitida0\) then p\.dt_hr_incl end\) as modificada_em/);
  assert.doesNotMatch(calls[0].sql, /where p\.escsecao_id in \(:secaoPermitida0\)/);
  assert.equal(calls[0].binds.secaoPermitida0, 20);

  calls.length = 0;
  await module.exports.listEscalasResumo({ lojasPermitidas: [10], secoesPermitidas: [], escopoPorLoja: true });
  assert.match(calls[0].sql, /and 1 = 0/);
});

test('monthly view uses store release only when assigned sections have no programs', async () => {
  const calls = [];
  const module = { exports: {} };
  const connection = { execute: async (sql, binds) => {
    calls.push(binds);
    return { rows: [{ REVISAO: 'secaoPermitida0' in binds || sql.includes('1 = 0') ? null : 27 }] };
  } };
  const context = vm.createContext({ module, console, require: (name) => name === '../db/oracle'
    ? { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } }
    : serviceRequire(name) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8'), context);
  vm.runInContext("getAtivaSql = async () => '1 = 1'; getSecaoAtivaProgSql = async () => '1 = 1';", context);
  const helper = module.exports._private.getRevisaoLiberadaParaEscopo;
  assert.equal(await helper(connection, { lojaId: 10, mesRef: '2026-11-01', secoesPermitidas: [20] }), 27);
  assert.equal(calls.length, 2);
  calls.length = 0;
  assert.equal(await helper(connection, { lojaId: 10, mesRef: '2026-11-01', secoesPermitidas: [] }), null);
  assert.equal(calls.length, 1);
});

test('monthly view shows assigned employees before their section has generated programs', async () => {
  const module = { exports: {} };
  const employee = { ESCFUNC_ID: 42, CHAPA: '010.0042', NOME: 'Pessoa A', ESCSECAO_ID: 20,
    COD_SECAO: '010.02.001', SECAO_DESCR: 'Deposito', STATUS: 'A' };
  const catalog = { listFuncionariosByLoja: async (_lojaId, options) => {
    assert.deepEqual(options.secoesPermitidas, [20]);
    return [employee];
  }, listTransferDatesByLojaMes: async () => new Map() };
  const connection = { execute: async (sql) => {
    if (sql.includes('from sgn_esc_prog p') && sql.includes('left join sgn_esc_prog_dia d')) return { rows: [] };
    if (sql.includes('from sgn_esc_loja where loja')) return { rows: [{ HABILITADA: 1 }] };
    if (sql.includes('from sgn_esc_transfer_sub t')) return { rows: [] };
    throw new Error(`SQL inesperado: ${sql}`);
  } };
  const context = vm.createContext({ module, console, require: (name) => name === '../db/oracle'
    ? { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } }
    : name === './catalogService' ? catalog : serviceRequire(name) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8'), context);
  vm.runInContext(`
    reconciliarDesligamentosComConnection = async () => ({ dias: 0 });
    getLatestRevision = async (_, scope) => scope.secoesPermitidas ? null : 27;
    getTableColumns = async () => new Set(['ESCSUBSECAO_ID', 'DT_DEMISS']);
    getAtivaSql = async () => '1 = 1';
    getSecaoAtivaProgSql = async () => '1 = 1';
    listAusenciasEscalaMensalComConnection = async () => [];
    listFixosEscalaComConnection = async () => [];
  `, context);
  const month = await module.exports.getEscalaMensal({ lojaId: 10, mesRef: '2026-11-01', secoesPermitidas: [20] });
  assert.equal(month.revisao, 27);
  assert.equal(month.todasSecoesHabilitadas, true);
  assert.deepEqual(Array.from(month.funcionarios, (person) => person.ESCFUNC_ID), [42]);
  assert.deepEqual(Array.from(month.secoes, (section) => section.ESCSECAO_ID), [20]);
  assert.equal(month.dias.length, 0);
});

test('leader officialization does not approve a linked section outside assigned scope', async () => {
  const originals = {
    sections: accessService.getSecoesPermitidasUsuario,
    assertSections: accessService.assertSecoesPermitidas,
    progress: officializationService.getProgress,
    prerequisites: rmIntegrationService.validarPreRequisitosRm,
    send: rmIntegrationService.processarOperacaoRm,
    officialize: escalaService.oficializarEscala,
    audit: auditService.registerAudit
  };
  const approved = [];
  accessService.getSecoesPermitidasUsuario = async () => [20];
  accessService.assertSecoesPermitidas = async (_user, _loja, ids) => {
    if (ids.some((id) => id !== 20)) throw Object.assign(new Error('Secao nao permitida.'), { statusCode: 403 });
  };
  officializationService.getProgress = async () => ({ habilitada: true, secoes: [
    { escsecaoId: 20, codigo: '010.02.002', secao: 'Frente de Caixa',
      escfuncIds: [42], completa: true, criticas: 0, podeOficializar: true },
    { escsecaoId: 21, codigo: '010.02.004', secao: 'Transportes',
      escfuncIds: [43], completa: true, criticas: 0, podeOficializar: true }
  ] });
  rmIntegrationService.validarPreRequisitosRm = async ({ escfuncIds }) => {
    assert.deepEqual(escfuncIds, [42]);
    return { errors: [] };
  };
  rmIntegrationService.processarOperacaoRm = async () => ({ status: 'ENVIADO' });
  escalaService.oficializarEscala = async ({ escsecaoId, escfuncIds }) => {
    approved.push(escsecaoId);
    assert.deepEqual(escfuncIds, [42]);
    return { affectedRows: 1, revisao: 2, operacaoId: 'operation-20' };
  };
  auditService.registerAudit = async () => {};
  try {
    const res = response();
    await router.stack.find((layer) => layer.route?.path === '/oficializar').route.stack.at(-1).handle({
      user: { perfil: 'LIDER', lojas: [10], sub: 1 },
      body: { lojaId: 10, mesRef: `${currentMonth()}-01`, escsecaoId: 20 }
    }, res, (error) => { throw error; });
    assert.equal(res.code, 200);
    assert.deepEqual(approved, [20]);
    assert.equal(res.body.relacionadas[0].escsecaoId, 21);
    assert.equal(res.body.relacionadas[0].status, 'IGNORADA');
  } finally {
    accessService.getSecoesPermitidasUsuario = originals.sections;
    accessService.assertSecoesPermitidas = originals.assertSections;
    officializationService.getProgress = originals.progress;
    rmIntegrationService.validarPreRequisitosRm = originals.prerequisites;
    rmIntegrationService.processarOperacaoRm = originals.send;
    escalaService.oficializarEscala = originals.officialize;
    auditService.registerAudit = originals.audit;
  }
});
