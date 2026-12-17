const test = require('node:test');
const assert = require('node:assert/strict');
const { validateQuickRestWorkEdit } = require('../src/domain/quickEdit');

const oldDay = { DT: '2026-10-12', PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };

test('quick edit accepts one rest despite weekly critiques elsewhere', () => {
  const employee = { funcao: 'OPERADOR DE CAIXA', dias: [{ data: '2026-10-12', programacao: 'F', hrEnt1: null, hrSai1: null, hrEnt2: null, hrSai2: null }] };
  assert.equal(validateQuickRestWorkEdit(employee, [oldDay]), '');
});

test('quick edit rejects protected codes, multiple changes and invalid work hours', () => {
  const rest = { DT: '2026-10-12', PROGRAMACAO: 'F' };
  const work = { data: '2026-10-12', programacao: 'TRB', hrEnt1: '08:00', hrSai1: '12:00', hrEnt2: '13:10', hrSai2: '17:58' };
  assert.equal(validateQuickRestWorkEdit({ dias: [work] }, [rest]), '');
  assert.match(validateQuickRestWorkEdit({ dias: [{ ...work, hrSai2: '18:00' }] }, [rest]), /08:48/);
  assert.match(validateQuickRestWorkEdit({ dias: [{ ...work, programacao: 'FER' }] }, [rest]), /somente/);
  assert.match(validateQuickRestWorkEdit({ dias: [work, { ...work, data: '2026-10-13' }] }, [rest]), /exatamente um dia/);
});

test('quick edit respects the enabled apprentice profile', () => {
  const rest = { DT: '2026-10-12', PROGRAMACAO: 'F' };
  const employee = { funcao: 'JOVEM APRENDIZ', dias: [{ data: '2026-10-12', programacao: 'TRB', hrEnt1: '08:00', hrSai1: '13:15', hrEnt2: null, hrSai2: null }] };
  const options = { apprenticeProfiles: new Set(['315:0']) };
  assert.equal(validateQuickRestWorkEdit(employee, [rest], options), '');
  employee.dias[0].hrEnt1 = '09:00';
  employee.dias[0].hrSai1 = '14:15';
  assert.equal(validateQuickRestWorkEdit(employee, [rest], options), '');
  employee.dias[0].hrSai1 = '14:00';
  assert.match(validateQuickRestWorkEdit(employee, [rest], options), /nao liberada/);
});

test('single-day edit accepts a corrected shift while another day remains in critique', () => {
  const employee = { funcao: 'OPERADOR DE CAIXA', dias: [{
    data: '2026-10-12', programacao: 'TRB', hrEnt1: '09:00', hrSai1: '13:00', hrEnt2: '14:10', hrSai2: '18:58'
  }] };
  assert.equal(validateQuickRestWorkEdit(employee, [oldDay], { allowShiftChange: true }), '');
  assert.match(validateQuickRestWorkEdit(employee, [oldDay]), /somente alternar/);
});

test('quick edit aceita FDX (folga Memorar) sem horario e recusa FDX com horario', () => {
  const fdx = { data: '2026-10-12', programacao: 'FDX', hrEnt1: null, hrSai1: null, hrEnt2: null, hrSai2: null };
  assert.equal(validateQuickRestWorkEdit({ dias: [fdx] }, [oldDay]), '');
  assert.match(validateQuickRestWorkEdit({ dias: [{ ...fdx, hrEnt1: '08:00' }] }, [oldDay]), /horarios/);
});
