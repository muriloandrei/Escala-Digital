const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const db = require('../src/db/oracle');
const escalaService = require('../src/services/escalaService');
const rmIntegrationService = require('../src/services/rmIntegrationService');
const auditService = require('../src/services/auditService');
const rmOutboxWorker = require('../src/services/rmOutboxWorker');
const edicaoService = require('../src/services/escalaV2EdicaoService');
const escalaV2Service = require('../src/services/escalaV2Service');

const USER = { sub: 7, login: 'rh', perfil: 'RH' };
const MES = '2099-01-01';

async function comStubs(stubs, fn) {
  const originais = stubs.map(([obj, nome]) => [obj, nome, obj[nome]]);
  stubs.forEach(([obj, nome, valor]) => { obj[nome] = valor; });
  try {
    return await fn();
  } finally {
    originais.forEach(([obj, nome, valor]) => { obj[nome] = valor; });
  }
}

// --- Status da pendencia RM na oficializacao ---------------------------------------------------------

function conexaoHistorico(envios, dias = []) {
  const sqls = [];
  return { sqls, async execute(sql) {
    sqls.push(sql);
    if (/select envio_id, revisao, status, to_char\(dt_hr_alter/.test(sql)) return { rows: envios };
    if (/select p\.revisao, to_char\(d\.dt/.test(sql)) return { rows: dias };
    throw new Error(`SQL inesperado: ${sql}`);
  } };
}
const dia = (revisao, dt, programacao) => ({ REVISAO: revisao, DT: dt, PROGRAMACAO: programacao });
const ARGS = { lojaId: 10, mesRef: MES, escfuncId: 5, revisao: 4 };

test('pendencia RM: INCERTO aberto aguarda reconciliacao, so horario fica sem impacto, o resto vai a fila', async () => {
  const status = (envios, dias) => escalaService.statusNovaPendenciaRm(conexaoHistorico(envios, dias), ARGS);
  assert.equal(await status([]), 'PENDENTE');
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'ENVIADO' }, { ENVIO_ID: 8, REVISAO: 2, STATUS: 'INCERTO' }]),
    'AGUARD_RECONCILIACAO');
  const mesmosTipos = [dia(3, '2099-01-02', 'F'), dia(3, '2099-01-03', 'TRB'), dia(4, '2099-01-02', 'F'), dia(4, '2099-01-03', 'TRB')];
  const novo = { DT_HR_ALTER: '2026-12-19 08:00:00' };
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'ENVIADO', ...novo }], mesmosTipos), 'SEM_IMPACTO_RM');
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'SEM_IMPACTO_RM' },
    { ENVIO_ID: 8, REVISAO: 2, STATUS: 'ENVIADO', ...novo }], mesmosTipos), 'SEM_IMPACTO_RM');
  // Envio confirmado antes da troca para CONSEXTRAINTER = 0: reenvia para o RM corrigir as folgas.
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'ENVIADO', DT_HR_ALTER: '2026-12-18 15:00:00' }], mesmosTipos), 'PENDENTE');
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'SEM_IMPACTO_RM' },
    { ENVIO_ID: 8, REVISAO: 2, STATUS: 'ENVIADO', DT_HR_ALTER: '2026-12-10 09:00:00' }], mesmosTipos), 'PENDENTE');
  const folgaMudou = [dia(3, '2099-01-02', 'F'), dia(3, '2099-01-03', 'TRB'), dia(4, '2099-01-02', 'TRB'), dia(4, '2099-01-03', 'F')];
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'ENVIADO' }], folgaMudou), 'PENDENTE');
  // Ultimo envio sem confirmacao (falha, pendente superado): manda a revisao nova.
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'FALHA' }], mesmosTipos), 'PENDENTE');
  assert.equal(await status([{ ENVIO_ID: 9, REVISAO: 3, STATUS: 'SUPERADO' }, { ENVIO_ID: 7, REVISAO: 2, STATUS: 'ENVIADO' }], mesmosTipos),
    'PENDENTE');
});

test('status da v2: sem impacto conta como enviado e aguardando reconciliacao como incerto', () => {
  const status = escalaV2Service._private.statusRmPorFuncionario([{ ESCFUNC_ID: 1, ENVIO_ID: 1, STATUS: 'SEM_IMPACTO_RM', REVISAO: 2 },
    { ESCFUNC_ID: 2, ENVIO_ID: 2, STATUS: 'AGUARD_RECONCILIACAO', REVISAO: 3 }]);
  assert.equal(status[1].status, 'ENVIADO');
  assert.equal(status[2].status, 'INCERTO');
});

// --- Concluir edicao com retificacao ----------------------------------------------------------------

function conexaoSessao({ pendentes = [], sessao = {} } = {}) {
  const registro = { fechou: [], sqls: [] };
  return { registro, async execute(sql, binds = {}) {
    registro.sqls.push(sql);
    if (/select sessao_id, loja/.test(sql)) {
      return { rows: [{ SESSAO_ID: 3, LOJA: 10, MES_REF: MES, ESCSECAO_ID: 50, USUARIO_ID: 7, STATUS: 'ABERTA', ...sessao }] };
    }
    if (/from sgn_esc_v2_sessao s\s+join sgn_esc_v2_sessao_rev r/.test(sql)) return { rows: pendentes };
    if (/update sgn_esc_v2_sessao set status = 'CONCLUIDA'/.test(sql)) { registro.fechou.push(binds); return { rowsAffected: 1 }; }
    if (/from user_tables/.test(sql)) return { rows: [{ TOTAL: 3 }] };
    throw new Error(`SQL inesperado: ${sql}`);
  }, async commit() {}, async rollback() {} };
}

async function cenarioConcluir(opcoes, fn) {
  const connection = conexaoSessao(opcoes);
  const chamadas = { oficializar: [], processar: [], auditorias: [] };
  await comStubs([
    [db, 'withConnection', async (callback) => callback(connection)],
    [rmIntegrationService, 'validarPreRequisitosRm', async () => ({ errors: opcoes.errosRm || [] })],
    [rmIntegrationService, 'processarOperacaoRm', async (args) => { chamadas.processar.push(args); return { status: 'ENVIADO', enviados: 2, falhas: 0 }; }],
    [escalaService, 'oficializarEscala', async (args) => {
      chamadas.oficializar.push(args);
      if (opcoes.criticas) throw Object.assign(new Error('Criticas'), { statusCode: 422, details: ['Seis dias seguidos.'] });
      return { affectedRows: args.escfuncIds.length, revisao: 4, operacaoId: 'op-ret', escfuncIds: args.escfuncIds,
        statusRm: opcoes.statusRm || { PENDENTE: args.escfuncIds.length } };
    }],
    [rmOutboxWorker, 'getRmOutboxWorker', () => ({ cobreLoja: () => Boolean(opcoes.worker) })],
    [auditService, 'registerAudit', async (item) => { chamadas.auditorias.push(item); return {}; }]
  ], () => fn({ connection, chamadas }));
}

const PENDENTES = [{ ESCFUNC_ID: 11, REVISAO: 4 }, { ESCFUNC_ID: 12, REVISAO: 6 }];
const CONCLUIR = { sessaoId: 3, lojaId: 10, user: USER, podeOficializar: true };

test('concluir sem retificacao so fecha a sessao', async () => {
  await cenarioConcluir({}, async ({ connection, chamadas }) => {
    const resultado = await edicaoService.concluirSessao(CONCLUIR);
    assert.deepEqual(resultado, { sessaoId: 3, concluida: true, retificacao: null });
    assert.equal(connection.registro.fechou.length, 1);
    assert.equal(chamadas.oficializar.length, 0);
  });
});

test('retificacao pede justificativa e permissao de oficializar, sem fechar a sessao', async () => {
  await cenarioConcluir({ pendentes: PENDENTES }, async ({ connection, chamadas }) => {
    await assert.rejects(edicaoService.concluirSessao(CONCLUIR),
      (error) => error.codigo === 'JUSTIFICATIVA_OBRIGATORIA' && error.funcionarios === 2 && error.statusCode === 422);
    await assert.rejects(edicaoService.concluirSessao({ ...CONCLUIR, justificativa: ' ok ' }), /justificativa/);
    await assert.rejects(edicaoService.concluirSessao({ ...CONCLUIR, podeOficializar: false, justificativa: 'Troca de folga pedida' }),
      (error) => error.codigo === 'SEM_PERMISSAO_OFICIALIZAR');
    assert.equal(connection.registro.fechou.length, 0);
    assert.equal(chamadas.oficializar.length, 0);
  });
});

test('sessao de outro usuario ou loja nao e concluida', async () => {
  await cenarioConcluir({ sessao: { USUARIO_ID: 99 } }, async () => {
    await assert.rejects(edicaoService.concluirSessao(CONCLUIR), (error) => error.statusCode === 404);
  });
});

test('retificacao reoficializa so os tocados, com justificativa, e entrega ao RM como a v1', async () => {
  await cenarioConcluir({ pendentes: PENDENTES }, async ({ connection, chamadas }) => {
    const resultado = await edicaoService.concluirSessao({ ...CONCLUIR, justificativa: '  Troca de folga pedida pelo RH  ' });
    assert.deepEqual(chamadas.oficializar[0].escfuncIds, [11, 12]);
    assert.equal(chamadas.oficializar[0].escsecaoId, 50);
    assert.equal(chamadas.oficializar[0].justificativa, 'Troca de folga pedida pelo RH');
    assert.equal(chamadas.oficializar[0].origemDetalhe, 'V2_RETIFICACAO');
    assert.deepEqual(chamadas.processar, [{ operacaoId: 'op-ret' }]);
    assert.equal(connection.registro.fechou[0].justificativa, 'Troca de folga pedida pelo RH');
    assert.equal(resultado.retificacao.rm.status, 'ENVIADO');
    assert.equal(chamadas.auditorias[0].action, 'OFICIALIZAR_ESCALA');
    assert.equal(chamadas.auditorias[0].details.origem, 'V2_RETIFICACAO');
  });
});

test('com o worker ativo a retificacao so enfileira; so horario nao chama o RM', async () => {
  await cenarioConcluir({ pendentes: PENDENTES, worker: true }, async ({ chamadas }) => {
    const resultado = await edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Ajuste de folga' });
    assert.equal(chamadas.processar.length, 0);
    assert.equal(resultado.retificacao.rm.assincrono, true);
  });
  await cenarioConcluir({ pendentes: PENDENTES, statusRm: { SEM_IMPACTO_RM: 2 } }, async ({ chamadas }) => {
    const resultado = await edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Troca de horario' });
    assert.equal(chamadas.processar.length, 0);
    assert.equal(resultado.retificacao.rm.status, 'SEM_IMPACTO_RM');
  });
  await cenarioConcluir({ pendentes: PENDENTES, statusRm: { AGUARD_RECONCILIACAO: 1, SEM_IMPACTO_RM: 1 } }, async ({ chamadas }) => {
    const resultado = await edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Troca de folga' });
    assert.equal(chamadas.processar.length, 0);
    assert.equal(resultado.retificacao.rm.status, 'AGUARD_RECONCILIACAO');
  });
});

test('criticas e pendencias de RM barram a retificacao e a sessao segue aberta', async () => {
  await cenarioConcluir({ pendentes: PENDENTES, criticas: true }, async ({ connection, chamadas }) => {
    await assert.rejects(edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Troca de folga' }),
      (error) => error.codigo === 'CRITICAS' && error.erros[0] === 'Seis dias seguidos.');
    assert.equal(connection.registro.fechou.length, 0);
    assert.equal(chamadas.processar.length, 0);
  });
  await cenarioConcluir({ pendentes: PENDENTES, errosRm: ['CPF nao cadastrado.'] }, async ({ connection, chamadas }) => {
    await assert.rejects(edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Troca de folga' }),
      (error) => error.codigo === 'PENDENCIAS_RM');
    assert.equal(chamadas.oficializar.length, 0);
    assert.equal(connection.registro.fechou.length, 0);
  });
});

test('mes anterior so e retificado por ADMIN', async () => {
  await cenarioConcluir({ pendentes: PENDENTES, sessao: { MES_REF: '2020-01-01' } }, async () => {
    await assert.rejects(edicaoService.concluirSessao({ ...CONCLUIR, justificativa: 'Troca de folga' }),
      (error) => error.codigo === 'MES_ANTERIOR');
  });
});

test('pendencias da retificacao vem de sessoes do proprio usuario no escopo, inclusive expiradas', async () => {
  const connection = conexaoSessao({ pendentes: PENDENTES });
  const lista = await edicaoService._private.retificacoesPendentes(connection, { lojaId: 10, mesRef: MES, escsecaoId: 50, usuario: 7 });
  assert.deepEqual(lista, [{ escfuncId: 11, revisao: 4 }, { escfuncId: 12, revisao: 6 }]);
  const sql = connection.registro.sqls.at(-1);
  assert.match(sql, /nvl\(s\.usuario_id, 0\) = :usuario/);
  assert.match(sql, /nvl\(po\.oficializada, 0\) = 1/);
  assert.doesNotMatch(sql, /s\.status/);
});

// --- Liberacao da fila atras de INCERTO (worker) ---------------------------------------------------

function carregarRm({ enabled, aguardando, incertos, programacoes = [] }) {
  const statements = [];
  const connection = { async execute(sql, binds) {
    statements.push({ sql, binds });
    if (/where status = 'AGUARD_RECONCILIACAO'/.test(sql)) return { rows: aguardando };
    if (/and status = 'INCERTO' order by envio_id/.test(sql)) return { rows: incertos };
    if (/user_tab_columns/i.test(sql)) return { rows: [{ COLUMN_NAME: 'CPF' }, { COLUMN_NAME: 'ATIVA' }] };
    if (/from sgn_esc_prog p/i.test(sql)) return { rows: programacoes };
    if (/insert into sgn_esc_rm_log/i.test(sql)) return { rowsAffected: 1 };
    if (/update sgn_esc_rm_envio/i.test(sql)) return { rowsAffected: 1 };
    throw new Error(`SQL inesperado: ${sql}`);
  }, async commit() {} };
  const module = { exports: {} };
  const dependencies = {
    'node:crypto': { randomUUID: () => 'x' },
    '../config/env': { getEnv: () => ({ rm: { enabled, baseUrl: 'http://localhost:1', retries: 0, timeoutMs: 1000 } }) },
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: '2099-01-01', fim: '2099-01-31' }) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/rmIntegrationService.js'), 'utf8'),
    { module, require: (name) => dependencies[name], console,
      fetch: () => { throw new Error('O RM nao deveria ser chamado'); }, AbortController, setTimeout, clearTimeout });
  return { service: module.exports, updates: () => statements.filter(({ sql }) => /update sgn_esc_rm_envio/.test(sql)) };
}
const GRUPO = { LOJA: 10, MES_REF: '2099-01-01', ESCFUNC_ID: 5, REVISAO: 6 };

test('aguardando sem INCERTO restante vai para a fila; revisoes anteriores ficam superadas', async () => {
  const { service, updates } = carregarRm({ enabled: true, aguardando: [GRUPO], incertos: [] });
  const previa = await service.reconciliarAguardando({ aplicar: false });
  assert.equal(previa[0].acao, 'LIBERARIA');
  assert.equal(updates().length, 0);
  const resultado = await service.reconciliarAguardando({ aplicar: true });
  assert.equal(resultado[0].acao, 'LIBERADO');
  assert.match(updates()[0].sql, /status = 'SUPERADO'[\s\S]*revisao < :revisao/);
  assert.match(updates()[1].sql, /set status = 'PENDENTE'[\s\S]*revisao = :revisao/);
});

test('aguardando com INCERTO so libera se a consulta ao RM confirmar; sem RM nada muda', async () => {
  const incerto = [{ ENVIO_ID: 70, REVISAO: 4, ESCSECAO_ID: 50 }];
  const semRm = carregarRm({ enabled: false, aguardando: [GRUPO], incertos: incerto });
  assert.equal((await semRm.service.reconciliarAguardando({ aplicar: false }))[0].acao, 'CONSULTARIA_RM');
  assert.equal((await semRm.service.reconciliarAguardando({ aplicar: true }))[0].acao, 'MANTIDO');
  assert.equal(semRm.updates().length, 0);

  // Revisao do INCERTO sem nada a reconciliar no RM (so ferias, que nunca vao ao RM): confirmada sem escrita.
  // (FDO nao serve aqui: conta como dia trabalhado e exige consultar o RM para remover folga antiga.)
  const programacoes = [{ ESCFUNC_ID: 5, CHAPA: '0005', CPF: '12345678901', CODCOLIGADA: 1, REVISAO: 4,
    DT: '2099-01-05', PROGRAMACAO: 'FER', APOS_DEMISSAO: 0 }];
  const confirmado = carregarRm({ enabled: true, aguardando: [GRUPO], incertos: incerto, programacoes });
  assert.equal((await confirmado.service.reconciliarAguardando({ aplicar: true }))[0].acao, 'CONFIRMADO_LIBERADO');
  const sqls = confirmado.updates().map(({ sql }) => sql);
  assert.match(sqls[0], /set status = 'ENVIADO'[\s\S]*status = 'INCERTO'/);
  assert.match(sqls.at(-1), /set status = 'PENDENTE'/);
});

test('oficializacao direta nao envia pendencia sem impacto; aguardando so sai se a reconciliacao liberar', async () => {
  const envios = [{ ENVIO_ID: 1, STATUS: 'SEM_IMPACTO_RM' }, { ENVIO_ID: 2, STATUS: 'AGUARD_RECONCILIACAO' }];
  const statements = [];
  const connection = { async execute(sql, binds) {
    statements.push({ sql, binds });
    if (/from sgn_esc_rm_envio where operacao_id/.test(sql)) return { rows: envios };
    throw new Error(`SQL inesperado: ${sql}`);
  }, async commit() {} };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/rmIntegrationService.js'), 'utf8'), {
    module, console, require: (name) => ({
      'node:crypto': { randomUUID: () => 'x' },
      '../config/env': { getEnv: () => ({ rm: { enabled: true } }) },
      '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
      '../domain/shiftValidation': require('../src/domain/shiftValidation'),
      '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({}) }
    })[name] });
  const resultado = await module.exports.processarOperacaoRm({ operacaoId: 'op' });
  assert.equal(resultado.status, 'AGUARD_RECONCILIACAO');
  assert.equal(resultado.semImpacto, 1);
  assert.equal(resultado.aguardando, 1);
  // A reconciliacao feita na hora (lojas fora do worker) falhou aqui: nada muda nem e enviado.
  assert.equal(statements.some(({ sql }) => /update sgn_esc_rm_envio/i.test(sql)), false);
});

// --- Tela --------------------------------------------------------------------------------------------

async function loadFila() {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src/v2/filaV2.ts'), 'utf8');
  const compiled = stripTypeScriptTypes(source, { mode: 'strip' });
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

test('tela: RH/ADMIN pintam dia passado e o aviso resume a retificacao', async () => {
  const { motivoBloqueio, textoRetificacao } = await loadFila();
  const funcionario = { DT_ADMISS: null, DT_DEMISS: null };
  const dia = { data: '2026-12-05', programacao: 'TRB', ausencia: false, fixo: false };
  assert.match(motivoBloqueio(funcionario, dia, '2026-12-05', '2026-12-10', false), /passado/);
  assert.equal(motivoBloqueio(funcionario, dia, '2026-12-05', '2026-12-10', false, true), null);
  assert.match(motivoBloqueio(funcionario, { ...dia, ausencia: true }, '2026-12-05', '2026-12-10', false, true), /aus/);
  const texto = textoRetificacao({ funcionarios: 3, statusRm: { PENDENTE: 1, SEM_IMPACTO_RM: 1, AGUARD_RECONCILIACAO: 1 },
    rm: { status: 'PENDENTE', assincrono: true, enviados: 0, falhas: 0 } });
  assert.match(texto, /3 funcion/);
  assert.match(texto, /horário/);
  assert.match(texto, /incerto/);
  assert.match(texto, /fila/);
});

test('v2 routes only call service functions that are exported', () => {
  const path = require('path');
  const root = path.join(__dirname, '..');
  for (const file of ['src/routes/v2/v2Routes.js', 'src/services/escalaV2EdicaoService.js']) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, name, rel] of src.matchAll(/const (\w+) = require\('(\.[^']+)'\)/g)) {
      const mod = require(path.resolve(path.dirname(path.join(root, file)), rel));
      for (const [, fn] of src.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, 'g'))) {
        assert.notEqual(mod[fn], undefined, `${file}: ${name}.${fn} nao exportado`);
      }
    }
  }
});
