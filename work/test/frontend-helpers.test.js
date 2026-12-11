const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const { pathToFileURL } = require('node:url');

// Imports de shared/rules (CommonJS compartilhado com o backend) viram URL de arquivo,
// ja que o modulo e carregado de uma data: URL sem diretorio base.
async function loadFrontendHelper(filename) {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src', filename), 'utf8');
  const compiled = stripTypeScriptTypes(source, { mode: 'strip' })
    .replace(/from '((?:\.\.\/)+shared\/rules\/[\w-]+)'/g, (match, relative) =>
      `from '${pathToFileURL(path.join(__dirname, '../frontend/src', path.dirname(filename), `${relative}.js`)).href}'`);
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

test('frontend includes statuses P and Z in employees eligible for schedules', async () => {
  const { permiteEscala } = await loadFrontendHelper('employeeStatus.ts');
  assert.equal(permiteEscala('P'), true);
  assert.equal(permiteEscala(' p '), true);
  assert.equal(permiteEscala('Z'), true);
  assert.equal(permiteEscala(' z '), true);
  assert.equal(permiteEscala('I'), false);
});

test('November 1 is a standalone visual week followed by Monday-to-Sunday weeks', async () => {
  const { isWeekStart, groupScheduleWeeks } = await loadFrontendHelper('scheduleWeeks.ts');
  const dates = Array.from({ length: 16 }, (_, index) =>
    new Date(Date.UTC(2026, 10, index + 1)).toISOString().slice(0, 10));
  const weeks = groupScheduleWeeks(dates);
  assert.deepEqual(weeks.map((week) => [week[0], week[week.length - 1]]), [
    ['2026-11-01', '2026-11-01'],
    ['2026-11-02', '2026-11-08'],
    ['2026-11-09', '2026-11-15'],
    ['2026-11-16', '2026-11-16']
  ]);
  assert.equal(isWeekStart('2026-11-02', 1), true);
  assert.equal(isWeekStart('2026-11-08', 7), false);
});

test('operation id uses secure random values when randomUUID is unavailable on HTTP', async () => {
  const { createOperationId } = await loadFrontendHelper('operationId.ts');
  assert.match(createOperationId({ getRandomValues: (buffer) => buffer.fill(42) }), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('a disconnected schedule write warns that the commit status is unknown', async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const { postJson, patchJson, ApiError } = await loadFrontendHelper('api.ts');
    await assert.rejects(postJson('/api/escalas/gerar-secao', {}), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 0);
      assert.match(error.message, /pode ter sido concluída/);
      return true;
    });
    await assert.rejects(patchJson('/api/escalas/funcionario/horario', {}), /confira antes de repetir/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('officialization shows RM preflight error when details is an object', async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({
      error: 'Existem pendencias antes de oficializar a escala no RM.',
      errors: ['CPF nao cadastrado para o funcionario 311.0001.'],
      details: { enabled: true, revisao: 12, errors: ['CPF nao cadastrado para o funcionario 311.0001.'] }
    })
  });
  try {
    const { postJson, ApiError } = await loadFrontendHelper('api.ts');
    await assert.rejects(postJson('/api/escalas/oficializar', {}), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 422);
      assert.match(error.message, /CPF nao cadastrado para o funcionario 311\.0001/);
      assert.doesNotMatch(error.message, /not iterable/);
      return true;
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('editing any shift time keeps 08:48 work and 01:10 break', async () => {
  const { autofillStandardHours } = await loadFrontendHelper('shiftAutofill.ts');
  const base = { HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };
  const expected = {
    HR_ENT1: { HR_ENT1: '09:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '18:58' },
    HR_SAI1: { HR_ENT1: '08:00', HR_SAI1: '12:30', HR_ENT2: '13:40', HR_SAI2: '17:58' },
    HR_ENT2: { HR_ENT1: '08:00', HR_SAI1: '11:50', HR_ENT2: '13:00', HR_SAI2: '17:58' },
    HR_SAI2: { HR_ENT1: '08:02', HR_SAI1: '12:02', HR_ENT2: '13:12', HR_SAI2: '18:00' }
  };
  for (const [field, output] of Object.entries(expected)) {
    const value = { HR_ENT1: '09:00', HR_SAI1: '12:30', HR_ENT2: '13:00', HR_SAI2: '18:00' }[field];
    assert.deepEqual({ ...autofillStandardHours(base, field, value) }, output);
  }
  const overnight = { HR_ENT1: '20:00', HR_SAI1: '00:00', HR_ENT2: '01:10', HR_SAI2: '05:58' };
  assert.deepEqual(autofillStandardHours(base, 'HR_ENT1', '20:00'), overnight);
  assert.deepEqual(autofillStandardHours(overnight, 'HR_SAI1', '00:00'), overnight);
  assert.deepEqual(autofillStandardHours(overnight, 'HR_ENT2', '01:10'), overnight);
  assert.deepEqual(autofillStandardHours(base, 'HR_SAI2', '05:58'), overnight);
});

test('interactive editor accepts only a 01:10 interval', async () => {
  const { validateStandardHours } = await loadFrontendHelper('shiftValidation.ts');
  assert.equal(validateStandardHours({ HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' }), '');
  assert.match(validateStandardHours({ HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:20', HR_SAI2: '18:08' }), /exatamente 01:10/);
  assert.equal(validateStandardHours({ HR_ENT1: '20:00', HR_SAI1: '00:00', HR_ENT2: '01:10', HR_SAI2: '05:58' }), '');
  assert.match(validateStandardHours({ HR_ENT1: '20:00', HR_SAI1: '19:00', HR_ENT2: '20:10', HR_SAI2: '01:00' }), /24 horas/);
});

test('interactive editor supports registered 06:00/01:10 and 05:00/00:15 profiles', async () => {
  const { validateStandardHours } = await loadFrontendHelper('shiftValidation.ts');
  const { autofillStandardHours } = await loadFrontendHelper('shiftAutofill.ts');
  const six = { HR_ENT1: '08:00', HR_SAI1: '11:00', HR_ENT2: '12:10', HR_SAI2: '15:10' };
  const five = { HR_ENT1: '08:00', HR_SAI1: '10:30', HR_ENT2: '10:45', HR_SAI2: '13:15' };
  assert.equal(validateStandardHours(six, 360, 70), '');
  assert.equal(validateStandardHours(five, 300, 15), '');
  assert.match(validateStandardHours(five, 300, 70), /01:10/);
  assert.deepEqual(autofillStandardHours(five, 'HR_ENT1', '09:00', 300, 15), {
    HR_ENT1: '09:00', HR_SAI1: '10:30', HR_ENT2: '10:45', HR_SAI2: '14:15'
  });
});

test('registered duration preserves employee entry, including overnight shifts', async () => {
  const { applyShiftProfile } = await loadFrontendHelper('shiftAutofill.ts');
  const current = { HR_ENT1: '20:00', HR_SAI1: '00:00', HR_ENT2: '01:10', HR_SAI2: '05:58' };
  assert.deepEqual(applyShiftProfile(current, 504, 100), {
    HR_ENT1: '20:00', HR_SAI1: '00:00', HR_ENT2: '01:40', HR_SAI2: '06:04'
  });
});

test('apprentice editor adjusts both times while preserving 05:15', async () => {
  const { apprenticeHoursFromStart, apprenticeProfileFromHours, autofillApprenticeHours,
    normalizeApprenticeHours, validateApprenticeHours } = await loadFrontendHelper('apprenticeHours.ts');
  const shifted = { HR_ENT1: '09:00', HR_SAI1: '14:15', HR_ENT2: '', HR_SAI2: '' };
  assert.deepEqual(apprenticeHoursFromStart('09:00'), shifted);
  assert.deepEqual(autofillApprenticeHours('HR_SAI1', '14:15'), shifted);
  assert.equal(validateApprenticeHours(shifted), '');
  assert.deepEqual(apprenticeProfileFromHours(shifted), { work: 300, interval: 15 });
  const persisted = { ...shifted, HR_ENT2: '00:00', HR_SAI2: '00:00' };
  assert.deepEqual(apprenticeProfileFromHours(persisted), { work: 300, interval: 15 });
  assert.deepEqual(normalizeApprenticeHours(persisted), shifted);
  assert.equal(validateApprenticeHours(persisted), '');
  const restMarkers = { ...shifted, HR_ENT2: 'F', HR_SAI2: 'F' };
  assert.deepEqual(apprenticeProfileFromHours(restMarkers), { work: 300, interval: 15 });
  assert.deepEqual(normalizeApprenticeHours(restMarkers), shifted);
  assert.equal(validateApprenticeHours(restMarkers), '');
  assert.match(validateApprenticeHours({ ...shifted, HR_ENT2: 'F', HR_SAI2: '19:00' }), /segundo período/);
  assert.match(validateApprenticeHours({ ...shifted, HR_SAI1: '14:30' }), /horário selecionado/);
  assert.deepEqual(apprenticeHoursFromStart('08:00', 240, 0),
    { HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '', HR_SAI2: '' });
  assert.equal(autofillApprenticeHours('HR_ENT1', '20:00'), null);
});

test('fixed schedule click cycle returns to empty after rest and work', async () => {
  const { nextFixedState } = await loadFrontendHelper('quickFixedCycle.ts');
  assert.equal(nextFixedState(null), 'FXF');
  assert.equal(nextFixedState('FXF'), 'TRB');
  assert.equal(nextFixedState('TRB'), null);
});

test('schedule and print order employees by the first worked start time in the visible dates', async () => {
  const { compareEmployeesByShift } = await loadFrontendHelper('scheduleOrder.ts');
  const people = [
    { ESCFUNC_ID: 1, NOME: 'Ana' },
    { ESCFUNC_ID: 2, NOME: 'Bruna' },
    { ESCFUNC_ID: 3, NOME: 'Carla' }
  ];
  const days = new Map([
    ['1', new Map([['2026-11-02', { PROGRAMACAO: 'TRB', HR_ENT1: '14:00' }]])],
    ['2', new Map([['2026-11-02', { PROGRAMACAO: 'F', HR_ENT1: '06:00' }], ['2026-11-03', { PROGRAMACAO: 'TRB', HR_ENT1: '07:00' }]])],
    ['3', new Map([['2026-11-02', { PROGRAMACAO: 'FER', HR_ENT1: '05:00' }]])]
  ]);
  const monthly = people.slice().sort((a, b) => compareEmployeesByShift(a, b, days, ['2026-11-02', '2026-11-03']));
  assert.deepEqual(monthly.map((person) => person.NOME), ['Bruna', 'Ana', 'Carla']);
  const daily = people.slice().sort((a, b) => compareEmployeesByShift(a, b, days, ['2026-11-02']));
  assert.deepEqual(daily.map((person) => person.NOME), ['Ana', 'Bruna', 'Carla']);
});

test('print order tolerates a missing name in the schedule response', async () => {
  const { compareEmployeesByShift } = await loadFrontendHelper('scheduleOrder.ts');
  const people = [
    { ESCFUNC_ID: 2, CHAPA: '002.0002', NOME: undefined },
    { ESCFUNC_ID: 1, CHAPA: '001.0001', NOME: 'Ana' }
  ];
  const ordered = people.sort((a, b) => compareEmployeesByShift(a, b, new Map(), ['2026-12-01']));
  assert.deepEqual(ordered.map((person) => person.ESCFUNC_ID), [2, 1]);
});

test('Portaria is nested under Frente de Caixa without changing section ids', async () => {
  const { groupScheduleSections } = await loadFrontendHelper('scheduleSections.ts');
  const sections = [
    { ESCSECAO_ID: 20, COD_SECAO: '010.02.002', DESCR: 'Frente de Caixa', FUNCIONARIOS: 8 },
    { ESCSECAO_ID: 25, COD_SECAO: '010.02.012', DESCR: 'Controle de Acesso', FUNCIONARIOS: 2 },
    { ESCSECAO_ID: 30, COD_SECAO: '010.03.001', DESCR: 'Transportes', FUNCIONARIOS: 3 },
  ];
  const grouped = groupScheduleSections(sections);
  assert.equal(grouped.front.ESCSECAO_ID, 20);
  assert.deepEqual(grouped.portaria.map((section) => section.ESCSECAO_ID), [25]);
  assert.deepEqual(grouped.topLevel.map((section) => section.ESCSECAO_ID), [20, 30]);
  assert.deepEqual(groupScheduleSections(sections.slice(1)).topLevel.map((section) => section.ESCSECAO_ID), [25, 30]);
});

test('status RM INCERTO nunca aparece como enviado nem como erro vermelho', async () => {
  const { descreverEnvioRm, combinarResultadosRm } = await loadFrontendHelper('rmStatus.ts');
  const incerto = descreverEnvioRm({ status: 'INCERTO' });
  assert.equal(incerto.tom, 'warning');
  assert.doesNotMatch(incerto.rotulo, /Enviado/);
  assert.match(incerto.texto, /oficializada e salva/);
  assert.match(incerto.texto, /Não é preciso oficializar de novo/);
  const aguardando = descreverEnvioRm({ status: 'AGUARD_RECONCILIACAO' });
  assert.equal(aguardando.tom, 'warning');
  assert.match(aguardando.texto, /ainda não foi enviada ao RM/);
  assert.equal(combinarResultadosRm([{ status: 'ENVIADO' }, { status: 'AGUARD_RECONCILIACAO' }]).status, 'AGUARD_RECONCILIACAO');
  assert.equal(descreverEnvioRm({ status: 'ENVIADO' }).tom, 'success');
  assert.equal(descreverEnvioRm({ status: 'PENDENTE', enabled: false }).tom, 'info');
  const falha = descreverEnvioRm({ status: 'FALHA', motivos: ['RM_CADASTRO'] });
  assert.equal(falha.tom, 'error');
  assert.match(falha.texto, /cadastro/);
  assert.equal(descreverEnvioRm(null), null);
  assert.equal(combinarResultadosRm([{ status: 'ENVIADO' }, { status: 'INCERTO' }, { status: 'PENDENTE' }]).status, 'INCERTO');
  assert.deepEqual(combinarResultadosRm([{ status: 'FALHA', motivos: ['RM_REJEITOU'] }, { status: 'INCERTO', motivos: ['RM_ESCRITA_SEM_CONFIRMACAO'] }]).motivos,
    ['RM_REJEITOU', 'RM_ESCRITA_SEM_CONFIRMACAO']);
  assert.equal(combinarResultadosRm([undefined, null]), null);
});

test('interface e backend usam a mesma regra de 12x36 e de situacao do funcionario', async () => {
  const shared = require('../shared/rules/shiftValidation');
  const regime = require('../shared/rules/workRegime');
  const status = require('../src/domain/employeeStatus');
  const { validate12x36Hours } = await loadFrontendHelper('shiftValidation.ts');
  const { isDutyDay12x36 } = await loadFrontendHelper('workRegime.ts');
  const { permiteEscala } = await loadFrontendHelper('employeeStatus.ts');
  const casos = [
    { HR_ENT1: '07:00', HR_SAI1: '12:00', HR_ENT2: '13:00', HR_SAI2: '19:00' },
    { HR_ENT1: '19:00', HR_SAI1: '00:00', HR_ENT2: '01:00', HR_SAI2: '07:00' },
    { HR_ENT1: '07:00', HR_SAI1: '12:00', HR_ENT2: '12:30', HR_SAI2: '19:00' },
    { HR_ENT1: '07:00', HR_SAI1: '14:00', HR_ENT2: '15:00', HR_SAI2: '19:00' },
    { HR_ENT1: 'xx', HR_SAI1: '12:00', HR_ENT2: '13:00', HR_SAI2: '19:00' }
  ];
  for (const horario of casos) assert.equal(validate12x36Hours(horario), shared.validate12x36Shift(horario)[0] || '');
  for (const data of ['2026-12-01', '2026-12-02', '2026-12-31', '2027-01-01']) {
    assert.equal(isDutyDay12x36('2026-12-01', data), regime.isDutyDay('2026-12-01', data));
  }
  assert.equal(isDutyDay12x36('', '2026-12-01'), false);
  for (const situacao of ['A', 'f', ' p ', 'Y', 'Z', 'I', 'D', null]) assert.equal(permiteEscala(situacao), status.permiteEscala(situacao));
});
