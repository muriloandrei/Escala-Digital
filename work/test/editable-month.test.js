const test = require('node:test');
const assert = require('node:assert/strict');
const { currentMonth, isEditableMonth } = require('../src/domain/editableMonth');

test('horario-base bloqueia meses anteriores no fuso da loja', () => {
  const now = new Date('2026-10-01T02:30:00Z');
  assert.equal(currentMonth(now), '2026-09');
  assert.equal(isEditableMonth('2026-08-01', now), false);
  assert.equal(isEditableMonth('2026-09-01', now), true);
  assert.equal(isEditableMonth('2026-10-01', now), true);
  assert.equal(isEditableMonth('2026-10-02', now), false);
});

test('dezembro segue editavel ate 03/01, fim da competencia, e fecha em 04/01', () => {
  // 01/01/2027 00:30 em Sao Paulo.
  assert.equal(isEditableMonth('2026-12-01', new Date('2027-01-01T03:30:00Z')), true);
  assert.equal(isEditableMonth('2026-12-01', new Date('2027-01-03T23:00:00Z')), true);
  assert.equal(isEditableMonth('2026-12-01', new Date('2027-01-04T03:30:00Z')), false);
  assert.equal(isEditableMonth('2026-11-01', new Date('2027-01-01T03:30:00Z')), false);
  // Inicio antecipado nao fecha o mes antes da virada do calendario.
  assert.equal(isEditableMonth('2026-11-01', new Date('2026-11-30T15:00:00Z')), true);
});
