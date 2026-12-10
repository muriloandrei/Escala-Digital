const test = require('node:test');
const assert = require('node:assert/strict');
const { perfilSemanal, projetarMovimento, necessidadePorMeta, produtividadeObservada, sugerirMinimos, somarDias }
  = require('../shared/rules/movimento');
const { calcularCobertura, estadoFaixa } = require('../shared/rules/cobertura');
const produtividadeService = require('../src/services/produtividadeService');

function trabalho(escfuncId, data, ent = '08:00', sai = '17:00') {
  return { ESCFUNC_ID: escfuncId, ESCSECAO_ID: 10, DT: data, PROGRAMACAO: 'TRB', HR_ENT1: ent, HR_SAI1: '12:00',
    HR_ENT2: '13:00', HR_SAI2: sai };
}

test('necessity per goal rounds up and ignores missing data', () => {
  assert.equal(necessidadePorMeta(100, 30), 4);
  assert.equal(necessidadePorMeta(90, 30), 3);
  assert.equal(necessidadePorMeta(0, 30), null);
  assert.equal(necessidadePorMeta(100, null), null);
});

test('projection keeps the hourly peak per band only with the value permission', () => {
  const linhas = [];
  for (let semana = 1; semana <= 2; semana += 1) {
    const segunda = somarDias('2027-01-04', -7 * semana);
    linhas.push({ data: segunda, hora: 9, cupons: 40 }, { data: segunda, hora: 10, cupons: 90 });
  }
  const perfil = perfilSemanal(linhas, { ate: '2027-01-04' });
  const comValores = projetarMovimento({ datas: ['2027-01-04'], faixas: [[9, 12]], perfil, incluirValores: true });
  assert.equal(comValores.dias[0].faixas[0].picoHora, 90);
  const semValores = projetarMovimento({ datas: ['2027-01-04'], faixas: [[9, 12]], perfil });
  assert.equal(semValores.dias[0].faixas[0].picoHora, undefined);
});

test('coverage need is the larger of the registered minimum and the sales need', () => {
  const datas = ['2027-01-04'];
  const dias = [trabalho(1, '2027-01-04'), trabalho(2, '2027-01-04'), trabalho(3, '2027-01-04')];
  const secoes = [{ ESCSECAO_ID: 10, COD_SECAO: '001.02.002', DESCR: 'Frente de Caixa' }];
  const minimos = [{ COD_SECAO_BASE: '02.002', DIA_SEMANA: 1, HORA_INI: 9, HORA_FIM: 12, QTDE_MIN: 2 },
    { COD_SECAO_BASE: '02.002', DIA_SEMANA: 1, HORA_INI: 14, HORA_FIM: 17, QTDE_MIN: 2 }];
  const necessidades = [
    { COD_SECAO_BASE: '02.002', data: '2027-01-04', horaIni: 9, horaFim: 12, pessoas: 5, indice: 5 },
    { COD_SECAO_BASE: '02.002', data: '2027-01-04', horaIni: 14, horaFim: 17, pessoas: 1, indice: 1 }
  ];
  const resultado = calcularCobertura({ dias, secoes, datas, faixas: [[9, 12], [14, 17]], minimos, necessidades });
  const [manha, tarde] = resultado.secoes[0].dias['2027-01-04'].faixas;
  // Manha: vendas pedem 5, minimo 2 -> necessidade 5, 3 escalados = furo.
  assert.deepEqual([manha.minimo, manha.minimoCadastrado, manha.necessidadeVendas, manha.estado], [5, 2, 5, 'FURO']);
  // Tarde: necessidade 2 (minimo), 3 escalados num horario de movimento baixo = excesso fora de pico.
  assert.deepEqual([tarde.minimo, tarde.estado], [2, 'EXCESSO']);
  assert.equal(resultado.secoes[0].dias['2027-01-04'].estado, 'FURO');
  // Sem necessidades por vendas, tudo segue como antes (acima do minimo, nao excesso).
  const semVendas = calcularCobertura({ dias, secoes, datas, faixas: [[9, 12], [14, 17]], minimos });
  assert.deepEqual(semVendas.secoes[0].dias['2027-01-04'].faixas.map((faixa) => faixa.estado), ['ACIMA', 'ACIMA']);
  assert.equal(semVendas.secoes[0].dias['2027-01-04'].faixas[0].necessidadeVendas, null);
});

test('excess only applies outside the peak and with sales data', () => {
  assert.equal(estadoFaixa(4, 2, 1), 'EXCESSO');
  assert.equal(estadoFaixa(4, 2, 2), 'EXCESSO');
  assert.equal(estadoFaixa(4, 2, 3), 'ACIMA');
  assert.equal(estadoFaixa(4, 2, null), 'ACIMA');
  assert.equal(estadoFaixa(2, 2, 1), 'COBERTO');
  assert.equal(estadoFaixa(1, 2, 1), 'FURO');
});

test('observed productivity divides store tickets by the section staff present each hour', () => {
  const vendas = [
    { data: '2026-12-07', hora: 9, cupons: 60 }, { data: '2026-12-07', hora: 10, cupons: 90 },
    { data: '2026-12-07', hora: 20, cupons: 50 }, // sem equipe: fora da amostra
    { data: '2026-12-08', hora: 9, cupons: 0 } // sem venda: fora da amostra
  ];
  const presencas = { '2026-12-07|9': 3, '2026-12-07|10': 3, '2026-12-08|9': 2 };
  const resultado = produtividadeObservada({ vendas, presencas, faixas: [[9, 12], [18, 22]] });
  assert.equal(resultado.horas, 2);
  assert.equal(resultado.mediana, 25);
  assert.equal(resultado.metaSugerida, 25);
  assert.deepEqual(resultado.porFaixa.map((faixa) => faixa.horas), [2, 0]);
  assert.equal(resultado.porFaixa[1].mediana, null);
  assert.equal(produtividadeObservada({}).metaSugerida, null);
});

test('minimum suggestion uses the weekday peak per band and the goal', () => {
  const perfil = { porDiaHora: { '1|9': { cupons: 40 }, '1|10': { cupons: 95 }, '6|10': { cupons: 30 } } };
  const itens = sugerirMinimos({ perfil, faixas: [[9, 12]], meta: 30 });
  assert.equal(itens.length, 7);
  assert.deepEqual(itens.find((item) => item.diaSemana === 1), { diaSemana: 1, horaIni: 9, horaFim: 12, qtdeMin: 4 });
  assert.equal(itens.find((item) => item.diaSemana === 6).qtdeMin, 1);
  assert.equal(itens.find((item) => item.diaSemana === 7).qtdeMin, null);
});

test('staff presence per hour counts only working people in the middle of the hour', () => {
  const { presencasPorHora, competenciasEntre } = produtividadeService._private;
  const presencas = presencasPorHora([trabalho(1, '2026-12-07'), trabalho(2, '2026-12-07', '10:00', '19:00'),
    { ESCFUNC_ID: 3, DT: '2026-12-07', PROGRAMACAO: 'F' },
    { ...trabalho(4, '2026-12-07'), AUSENCIA_OBRIGATORIA: 1 }]);
  assert.equal(presencas['2026-12-07|8'], 1);
  assert.equal(presencas['2026-12-07|10'], 2);
  assert.equal(presencas['2026-12-07|12'], undefined);
  assert.equal(presencas['2026-12-07|17'], 1);
  assert.deepEqual(competenciasEntre('2026-10-15', '2026-12-10'), ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
});
