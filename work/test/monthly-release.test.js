const test = require('node:test');
const assert = require('node:assert/strict');
const monthlyReleaseService = require('../src/services/monthlyReleaseService');
const { buildFuncionarioRascunho, buildFuncionariosRascunhoBalanceado, buildFuncionariosLiberacao, getPadroesFolgaValidos } = monthlyReleaseService;
const { _private } = require('../src/services/escalaService');
const { validateEscalaPayload } = require('../src/rules/escalaRules');
const catalogService = require('../src/services/catalogService');
catalogService.listTransferDatesByLojaMes = async () => new Map();
catalogService.getAllowedProfileKeys = async (_lojaId, _connection, { apprentice = false } = {}) =>
  new Set(apprentice ? ['300:15'] : ['528:70', '528:100', '504:70', '504:100', '360:70', '300:15']);
const escalaService = require('../src/services/escalaService');
const pendenciaFuncionarioService = require('../src/services/pendenciaFuncionarioService');
const sundayShiftService = require('../src/services/sundayShiftService');
const sundayAlternationService = require('../src/services/sundayAlternationService');
pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map();
sundayShiftService.getStoreEnabled = async () => false;
sundayAlternationService.getStoreEnabled = async () => true;

test('liberacao mensal inclui Gerencia 01.001 de praticos e postos quando listada no catalogo', async () => {
  const original = catalogService.listSecoesByLoja;
  catalogService.listSecoesByLoja = async (loja) => [
    { ESCSECAO_ID: 1, COD_SECAO: `${loja}.01.001`, DESCR: 'Gerencia' },
    { ESCSECAO_ID: 2, COD_SECAO: `${loja}.02.002`, DESCR: 'Frente de Caixa' }
  ];
  try {
    for (const loja of [400, 499, 700, 703, 799]) {
      assert.deepEqual(await monthlyReleaseService._private.listSecoesEscopoOperacionalIds(loja), [1, 2]);
    }
    for (const loja of [399, 500, 699, 800]) {
      assert.deepEqual(await monthlyReleaseService._private.listSecoesEscopoOperacionalIds(loja), [2]);
    }
  } finally {
    catalogService.listSecoesByLoja = original;
  }
});

test('escala aberta mostra apenas aprendizes da Gerencia em postos e praticos', () => {
  const rows = [
    { ESCFUNC_ID: 1, CADASTRO_COD_SECAO: '703.01.001', CADASTRO_FUNCAO_DESCR: 'JOVEM APRENDIZ' },
    { ESCFUNC_ID: 2, CADASTRO_COD_SECAO: '703.01.001', CADASTRO_FUNCAO_DESCR: 'GERENTE' },
    { ESCFUNC_ID: 3, CADASTRO_COD_SECAO: '703.02.002', CADASTRO_SECAO_DESCR: 'Frente de Caixa', CADASTRO_FUNCAO_DESCR: 'FRENTISTA' }
  ];
  assert.deepEqual(_private.filtrarLinhasForaDoEscopoAtual(rows, '2099-12-01', 703, true)
    .map((row) => row.ESCFUNC_ID), [1, 3]);
  assert.deepEqual(_private.filtrarLinhasForaDoEscopoAtual(rows, '2099-12-01', 703, false)
    .map((row) => row.ESCFUNC_ID), [1, 3]);
  assert.deepEqual(_private.filtrarLinhasForaDoEscopoAtual(rows, '2099-12-01', 35, true)
    .map((row) => row.ESCFUNC_ID), [3]);
  assert.equal(_private.filtrarLinhasForaDoEscopoAtual(rows, '2020-01-01', 703).length, 3);
});

test('catalogo da escala existente inclui aprendiz da Gerencia sem dias gerados', () => {
  const rows = [{ ESCFUNC_ID: 10, ESCSECAO_ID: 20 }];
  const catalogo = [
    { ESCFUNC_ID: 10, ESCSECAO_ID: 20, LOJA: 703, COD_SECAO: '703.02.002' },
    { ESCFUNC_ID: 11, ESCSECAO_ID: 21, LOJA: 703, COD_SECAO: '703.01.001' },
    { ESCFUNC_ID: 12, ESCSECAO_ID: 22, LOJA: 703, COD_SECAO: '703.02.004' }
  ];
  assert.deepEqual(_private.filtrarFuncionariosCatalogoPorSecoesEscala(catalogo, rows)
    .map((employee) => employee.ESCFUNC_ID), [10, 11]);
});

test('liberacao acrescenta aprendiz da Gerencia sem recriar escala existente do posto', async () => {
  const originals = {
    listSecoesByLoja: catalogService.listSecoesByLoja,
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listEscalasResumo: escalaService.listEscalasResumo,
    listEscalas: escalaService.listEscalas,
    listFixosEscala: escalaService.listFixosEscala
  };
  catalogService.listSecoesByLoja = async () => [
    { ESCSECAO_ID: 10, COD_SECAO: '703.01.001', DESCR: 'Gerencia' },
    { ESCSECAO_ID: 20, COD_SECAO: '703.02.002', DESCR: 'Frente de Caixa' }
  ];
  catalogService.listFuncionariosByLoja = async () => [
    { ESCFUNC_ID: 11, LOJA: 703, CHAPA: '703.0011', NOME: 'Aprendiz',
      ESCSECAO_ID: 10, ESCFUNCAO_ID: 2, FUNCAO_DESCR: 'JOVEM APRENDIZ',
      HR_ENT1: '08:00', HR_SAI1: '12:00' },
    { ESCFUNC_ID: 12, LOJA: 703, CHAPA: '703.0012', NOME: 'Frentista',
      ESCSECAO_ID: 20, ESCFUNCAO_ID: 3, FUNCAO_DESCR: 'FRENTISTA',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' }
  ];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listEscalasResumo = async () => [{ LOJA: 703 }];
  escalaService.listEscalas = async () => [];
  escalaService.listFixosEscala = async () => [];
  try {
    const preview = await monthlyReleaseService.liberarEscalaLojaMes({ lojaId: 703,
      mesRef: '2026-12-01', hojeIso: '2026-11-25', dryRun: true });
    assert.equal(preview.prevista, true);
    assert.equal(preview.funcionarios, 1);
  } finally {
    Object.assign(catalogService, {
      listSecoesByLoja: originals.listSecoesByLoja,
      listFuncionariosByLoja: originals.listFuncionariosByLoja,
      listTurnosByLoja: originals.listTurnosByLoja,
      listAusenciasByLojaMes: originals.listAusenciasByLojaMes
    });
    Object.assign(escalaService, {
      listEscalasResumo: originals.listEscalasResumo,
      listEscalas: originals.listEscalas,
      listFixosEscala: originals.listFixosEscala
    });
  }
});

test('domingo 1x1 parametrizado amplia os padroes de folga sem liberar mais de duas folgas semanais', () => {
  const enforced = getPadroesFolgaValidos(true);
  const relaxed = getPadroesFolgaValidos(false);
  assert.ok(relaxed.length > enforced.length);
  assert.ok(relaxed.some((pattern) => pattern.filter((day) => day === 6 || day === 13).length === 0));
  assert.ok(enforced.every((pattern) => pattern.filter((day) => day === 6 || day === 13).length === 1));
});

test('monthly release builds draft only from today onward', () => {
  const funcionario = {
    ESCFUNC_ID: 10,
    CHAPA: '000010',
    NOME: 'Funcionario Teste',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30
  };
  const turno = {
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, turno, '2026-08-01', '2026-08-15');

  assert.equal(rascunho.escfuncId, 10);
  assert.equal(rascunho.escsecaoTurnoId, 40);
  assert.equal(rascunho.dias[0].data, '2026-08-15');
  assert.equal(rascunho.dias.at(-1).data, '2026-09-06');
  assert.equal(rascunho.dias.some((dia) => dia.programacao === 'F'), true);
  assert.equal(rascunho.dias.some((dia) => dia.programacao === 'TRB'), true);
});

test('generation preserves a registered six-hour base on Sundays and records its profile', () => {
  const employee = {
    ESCFUNC_ID: 10, CHAPA: '0010', ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '11:00', HR_ENT2: '12:10', HR_SAI2: '15:10'
  };
  const draft = buildFuncionarioRascunho(employee, null, '2026-12-01', '2026-11-30', 0, null,
    { domingo6h: true, allowedProfiles: new Set(['360:70']) });
  const sunday = draft.dias.find((day) => day.programacao === 'TRB'
    && new Date(`${day.data}T12:00:00`).getDay() === 0);
  assert.ok(sunday);
  assert.deepEqual([sunday.hrEnt1, sunday.hrSai1, sunday.hrEnt2, sunday.hrSai2],
    ['08:00', '11:00', '12:10', '15:10']);
  assert.equal(sunday.jornadaMinutos, 360);
  assert.equal(sunday.intervaloMinutos, 70);
});

test('December 2026 release starts on November 30 and excludes November 29', () => {
  const employee = {
    ESCFUNC_ID: 11, CHAPA: '0011', NOME: 'Funcionario Dezembro',
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const draft = buildFuncionarioRascunho(employee, null, '2026-12-01', '2026-11-09');
  assert.equal(draft.dias[0].data, '2026-11-30');
  assert.equal(draft.dias.at(-1).data, '2027-01-03');
  assert.equal(draft.dias.length, 35);
  assert.ok(!draft.dias.some((day) => day.data === '2026-11-29'));
});

test('12x36 draft alternates duty and rest without 5x2 balancing', () => {
  const employee = {
    ESCFUNC_ID: 7001, CHAPA: '700.0001', NOME: 'Plantao', ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    REGIME_ESCALA: '12X36', DT_ANCORA_12X36: '2026-12-01',
    HR_ENT1: '20:00', HR_SAI1: '01:30', HR_ENT2: '02:30', HR_SAI2: '08:00'
  };
  const draft = buildFuncionarioRascunho(employee, null, '2026-12-01', '2026-12-01');
  assert.equal(draft.regimeEscala, '12X36');
  assert.deepEqual(draft.dias.slice(0, 4).map((day) => day.programacao), ['TRB', 'F', 'TRB', 'F']);
  assert.equal(draft.dias[0].hrEnt1, '20:00');
  assert.deepEqual(validateEscalaPayload({ lojaId: 700, mesRef: '2026-12-01', funcionarios: [draft] }), []);
});

test('monthly release uses the employee schedule before the section shift', () => {
  const funcionario = {
    ESCFUNC_ID: 10, CHAPA: '000010', NOME: 'Funcionario Teste',
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '09:00', HR_SAI1: '13:00', HR_ENT2: '14:10', HR_SAI2: '18:58'
  };
  const turno = {
    ESCSECAOTURNO_ID: 40, ESCSECAO_ID: 20,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const rascunho = buildFuncionarioRascunho(funcionario, turno, '2026-10-05', '2026-10-05');
  const trabalho = rascunho.dias.find((dia) => dia.programacao === 'TRB');
  assert.ok(trabalho);
  assert.equal(trabalho.hrEnt1, '09:00');
  assert.equal(trabalho.hrSai2, '18:58');
});

test('scale upsert after inactive month uses a revision above inactive history', () => {
  assert.equal(_private.escolherRevisaoParaUpsertSemNovaRevisao(null, null), 0);
  assert.equal(_private.escolherRevisaoParaUpsertSemNovaRevisao(2, 4), 2);
  assert.equal(_private.escolherRevisaoParaUpsertSemNovaRevisao(null, 0), 1);
  assert.equal(_private.escolherRevisaoParaUpsertSemNovaRevisao(null, 7), 8);
});

test('history query adapts to legacy audit columns', () => {
  const columns = new Set(['ESCAUDITORIA_ID', 'USUARIO', 'TIPO_ACAO', 'OBJETO', 'ESCPROG_ID', 'DESCRICAO', 'CRIADO_EM']);
  const query = _private.buildHistoricoAuditoriaQuery(columns, { lojaId: 2, mesRef: '2026-10-01', lojasPermitidas: [2] });

  assert.match(query.sql, /a\.escauditoria_id as auditoria_id/);
  assert.match(query.sql, /a\.usuario as login/);
  assert.match(query.sql, /a\.descricao as detalhe/);
  assert.doesNotMatch(query.sql, /a\.loja|a\.mes_ref|a\.auditoria_id|a\.dt_hr_incl/);
  assert.deepEqual(query.binds, {});
});

test('history query adapts loja and month filters to text audit columns', () => {
  const columns = new Set(['AUDITORIA_ID', 'LOJA', 'MES_REF', 'DT_HR_INCL']);
  const columnDetails = new Map([
    ['LOJA', { dataType: 'VARCHAR2' }],
    ['MES_REF', { dataType: 'VARCHAR2' }],
    ['DT_HR_INCL', { dataType: 'DATE' }]
  ]);
  const query = _private.buildHistoricoAuditoriaQuery(
    columns,
    { lojaId: 2, mesRef: '2026-10-01', lojasPermitidas: [2] },
    columnDetails
  );

  assert.match(query.sql, /to_char\(a\.loja\) = :lojaIdText/);
  assert.match(query.sql, /substr\(to_char\(a\.mes_ref\), 1, 10\) = :mesRef/);
  assert.deepEqual(query.binds, { lojaIdText: '2', mesRef: '2026-10-01' });
});

test('history query converts clob audit details before JSON response', () => {
  const columns = new Set(['AUDITORIA_ID', 'DETALHE']);
  const columnDetails = new Map([
    ['DETALHE', { dataType: 'CLOB' }]
  ]);
  const query = _private.buildHistoricoAuditoriaQuery(columns, {}, columnDetails);

  assert.match(query.sql, /dbms_lob\.substr\(a\.detalhe, 1000, 1\) as detalhe/);
});

test('monthly release uses complete operational weeks from first Monday to last Sunday', () => {
  const funcionario = {
    ESCFUNC_ID: 14,
    CHAPA: '000014',
    NOME: 'Funcionario Outubro',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30
  };
  const turno = {
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, turno, '2026-10-01', '2026-01-01');

  assert.equal(rascunho.dias[0].data, '2026-10-05');
  assert.equal(rascunho.dias.at(-1).data, '2026-10-31');
  assert.equal(rascunho.dias.length, 27);
});

test('monthly release distributes 5x2 rests without consecutive Sunday work', () => {
  const funcionario = {
    ESCFUNC_ID: 11,
    CHAPA: '000011',
    NOME: 'Funcionario 5x2',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30
  };
  const turno = {
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, turno, '2026-09-01', '2026-09-01', 0);
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: [rascunho]
  });

  assert.deepEqual(errors, []);
  assert.equal(rascunho.dias.filter((dia) => dia.programacao === 'F').length >= 8, true);
});

test('monthly release uses the configured apprentice profile', () => {
  const funcionario = {
    ESCFUNC_ID: 15,
    CHAPA: '000015',
    NOME: 'Funcionario Aprendiz',
    FUNCAO_DESCR: 'JOVEM APRENDIZ',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, null, '2026-09-01', '2026-09-01', 0, null,
    { apprenticeProfiles: new Set(['440:70']) });
  const trabalho = rascunho.dias.find((dia) => dia.programacao === 'TRB');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: [rascunho]
  });

  assert.equal(rascunho.aprendiz, true);
  assert.equal(trabalho.hrEnt1, '08:00');
  assert.equal(trabalho.hrSai1, '11:40');
  assert.equal(trabalho.hrEnt2, '12:50');
  assert.equal(trabalho.hrSai2, '16:30');
  assert.deepEqual(errors, []);
});

test('monthly release restores missing apprentice exit with the 05:00/00:15 standard', () => {
  const funcionario = {
    ESCFUNC_ID: 16, CHAPA: '000016', NOME: 'Aprendiz', FUNCAO_DESCR: 'JOVEM APRENDIZ',
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, HR_ENT1: '12:45', HR_SAI1: null,
    HR_ENT2: null, HR_SAI2: null
  };
  const rascunho = buildFuncionarioRascunho(funcionario, null, '2026-12-01', '2026-11-30', 0, null,
    { apprenticeProfiles: new Set(['300:15', '240:0']) });
  const trabalho = rascunho.dias.find((dia) => dia.programacao === 'TRB');
  assert.equal(trabalho.hrEnt1, '12:45');
  assert.equal(trabalho.hrSai1, '18:00');
  assert.equal(trabalho.hrEnt2, null);
  assert.equal(trabalho.jornadaMinutos, 300);
  assert.equal(trabalho.intervaloMinutos, 15);
});

test('monthly release treats Oracle second-period placeholders as absent for apprentices', () => {
  const funcionario = {
    ESCFUNC_ID: 17, CHAPA: '000017', NOME: 'Aprendiz', FUNCAO_DESCR: 'JOVEM APRENDIZ',
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, HR_ENT1: '14:00', HR_SAI1: '19:15',
    HR_ENT2: '00:00', HR_SAI2: '00:00'
  };
  const rascunho = buildFuncionarioRascunho(funcionario, null, '2026-12-01', '2026-11-30', 0, null,
    { apprenticeProfiles: new Set(['300:15']) });
  const trabalho = rascunho.dias.find((dia) => dia.programacao === 'TRB');
  assert.equal(trabalho.hrEnt2, null);
  assert.equal(trabalho.hrSai2, null);
  assert.equal(trabalho.jornadaMinutos, 300);
  assert.equal(trabalho.intervaloMinutos, 15);
  const legado = buildFuncionarioRascunho({ ...funcionario, HR_ENT2: 'F', HR_SAI2: 'F' },
    null, '2026-12-01', '2026-11-30', 0, null, { apprenticeProfiles: new Set(['300:15']) });
  const diaLegado = legado.dias.find((dia) => dia.programacao === 'TRB');
  assert.equal(diaLegado.hrEnt2, null);
  assert.equal(diaLegado.jornadaMinutos, 300);
});

test('monthly release automatic patterns do not create consecutive rests', () => {
  const patterns = getPadroesFolgaValidos();
  assert.ok(patterns.length > 0);
  patterns.forEach((pattern) => {
    const folgas = new Set(pattern);
    for (let index = 0; index < 14; index += 1) {
      assert.equal(folgas.has(index) && folgas.has((index + 1) % 14), false, `padrao invalido: ${pattern.join(',')}`);
    }
  });
});

test('monthly release automatic patterns keep at most two rests per week', () => {
  const patterns = getPadroesFolgaValidos();
  assert.ok(patterns.length > 0);
  patterns.forEach((pattern) => {
    const weekOne = pattern.filter((index) => index >= 0 && index <= 6).length;
    const weekTwo = pattern.filter((index) => index >= 7 && index <= 13).length;
    assert.ok(weekOne <= 2, `semana 1 invalida: ${pattern.join(',')}`);
    assert.ok(weekTwo <= 2, `semana 2 invalida: ${pattern.join(',')}`);
  });
});

test('monthly release draft does not include consecutive automatic rests', () => {
  const funcionario = {
    ESCFUNC_ID: 12,
    CHAPA: '000012',
    NOME: 'Funcionario Sem Folga Seguida',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30
  };
  const turno = {
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, turno, '2026-09-01', '2026-09-01', 0);
  const dias = rascunho.dias;
  for (let index = 1; index < dias.length; index += 1) {
    assert.equal(dias[index - 1].programacao === 'F' && dias[index].programacao === 'F', false);
  }
});

test('monthly release draft keeps at most two rests per employee week', () => {
  const funcionarios = Array.from({ length: 8 }, (_, index) => ({
    ESCFUNC_ID: 700 + index,
    CHAPA: `07070${index}`,
    NOME: `Funcionario Semana ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const getWeekKey = (dataIso) => {
    const date = new Date(`${dataIso}T00:00:00`);
    const diffToMonday = date.getDay() === 0 ? -6 : 1 - date.getDay();
    date.setDate(date.getDate() + diffToMonday);
    return date.toISOString().slice(0, 10);
  };

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');

  rascunhos.forEach((funcionario) => {
    const folgasPorSemana = new Map();
    funcionario.dias
      .filter((dia) => dia.programacao === 'F')
      .forEach((dia) => {
        const weekKey = getWeekKey(dia.data);
        folgasPorSemana.set(weekKey, (folgasPorSemana.get(weekKey) || 0) + 1);
      });
    folgasPorSemana.forEach((total) => assert.ok(total <= 2));
  });
});

test('monthly release does not add automatic rest to a week already filled by fixed rests', () => {
  const funcionarios = [{
    ESCFUNC_ID: 880,
    CHAPA: '088000',
    NOME: 'Funcionario Com Fixos Semanais',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const fixos = [
    { ESCFUNC_ID: 880, DT: '2026-09-08', PROGRAMACAO: 'FXF' },
    { ESCFUNC_ID: 880, DT: '2026-09-10', PROGRAMACAO: 'FXF' }
  ];

  const [rascunho] = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01', { fixos });
  const semanaInicial = rascunho.dias.filter((dia) => dia.data >= '2026-09-07' && dia.data <= '2026-09-13');

  assert.equal(semanaInicial.filter((dia) => dia.programacao === 'F').length, 0);
  assert.equal(semanaInicial.filter((dia) => dia.programacao === 'FXF').length, 2);
  assert.ok(rascunho.dias.filter((dia) => dia.data > '2026-09-13' && dia.programacao === 'F').length > 0);
});

test('monthly release applies vacations and absences as protected rest days', () => {
  const funcionarios = [{
    ESCFUNC_ID: 800,
    CHAPA: '080080',
    NOME: 'Funcionario Ausente',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01', {
    ausencias: [
      { ESCFUNC_ID: 800, CHAPA: '080080', DT_INIC: '2026-09-08', DT_FIM: '2026-09-09', MOTIVO: 'FER' },
      { ESCFUNC_ID: 800, CHAPA: '080080', DT_INIC: '2026-09-10', DT_FIM: '2026-09-10', MOTIVO: 'AFA' },
      { ESCFUNC_ID: 999999, CHAPA: '080080', DT_INIC: '2026-09-11', DT_FIM: '2026-09-11', MOTIVO: 'AFASTAMENTO' }
    ],
    fixos: [{ ESCFUNC_ID: 800, DT: '2026-09-02', PROGRAMACAO: 'TRB', HR_ENT1: '07:00', HR_SAI1: '11:00', HR_ENT2: '12:10', HR_SAI2: '15:58' }]
  });
  const dias = new Map(rascunhos[0].dias.map((dia) => [dia.data, dia]));

  assert.equal(dias.get('2026-09-08').programacao, 'FER');
  assert.equal(dias.get('2026-09-09').programacao, 'FER');
  assert.equal(dias.get('2026-09-10').programacao, 'AFA');
  assert.equal(dias.get('2026-09-11').programacao, 'AFA');
  assert.equal(dias.get('2026-09-08').hrEnt1, 'FER');
  assert.equal(dias.get('2026-09-10').hrSai2, 'AFA');
});

test('monthly release preserves fixed rest days before automatic distribution', () => {
  const funcionarios = [{
    ESCFUNC_ID: 810,
    CHAPA: '081081',
    NOME: 'Funcionario Fixo',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01', {
    fixos: [{ ESCFUNC_ID: 810, DT: '2026-09-10', PROGRAMACAO: 'FXF', JUSTIFICATIVA: 'Folga fixa do lider' }]
  });
  const diaFixo = rascunhos[0].dias.find((dia) => dia.data === '2026-09-10');

  assert.equal(diaFixo.programacao, 'FXF');
  assert.equal(diaFixo.hrEnt1, 'FXF');
  assert.equal(diaFixo.justificativa, 'Folga fixa do lider');
});

test('monthly release liberation creates monthly headers with protected absence days', () => {
  const funcionarios = [{
    ESCFUNC_ID: 900,
    CHAPA: '090090',
    NOME: 'Funcionario Liberado',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const liberados = buildFuncionariosLiberacao(funcionarios, turnos, '2026-09-01', '2026-09-01', {
    ausencias: [
      { ESCFUNC_ID: 900, DT_INIC: '2026-09-08', DT_FIM: '2026-09-09', MOTIVO: 'FERIAS' },
      { ESCFUNC_ID: 900, DT_INIC: '2026-09-10', DT_FIM: '2026-09-10', MOTIVO: 'AFASTAMENTO' }
    ]
  });

  assert.equal(liberados.length, 1);
  assert.equal(liberados[0].dias.length, 3);
  assert.deepEqual(liberados[0].dias.map((dia) => [dia.data, dia.programacao]), [
    ['2026-09-08', 'FER'],
    ['2026-09-09', 'FER'],
    ['2026-09-10', 'AFA']
  ]);
  assert.equal(liberados[0].turnoOficial.hrEnt1, '08:00');
});

test('monthly release keeps 07:20 and accepts it when assigned to the store', () => {
  const funcionario = {
    ESCFUNC_ID: 13,
    CHAPA: '000013',
    NOME: 'Funcionario Horario Legado',
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '16:30'
  };

  const rascunho = buildFuncionarioRascunho(funcionario, null, '2026-09-01', '2026-09-01', 0);
  const primeiroTrabalho = rascunho.dias.find((dia) => dia.programacao === 'TRB');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: [rascunho]
  }, { allowedProfiles: new Set(['528:70', '440:70']) });

  assert.equal(primeiroTrabalho.hrEnt1, '08:00');
  assert.equal(primeiroTrabalho.hrSai1, '12:00');
  assert.equal(primeiroTrabalho.hrEnt2, '13:10');
  assert.equal(primeiroTrabalho.hrSai2, '16:30');
  assert.equal(errors.some((error) => error.includes('jornada total')), false);
});

test('December generation converts 08:48 base to 08:24 without changing November', () => {
  const funcionario = { ESCFUNC_ID: 13, CHAPA: '000013', NOME: 'Teste', ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };
  const novembro = buildFuncionarioRascunho(funcionario, null, '2026-11-01', '2026-11-01', 0);
  const dezembro = buildFuncionarioRascunho(funcionario, null, '2026-12-01', '2026-11-30', 0);
  assert.equal(novembro.dias.find((dia) => dia.programacao === 'TRB').hrSai2, '17:58');
  assert.equal(dezembro.dias.find((dia) => dia.programacao === 'TRB').hrSai2, '17:34');
  assert.equal(validateEscalaPayload({ lojaId: 10, mesRef: '2026-12-01', funcionarios: [dezembro] },
    { allowedProfiles: new Set(['528:70', '504:70']) }).some((error) => error.includes('jornada total')), false);
});

test('December generation converts a fixed 08:48 work day and its profile', () => {
  const funcionario = { ESCFUNC_ID: 13, CHAPA: '000013', NOME: 'Teste', ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };
  const fixo = { ESCFUNC_ID: 13, DT: '2026-12-01', PROGRAMACAO: 'TRB',
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58', JORNADA_MINUTOS: 528 };
  const rascunho = buildFuncionarioRascunho(funcionario, null, '2026-12-01', '2026-11-30', 0, null,
    { fixos: [fixo] });
  const dia = rascunho.dias.find((item) => item.data === '2026-12-01');
  assert.equal(dia.hrSai2, '17:34');
  assert.equal(dia.jornadaMinutos, 504);
  assert.equal(dia.intervaloMinutos, 70);
});

test('December generation normalizes an 08:48 shift with 01:40 interval to 08:24 and 01:10', () => {
  const funcionario = { ESCFUNC_ID: 13, CHAPA: '000013', NOME: 'Teste', ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:40', HR_SAI2: '18:28' };
  const novembro = buildFuncionarioRascunho(funcionario, null, '2026-11-01', '2026-11-01', 0);
  const dezembro = buildFuncionarioRascunho(funcionario, null, '2026-12-01', '2026-11-30', 0);
  assert.equal(novembro.dias.find((dia) => dia.programacao === 'TRB').hrEnt2, '13:40');
  const dia = dezembro.dias.find((item) => item.programacao === 'TRB');
  assert.equal(dia.hrEnt2, '13:10');
  assert.equal(dia.hrSai2, '17:34');
  assert.equal(dia.jornadaMinutos, 504);
});

test('December liberation normalizes protected fixed work without changing November', () => {
  const funcionario = { ESCFUNC_ID: 13, CHAPA: '000013', NOME: 'Teste', STATUS: 'A', ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:40', HR_SAI2: '18:28' };
  const fixo = { ESCFUNC_ID: 13, DT: '2026-12-01', PROGRAMACAO: 'TRB',
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:40', HR_SAI2: '18:28',
    JORNADA_MINUTOS: 528, INTERVALO_MINUTOS: 100 };
  const [rascunho] = buildFuncionariosLiberacao([funcionario], [], '2026-12-01', '2026-11-30', { fixos: [fixo] });
  const dia = rascunho.dias.find((item) => item.data === '2026-12-01');
  assert.equal(dia.hrEnt2, '13:10');
  assert.equal(dia.hrSai2, '17:34');
  assert.equal(dia.jornadaMinutos, 504);
  assert.equal(dia.intervaloMinutos, 70);
});

test('monthly release balances rests between employees in the same section and shift', () => {
  const funcionarios = Array.from({ length: 6 }, (_, index) => ({
    ESCFUNC_ID: 100 + index,
    CHAPA: `01010${index}`,
    NOME: `Funcionario ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: rascunhos
  });
  const folgasPorDia = new Map();
  rascunhos.forEach((funcionario) => {
    funcionario.dias
      .filter((dia) => dia.programacao === 'F')
      .forEach((dia) => folgasPorDia.set(dia.data, (folgasPorDia.get(dia.data) || 0) + 1));
  });

  assert.deepEqual(errors, []);
  assert.equal(Math.max(...folgasPorDia.values()) < funcionarios.length, true);
  assert.equal(new Set([...folgasPorDia.values()]).size > 1, true);
});

test('monthly release separates balance by section and shift', () => {
  const funcionarios = [
    { ESCFUNC_ID: 1, CHAPA: 'A1', NOME: 'A1', LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 1, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' },
    { ESCFUNC_ID: 2, CHAPA: 'A2', NOME: 'A2', LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 1, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' },
    { ESCFUNC_ID: 3, CHAPA: 'B1', NOME: 'B1', LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 1, HR_ENT1: '10:00', HR_SAI1: '14:00', HR_ENT2: '15:10', HR_SAI2: '19:58' },
    { ESCFUNC_ID: 4, CHAPA: 'B2', NOME: 'B2', LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 1, HR_ENT1: '10:00', HR_SAI1: '14:00', HR_ENT2: '15:10', HR_SAI2: '19:58' }
  ];
  const turnos = [
    { ESCSECAOTURNO_ID: 40, ESCSECAO_ID: 20, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' },
    { ESCSECAOTURNO_ID: 41, ESCSECAO_ID: 20, HR_ENT1: '10:00', HR_SAI1: '14:00', HR_ENT2: '15:10', HR_SAI2: '19:58' }
  ];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');

  assert.deepEqual(rascunhos.map((item) => item.escsecaoTurnoId).sort(), [40, 40, 41, 41]);
});

test('monthly release balances rests across the whole section before each shift', () => {
  const funcionarios = [];
  for (let index = 0; index < 8; index += 1) {
    const segundoTurno = index >= 4;
    funcionarios.push({
      ESCFUNC_ID: 200 + index,
      CHAPA: `02020${index}`,
      NOME: `Funcionario Secao ${index + 1}`,
      LOJA: 10,
      ESCSECAO_ID: 20,
      ESCFUNCAO_ID: 30,
      HR_ENT1: segundoTurno ? '10:00' : '08:00',
      HR_SAI1: segundoTurno ? '14:00' : '12:00',
      HR_ENT2: segundoTurno ? '15:10' : '13:10',
      HR_SAI2: segundoTurno ? '19:58' : '17:58'
    });
  }
  const turnos = [
    { ESCSECAOTURNO_ID: 40, ESCSECAO_ID: 20, HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' },
    { ESCSECAOTURNO_ID: 41, ESCSECAO_ID: 20, HR_ENT1: '10:00', HR_SAI1: '14:00', HR_ENT2: '15:10', HR_SAI2: '19:58' }
  ];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: rascunhos
  });
  const folgasPorDiaSecao = new Map();
  const folgasPorDiaTurno = new Map();
  const assinaturaPorTurno = new Map();

  rascunhos.forEach((funcionario) => {
    const turnoKey = String(funcionario.escsecaoTurnoId);
    if (!folgasPorDiaTurno.has(turnoKey)) folgasPorDiaTurno.set(turnoKey, new Map());
    if (!assinaturaPorTurno.has(turnoKey)) assinaturaPorTurno.set(turnoKey, []);
    const folgas = funcionario.dias
      .filter((dia) => dia.programacao === 'F')
      .map((dia) => dia.data);
    assinaturaPorTurno.get(turnoKey).push(folgas.join('|'));
    folgas.forEach((data) => {
      folgasPorDiaSecao.set(data, (folgasPorDiaSecao.get(data) || 0) + 1);
      const turnoCounter = folgasPorDiaTurno.get(turnoKey);
      turnoCounter.set(data, (turnoCounter.get(data) || 0) + 1);
    });
  });

  assert.deepEqual(errors, []);
  const folgasForaDomingo = [...folgasPorDiaSecao.entries()]
    .filter(([data]) => new Date(`${data}T00:00:00`).getDay() !== 0)
    .map(([, total]) => total);
  assert.ok(Math.max(...folgasForaDomingo) <= 3);
  folgasPorDiaTurno.forEach((counter) => {
    assert.ok(Math.max(...counter.values()) <= 2);
  });
  assert.notDeepEqual(assinaturaPorTurno.get('40'), assinaturaPorTurno.get('41'));
});

test('monthly release smooths the first generated day and common days', () => {
  const funcionarios = Array.from({ length: 12 }, (_, index) => ({
    ESCFUNC_ID: 500 + index,
    CHAPA: `05050${index}`,
    NOME: `Funcionario Balanceado ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const folgasPorDia = new Map();
  rascunhos.forEach((funcionario) => {
    funcionario.dias
      .filter((dia) => dia.programacao === 'F')
      .forEach((dia) => folgasPorDia.set(dia.data, (folgasPorDia.get(dia.data) || 0) + 1));
  });

  const limiteDiaComum = Math.ceil(funcionarios.length * 2 / 7);
  const folgasPrimeiroDia = rascunhos.filter((funcionario) => funcionario.dias[0]?.programacao === 'F').length;
  const maxFolgasDiaComum = Math.max(...[...folgasPorDia.entries()]
    .filter(([data]) => new Date(`${data}T00:00:00`).getDay() !== 0)
    .map(([, total]) => total));

  assert.ok(folgasPrimeiroDia <= limiteDiaComum);
  assert.ok(maxFolgasDiaComum <= limiteDiaComum);
});

test('monthly release first day smoothing keeps minimum rest distribution', () => {
  const funcionarios = Array.from({ length: 12 }, (_, index) => ({
    ESCFUNC_ID: 550 + index,
    CHAPA: `05550${index}`,
    NOME: `Funcionario Minimo ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const folgasEsperadas = Math.max(1, Math.round(rascunhos[0].dias.length * 2 / 7));

  rascunhos.forEach((funcionario) => {
    const folgasFuncionario = funcionario.dias.filter((dia) => dia.programacao === 'F').length;
    assert.ok(folgasFuncionario >= folgasEsperadas, `${funcionario.nome} ficou com ${folgasFuncionario}/${folgasEsperadas} folgas`);
  });
});

test('monthly release rebalancing keeps rest in final partial week', () => {
  const funcionarios = Array.from({ length: 27 }, (_, index) => {
    const shift = index % 3;
    return {
      ESCFUNC_ID: 650 + index,
      CHAPA: `0630${String(index).padStart(3, '0')}`,
      NOME: `Funcionario Frente ${index + 1}`,
      LOJA: 10,
      ESCSECAO_ID: 20,
      ESCFUNCAO_ID: 30,
      HR_ENT1: shift === 0 ? '12:00' : shift === 1 ? '07:30' : '07:00',
      HR_SAI1: shift === 0 ? '16:00' : shift === 1 ? '13:00' : '12:00',
      HR_ENT2: shift === 0 ? '17:10' : shift === 1 ? '14:10' : '13:10',
      HR_SAI2: shift === 0 ? '21:58' : shift === 1 ? '17:28' : '16:58'
    };
  });
  const turnos = [
    { ESCSECAOTURNO_ID: 40, ESCSECAO_ID: 20, HR_ENT1: '12:00', HR_SAI1: '16:00', HR_ENT2: '17:10', HR_SAI2: '21:58' },
    { ESCSECAOTURNO_ID: 41, ESCSECAO_ID: 20, HR_ENT1: '07:30', HR_SAI1: '13:00', HR_ENT2: '14:10', HR_SAI2: '17:28' },
    { ESCSECAOTURNO_ID: 42, ESCSECAO_ID: 20, HR_ENT1: '07:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '16:58' }
  ];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-04');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: rascunhos
  });

  assert.equal(errors.some((error) => error.includes('semana iniciada em 2026-09-28')), false);
  rascunhos.forEach((funcionario) => {
    const descansosSemanaFinal = funcionario.dias.filter((dia) => dia.data >= '2026-09-28' && dia.programacao !== 'TRB').length;
    assert.ok(descansosSemanaFinal >= 1, `${funcionario.nome} ficou sem descanso na semana parcial final`);
  });
});

test('monthly release does not repeat the same 14 day rest shape for every employee', () => {
  const funcionarios = Array.from({ length: 8 }, (_, index) => ({
    ESCFUNC_ID: 600 + index,
    CHAPA: `06060${index}`,
    NOME: `Funcionario Ciclo ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const todosRepetemMesmoCiclo = rascunhos.every((funcionario) => {
    const folgas = funcionario.dias
      .map((dia, index) => dia.programacao === 'F' ? index : null)
      .filter((index) => index !== null);
    const primeiroCiclo = folgas.filter((index) => index < 14).join('|');
    const segundoCiclo = folgas.filter((index) => index >= 14 && index < 28).map((index) => index - 14).join('|');
    return primeiroCiclo === segundoCiclo;
  });

  assert.equal(todosRepetemMesmoCiclo, false);
});

test('monthly release avoids automatic consecutive worked Sundays', () => {
  const funcionarios = Array.from({ length: 3 }, (_, index) => ({
    ESCFUNC_ID: 900 + index,
    CHAPA: `09090${index}`,
    NOME: `Funcionario Domingo ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  const turnos = [{
    ESCSECAOTURNO_ID: 40,
    ESCSECAO_ID: 20,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const errors = validateEscalaPayload({
    lojaId: 10,
    mesRef: '2026-09-01',
    funcionarios: rascunhos
  });

  assert.equal(errors.some((error) => /domingos/i.test(error)), false);
});

test('monthly release alternates Sunday rests across shifts in the same section', () => {
  const shifts = [
    { id: 41, start: '08:00', lunch: '12:00', return: '13:10', end: '17:58' },
    { id: 42, start: '09:00', lunch: '13:00', return: '14:10', end: '18:58' }
  ];
  const funcionarios = shifts.map((shift, index) => ({
    ESCFUNC_ID: 940 + index, CHAPA: `09400${index}`, NOME: `Domingo Turno ${index + 1}`,
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: shift.start, HR_SAI1: shift.lunch, HR_ENT2: shift.return, HR_SAI2: shift.end
  }));
  const turnos = shifts.map((shift) => ({
    ESCSECAOTURNO_ID: shift.id, ESCSECAO_ID: 20,
    HR_ENT1: shift.start, HR_SAI1: shift.lunch, HR_ENT2: shift.return, HR_SAI2: shift.end
  }));

  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, turnos, '2026-09-01', '2026-09-01');
  const domingos = rascunhos[0].dias.filter((dia) => new Date(`${dia.data}T00:00:00Z`).getUTCDay() === 0);
  for (const domingo of domingos) {
    const programacoes = rascunhos.map((funcionario) => funcionario.dias.find((dia) => dia.data === domingo.data)?.programacao);
    assert.ok(programacoes.includes('F'), `${domingo.data} sem folga`);
    assert.ok(programacoes.includes('TRB'), `${domingo.data} sem trabalho`);
  }
});

test('November 2026 draft includes November 1 and alternates its rest with November 8', () => {
  const employee = {
    ESCFUNC_ID: 991, CHAPA: '0991', NOME: 'Domingo de Transicao',
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const [draft] = buildFuncionariosRascunhoBalanceado([employee], [], '2026-11-01', '2026-10-29');
  assert.equal(draft.dias.length, 29);
  assert.equal(draft.dias[0].data, '2026-11-01');
  const firstSunday = draft.dias.find((day) => day.data === '2026-11-01');
  const nextSunday = draft.dias.find((day) => day.data === '2026-11-08');
  assert.notEqual(firstSunday.programacao === 'TRB', nextSunday.programacao === 'TRB');
  const errors = validateEscalaPayload({ lojaId: 10, mesRef: '2026-11-01', funcionarios: [draft] });
  assert.ok(errors.every((error) => !error.includes('dois domingos consecutivos')));
  assert.ok(errors.every((error) => !error.includes('semana iniciada em 2026-10-26')));
});

test('monthly release balances Sundays within each subsection', () => {
  const time = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const funcionarios = Array.from({ length: 10 }, (_, index) => ({
    ESCFUNC_ID: 2000 + index,
    CHAPA: `313.${String(index).padStart(4, '0')}`,
    NOME: `Pessoa ${index}`,
    LOJA: 313,
    ESCSECAO_ID: 20,
    ESCSUBSECAO_ID: index % 2 ? 2 : 1,
    ESCFUNCAO_ID: 30,
    HR_ENT1: time(480 + index),
    HR_SAI1: time(720 + index),
    HR_ENT2: time(790 + index),
    HR_SAI2: time(1078 + index)
  }));
  const rascunhos = buildFuncionariosRascunhoBalanceado(funcionarios, [], '2026-11-01', '2026-11-02');

  for (const data of ['2026-11-08', '2026-11-22', '2026-11-29']) {
    for (const subsecaoId of [1, 2]) {
      const pessoas = funcionarios.filter((item) => item.ESCSUBSECAO_ID === subsecaoId);
      const trabalhando = pessoas.filter((item) => rascunhos.find((rascunho) => rascunho.escfuncId === item.ESCFUNC_ID)
        .dias.find((dia) => dia.data === data)?.programacao === 'TRB').length;
      assert.ok(trabalhando >= 2 && trabalhando <= 3, `${data}: subseção ${subsecaoId} com ${trabalhando}/5 trabalhando`);
    }
  }
  assert.ok(rascunhos.every((rascunho) => rascunho.dias.find((dia) => dia.data === '2026-11-15')?.programacao !== 'FDO'));
});

test('section generation saves draft even when automatic validation returns critiques', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let savedPayload = null;

  catalogService.listFuncionariosByLoja = async () => [{
    ESCFUNC_ID: 300,
    CHAPA: '030030',
    NOME: 'Funcionario Com Critica',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '15:00',
    HR_ENT2: '16:10',
    HR_SAI2: '17:58'
  }];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [];
  escalaService.saveEscalasBatch = async (payload) => {
    savedPayload = payload;
    return payload.funcionarios;
  };

  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10,
      mesRef: '2026-09-01',
      escsecaoId: 20,
      hojeIso: '2026-09-01'
    });

    assert.equal(result.criada, true);
    assert.equal(result.funcionarios, 1);
    assert.ok(result.criticas.length > 0);
    assert.equal(savedPayload.oficializada, 0);
    assert.equal(savedPayload.criarRevisao, false);
    assert.equal(savedPayload.funcionarios.length, 1);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('Gerar Escala does not create December FDO and preserves two weekly rests', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch,
    listarIntervalosSuspensos: pendenciaFuncionarioService.listarIntervalosSuspensos
  };
  let savedPayload;
  catalogService.listFuncionariosByLoja = async () => [{
    ESCFUNC_ID: 300, CHAPA: '064.0300', NOME: 'Funcionario Feriado',
    LOJA: 64, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  }];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [];
  pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map();
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  try {
    await monthlyReleaseService.gerarEscalaSecao({ lojaId: 64, mesRef: '2026-12-01',
      escsecaoId: 20, hojeIso: '2026-11-30' });
    const days = savedPayload.funcionarios[0].dias;
    for (const holiday of ['2026-12-25', '2027-01-01']) {
      assert.notEqual(days.find((day) => day.data === holiday)?.programacao, 'FDO');
      const weekStart = holiday === '2026-12-25' ? '2026-12-21' : '2026-12-28';
      const weekEnd = holiday === '2026-12-25' ? '2026-12-27' : '2027-01-03';
      assert.equal(days.filter((day) => day.data >= weekStart && day.data <= weekEnd && day.programacao === 'F').length, 2);
    }
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
    pendenciaFuncionarioService.listarIntervalosSuspensos = originals.listarIntervalosSuspensos;
  }
});

test('section generation leaves suspended employees out of a new draft', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch,
    listarIntervalosSuspensos: pendenciaFuncionarioService.listarIntervalosSuspensos
  };
  let savedPayload;
  catalogService.listFuncionariosByLoja = async () => [301, 302].map((id) => ({
    ESCFUNC_ID: id, CHAPA: String(id), NOME: `Funcionario ${id}`,
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  }));
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [];
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map([[302, {
    inicio: '2026-10-05', fim: '2026-11-01'
  }]]);
  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-05'
    });
    assert.equal(result.criada, true);
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [301]);

    escalaService.listDiasSecaoAtual = async () => [{
      ESCFUNC_ID: 302, DT: '2026-10-14', PROGRAMACAO: 'TRB',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
    }];
    await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-05'
    });
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [301, 302]);
    assert.deepEqual(savedPayload.funcionarios.find((item) => item.escfuncId === 302).dias, []);

    escalaService.listDiasSecaoAtual = async () => ['2026-10-13', '2026-10-16'].map((data) => ({
      ESCFUNC_ID: 302, DT: data, PROGRAMACAO: 'TRB',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
    }));
    await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-15'
    });
    assert.deepEqual(savedPayload.funcionarios.find((item) => item.escfuncId === 302).dias.map((dia) => dia.data), ['2026-10-13']);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
    pendenciaFuncionarioService.listarIntervalosSuspensos = originals.listarIntervalosSuspensos;
  }
});

test('partial suspension keeps generation before and after its effective dates', async () => {
  const funcionarios = [301, 302, 303].map((id) => ({
    ESCFUNC_ID: id, CHAPA: String(id), NOME: `Funcionario ${id}`,
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  }));
  const suspensoes = new Map([[302, { inicio: '2026-10-14', fim: '2026-10-20' }]]);
  const payload = monthlyReleaseService.buildFuncionariosRascunhoBalanceado(
    funcionarios, [], '2026-10-01', '2026-10-05', { suspensoes }
  );
  const diasSuspenso = payload.find((item) => item.escfuncId === 302).dias;
  const diasOutro = payload.find((item) => item.escfuncId === 301).dias;

  assert.ok(diasSuspenso.some((dia) => dia.data === '2026-10-13'));
  assert.ok(diasSuspenso.some((dia) => dia.data === '2026-10-21'));
  assert.equal(diasSuspenso.some((dia) => dia.data >= '2026-10-14' && dia.data <= '2026-10-20'), false);
  assert.equal(diasOutro.some((dia) => dia.data === '2026-10-14'), true);
  assert.deepEqual(validateEscalaPayload({ lojaId: 10, mesRef: '2026-10-01', funcionarios: payload }), []);
});

test('a single eligible day does not force an automatic rest', () => {
  const funcionario = {
    ESCFUNC_ID: 302, CHAPA: '302', NOME: 'Funcionario 302',
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const payload = monthlyReleaseService.buildFuncionariosRascunhoBalanceado(
    [funcionario], [], '2026-10-01', '2026-10-05', {
      suspensoes: new Map([[302, { inicio: '2026-10-06', fim: '2026-11-01' }]])
    }
  );
  assert.deepEqual(payload[0].dias.map((dia) => [dia.data, dia.programacao]), [['2026-10-05', 'TRB']]);
  assert.deepEqual(validateEscalaPayload({ lojaId: 10, mesRef: '2026-10-01', funcionarios: payload }), []);
});

test('monthly liberation does not copy protected days inside a partial suspension', () => {
  const funcionario = {
    ESCFUNC_ID: 302, CHAPA: '302', NOME: 'Funcionario 302',
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const payload = monthlyReleaseService.buildFuncionariosLiberacao(
    [funcionario], [], '2026-10-01', '2026-10-05', {
      suspensoes: new Map([[302, { inicio: '2026-10-14', fim: '2026-10-20' }]]),
      fixos: [
        { ESCFUNC_ID: 302, DT: '2026-10-13', PROGRAMACAO: 'FXF' },
        { ESCFUNC_ID: 302, DT: '2026-10-15', PROGRAMACAO: 'FXF' },
        { ESCFUNC_ID: 302, DT: '2026-10-21', PROGRAMACAO: 'FXF' }
      ]
    }
  );
  assert.deepEqual(payload[0].dias.map((dia) => dia.data), ['2026-10-13', '2026-10-21']);
});

test('inactive RM employee has no future release days, including fixed or absence days', () => {
  const employee = {
    ESCFUNC_ID: 303, CHAPA: '303', NOME: 'Inativo RM', STATUS: 'I',
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const result = monthlyReleaseService.buildFuncionariosLiberacao(
    [employee], [], '2026-10-01', '2026-10-05', {
      fixos: [{ ESCFUNC_ID: 303, DT: '2026-10-06', PROGRAMACAO: 'FXF' }],
      ausencias: [{ ESCFUNC_ID: 303, DT_INIC: '2026-10-07', DT_FIM: '2026-10-08', MOTIVO: 'FERIAS' }]
    }
  );
  assert.deepEqual(result[0].dias, []);
});

test('RM absence remains visible even while a local suspension is open', () => {
  const funcionario = {
    ESCFUNC_ID: 302, CHAPA: '302', NOME: 'Funcionario 302',
    LOJA: 10, ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const opcoes = {
    suspensoes: new Map([[302, { inicio: '2026-10-14', fim: '2026-10-20' }]]),
    ausencias: [{ ESCFUNC_ID: 302, DT_INIC: '2026-10-16', DT_FIM: '2026-10-17', MOTIVO: 'FERIAS' }]
  };
  const protegidos = monthlyReleaseService.buildFuncionariosLiberacao(
    [funcionario], [], '2026-10-01', '2026-10-05', opcoes
  )[0].dias;
  const gerados = monthlyReleaseService.buildFuncionariosRascunhoBalanceado(
    [funcionario], [], '2026-10-01', '2026-10-05', opcoes
  )[0].dias;
  assert.deepEqual(protegidos.map((dia) => dia.data), ['2026-10-16', '2026-10-17']);
  assert.ok(gerados.filter((dia) => ['2026-10-16', '2026-10-17'].includes(dia.data))
    .every((dia) => dia.programacao === 'FER'));
  assert.equal(gerados.some((dia) => dia.data === '2026-10-15'), false);
});

test('section generation can be limited to selected employees in a subsection', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let savedPayload = null;

  catalogService.listFuncionariosByLoja = async () => [301, 302, 303].map((id) => ({
    ESCFUNC_ID: id,
    CHAPA: `030${id}`,
    NOME: `Funcionario ${id}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [];
  escalaService.saveEscalasBatch = async (payload) => {
    savedPayload = payload;
    return payload.funcionarios;
  };

  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10,
      mesRef: '2026-09-01',
      escsecaoId: 20,
      escfuncIds: [301, 303],
      hojeIso: '2026-09-01'
    });

    assert.equal(result.criada, true);
    assert.equal(savedPayload.criarRevisao, false);
    assert.deepEqual(savedPayload.funcionarios.map((funcionario) => funcionario.escfuncId), [301, 303]);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('section generation preserves previous days and only generates editable dates', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let savedPayload = null;

  catalogService.listFuncionariosByLoja = async () => [{
    ESCFUNC_ID: 301,
    CHAPA: '030031',
    NOME: 'Funcionario Com Passado',
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [
    {
      ESCFUNC_ID: 301,
      DT: '2026-09-06',
      HR_ENT1: '07:30',
      HR_SAI1: '11:30',
      HR_ENT2: '12:40',
      HR_SAI2: '16:28',
      PROGRAMACAO: 'TRB'
    },
    {
      ESCFUNC_ID: 301,
      DT: '2026-09-07',
      HR_ENT1: '07:30',
      HR_SAI1: '11:30',
      HR_ENT2: '12:40',
      HR_SAI2: '16:28',
      PROGRAMACAO: 'TRB'
    }
  ];
  escalaService.saveEscalasBatch = async (payload) => {
    savedPayload = payload;
    return payload.funcionarios;
  };

  try {
    await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10,
      mesRef: '2026-09-01',
      escsecaoId: 20,
      hojeIso: '2026-09-08'
    });

    const dias = savedPayload.funcionarios[0].dias;
    assert.deepEqual(dias[0], {
      data: '2026-09-07',
      hrEnt1: '07:30',
      hrSai1: '11:30',
      hrEnt2: '12:40',
      hrSai2: '16:28',
      programacao: 'TRB',
      justificativa: null
    });
    assert.equal(dias.some((dia) => dia.data < '2026-09-07'), false);
    assert.equal(dias.some((dia) => dia.data === '2026-09-08'), true);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('section generation reports daily coverage below sixty percent', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  const funcionarios = Array.from({ length: 4 }, (_, index) => ({
    ESCFUNC_ID: 400 + index,
    CHAPA: `04040${index}`,
    NOME: `Funcionario Cobertura ${index + 1}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));

  catalogService.listFuncionariosByLoja = async () => funcionarios;
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [
    { ESCFUNC_ID: 400, DT: '2026-09-09', PROGRAMACAO: 'FXF' },
    { ESCFUNC_ID: 401, DT: '2026-09-09', PROGRAMACAO: 'FXF' }
  ];
  escalaService.listDiasSecaoAtual = async () => [];
  escalaService.saveEscalasBatch = async (payload) => payload.funcionarios;

  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10,
      mesRef: '2026-09-01',
      escsecaoId: 20,
      hojeIso: '2026-09-01'
    });

    assert.ok(result.criticas.some((critica) => critica.includes('Cobertura minima da secao abaixo de 60% em 2026-09-09')));
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('section reset blocks officialized schedule', async () => {
  const original = escalaService.isEscalaSecaoOficializada;
  escalaService.isEscalaSecaoOficializada = async () => true;

  try {
    await assert.rejects(
      () => monthlyReleaseService.resetarEscalaSecao({
        lojaId: 10,
        mesRef: '2026-09-01',
        escsecaoId: 20,
        hojeIso: '2026-09-02'
      }),
      (error) => error.statusCode === 422 && /oficializada/i.test(error.message)
    );
  } finally {
    escalaService.isEscalaSecaoOficializada = original;
  }
});

test('section reset preserves previous days and restores future protected absences', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    isEscalaSecaoOficializada: escalaService.isEscalaSecaoOficializada,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch,
    listarIntervalosSuspensos: pendenciaFuncionarioService.listarIntervalosSuspensos
  };
  let savedPayload = null;

  catalogService.listFuncionariosByLoja = async () => [501, 502].map((id) => ({
    ESCFUNC_ID: id,
    CHAPA: `050${id}`,
    NOME: `Funcionario Reset ${id}`,
    LOJA: 10,
    ESCSECAO_ID: 20,
    ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }));
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [
    { ESCFUNC_ID: 501, DT_INIC: '2026-09-08', DT_FIM: '2026-09-08', MOTIVO: 'FERIAS' },
    { ESCFUNC_ID: 501, DT_INIC: '2026-09-09', DT_FIM: '2026-09-09', MOTIVO: 'AFASTAMENTO' }
  ];
  escalaService.isEscalaSecaoOficializada = async () => false;
  escalaService.listFixosEscala = async () => [
    { ESCFUNC_ID: 501, DT: '2026-09-10', PROGRAMACAO: 'FXF' }
  ];
  pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map([[501, {
    inicio: '2026-09-09', fim: '2026-09-10'
  }]]);
  escalaService.listDiasSecaoAtual = async () => [
    {
      ESCFUNC_ID: 501,
      DT: '2026-09-07',
      HR_ENT1: '07:30',
      HR_SAI1: '11:30',
      HR_ENT2: '12:40',
      HR_SAI2: '16:28',
      PROGRAMACAO: 'TRB'
    },
    {
      ESCFUNC_ID: 501,
      DT: '2026-09-06',
      HR_ENT1: '08:00',
      HR_SAI1: '12:00',
      HR_ENT2: '13:10',
      HR_SAI2: '17:58',
      PROGRAMACAO: 'TRB'
    }
  ];
  escalaService.saveEscalasBatch = async (payload) => {
    savedPayload = payload;
    return payload.funcionarios;
  };

  try {
    const result = await monthlyReleaseService.resetarEscalaSecao({
      lojaId: 10,
      mesRef: '2026-09-01',
      escsecaoId: 20,
      escfuncIds: [501],
      hojeIso: '2026-09-08'
    });

    assert.equal(result.resetada, true);
    assert.deepEqual(result.escfuncIds, [501]);
    assert.equal(savedPayload.criarRevisao, false);
    assert.equal(savedPayload.funcionarios.length, 1);
    assert.equal(savedPayload.funcionarios[0].escfuncId, 501);
    assert.deepEqual(savedPayload.funcionarios[0].dias, [{
      data: '2026-09-07',
      hrEnt1: '07:30',
      hrSai1: '11:30',
      hrEnt2: '12:40',
      hrSai2: '16:28',
      programacao: 'TRB',
      justificativa: null
    }, {
      data: '2026-09-08',
      hrEnt1: 'FER',
      hrSai1: 'FER',
      hrEnt2: 'FER',
      hrSai2: 'FER',
      programacao: 'FER',
      justificativa: 'FERIAS'
    }, {
      data: '2026-09-09',
      hrEnt1: 'AFA',
      hrSai1: 'AFA',
      hrEnt2: 'AFA',
      hrSai2: 'AFA',
      programacao: 'AFA',
      justificativa: 'AFASTAMENTO'
    }]);

    pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map([[502, {
      inicio: '2026-09-07', fim: '2026-10-04'
    }]]);
    escalaService.listDiasSecaoAtual = async () => [{
      ESCFUNC_ID: 502, DT: '2026-09-09', PROGRAMACAO: 'TRB',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
    }];
    await monthlyReleaseService.resetarEscalaSecao({
      lojaId: 10, mesRef: '2026-09-01', escsecaoId: 20, escfuncIds: [502], hojeIso: '2026-09-08'
    });
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [502]);
    assert.deepEqual(savedPayload.funcionarios[0].dias, []);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.isEscalaSecaoOficializada = originals.isEscalaSecaoOficializada;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
    pendenciaFuncionarioService.listarIntervalosSuspensos = originals.listarIntervalosSuspensos;
  }
});

test('section reset includes saved employees no longer in the active section catalog', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    isEscalaSecaoOficializada: escalaService.isEscalaSecaoOficializada,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch,
    listarIntervalosSuspensos: pendenciaFuncionarioService.listarIntervalosSuspensos
  };
  let savedPayload;
  catalogService.listFuncionariosByLoja = async (_lojaId, options) => options.secoesPermitidas ? [] : [{
    ESCFUNC_ID: 701, CHAPA: '000701', NOME: 'Transferido', ESCSECAO_ID: 30, ESCFUNCAO_ID: 40,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  }];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.isEscalaSecaoOficializada = async () => false;
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [{ ESCFUNC_ID: 701, DT: '2026-10-12', PROGRAMACAO: 'TRB' }];
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  pendenciaFuncionarioService.listarIntervalosSuspensos = async () => new Map();
  try {
    const result = await monthlyReleaseService.resetarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-05'
    });
    assert.equal(result.resetada, true);
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [701]);
    assert.equal(savedPayload.funcionarios[0].escsecaoId, 20);
  } finally {
    Object.assign(catalogService, { listFuncionariosByLoja: originals.listFuncionariosByLoja, listTurnosByLoja: originals.listTurnosByLoja, listAusenciasByLojaMes: originals.listAusenciasByLojaMes });
    Object.assign(escalaService, { isEscalaSecaoOficializada: originals.isEscalaSecaoOficializada, listDiasSecaoAtual: originals.listDiasSecaoAtual, listFixosEscala: originals.listFixosEscala, saveEscalasBatch: originals.saveEscalasBatch });
    pendenciaFuncionarioService.listarIntervalosSuspensos = originals.listarIntervalosSuspensos;
  }
});

test('monthly release defaults to operational sections led by Frente de Caixa', async () => {
  const originals = {
    listSecoesByLoja: catalogService.listSecoesByLoja,
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listEscalasResumo: escalaService.listEscalasResumo,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let resumoOptions = null;
  let funcionariosOptions = null;
  let turnosOptions = null;
  let savedPayload = null;

  catalogService.listSecoesByLoja = async () => [
    { ESCSECAO_ID: 20, DESCR: '010.02.002 - Frente de Caixa' },
    { ESCSECAO_ID: 23, DESCR: '010.03.001 - Servicos a Clientes' },
    { ESCSECAO_ID: 24, DESCR: '010.03.002 - Transportes' },
    { ESCSECAO_ID: 25, COD_SECAO: '010.02.012', DESCR: '010.02.012 - Controle de Acesso' },
    { ESCSECAO_ID: 21, DESCR: '010.02.001 - Deposito Lideranca' },
    { ESCSECAO_ID: 22, DESCR: '010.02.006 - Mercearia Lideranca' }
  ];
  escalaService.listEscalasResumo = async (options) => {
    resumoOptions = options;
    return [];
  };
  catalogService.listFuncionariosByLoja = async (_lojaId, options) => {
    funcionariosOptions = options;
    return [{
      ESCFUNC_ID: 700,
      CHAPA: '070000',
      NOME: 'Funcionario Frente',
      LOJA: 35,
      ESCSECAO_ID: 20,
      ESCFUNCAO_ID: 30,
      HR_ENT1: '08:00',
      HR_SAI1: '12:00',
      HR_ENT2: '13:10',
      HR_SAI2: '17:58'
    }];
  };
  catalogService.listTurnosByLoja = async (_lojaId, options) => {
    turnosOptions = options;
    return [{
      ESCSECAOTURNO_ID: 40,
      ESCSECAO_ID: 20,
      HR_ENT1: '08:00',
      HR_SAI1: '12:00',
      HR_ENT2: '13:10',
      HR_SAI2: '17:58'
    }];
  };
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.saveEscalasBatch = async (payload) => {
    savedPayload = payload;
    return payload.funcionarios;
  };

  try {
    const preview = await monthlyReleaseService.liberarEscalaLojaMes({
      lojaId: 35,
      mesRef: '2026-09-01',
      hojeIso: '2026-09-01',
      dryRun: true
    });
    assert.equal(preview.prevista, true);
    assert.equal(preview.funcionarios, 1);
    assert.equal(savedPayload, null);

    const result = await monthlyReleaseService.liberarEscalaLojaMes({
      lojaId: 35,
      mesRef: '2026-09-01',
      hojeIso: '2026-09-01'
    });

    assert.equal(result.criada, true);
    assert.equal(result.escopo, 'Frente de Caixa, Servicos a Clientes, Transportes e Portaria');
    assert.deepEqual(resumoOptions.secoesPermitidas, [20, 23, 24, 25]);
    assert.deepEqual(funcionariosOptions.secoesPermitidas, [20, 23, 24, 25]);
    assert.deepEqual(turnosOptions.secoesPermitidas, [20, 23, 24, 25]);
    assert.equal(savedPayload.funcionarios.length, 1);
    assert.equal(savedPayload.funcionarios[0].escsecaoId, 20);
  } finally {
    catalogService.listSecoesByLoja = originals.listSecoesByLoja;
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listEscalasResumo = originals.listEscalasResumo;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('monthly release includes Fiscal Remoto only for loja 999', async () => {
  const originals = {
    listSecoesByLoja: catalogService.listSecoesByLoja,
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listEscalasResumo: escalaService.listEscalasResumo,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let funcionariosOptions = null;

  catalogService.listSecoesByLoja = async () => [
    { ESCSECAO_ID: 90, COD_SECAO: '999.03.008', DESCR: 'Fiscal Remoto' },
    { ESCSECAO_ID: 91, DESCR: '999.02.002 - Frente de Caixa' }
  ];
  escalaService.listEscalasResumo = async () => [];
  catalogService.listFuncionariosByLoja = async (_lojaId, options) => {
    funcionariosOptions = options;
    return [{
      ESCFUNC_ID: 990,
      CHAPA: '099990',
      NOME: 'Funcionario Remoto',
      LOJA: 999,
      ESCSECAO_ID: 90,
      ESCFUNCAO_ID: 930,
      HR_ENT1: '08:00',
      HR_SAI1: '12:00',
      HR_ENT2: '13:10',
      HR_SAI2: '17:58'
    }];
  };
  catalogService.listTurnosByLoja = async () => [{
    ESCSECAOTURNO_ID: 940,
    ESCSECAO_ID: 90,
    HR_ENT1: '08:00',
    HR_SAI1: '12:00',
    HR_ENT2: '13:10',
    HR_SAI2: '17:58'
  }];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.saveEscalasBatch = async (payload) => payload.funcionarios;

  try {
    const result = await monthlyReleaseService.liberarEscalaLojaMes({
      lojaId: 999,
      mesRef: '2026-09-01',
      hojeIso: '2026-09-01'
    });

    assert.equal(result.criada, true);
    assert.equal(result.escopo, 'Frente de Caixa, Servicos a Clientes, Transportes, Portaria e Fiscal Remoto');
    assert.deepEqual(funcionariosOptions.secoesPermitidas, [90, 91]);
  } finally {
    catalogService.listSecoesByLoja = originals.listSecoesByLoja;
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listEscalasResumo = originals.listEscalasResumo;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('store scope rollout adds only missing employees to an existing month', async () => {
  const originals = {
    listSecoesByLoja: catalogService.listSecoesByLoja,
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listEscalasResumo: escalaService.listEscalasResumo,
    listEscalas: escalaService.listEscalas,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  const person = (id, section) => ({ ESCFUNC_ID: id, CHAPA: String(id), NOME: `Funcionario ${id}`,
    LOJA: 64, ESCSECAO_ID: section, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' });
  let saved = null;
  catalogService.listSecoesByLoja = async () => [
    { ESCSECAO_ID: 20, DESCR: 'Frente de Caixa' },
    { ESCSECAO_ID: 21, DESCR: 'Mercearia' }
  ];
  catalogService.listFuncionariosByLoja = async (_loja, options) => {
    assert.deepEqual(options.secoesPermitidas, [20, 21]);
    return [person(801, 20), person(802, 21)];
  };
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listEscalasResumo = async () => [{ LOJA: 64 }];
  escalaService.listEscalas = async () => [{ ESCFUNC_ID: 801, OFICIALIZADA: 1 }];
  escalaService.listFixosEscala = async () => [];
  escalaService.saveEscalasBatch = async (payload) => { saved = payload; return payload.funcionarios; };
  try {
    const preview = await monthlyReleaseService.liberarEscalaLojaMes({ lojaId: 64, mesRef: '2026-11-01',
      hojeIso: '2026-10-26', todasSecoesHabilitadas: true, dryRun: true });
    assert.equal(preview.funcionarios, 1);
    assert.equal(saved, null);
    const result = await monthlyReleaseService.liberarEscalaLojaMes({ lojaId: 64, mesRef: '2026-11-01',
      hojeIso: '2026-10-26', todasSecoesHabilitadas: true });
    assert.equal(result.criada, true);
    assert.deepEqual(saved.funcionarios.map((item) => item.escfuncId), [802]);
    assert.equal(saved.criarRevisao, false);
  } finally {
    Object.assign(catalogService, {
      listSecoesByLoja: originals.listSecoesByLoja,
      listFuncionariosByLoja: originals.listFuncionariosByLoja,
      listTurnosByLoja: originals.listTurnosByLoja,
      listAusenciasByLojaMes: originals.listAusenciasByLojaMes
    });
    Object.assign(escalaService, {
      listEscalasResumo: originals.listEscalasResumo,
      listEscalas: originals.listEscalas,
      listFixosEscala: originals.listFixosEscala,
      saveEscalasBatch: originals.saveEscalasBatch
    });
  }
});

test('monthly scale detail adds active Portaria to an existing scale without unrelated sections', () => {
  const rows = [
    { ESCFUNC_ID: 1, ESCSECAO_ID: 20, SECAO_DESCR: 'Frente de Caixa' }
  ];
  const funcionariosCatalogo = [
    { ESCFUNC_ID: 1, ESCSECAO_ID: 20, SECAO_DESCR: 'Frente de Caixa' },
    { ESCFUNC_ID: 2, ESCSECAO_ID: 30, SECAO_DESCR: 'Deposito Lideranca' },
    { ESCFUNC_ID: 3, ESCSECAO_ID: 40, SECAO_DESCR: 'Mercearia Lideranca' },
    { ESCFUNC_ID: 4, ESCSECAO_ID: 25, COD_SECAO: '010.02.012', SECAO_DESCR: 'Controle de Acesso' }
  ];

  const filtrados = _private.filtrarFuncionariosCatalogoPorSecoesEscala(funcionariosCatalogo, rows);

  assert.deepEqual(filtrados.map((funcionario) => funcionario.ESCFUNC_ID), [1, 4]);
});

test('monthly scale keeps migrated porteiro catalog row alongside historical Portaria days', () => {
  const rows = [{ ESCFUNC_ID: 4, ESCSECAO_ID: 25, COD_SECAO: '010.02.012', SECAO_DESCR: 'Portaria' }];
  const funcionariosCatalogo = [
    { ESCFUNC_ID: 4, ESCSECAO_ID: 20, COD_SECAO: '010.02.002', SECAO_DESCR: 'Frente de Caixa' },
    { ESCFUNC_ID: 5, ESCSECAO_ID: 99, COD_SECAO: '010.03.001', SECAO_DESCR: 'Mercearia' }
  ];
  const filtrados = _private.filtrarFuncionariosCatalogoPorSecoesEscala(funcionariosCatalogo, rows);
  assert.deepEqual(filtrados.map((funcionario) => funcionario.ESCFUNC_ID), [4]);
});

test('open month projects old Estacionamento days and orphan Portaria subsection into Porteiro', () => {
  const rows = [
    { ESCFUNC_ID: 4, ESCSECAO_ID: 25, COD_SECAO: '016.02.012', SECAO_DESCR: 'Estacionamento', ESCSUBSECAO_ID: 634, SUBSECAO_DESCR: null, OFICIALIZADA: 1 },
    { ESCFUNC_ID: 4, ESCSECAO_ID: 20, COD_SECAO: '016.02.002', SECAO_DESCR: 'Frente de Caixa', ESCSUBSECAO_ID: 634, SUBSECAO_DESCR: 'Portaria' }
  ];
  const catalogo = [{ ESCFUNC_ID: 4, ESCSECAO_ID: 20, COD_SECAO: '016.02.002', SECAO_DESCR: 'Frente de Caixa', ESCSUBSECAO_ID: 612, SUBSECAO_DESCR: 'Porteiro' }];
  _private.projetarPortariaNaFrente(rows, catalogo, '2099-11-01');
  assert.deepEqual(rows.map((row) => [row.ESCSECAO_ID, row.ESCSUBSECAO_ID, row.SUBSECAO_DESCR]), [
    [20, 612, 'Porteiro'], [20, 612, 'Porteiro']
  ]);
  assert.equal(rows[0].OFICIALIZADA, 1);
});

test('finished month keeps original Portaria scope for history', () => {
  const rows = [{ ESCFUNC_ID: 4, ESCSECAO_ID: 25, COD_SECAO: '016.02.012', SECAO_DESCR: 'Estacionamento' }];
  const catalogo = [{ ESCFUNC_ID: 4, ESCSECAO_ID: 20, SECAO_DESCR: 'Frente de Caixa', ESCSUBSECAO_ID: 612, SUBSECAO_DESCR: 'Porteiro' }];
  _private.projetarPortariaNaFrente(rows, catalogo, '2020-09-01');
  assert.equal(rows[0].ESCSECAO_ID, 25);
});

test('monthly scale read keeps days through dismissal and flags later saved days', () => {
  const rows = [
    { ESCFUNC_ID: 1, DT_DEMISS: new Date(2026, 9, 18), DT: new Date(2026, 9, 17) },
    { ESCFUNC_ID: 1, DT_DEMISS: new Date(2026, 9, 18), DT: new Date(2026, 9, 18) },
    { ESCFUNC_ID: 1, DT_DEMISS: new Date(2026, 9, 18), DT: new Date(2026, 9, 19) },
    { ESCFUNC_ID: 2, DT_DEMISS: null, DT: new Date(2026, 9, 19) }
  ];
  const projected = _private.projetarDemissoesNaEscala(rows, '2026-10-20');
  assert.deepEqual(projected.rows.map((row) => row.ESCFUNC_ID), [1, 1, 2]);
  assert.deepEqual(projected.pendencias, { dias: 1, funcionarios: 1, futuros: 0, passados: 1 });
  assert.deepEqual(_private.listarDiasAposDemissao(rows).map((row) => row.ESCFUNC_ID), [1]);
});

test('edits cannot add or change days after dismissal, but can preserve stale days for cleanup', () => {
  const atual = { DT: '2026-10-19', PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };
  const igual = { data: '2026-10-19', programacao: 'TRB', hrEnt1: '08:00', hrSai1: '12:00', hrEnt2: '13:10', hrSai2: '17:58' };
  assert.doesNotThrow(() => _private.assertSemNovaProgramacaoAposDemissao([igual], [atual], '2026-10-18'));
  assert.doesNotThrow(() => _private.assertSemNovaProgramacaoAposDemissao([], [atual], '2026-10-18'));
  assert.doesNotThrow(() => _private.assertSemNovaProgramacaoAposDemissao([{ data: '2026-10-18', programacao: 'F' }], [], '2026-10-18'));
  assert.throws(() => _private.assertSemNovaProgramacaoAposDemissao([igual], [], '2026-10-18'), /apos a demissao/);
  assert.throws(() => _private.assertSemNovaProgramacaoAposDemissao([{ ...igual, programacao: 'F' }], [atual], '2026-10-18'), /apos a demissao/);
});

test('release and generation never create days after the RM dismissal date', () => {
  const funcionario = {
    ESCFUNC_ID: 701, CHAPA: '701', NOME: 'Funcionario 701', LOJA: 10,
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, DT_DEMISS: new Date(2026, 9, 18),
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const options = {
    fixos: [{ ESCFUNC_ID: 701, DT: '2026-10-20', PROGRAMACAO: 'FXF' }],
    ausencias: [{ ESCFUNC_ID: 701, DT_INIC: '2026-10-21', DT_FIM: '2026-10-21', MOTIVO: 'FERIAS' }]
  };
  const liberada = buildFuncionariosLiberacao([funcionario], [], '2026-10-01', '2026-10-16', options)[0];
  const gerada = buildFuncionarioRascunho(funcionario, null, '2026-10-01', '2026-10-16', 0, null, options);
  assert.ok(gerada.dias.length > 0);
  assert.ok(liberada.dias.every((dia) => dia.data <= '2026-10-18'));
  assert.ok(gerada.dias.every((dia) => dia.data <= '2026-10-18'));
});

test('full-period absence excludes employee, while partial absence and vacation remain scheduled', () => {
  const funcionario = {
    ESCFUNC_ID: 801, CHAPA: '801', NOME: 'Funcionario 801', LOJA: 10,
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const fullPeriod = { ESCFUNC_ID: 801, DT_INIC: '2026-10-05', DT_FIM: '2026-11-01' };
  const fullAbsence = { ...fullPeriod, MOTIVO: 'AFASTAMENTO' };
  const partialAbsence = { ...fullAbsence, DT_FIM: '2026-10-30' };
  const fullVacation = { ...fullPeriod, MOTIVO: 'FERIAS' };
  const options = (ausencia) => ({ ausencias: [ausencia] });

  assert.deepEqual(buildFuncionarioRascunho(funcionario, null, '2026-10-01', '2026-10-05', 0, null, options(fullAbsence)).dias, []);
  assert.deepEqual(buildFuncionariosLiberacao([funcionario], [], '2026-10-01', '2026-10-05', options(fullAbsence))[0].dias, []);
  assert.ok(buildFuncionarioRascunho(funcionario, null, '2026-10-01', '2026-10-05', 0, null, options(partialAbsence)).dias.length > 0);
  assert.ok(buildFuncionarioRascunho(funcionario, null, '2026-10-01', '2026-10-05', 0, null, options(fullVacation)).dias.length > 0);
});

test('statuses F, P and Z remain eligible while inactive statuses do not', () => {
  const base = {
    ESCFUNC_ID: 901, CHAPA: '901', NOME: 'Funcionario em ferias', LOJA: 10,
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  };
  const opcoes = { ausencias: [{ ESCFUNC_ID: 901, DT_INIC: '2026-10-01', DT_FIM: '2026-10-31', MOTIVO: 'FERIAS' }] };
  const comFixo = { ...opcoes, fixos: [{ ESCFUNC_ID: 901, DT: '2026-11-03', PROGRAMACAO: 'TRB',
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' }] };
  assert.equal(monthlyReleaseService._private.temDiasElegiveis({ ...base, STATUS: 'F' }, '2026-11-01', '2026-11-02'), true);
  const ferias = buildFuncionariosLiberacao([{ ...base, STATUS: 'F' }], [], '2026-11-01', '2026-11-02', comFixo)[0];
  assert.ok(ferias.dias.length > 0);
  assert.ok(ferias.dias.some((dia) => dia.programacao === 'TRB'));
  assert.equal(monthlyReleaseService._private.temDiasElegiveis({ ...base, STATUS: 'P' }, '2026-11-01', '2026-11-02'), true);
  assert.ok(buildFuncionariosLiberacao([{ ...base, STATUS: 'P' }], [], '2026-11-01', '2026-11-02', comFixo)[0].dias.length > 0);
  assert.equal(monthlyReleaseService._private.temDiasElegiveis({ ...base, STATUS: 'Z' }, '2026-11-01', '2026-11-02'), true);
  assert.ok(buildFuncionariosLiberacao([{ ...base, STATUS: 'Z' }], [], '2026-11-01', '2026-11-02', comFixo)[0].dias.length > 0);
  for (const status of ['I', 'S', 'D']) {
    assert.equal(monthlyReleaseService._private.temDiasElegiveis({ ...base, STATUS: status }, '2026-11-01', '2026-11-02'), false);
    assert.deepEqual(buildFuncionariosLiberacao([{ ...base, STATUS: status }], [], '2026-11-01', '2026-11-02', comFixo)[0].dias, []);
  }
});

test('individual generation explains a stale empty schedule in another inactive section', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  const calls = [];
  let saved = false;
  catalogService.listFuncionariosByLoja = async (_loja, options) => {
    calls.push(options);
    return options.includeInactiveSecoes ? [{
      ESCFUNC_ID: 24597, CHAPA: '052.0398', ESCSECAO_ID: 4678,
      COD_SECAO: '052.02.008', SECAO_DESCR: 'Outra secao', SECAO_STATUS: 'I',
      FUNCAO_DESCR: 'OPERADOR DE SUPERMERCADO', STATUS: 'A'
    }] : [];
  };
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [];
  escalaService.saveEscalasBatch = async () => { saved = true; return []; };
  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 52, mesRef: '2026-11-01', escsecaoId: 4673,
      escfuncIds: [24597], hojeIso: '2026-11-02'
    });
    assert.equal(result.criada, false);
    assert.match(result.motivo, /052\.02\.008.*secao inativa/);
    assert.match(result.motivo, /OPERADOR DE SUPERMERCADO/);
    assert.equal(calls[1].includeInactiveSecoes, true);
    assert.equal(saved, false);
  } finally {
    Object.entries(originals).forEach(([key, value]) => {
      if (key in catalogService) catalogService[key] = value;
      else escalaService[key] = value;
    });
  }
});

test('individual generation diagnoses status, absence, dismissal, suspension and past period', () => {
  const { motivoGeracaoFuncionario, criarIndiceAusencias } = monthlyReleaseService._private;
  const employee = { ESCFUNC_ID: 9, ESCSECAO_ID: 20, STATUS: 'A' };
  const month = '2026-11-01';
  const today = '2026-11-02';
  const noSuspension = new Map();
  const noAbsence = new Map();
  const reason = (item, date = today, suspensions = noSuspension, absences = noAbsence) =>
    motivoGeracaoFuncionario(item, 20, month, date, suspensions, absences);
  assert.match(reason({ ...employee, STATUS: 'I' }), /Status.*I/);
  assert.match(reason(employee, today, noSuspension, criarIndiceAusencias([{
    ESCFUNC_ID: 9, DT_INIC: '2026-11-01', DT_FIM: '2026-12-06', MOTIVO: 'AFASTAMENTO'
  }])), /Afastamento/);
  assert.match(reason({ ...employee, DT_DEMISS: '2026-10-31' }), /Desligamento/);
  assert.match(reason(employee, today, new Map([[9, { inicio: '2026-11-02', fim: '2026-12-06' }]])), /Suspensao/);
  assert.match(reason(employee, '2026-12-07'), /periodo operacional ja terminou/);
});

test('monthly release skips an employee absent for the whole operational period', async () => {
  const originals = {
    listSecoesByLoja: catalogService.listSecoesByLoja,
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listEscalasResumo: escalaService.listEscalasResumo,
    listFixosEscala: escalaService.listFixosEscala,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  const funcionario = (id) => ({
    ESCFUNC_ID: id, CHAPA: String(id), NOME: `Funcionario ${id}`, LOJA: 10,
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  });
  let savedPayload;
  catalogService.listSecoesByLoja = async () => [{ ESCSECAO_ID: 20, DESCR: 'Frente de Caixa' }];
  catalogService.listFuncionariosByLoja = async () => [funcionario(801), funcionario(802)];
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [{
    ESCFUNC_ID: 801, DT_INIC: '2026-10-05', DT_FIM: '2026-11-01', MOTIVO: 'AFA'
  }];
  escalaService.listEscalasResumo = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  try {
    const result = await monthlyReleaseService.liberarEscalaLojaMes({
      lojaId: 10, mesRef: '2026-10-01', hojeIso: '2026-10-05'
    });
    assert.equal(result.criada, true);
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [802]);
  } finally {
    Object.assign(catalogService, {
      listSecoesByLoja: originals.listSecoesByLoja,
      listFuncionariosByLoja: originals.listFuncionariosByLoja,
      listTurnosByLoja: originals.listTurnosByLoja,
      listAusenciasByLojaMes: originals.listAusenciasByLojaMes
    });
    Object.assign(escalaService, {
      listEscalasResumo: originals.listEscalasResumo,
      listFixosEscala: originals.listFixosEscala,
      saveEscalasBatch: originals.saveEscalasBatch
    });
  }
});

test('regeneration clears future days of a fully absent employee without deleting history', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let savedPayload;
  catalogService.listFuncionariosByLoja = async () => [801, 802].map((id) => ({
    ESCFUNC_ID: id, CHAPA: String(id), NOME: `Funcionario ${id}`, LOJA: 10,
    ESCSECAO_ID: 20, ESCFUNCAO_ID: 30,
    HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58'
  }));
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [{
    ESCFUNC_ID: 801, DT_INIC: '2026-10-05', DT_FIM: '2026-11-01', MOTIVO: 'AFA'
  }];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => ['2026-10-09', '2026-10-12'].map((data) => ({
    ESCFUNC_ID: 801, DT: data, PROGRAMACAO: 'AFA',
    HR_ENT1: 'AFA', HR_SAI1: 'AFA', HR_ENT2: 'AFA', HR_SAI2: 'AFA'
  }));
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  try {
    await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-10'
    });
    const afastado = savedPayload.funcionarios.find((item) => item.escfuncId === 801);
    assert.deepEqual(afastado.dias.map((dia) => dia.data), ['2026-10-09']);
    assert.ok(savedPayload.funcionarios.some((item) => item.escfuncId === 802));
  } finally {
    Object.assign(catalogService, {
      listFuncionariosByLoja: originals.listFuncionariosByLoja,
      listTurnosByLoja: originals.listTurnosByLoja,
      listAusenciasByLojaMes: originals.listAusenciasByLojaMes
    });
    Object.assign(escalaService, {
      listFixosEscala: originals.listFixosEscala,
      listDiasSecaoAtual: originals.listDiasSecaoAtual,
      saveEscalasBatch: originals.saveEscalasBatch
    });
  }
});

test('section generation clears future days of a dismissed employee but keeps past days', async () => {
  const originals = {
    listFuncionariosByLoja: catalogService.listFuncionariosByLoja,
    listTurnosByLoja: catalogService.listTurnosByLoja,
    listAusenciasByLojaMes: catalogService.listAusenciasByLojaMes,
    listFixosEscala: escalaService.listFixosEscala,
    listDiasSecaoAtual: escalaService.listDiasSecaoAtual,
    saveEscalasBatch: escalaService.saveEscalasBatch
  };
  let savedPayload;
  let listOptions;
  catalogService.listFuncionariosByLoja = async (_lojaId, options) => {
    listOptions = options;
    return [
      { ESCFUNC_ID: 701, CHAPA: '701', NOME: 'Funcionario 701', LOJA: 10,
        ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, DT_DEMISS: new Date(2026, 9, 15) },
      { ESCFUNC_ID: 702, CHAPA: '702', NOME: 'Funcionario 702', LOJA: 10,
        ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, DT_DEMISS: new Date(2026, 9, 15) }
    ];
  };
  catalogService.listTurnosByLoja = async () => [];
  catalogService.listAusenciasByLojaMes = async () => [];
  escalaService.listFixosEscala = async () => [];
  escalaService.listDiasSecaoAtual = async () => [
    { ESCFUNC_ID: 701, DT: '2026-10-14', PROGRAMACAO: 'TRB',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' },
    { ESCFUNC_ID: 701, DT: '2026-10-17', PROGRAMACAO: 'TRB',
      HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' }
  ];
  escalaService.saveEscalasBatch = async (payload) => { savedPayload = payload; return payload.funcionarios; };
  try {
    const result = await monthlyReleaseService.gerarEscalaSecao({
      lojaId: 10, mesRef: '2026-10-01', escsecaoId: 20, hojeIso: '2026-10-17'
    });
    assert.equal(result.criada, true);
    assert.equal(listOptions.includeInactive, true);
    assert.deepEqual(savedPayload.funcionarios.map((item) => item.escfuncId), [701]);
    assert.deepEqual(savedPayload.funcionarios[0].dias.map((dia) => dia.data), ['2026-10-14']);
  } finally {
    catalogService.listFuncionariosByLoja = originals.listFuncionariosByLoja;
    catalogService.listTurnosByLoja = originals.listTurnosByLoja;
    catalogService.listAusenciasByLojaMes = originals.listAusenciasByLojaMes;
    escalaService.listFixosEscala = originals.listFixosEscala;
    escalaService.listDiasSecaoAtual = originals.listDiasSecaoAtual;
    escalaService.saveEscalasBatch = originals.saveEscalasBatch;
  }
});

test('date lock blocks only previous days, not current day', () => {
  assert.equal(_private.isDiaBloqueadoParaEdicao('2026-08-14', '2026-08-15'), true);
  assert.equal(_private.isDiaBloqueadoParaEdicao('2026-08-15', '2026-08-15'), false);
  assert.equal(_private.isDiaBloqueadoParaEdicao('2026-08-16', '2026-08-15'), false);
});
