const test = require('node:test');
const assert = require('node:assert/strict');
const { _private } = require('../src/services/escalaService');

test('absence validation matches only the employee and covered work dates', () => {
  const trabalho = [
    { funcionario: { escfuncId: 1, chapa: '001' }, data: '2026-10-05' },
    { funcionario: { escfuncId: 1, chapa: '001' }, data: '2026-10-06' },
    { funcionario: { escfuncId: 2, chapa: '002' }, data: '2026-10-06' }
  ];
  const ausencias = [
    { ESCFUNC_ID: 1, DT_INIC: '2026-10-06', DT_FIM: '2026-10-07', MOTIVO: 'Ferias' }
  ];
  assert.deepEqual(_private.encontrarErrosAusencias(trabalho, ausencias), [
    'Funcionario 001 possui ausencia em 2026-10-06: Ferias.'
  ]);
});

test('editing 18 December does not revalidate an unchanged 30 November shift', () => {
  const previous = [{ dias: [
    { DT: '2026-11-30', PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:34' },
    { DT: '2026-12-18', PROGRAMACAO: 'TRB', HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:34' }
  ] }];
  const funcionario = { escfuncId: 27, chapa: '027.0841', dias: [
    ...previous[0].dias.map((dia) => ({ data: dia.DT, programacao: dia.PROGRAMACAO,
      hrEnt1: dia.HR_ENT1, hrSai1: dia.HR_SAI1, hrEnt2: dia.HR_ENT2, hrSai2: dia.HR_SAI2 })),
  ] };
  funcionario.dias[1].hrEnt1 = '09:00';
  assert.deepEqual(_private.diasTrabalhoAlterados([funcionario], previous).map((item) => item.data), ['2026-12-18']);
});
