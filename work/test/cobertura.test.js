const test = require('node:test');
const assert = require('node:assert/strict');
const cobertura = require('../shared/rules/cobertura');

const trb = (id, secao, dt, horas, extra = {}) => ({ ESCFUNC_ID: id, ESCSECAO_ID: secao, DT: dt, PROGRAMACAO: 'TRB',
  HR_ENT1: horas[0], HR_SAI1: horas[1], HR_ENT2: horas[2] ?? null, HR_SAI2: horas[3] ?? null, ...extra });

test('codigo base e dia da semana', () => {
  assert.equal(cobertura.codSecaoBase('302.02.006'), '02.006');
  assert.equal(cobertura.codSecaoBase(' 02.002 '), '02.002');
  assert.equal(cobertura.diaSemana('2026-12-07'), 1);
  assert.equal(cobertura.diaSemana('2026-12-13'), 7);
});

test('presenca desconta o intervalo e conta so TRB sem ausencia', () => {
  assert.deepEqual(cobertura.intervalosPresenca(trb(1, 1, '2026-12-07', ['08:00', '12:00', '13:10', '17:34'])),
    [[480, 720], [790, 1054]]);
  assert.deepEqual(cobertura.intervalosPresenca(trb(1, 1, '2026-12-07', ['08:00', '13:15', '00:00', '00:00'])), [[480, 795]]);
  assert.deepEqual(cobertura.intervalosPresenca(trb(1, 1, '2026-12-07', ['22:00', '02:00', '03:00', '06:00'])),
    [[1320, 1560], [1620, 1800]]);
  assert.deepEqual(cobertura.intervalosPresenca({ PROGRAMACAO: 'F' }), []);
  assert.deepEqual(cobertura.intervalosPresenca({ PROGRAMACAO: 'FDO' }), []);
  assert.deepEqual(cobertura.intervalosPresenca(trb(1, 1, '2026-12-07', ['08:00', '12:00', '13:10', '17:34'], { AUSENCIA_OBRIGATORIA: 1 })), []);
});

test('pior momento da faixa: almoco derruba a contagem', () => {
  const pessoas = [[[480, 720], [790, 1054]], [[540, 780], [850, 1114]]];
  assert.equal(cobertura.presencaMinima(pessoas, 540, 720), 2);
  assert.equal(cobertura.presencaMinima(pessoas, 720, 900), 0);
  assert.equal(cobertura.presencaMinima(pessoas, 1080, 1320), 0);
  assert.equal(cobertura.presencaMinima([], 360, 540), 0);
});

test('cobertura por secao, dia e faixa com minimo cadastrado e total da loja', () => {
  const dias = [
    trb(1, 10, '2026-12-07', ['06:00', '10:00', '11:10', '14:34']),
    trb(2, 10, '2026-12-07', ['09:00', '13:00', '14:10', '18:34']),
    { ESCFUNC_ID: 3, ESCSECAO_ID: 10, DT: '2026-12-07', PROGRAMACAO: 'F' },
    { ESCFUNC_ID: 4, ESCSECAO_ID: 10, DT: '2026-12-07', PROGRAMACAO: 'FER', AUSENCIA_OBRIGATORIA: 1 },
    trb(5, 20, '2026-12-07', ['06:00', '10:00', '11:10', '14:34'])
  ];
  const resultado = cobertura.calcularCobertura({
    dias,
    secoes: [{ ESCSECAO_ID: 10, COD_SECAO: '35.02.002', DESCR: 'Frente de Caixa' }, { ESCSECAO_ID: 20, COD_SECAO: '35.02.006', DESCR: 'Mercearia' }],
    datas: ['2026-12-07', '2026-12-08'],
    faixas: [[6, 9], [9, 12], [12, 15]],
    minimos: [
      { COD_SECAO_BASE: '02.002', DIA_SEMANA: 1, HORA_INI: 6, HORA_FIM: 9, QTDE_MIN: 1 },
      { COD_SECAO_BASE: '02.002', DIA_SEMANA: 1, HORA_INI: 9, HORA_FIM: 12, QTDE_MIN: 2 },
      { COD_SECAO_BASE: '02.002', DIA_SEMANA: 1, HORA_INI: 12, HORA_FIM: 15, QTDE_MIN: 1 }
    ]
  });
  const frente = resultado.secoes[0].dias['2026-12-07'];
  assert.deepEqual(frente.faixas.map((faixa) => [faixa.escalados, faixa.minimo, faixa.estado]),
    [[1, 1, 'COBERTO'], [1, 2, 'FURO'], [1, 1, 'COBERTO']]);
  assert.equal(frente.estado, 'FURO');
  assert.deepEqual(frente.faixaCritica, [9, 12]);
  assert.deepEqual([frente.trabalhando, frente.folga, frente.ausentes], [2, 1, 1]);
  assert.equal(resultado.secoes[0].resumo.diasComFuro, 1);
  assert.equal(resultado.secoes[0].dias['2026-12-08'].estado, 'SEM_MINIMO', 'terca sem minimo cadastrado');
  const mercearia = resultado.secoes[1].dias['2026-12-07'];
  assert.equal(mercearia.estado, 'SEM_MINIMO');
  assert.equal(resultado.secoes[1].resumo.temMinimo, false);
  const total = resultado.total.dias['2026-12-07'];
  assert.deepEqual(total.faixas.map((faixa) => [faixa.escalados, faixa.minimo]), [[2, 1], [1, 2], [1, 1]]);
  assert.deepEqual(resultado.datas.map((dia) => dia.rotulo), ['Seg', 'Ter']);
});
