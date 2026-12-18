const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadService({ enabled, rows, scheduleRows = [], fetchImpl = null,
  programacoesRows = [], currentEnviosRows = [], consoleImpl = console, aguardRows = [], incertoRows = [] }) {
  const statements = [];
  const connection = {
    async execute(sql, binds) {
      statements.push({ sql, binds });
      if (/max\(revisao\) revisao\s+from sgn_esc_rm_envio/i.test(sql)) return { rows: aguardRows };
      if (/select envio_id, revisao, escsecao_id from sgn_esc_rm_envio/i.test(sql)) return { rows: incertoRows };
      if (/from sgn_esc_rm_envio where operacao_id/i.test(sql)) return { rows };
      if (/select max\(envio_id\) maior_id/i.test(sql)) return { rows: [{ MAIOR_ID: 100 }] };
      if (/min\(e\.envio_id\) primeiro_envio_id/i.test(sql)) return { rows };
      if (/from sgn_esc_rm_envio e/i.test(sql)) return { rows };
      if (/from sgn_esc_rm_envio e\s+left join sgn_esc_funcionario/i.test(sql)) return { rows };
      if (/select envio_id, loja, mes_ref, escsecao_id, escfunc_id, revisao, status, erro/i.test(sql)) return { rows: currentEnviosRows };
      if (/select max\(p\.revisao\) revisao_atual/i.test(sql)) return { rows: [{ REVISAO_ATUAL: 7, OFICIALIZADA: scheduleRows.length ? 1 : 0 }] };
      if (/update sgn_esc_rm_envio/i.test(sql)) return { rowsAffected: 1 };
      if (/insert into sgn_esc_rm_envio/i.test(sql)) return { outBinds: { envioId: [101] }, rowsAffected: 1 };
      if (/insert into sgn_esc_rm_log/i.test(sql)) return { rowsAffected: 1 };
      if (/user_tab_columns/i.test(sql)) return { rows: [{ COLUMN_NAME: 'CPF' }, { COLUMN_NAME: 'ATIVA' }] };
      if (/select p\.escsecao_id, p\.revisao, p\.oficializada/i.test(sql)) return { rows: programacoesRows };
      if (/from sgn_esc_prog p/i.test(sql)) return { rows: scheduleRows };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async commit() {}
  };
  const module = { exports: {} };
  const dependencies = {
    'node:crypto': { randomUUID: () => 'op-test' },
    '../config/env': { getEnv: () => ({ rm: {
      enabled, baseUrl: 'http://localhost:1', retries: 0, timeoutMs: 1000,
      funcionarioPath: '/funcionario', folgasPath: '/folgas', folgasMasterPath: '/folgas-mestre',
      folgasPostCodcoligada: '0', timezoneOffset: '-03:00'
    } }) },
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: {
      OUT_FORMAT_OBJECT: 1, BIND_OUT: 2, NUMBER: 3
    } },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: '2026-10-05', fim: '2026-11-01' }) }
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/rmIntegrationService.js'), 'utf8');
  vm.runInNewContext(source, {
    module, require: (name) => dependencies[name], console: consoleImpl,
    fetch: fetchImpl || (() => { throw new Error('Fetch inesperado'); }),
    AbortController, setTimeout, clearTimeout
  });
  return { service: module.exports, statements };
}

const envio = {
  ENVIO_ID: 41, LOJA: 35, MES_REF: new Date('2026-10-01T00:00:00Z'),
  ESCSECAO_ID: 2003, ESCFUNC_ID: 90, REVISAO: 7, STATUS: 'PENDENTE'
};

test('oficializacao com RM desabilitado preserva a pendencia', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [envio] });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-1' });
  assert.equal(result.status, 'PENDENTE');
  assert.equal(result.pendentes, 1);
  assert.equal(statements.some(({ sql }) => /update sgn_esc_rm_envio/i.test(sql)), false);
});

test('administrador consulta pendencias de todas as lojas sem filtro', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [envio] });
  const result = await service.listEnviosRm({ lojasPermitidas: null });
  assert.equal(result.length, 1);
  const query = statements.find(({ sql }) => /from sgn_esc_rm_envio e/i.test(sql));
  assert.doesNotMatch(query.sql, /where e\.loja/);
});

test('retomada lista apenas pendencias com limite e nao envia sem apply', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [envio] });
  const result = await service.listPendenciasRm({ lojaId: 35, limit: 20 });
  assert.equal(result.length, 1);
  const query = statements.find(({ sql }) => /where e\.status = 'PENDENTE'/i.test(sql));
  assert.equal(query.binds.limite, 20);
  assert.equal(query.binds.lojaId, 35);
  assert.match(query.sql, /order by e\.dt_hr_incl, e\.envio_id/i);
  await assert.rejects(service.processarPendenciasRm({ lojaId: 35 }), /Integracao RM desabilitada/);
  assert.equal(statements.some(({ sql }) => /update sgn_esc_rm_envio/i.test(sql)), false);
});

test('diagnostico de incertos filtra somente erro CODTABFOLGA e mostra revisao atual', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [envio] });
  await service.listPendenciasRm({ lojaId: 35, incertos: true, erroTipo: 'CODTABFOLGA' });
  const query = statements.find(({ sql }) => /where e\.status = 'INCERTO'/i.test(sql));
  assert.match(query.sql, /revisao_atual/);
  assert.equal(query.binds.erroTipo, '%CODTABFOLGA%');
  assert.equal(query.binds.lojaId, 35);
});

const grupoErro = { PRIMEIRO_ENVIO_ID: 41, LOJA: 35, MES_REF: '2026-10-01', ESCFUNC_ID: 90, TOTAL_ERROS: 2 };
const programacaoAtual = { ESCSECAO_ID: 2003, REVISAO: 7, OFICIALIZADA: 1, DIAS: 28 };

test('lote de erros usa cursor por grupo e congela o maior envio', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [grupoErro] });
  assert.equal(await service.getMaiorEnvioErroId({ lojaId: 35 }), 100);
  const grupos = await service.listarGruposRmComErro({ lojaId: 35, afterId: 40, maxId: 100 });
  assert.equal(grupos.length, 1);
  const query = statements.find(({ sql }) => /primeiro_envio_id/i.test(sql));
  assert.match(query.sql, /having min\(e\.envio_id\) > :afterId/i);
  assert.equal(query.binds.maxId, 100);
  assert.equal(query.binds.afterId, 40);
});

test('lote de duplicadas filtra apenas a mensagem correspondente', async () => {
  const { service, statements } = loadService({ enabled: false, rows: [grupoErro] });
  await service.getMaiorEnvioErroId({ erroTipo: 'duplicada' });
  await service.listarGruposRmComErro({ erroTipo: 'duplicada', maxId: 1584 });
  const consultas = statements.filter(({ sql }) => /Chave duplicada/.test(sql));
  assert.equal(consultas.length, 2);
  assert.ok(consultas.every(({ sql }) => /status in \('INCERTO', 'FALHA'\)/i.test(sql)));
});

test('lote bloqueia revisao atual nao oficializada sem criar pendencia', async () => {
  const { service, statements } = loadService({ enabled: true, rows: [],
    programacoesRows: [{ ...programacaoAtual, OFICIALIZADA: 0 }] });
  const plano = await service.prepararGrupoRmComErro(grupoErro);
  assert.equal(plano.acao, 'BLOQUEADO');
  assert.equal(statements.some(({ sql }) => /insert into sgn_esc_rm_envio/i.test(sql)), false);
});

test('lote reconhece revisao atual ja enviada e supera somente erros antigos', async () => {
  const atual = { ...envio, MES_REF: '2026-10-01', STATUS: 'ENVIADO', ERRO: null };
  const { service, statements } = loadService({ enabled: true, rows: [],
    programacoesRows: [programacaoAtual], currentEnviosRows: [atual] });
  const resultado = await service.reprocessarGrupoRmComErro(grupoErro);
  assert.equal(resultado.acao, 'JA_ENVIADO');
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /status = 'SUPERADO'/);
  assert.equal(statements.some(({ sql }) => /insert into sgn_esc_rm_envio/i.test(sql)), false);
});

test('reprocessamento selecionado nao troca de envio ou erro durante a aplicacao', async () => {
  const atual = { ...envio, MES_REF: '2026-10-01', STATUS: 'INCERTO', ERRO: 'erro alterado' };
  const { service, statements } = loadService({ enabled: true, rows: [],
    programacoesRows: [programacaoAtual], currentEnviosRows: [atual] });
  const resultado = await service.reprocessarGrupoRmComErro(grupoErro, {
    expectedEnvioId: 41, expectedErro: 'erro da previa'
  });
  assert.equal(resultado.acao, 'BLOQUEADO');
  assert.match(resultado.motivo, /mudou desde a previa/);
  assert.equal(statements.some(({ sql }) => /update sgn_esc_rm_envio|insert into sgn_esc_rm_envio/i.test(sql)), false);
});

test('lote cria pendencia para revisao atual oficializada sem envio e reconcilia no RM', async () => {
  const scheduleRows = [{ ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0 }];
  let posts = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{
        CPF: '12345678901', CODCOLIGADA: 1, CHAPA: '035.0090', CODSITUACAO: 'A'
      }]) };
    }
    if ((options.method || 'GET') === 'POST') posts += 1;
    const body = posts ? {} : { messages: [{ code: '0003', type: 'info' }], data: null, length: 0 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [], scheduleRows,
    programacoesRows: [programacaoAtual], fetchImpl });
  const resultado = await service.reprocessarGrupoRmComErro(grupoErro);
  assert.equal(resultado.acao, 'ENVIADO');
  assert.equal(posts, 1);
  assert.equal(statements.filter(({ sql }) => /insert into sgn_esc_rm_envio/i.test(sql)).length, 1);
  assert.equal(statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql)).length, 3);
});

test('revisao aprovada ausente falha sem ambiguidade e nao e marcada como enviada', async () => {
  const { service, statements } = loadService({ enabled: true, rows: [envio] });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-2' });
  assert.equal(result.status, 'FALHA');
  assert.deepEqual([...result.motivos], ['ESCALA_REVISAO_SUPERADA']);
  assert.equal(result.falhas, 1);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /status = 'SUPERADO'/);
  assert.match(updates[0].binds.erro, /revisao ativa mais recente/);
});

test('CODTABFOLGA ausente tenta tres consultas e sinaliza falha confirmada', async () => {
  let consultas = 0;
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  const fetchImpl = async () => {
    consultas += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify([{ CODSITUACAO: 'A' }]) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-codtab' });
  assert.equal(consultas, 3);
  assert.equal(result.status, 'FALHA');
  assert.deepEqual([...result.motivos], ['RM_CADASTRO']);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'FALHA');
  assert.match(updates[1].binds.erro, /CODTABFOLGA/);
});

test('usa CHAPA do retorno RM como CODTABFOLGA quando o campo nao vem na consulta', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  let enviado = null;
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{
        CPF: '12345678901', CODCOLIGADA: 1, CHAPA: '035.0090', CODSITUACAO: 'A'
      }]) };
    }
    if ((options.method || 'GET') === 'POST') {
      enviado = JSON.parse(options.body);
      return { ok: true, status: 200, text: async () => '{}' };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({
      messages: [{ code: '0003', type: 'info' }], data: null, length: 0
    }) };
  };
  const { service } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-chapa-fallback' });
  assert.equal(result.status, 'ENVIADO');
  assert.equal(enviado[0].CODTABFOLGA, '035.0090');
});

test('nao usa CHAPA divergente do retorno RM para enviar folgas', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  let posts = 0;
  const fetchImpl = async (_url, options) => {
    if ((options.method || 'GET') === 'POST') posts += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify([{
      CPF: '12345678901', CODCOLIGADA: 1, CHAPA: '035.9999', CODSITUACAO: 'A'
    }]) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl });
  await service.processarOperacaoRm({ operacaoId: 'op-chapa-divergente' });
  assert.equal(posts, 0);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'FALHA');
  assert.match(updates[1].binds.erro, /CHAPA correspondente/);
});

test('POST duplicado registra payload e GETs correlacionados ao log Oracle', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  const diagnosticos = [];
  let consultasFolgas = 0;
  const folgaExistente = {
    DATA: '2026-10-05', CODCOLIGADA: 1, CODTABFOLGA: '035.0090',
    HORAINICIO: 0, HORAFIM: 1440, HORAINICIOSTR: '00:00', HORAFIMSTR: '24:00', CONSEXTRAINTER: 0
  };
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{
        CODSITUACAO: 'A', CODTABFOLGA: '035.0090', CODCOLIGADA: 1
      }]) };
    }
    if ((options.method || 'GET') === 'POST') {
      return { ok: false, status: 500, text: async () => JSON.stringify({
        messages: [{ code: '0007', type: 'error', detail: 'Chave duplicada' }]
      }) };
    }
    consultasFolgas += 1;
    const body = consultasFolgas === 1
      ? { messages: [{ code: '0003', type: 'info' }], data: null, length: 0 }
      : [folgaExistente];
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const { service, statements } = loadService({
    enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl,
    consoleImpl: { error: (message) => diagnosticos.push(JSON.parse(message)) }
  });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-duplicado' });
  assert.equal(result.status, 'INCERTO');
  assert.equal(consultasFolgas, 2);
  assert.equal(diagnosticos.length, 1);
  assert.equal(diagnosticos[0].event, 'rm_folgas_post_diagnostico');
  assert.equal(diagnosticos[0].payload[0].DATA, '2026-10-05T00:00:00-03:00');
  assert.equal(diagnosticos[0].comparacao[0].getDepois[0].completa, true);
  const falha = statements.find(({ sql, binds }) => /insert into sgn_esc_rm_log/i.test(sql) && binds.status === 'FALHA');
  assert.match(falha.binds.payloadResumo, /diagnostico_id=op-test/);
});

test('timeout no POST reconcilia no GET sem repetir uma escrita ja aplicada', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  let posts = 0;
  let consultasFolgas = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ CODSITUACAO: 'A', CODTABFOLGA: '035.0090', CODCOLIGADA: 1 }]) };
    }
    if ((options.method || 'GET') === 'POST') {
      posts += 1;
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      throw error;
    }
    consultasFolgas += 1;
    const body = consultasFolgas === 1
      ? { messages: [{ code: '0003', type: 'info' }], data: null, length: 0 }
      : [{ DATA: '2026-10-05', CODCOLIGADA: 1, CODTABFOLGA: '035.0090',
        HORAINICIO: 0, HORAFIM: 1440, HORAINICIOSTR: '00:00', HORAFIMSTR: '24:00', CONSEXTRAINTER: 0 }];
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-timeout' });
  assert.equal(result.status, 'ENVIADO', JSON.stringify({ posts, consultasFolgas, logs: statements.filter(({ sql }) => /insert into sgn_esc_rm_log/i.test(sql)).map(({ binds }) => binds) }));
  assert.equal(posts, 1);
  assert.equal(consultasFolgas, 2);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'ENVIADO');
});

test('timeout no POST nao repete escrita quando GET ainda nao confirma', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  let posts = 0;
  let consultasFolgas = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ CODSITUACAO: 'A', CODTABFOLGA: '035.0090', CODCOLIGADA: 1 }]) };
    }
    if ((options.method || 'GET') === 'POST') {
      posts += 1;
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      throw error;
    }
    consultasFolgas += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({
      messages: [{ code: '0003', type: 'info' }], data: null, length: 0
    }) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }], scheduleRows: [row], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-timeout-stale' });
  assert.equal(result.status, 'INCERTO');
  assert.equal(posts, 1);
  assert.equal(consultasFolgas, 3);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'INCERTO');
  assert.match(updates[1].binds.erro, /Timeout de escrita/);
});

test('lote de INCERTO por timeout anterior apenas verifica, sem novo POST', async () => {
  const row = {
    ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
  };
  let posts = 0;
  const fetchImpl = async (url, options) => {
    if ((options.method || 'GET') === 'POST') posts += 1;
    const body = url.includes('/funcionario')
      ? [{ CPF: '12345678901', CODCOLIGADA: 1, CHAPA: '035.0090', CODSITUACAO: 'A' }]
      : { messages: [{ code: '0003', type: 'info' }], data: null, length: 0 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const incerto = { ...envio, MES_REF: '2026-10-01', STATUS: 'INCERTO',
    ERRO: 'Falha ao chamar RM em POST /folgas: timeout apos 1000ms' };
  const { service, statements } = loadService({ enabled: true, rows: [], scheduleRows: [row],
    programacoesRows: [programacaoAtual], currentEnviosRows: [incerto], fetchImpl });
  const plano = await service.prepararGrupoRmComErro(grupoErro);
  assert.equal(plano.modo, 'SOMENTE_VERIFICAR');
  const resultado = await service.reprocessarGrupoRmComErro(grupoErro);
  assert.equal(resultado.acao, 'INCERTO');
  assert.equal(posts, 0);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'INCERTO');
});

function loadEscalaService({ failQueue = false, criticas = [], selectedIds = [90], admissionDate = null, dismissalDate = null,
  missingDay = null, absences = [], dayOverrides = {}, periodStart = '2026-10-05', periodEnd = '2026-11-01',
  envioHistorico = [], diasRevisoes = [] } = {}) {
  const operations = [];
  const statements = [];
  const validatedSchedules = [];
  const connection = {
    async execute(sql, binds) {
      statements.push({ sql, binds });
      if (/user_tab_columns/i.test(sql)) {
        return { rows: binds.tableName === 'SGN_ESC_SECAO'
          ? [{ COLUMN_NAME: 'STATUS' }] : [{ COLUMN_NAME: 'ATIVA' }] };
      }
      if (/select domingo_6h_habilitado, domingo_1x1_habilitado from sgn_esc_loja/i.test(sql)) {
        return { rows: [{ DOMINGO_6H_HABILITADO: 0, DOMINGO_1X1_HABILITADO: 1 }] };
      }
      if (/select max\(p\.revisao\)/i.test(sql)) return { rows: [{ REVISAO: 7 }] };
      if (/select envio_id, revisao, status, to_char\(dt_hr_alter, 'YYYY-MM-DD HH24:MI:SS'\) as dt_hr_alter from sgn_esc_rm_envio/i.test(sql)) return { rows: envioHistorico };
      if (/select p\.revisao, to_char\(d\.dt/i.test(sql)) return { rows: diasRevisoes };
      if (/update sgn_esc_rm_envio\s+set status = 'SUPERADO'/i.test(sql)) return { rowsAffected: 0 };
      if (/from sgn_esc_pendencia_func/i.test(sql)) return { rows: [] };
      if (/from sgn_esc_ausencia/i.test(sql)) return { rows: absences };
      if (/select distinct p\.escfunc_id/i.test(sql)) return { rows: [{ ESCFUNC_ID: 90 }] };
      if (/select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario/i.test(sql)) return { rows: [{ ESCFUNC_ID: 90, DT_DEMISS: dismissalDate, STATUS: 'A' }] };
      if (/select p\.escprog_id, p\.escfunc_id, p\.revisao/i.test(sql)) {
        return { rows: selectedIds.map((id) => ({ ESCPROG_ID: 100 + id, ESCFUNC_ID: id, REVISAO: 7 })) };
      }
      if (/from sgn_esc_prog p\s+left join sgn_esc_funcionario f/i.test(sql)) {
        return { rows: Array.from({ length: 28 }, (_, index) => {
          const date = new Date(`${periodStart}T00:00:00Z`);
          date.setUTCDate(date.getUTCDate() + index);
          return { ESCFUNC_ID: 90, CHAPA: '000090', NOME: 'Teste', DT_ADMISS: admissionDate, DT_DEMISS: dismissalDate,
            FUNCAO_DESCR: 'OPERADOR DE CAIXA', DT: date.toISOString().slice(0, 10),
            PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58',
            ...(dayOverrides[date.toISOString().slice(0, 10)] || {}) };
        }).filter((row) => row.DT !== missingDay) };
      }
      if (/update sgn_esc_prog set oficializada/i.test(sql)) {
        operations.push('approve');
        return { rowsAffected: 1 };
      }
      if (/insert into sgn_esc_rm_envio/i.test(sql)) {
        operations.push('queue');
        if (failQueue) throw new Error('outbox unavailable');
        return { rowsAffected: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); }
  };
  const module = { exports: {} };
  const dependencies = {
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
    './catalogService': { getAllowedProfileKeys: async () => new Set(['528:70', '360:70', '300:15']),
      listTransferDatesByLojaMes: async () => new Map() },
    './escalaEventService': {
      createOperationId: () => 'op-queue',
      appendEvent: async () => { operations.push('event'); }
    },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({ inicio: periodStart, fim: periodEnd }) },
    '../domain/officializationDates': require('../src/domain/officializationDates'),
    '../domain/fixedCarry': require('../src/domain/fixedCarry'),
    '../domain/portariaSection': require('../src/domain/portariaSection'),
    '../domain/employeeStatus': require('../src/domain/employeeStatus'),
    '../domain/sectionRollout': require('../src/domain/sectionRollout'),
    '../domain/parametros': require('../src/domain/parametros'),
    './previousSundayService': require('../src/services/previousSundayService'),
    './workRegimeService': { listEffective: async () => new Map() },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../utils/scheduleDiff': { buildDiaAlteracoes: () => [] },
    '../rules/escalaRules': { validarCriticasEscopo: (payload) => {
      validatedSchedules.push(payload.funcionarios);
      return criticas;
    } }
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const context = vm.createContext({ module, require: (name) => dependencies[name], console });
  vm.runInContext(source, context);
  vm.runInContext("getHojeIso = () => '2026-10-01';", context);
  return { service: module.exports, operations, statements, validatedSchedules };
}

test('oficializacao grava pendencia e evento antes do commit', async () => {
  const { service, operations } = loadEscalaService();
  const result = await service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 });
  assert.equal(result.affectedRows, 1);
  assert.equal(result.operacaoId, 'op-queue');
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

test('oficializacao ignora cabecalhos sem dias ao selecionar programacoes', async () => {
  const { service, statements } = loadEscalaService();
  await service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 });
  const selection = statements.find(({ sql }) => /select p\.escprog_id, p\.escfunc_id, p\.revisao/i.test(sql));
  assert.match(selection.sql, /exists \(select 1 from sgn_esc_prog_dia d where d\.escprog_id = p\.escprog_id\)/i);
});

test('falha ao registrar pendencia reverte a oficializacao', async () => {
  const { service, operations } = loadEscalaService({ failQueue: true });
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 }),
    /outbox unavailable/
  );
  assert.deepEqual(operations, ['approve', 'queue', 'rollback']);
});

test('criticas bloqueiam oficializacao sem enfileirar envio ao RM', async () => {
  const { service, operations } = loadEscalaService({ criticas: ['Teste: seis dias consecutivos.'] });
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 }),
    (error) => error.statusCode === 422 && error.details?.[0] === 'Teste: seis dias consecutivos.'
  );
  assert.deepEqual(operations, ['rollback']);
});

test('oficializacao da secao recusa um dia ausente na transacao', async () => {
  const { service, operations } = loadEscalaService({ missingDay: '2026-10-12' });
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 }),
    (error) => error.statusCode === 422 && /dias sem programacao/.test(error.message)
  );
  assert.deepEqual(operations, ['rollback']);
});

test('oficializacao aceita dia sem lancamento quando coberto por ferias do RM', async () => {
  const { service, operations } = loadEscalaService({ missingDay: '2026-10-12',
    absences: [{ ESCFUNC_ID: 90, DT_INIC: '2026-10-12', DT_FIM: '2026-10-12' }] });
  const result = await service.oficializarEscala({
    lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003, escfuncIds: [90]
  });
  assert.equal(result.affectedRows, 1);
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

test('oficializacao valida ausencia vigente sobre folga gravada e preserva FDO', async () => {
  const { service, operations, validatedSchedules } = loadEscalaService({
    dayOverrides: {
      '2026-10-12': { PROGRAMACAO: 'F' },
      '2026-10-13': { PROGRAMACAO: 'F' },
      '2026-10-14': { PROGRAMACAO: 'F' },
      '2026-10-15': { PROGRAMACAO: 'F' },
      '2026-10-16': { PROGRAMACAO: 'FDO' }
    },
    absences: [
      { ESCFUNC_ID: 90, DT_INIC: '2026-10-14', DT_FIM: '2026-10-14', MOTIVO: 'AFASTAMENTO' },
      { ESCFUNC_ID: 90, DT_INIC: '2026-10-15', DT_FIM: '2026-10-15', MOTIVO: 'FÉRIAS' }
    ]
  });
  await service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 });
  const days = validatedSchedules[0][0].dias;
  assert.equal(days.find((day) => day.data === '2026-10-14').programacao, 'AFA');
  assert.equal(days.find((day) => day.data === '2026-10-15').programacao, 'FER');
  assert.equal(days.find((day) => day.data === '2026-10-16').programacao, 'FDO');
  const { validarRegrasFuncionario } = require('../src/rules/escalaRules');
  assert.equal(validarRegrasFuncionario(validatedSchedules[0][0])
    .some((critica) => /possui 3 folgas na semana/.test(critica)), false);
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

test('oficializacao nao exige dia anterior a admissao do funcionario', async () => {
  const { service, operations } = loadEscalaService({ admissionDate: '2026-10-06', missingDay: '2026-10-05' });
  const result = await service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 });
  assert.equal(result.affectedRows, 1);
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

test('oficializacao com IDs recusa dia futuro ausente', async () => {
  const { service, operations } = loadEscalaService({ missingDay: '2026-10-12' });
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003, escfuncIds: [90] }),
    (error) => error.statusCode === 422 && /dias sem programacao/.test(error.message)
  );
  assert.deepEqual(operations, ['rollback']);
});

test('oficializacao de novembro ignora 01/11 ausente', async () => {
  const { service, operations } = loadEscalaService({
    missingDay: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-08'
  });
  const result = await service.oficializarEscala({
    lojaId: 35, mesRef: '2026-11-01', escsecaoId: 2003, escfuncIds: [90]
  });
  assert.equal(result.affectedRows, 1);
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

test('envio RM pendente nao transmite dias posteriores a demissao', async () => {
  const { service, statements } = loadService({
    enabled: true,
    rows: [envio],
    scheduleRows: [{ ESCFUNC_ID: 90, DT: new Date('2026-10-05T00:00:00Z'), APOS_DEMISSAO: 1 }]
  });
  await assert.rejects(
    service.oficializarNoRm({ lojaId: 35, mesRef: '2026-10-01', revisao: 7, escfuncIds: [90], exigirEscala: true }),
    /Envio RM suspenso/
  );
  const query = statements.find(({ sql }) => /from sgn_esc_prog p/i.test(sql));
  assert.match(query.sql, /trunc\(d\.dt\) > trunc\(f\.dt_demiss\)/i);
});

test('demissao no RM bloqueia oficializacao de dias posteriores sem enfileirar envio', async () => {
  const { service, operations } = loadEscalaService({ dismissalDate: '2026-10-04' });
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003 }),
    (error) => error.statusCode === 422 && /demissao registrada no RM/i.test(error.message)
  );
  assert.deepEqual(operations, ['rollback']);
});

test('funcionario solicitado sem escala ativa bloqueia oficializacao', async () => {
  const { service, operations } = loadEscalaService();
  await assert.rejects(
    service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003, escfuncIds: [90, 91] }),
    (error) => error.statusCode === 422 && error.details?.[0]?.includes('91')
  );
  assert.deepEqual(operations, ['rollback']);
});

test('edicao apos oficializacao supera envio pendente na mesma transacao', async () => {
  const statements = [];
  const module = { exports: {} };
  const dependencies = {
    '../db/oracle': { withConnection: async () => {}, oracledb: { OUT_FORMAT_OBJECT: 1 } },
    './catalogService': {},
    './escalaEventService': { appendEvent: async () => statements.push('event') },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': {},
    '../domain/officializationDates': require('../src/domain/officializationDates'),
    '../domain/fixedCarry': require('../src/domain/fixedCarry'),
    '../domain/portariaSection': require('../src/domain/portariaSection'),
    '../domain/employeeStatus': require('../src/domain/employeeStatus'),
    '../domain/sectionRollout': require('../src/domain/sectionRollout'),
    '../domain/parametros': require('../src/domain/parametros'),
    './previousSundayService': require('../src/services/previousSundayService'),
    './workRegimeService': { listEffective: async () => new Map() },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../utils/scheduleDiff': { buildDiaAlteracoes: () => [{ data: '2026-10-05' }] },
    '../rules/escalaRules': { validarCriticasEscopo: () => [] }
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  vm.runInNewContext(source, { module, require: (name) => dependencies[name], console });
  await module.exports._private.appendMudancaEscala({
    async execute(sql, binds) {
      assert.match(sql, /set status = 'SUPERADO'/);
      assert.match(sql, /status = 'PENDENTE'/);
      assert.equal(binds.revisaoAnterior, 7);
      statements.push('outbox');
    }
  }, {
    lojaId: 35, mesRef: '2026-10-01', funcionario: { escfuncId: 90 },
    anteriores: [{}], novos: [{}], revisaoAnterior: 7, revisaoNova: 8,
    situacao: 'POS_OFICIALIZACAO'
  });
  assert.deepEqual(statements, ['outbox', 'event']);
});

const linhaFolga = {
  ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
  REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0
};
const funcionarioRmOk = { ok: true, status: 200, text: async () => JSON.stringify([{ CODSITUACAO: 'A', CODTABFOLGA: '035.0090', CODCOLIGADA: 1 }]) };
const folgasVazias = { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ code: '0003', type: 'info' }], data: null, length: 0 }) };

test('classificarFalhaRm separa falha certa de escrita sem confirmacao', () => {
  const { service } = loadService({ enabled: true, rows: [] });
  const { classificarFalhaRm } = service._private;
  const semResposta = (metodo) => Object.assign(new Error('x'), { rmMetodo: metodo, rmSemResposta: true });
  assert.deepEqual({ ...classificarFalhaRm(semResposta('GET')) }, { motivoCodigo: 'RM_INDISPONIVEL', incerto: false });
  assert.deepEqual({ ...classificarFalhaRm(semResposta('POST'), { escritaIniciada: true }) },
    { motivoCodigo: 'RM_ESCRITA_SEM_CONFIRMACAO', incerto: true });
  assert.deepEqual({ ...classificarFalhaRm(Object.assign(new Error('x'), { rmMetodo: 'POST', statusCode: 502 }), { escritaIniciada: true }) },
    { motivoCodigo: 'RM_ESCRITA_SEM_CONFIRMACAO', incerto: true });
  assert.deepEqual({ ...classificarFalhaRm(Object.assign(new Error('x'), { rmMetodo: 'POST', statusCode: 400 }), { escritaIniciada: true }) },
    { motivoCodigo: 'RM_REJEITOU', incerto: false });
  assert.deepEqual({ ...classificarFalhaRm(Object.assign(new Error('x'), { rmMetodo: 'GET', statusCode: 401 })) },
    { motivoCodigo: 'RM_CREDENCIAL', incerto: false });
  assert.deepEqual({ ...classificarFalhaRm(new Error('CPF nao cadastrado para o funcionario 1.')) },
    { motivoCodigo: 'RM_CADASTRO', incerto: false });
  assert.deepEqual({ ...classificarFalhaRm(new Error('inesperado'), { escritaIniciada: true }) },
    { motivoCodigo: 'RM_ERRO', incerto: true });
});

test('RM fora do ar antes de qualquer escrita registra FALHA, nao INCERTO', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }],
    scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-refused' });
  assert.equal(result.status, 'FALHA');
  assert.deepEqual([...result.motivos], ['RM_INDISPONIVEL']);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'FALHA');
});

test('RM rejeita o POST com 4xx: FALHA sem ambiguidade', async () => {
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) return funcionarioRmOk;
    if ((options.method || 'GET') === 'POST') {
      return { ok: false, status: 400, text: async () => JSON.stringify({ messages: [{ detail: 'payload invalido' }] }) };
    }
    return folgasVazias;
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }],
    scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-400' });
  assert.equal(result.status, 'FALHA');
  assert.deepEqual([...result.motivos], ['RM_REJEITOU']);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'FALHA');
});

test('conexao cai durante o POST sem resposta: INCERTO', async () => {
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) return funcionarioRmOk;
    if ((options.method || 'GET') === 'POST') {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    return folgasVazias;
  };
  const { service, statements } = loadService({ enabled: true, rows: [{ ...envio, MES_REF: '2026-10-01' }],
    scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-reset' });
  assert.equal(result.status, 'INCERTO');
  assert.deepEqual([...result.motivos], ['RM_ESCRITA_SEM_CONFIRMACAO']);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'INCERTO');
});

test('verificacao de INCERTO com RM fora do ar continua INCERTO e preserva o marcador', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const incerto = { ...envio, MES_REF: '2026-10-01', STATUS: 'INCERTO',
    ERRO: 'Timeout de escrita no RM: consulta ainda nao confirma as folgas.' };
  const { service, statements } = loadService({ enabled: true, rows: [incerto],
    scheduleRows: [linhaFolga], fetchImpl });
  const resultados = await service.processarPendenciasRm({ incertos: true });
  assert.equal(resultados[0].status, 'INCERTO');
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  const final = updates[updates.length - 1];
  assert.equal(final.binds.status, 'INCERTO');
  assert.match(final.binds.erro, /Timeout de escrita/);
});

test('worker reagenda RM fora do ar com espera crescente e identifica o worker no claim', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const { service, statements } = loadService({ enabled: true, rows: [], scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarEnvioRm({ ...envio, MES_REF: '2026-10-01', TENTATIVAS: 0 },
    { worker: { id: 'srv:1', maxTentativas: 8 } });
  assert.equal(result.status, 'PENDENTE');
  assert.equal(result.reagendado, true);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.match(updates[0].sql, /worker_id = :workerId, dt_hr_claim = sysdate/);
  assert.equal(updates[0].binds.workerId, 'srv:1');
  assert.match(updates[1].sql, /status = 'PENDENTE'[\s\S]*proxima_tentativa = sysdate \+ :esperaMinutos \/ 1440/);
  assert.ok(updates[1].binds.esperaMinutos >= 1 && updates[1].binds.esperaMinutos <= 1.2);
});

test('worker desiste depois do maximo de tentativas e grava FALHA', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const { service, statements } = loadService({ enabled: true, rows: [], scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarEnvioRm({ ...envio, MES_REF: '2026-10-01', TENTATIVAS: 7 },
    { worker: { id: 'srv:1', maxTentativas: 8 } });
  assert.equal(result.status, 'FALHA');
  assert.equal(result.reagendado, undefined);
  const updates = statements.filter(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.equal(updates[1].binds.status, 'FALHA');
});

test('sem worker, RM fora do ar continua FALHA como antes', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const { service } = loadService({ enabled: true, rows: [], scheduleRows: [linhaFolga], fetchImpl });
  const result = await service.processarEnvioRm({ ...envio, MES_REF: '2026-10-01', TENTATIVAS: 0 });
  assert.equal(result.status, 'FALHA');
});

test('so falha certa por RM indisponivel e transitoria; espera cresce ate 60 minutos', () => {
  const { service } = loadService({ enabled: true, rows: [] });
  const { isFalhaTransitoriaRm, calcularEsperaMinutos } = service._private;
  assert.equal(isFalhaTransitoriaRm({ motivos: ['RM_INDISPONIVEL'] }), true);
  assert.equal(isFalhaTransitoriaRm({ motivos: ['RM_ESCRITA_SEM_CONFIRMACAO'] }), false);
  assert.equal(isFalhaTransitoriaRm({ motivos: ['RM_INDISPONIVEL', 'RM_CADASTRO'] }), false);
  assert.equal(isFalhaTransitoriaRm({ motivos: [] }), false);
  const meio = () => 0.5;
  assert.deepEqual([1, 2, 3, 4, 7, 8, 20].map((n) => calcularEsperaMinutos(n, meio)), [1, 2, 4, 8, 60, 60, 60]);
  assert.equal(calcularEsperaMinutos(3, () => 0), 3.2);
  assert.equal(calcularEsperaMinutos(3, () => 1), 4.8);
});

test('PROCESSANDO travado vira INCERTO com marcador de verificacao, nunca PENDENTE', async () => {
  const statements = [];
  const connection = {
    async execute(sql, binds) {
      statements.push({ sql, binds });
      if (/select envio_id, loja, mes_ref, escfunc_id, revisao, tentativas/i.test(sql)) {
        return { rows: [{ ENVIO_ID: 5, LOJA: 18, MES_REF: '2026-10-01', ESCFUNC_ID: 90, REVISAO: 7, TENTATIVAS: 1 }] };
      }
      if (/update sgn_esc_rm_envio/i.test(sql)) return { rowsAffected: 1 };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async commit() {}
  };
  const module = { exports: {} };
  const dependencies = {
    'node:crypto': { randomUUID: () => 'x' },
    '../config/env': { getEnv: () => ({ rm: { enabled: true } }) },
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1 } },
    '../domain/shiftValidation': require('../src/domain/shiftValidation'),
    '../domain/operationalPeriod': { getOperationalPeriodIso: () => ({}) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/rmIntegrationService.js'), 'utf8'),
    { module, require: (name) => dependencies[name], console });
  const service = module.exports;

  const previa = await service.recuperarProcessandoTravados({ lojas: [18], aplicar: false });
  assert.equal(previa.length, 1);
  assert.equal(statements.filter(({ sql }) => /update/i.test(sql)).length, 0);
  assert.match(statements[0].sql, /and loja in \(:loja0\)/);

  await service.recuperarProcessandoTravados({ lojas: [18], aplicar: true });
  const update = statements.find(({ sql }) => /update sgn_esc_rm_envio/i.test(sql));
  assert.match(update.sql, /status = 'INCERTO'/);
  assert.doesNotMatch(update.sql, /'PENDENTE'/);
  assert.equal(service._private.isEscritaIncertaRm(update.binds.erro), true);
});

test('oficializacao com INCERTO anterior grava pendencia aguardando e agrupa a fila na mesma transacao', async () => {
  const { service, operations, statements } = loadEscalaService({
    envioHistorico: [{ ENVIO_ID: 3, REVISAO: 6, STATUS: 'INCERTO' }]
  });
  const result = await service.oficializarEscala({ lojaId: 35, mesRef: '2026-10-01', escsecaoId: 2003,
    justificativa: 'Troca de folga', origemDetalhe: 'V2_RETIFICACAO', sessaoId: 9 });
  assert.equal(JSON.stringify(result.statusRm), JSON.stringify({ AGUARD_RECONCILIACAO: 1 }));
  const agrupa = statements.findIndex(({ sql }) => /set status = 'SUPERADO', erro = 'Agrupado/i.test(sql));
  const insere = statements.findIndex(({ sql }) => /insert into sgn_esc_rm_envio/i.test(sql));
  assert.ok(agrupa > -1 && agrupa < insere);
  assert.equal(statements[insere].binds.status, 'AGUARD_RECONCILIACAO');
  assert.deepEqual(operations, ['approve', 'queue', 'event', 'commit']);
});

const aguardando = { ...envio, MES_REF: '2026-10-01', STATUS: 'AGUARD_RECONCILIACAO' };
const grupoAguardando = { LOJA: 35, MES_REF: '2026-10-01', ESCFUNC_ID: 90, REVISAO: 7 };

test('loja fora do worker: envio aguardando sem INCERTO aberto e liberado e enviado na oficializacao', async () => {
  const scheduleRows = [{ ESCFUNC_ID: 90, CHAPA: '035.0090', CPF: '12345678901', CODCOLIGADA: 1,
    REVISAO: 7, DT: '2026-10-05', PROGRAMACAO: 'F', APOS_DEMISSAO: 0 }];
  let posts = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/funcionario')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{
        CPF: '12345678901', CODCOLIGADA: 1, CHAPA: '035.0090', CODSITUACAO: 'A' }]) };
    }
    if ((options.method || 'GET') === 'POST') posts += 1;
    const body = posts ? {} : { messages: [{ code: '0003', type: 'info' }], data: null, length: 0 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const { service, statements } = loadService({ enabled: true, rows: [aguardando], scheduleRows,
    fetchImpl, aguardRows: [grupoAguardando] });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-aguard' });
  assert.equal(result.status, 'ENVIADO');
  assert.equal(result.aguardando, 0);
  assert.equal(posts, 1);
  const grupo = statements.find(({ sql }) => /max\(revisao\) revisao/i.test(sql));
  assert.equal(grupo.binds.escfunc0, 90);
  assert.equal(grupo.binds.mesRef, '2026-10-01');
  assert.ok(statements.some(({ sql }) => /set status = 'PENDENTE', erro = null/i.test(sql)));
});

test('loja fora do worker: com INCERTO que o RM nao confirma, segue aguardando e nada e gravado no RM', async () => {
  const metodos = [];
  const fetchImpl = async (url, options) => {
    metodos.push(options.method || 'GET');
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  };
  const { service, statements } = loadService({ enabled: true, rows: [aguardando], fetchImpl,
    aguardRows: [grupoAguardando], incertoRows: [{ ENVIO_ID: 30, REVISAO: 6, ESCSECAO_ID: 2003 }] });
  const result = await service.processarOperacaoRm({ operacaoId: 'op-aguard-incerto' });
  assert.equal(result.status, 'AGUARD_RECONCILIACAO');
  assert.equal(result.aguardando, 1);
  assert.equal(metodos.some((metodo) => metodo !== 'GET'), false);
  assert.equal(statements.some(({ sql }) => /update sgn_esc_rm_envio/i.test(sql)), false);
});
