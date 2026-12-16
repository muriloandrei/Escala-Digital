const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, classificar } = require('../scripts/corrigir-marcador-folga-rm');

const folga = (data, extra = {}) => ({ CODCOLIGADA: 1, CODTABFOLGA: '009.0001', DATA: `${data}T00:00:00`,
  HORAINICIO: 0, HORAFIM: 1440, HORAINICIOSTR: '00:00', HORAFIMSTR: '24:00', CONSEXTRAINTER: 0, ...extra });
const avaliar = (existentesRows, folgas = ['2026-12-02', '2026-12-06']) => classificar({ existentesRows,
  codColigada: 1, codTabFolga: '009.0001', funcionario: {
    diasCobertos: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-06'],
    eventos: folgas.map((data) => ({ data })) } });

test('marcador RM so corrige quando a unica diferenca e 0 para 1', () => {
  assert.deepEqual(avaliar([folga('2026-12-02'), folga('2026-12-06', { CONSEXTRAINTER: 1 })]),
    { acao: 'CORRIGIR', trocar: ['2026-12-02'], soRm: [], soEscala: [] });
  assert.equal(avaliar([folga('2026-12-02', { CONSEXTRAINTER: 1 }), folga('2026-12-06', { CONSEXTRAINTER: 1 })]).acao, 'JA_CORRETO');
});

test('marcador RM nao mexe em data diferente, outro codigo ou folga parcial', () => {
  const outra = avaliar([folga('2026-12-02'), folga('2026-12-03')]);
  assert.equal(outra.acao, 'DATAS_DIFERENTES');
  assert.deepEqual([outra.soRm, outra.soEscala], [['2026-12-03'], ['2026-12-06']]);
  assert.equal(avaliar([folga('2026-12-02', { CONSEXTRAINTER: 3 }), folga('2026-12-06')]).acao, 'REVISAR');
  assert.equal(avaliar([folga('2026-12-02', { HORAFIM: 720, HORAFIMSTR: '12:00' }), folga('2026-12-06')]).acao, 'REVISAR');
});

test('marcador RM exige operador e snapshot para aplicar', () => {
  assert.equal(parseArgs(['--loja=9', '--mes=2026-12']).apply, false);
  assert.throws(() => parseArgs(['--loja=9', '--mes=2026-12', '--apply', '--by=opc']), /Use --loja/);
  assert.throws(() => parseArgs(['--mes=2026-12']), /Use --loja/);
});
