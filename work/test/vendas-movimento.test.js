const test = require('node:test');
const assert = require('node:assert/strict');
const { perfilSemanal, projetarMovimento, indiceRelativo, somarDias } = require('../shared/rules/movimento');
const vendasService = require('../src/services/vendasService');
const cargaVendas = require('../scripts/carga-vendas');
const { PERFIL_PAGES } = require('../src/services/accessService');

// Segundas (2027-01-04 e anteriores) com pico as 17h e sabados com movimento constante.
function historico({ semanas = 8, ate = '2027-01-04' } = {}) {
  const linhas = [];
  for (let semana = 1; semana <= semanas; semana += 1) {
    const segunda = somarDias(ate, -7 * semana);
    for (let hora = 8; hora < 20; hora += 1) linhas.push({ data: segunda, hora, cupons: hora === 17 ? 100 : 20, valor: 500 });
    const sabado = somarDias(segunda, 5);
    for (let hora = 8; hora < 20; hora += 1) linhas.push({ data: sabado, hora, cupons: 60, valor: 900 });
  }
  return linhas;
}

test('perfil averages only the weeks that have data for that weekday', () => {
  const linhas = historico({ semanas: 2 });
  // Segunda sem carga numa terceira semana nao entra como zero.
  const perfil = perfilSemanal(linhas, { ate: '2027-01-04', semanas: 8 });
  assert.equal(perfil.porDiaHora['1|17'].cupons, 100);
  assert.equal(perfil.porDiaHora['1|9'].cupons, 20);
  assert.equal(perfil.porDiaHora['6|9'].cupons, 60);
  assert.equal(perfil.diasComDados, 4);
  assert.equal(perfil.porDiaHora['7|9'], undefined);
  // Linhas fora da janela (no dia limite ou antes das N semanas) ficam de fora.
  const fora = perfilSemanal([{ data: '2027-01-04', hora: 9, cupons: 999 }, { data: '2026-10-01', hora: 9, cupons: 999 }],
    { ate: '2027-01-04', semanas: 8 });
  assert.deepEqual(fora.porDiaHora, {});
  assert.throws(() => perfilSemanal([], {}), /ate/);
});

test('projection applies special-date factors and spreads the 1-5 index between the weakest and the peak', () => {
  const perfil = perfilSemanal(historico(), { ate: '2027-01-04' });
  const resultado = projetarMovimento({ datas: ['2027-01-04', '2027-01-09', '2027-01-10'], faixas: [[6, 9], [15, 18]], perfil,
    datasEspeciais: [
      { data: '2027-01-04', loja: null, tipo: 'PAGAMENTO', fator: 3 },
      { data: '2027-01-04', loja: 1, tipo: 'PAGAMENTO', fator: 1.5, descr: 'Dia de pagamento' }
    ], incluirValores: true });
  const [segunda, sabado, domingo] = resultado.dias;
  assert.equal(resultado.semDados, false);
  // A data especial da loja vence a geral.
  assert.equal(segunda.fator, 1.5);
  assert.deepEqual(segunda.especial, { tipo: 'PAGAMENTO', descr: 'Dia de pagamento' });
  assert.equal(segunda.cupons, (11 * 20 + 100) * 1.5);
  assert.equal(sabado.cupons, 12 * 60);
  assert.equal(sabado.indice, 5);
  assert.equal(segunda.indice, 1);
  // Domingo sem venda no historico nao ganha indice.
  assert.equal(domingo.indice, null);
  // Faixa: cupons por hora; 15-18h da segunda tem o pico (100 as 17h).
  assert.equal(segunda.faixas[1].indice, 5);
  assert.equal(segunda.faixas[0].indice, 1);
  assert.equal(segunda.valor, 12 * 500 * 1.5);
});

test('without the value permission only the index and the variation leave the rule', () => {
  const perfil = perfilSemanal(historico(), { ate: '2027-01-04' });
  const resultado = projetarMovimento({ datas: ['2027-01-04'], faixas: [[15, 18]], perfil,
    anoAnterior: [{ data: '2026-01-05', hora: 10, cupons: 200 }] });
  const [dia] = resultado.dias;
  assert.equal(dia.cupons, undefined);
  assert.equal(dia.valor, undefined);
  assert.equal(dia.faixas[0].cupons, undefined);
  // Periodo de um dia so: sem extremos diferentes, fica no meio da escala.
  assert.equal(dia.faixas[0].indice, 3);
  assert.deepEqual(dia.anoAnterior, { data: '2026-01-05', variacao: 60 });
});

test('projection without sales data has no index and says so', () => {
  const resultado = projetarMovimento({ datas: ['2027-01-04'], faixas: [[6, 9]], perfil: null,
    feriados: [{ data: '2027-01-04', nome: 'Teste' }] });
  assert.equal(resultado.semDados, true);
  assert.equal(resultado.dias[0].indice, null);
  assert.equal(resultado.dias[0].faixas[0].indice, null);
  assert.equal(resultado.dias[0].feriado, 'Teste');
  assert.equal(indiceRelativo(0, 1, 10), null);
  assert.equal(indiceRelativo(1, 1, 10), 1);
  assert.equal(indiceRelativo(10, 1, 10), 5);
  assert.equal(indiceRelativo(5.5, 1, 10), 3);
  assert.equal(indiceRelativo(7, 7, 7), 3);
  // Dias de supermercado parecidos (84% a 100% do pico) agora se diferenciam.
  assert.equal(indiceRelativo(1612, 1449, 1914), 2);
  assert.equal(indiceRelativo(1914, 1449, 1914), 5);
});

test('sales source name only accepts an Oracle identifier', () => {
  const { nomeFonte, selectFonte, dataValida } = vendasService._private;
  assert.equal(nomeFonte('sgn_v_venda_loja_hora'), 'SGN_V_VENDA_LOJA_HORA');
  assert.equal(nomeFonte('consinco.sgn_v_venda_loja_hora'), 'CONSINCO.SGN_V_VENDA_LOJA_HORA');
  for (const invalido of ['', 'x; drop table t', 'a.b.c', 'v where 1=1', '1abc']) {
    assert.throws(() => nomeFonte(invalido), /VENDAS_FONTE invalida/);
  }
  assert.match(selectFonte('SGN_V_VENDA_LOJA_HORA', ''), /from SGN_V_VENDA_LOJA_HORA v/);
  assert.equal(dataValida('2026-12-09', 'Data'), '2026-12-09');
  assert.throws(() => dataValida('09/12/2026', 'Data'), /Data invalida/);
});

test('sales load script previews by default and splits long ranges', () => {
  assert.deepEqual(cargaVendas.parseArgs(['--de=2026-01-01', '--ate=2026-02-15', '--loja=1']),
    { verificar: false, de: '2026-01-01', ate: '2026-02-15', data: null, lojas: [1], apply: false, by: null, loteDias: 1 });
  assert.equal(cargaVendas.parseArgs(['--de=2026-01-01', '--ate=2026-01-02', '--lote-dias=31']).loteDias, 31);
  assert.throws(() => cargaVendas.parseArgs(['--de=2026-01-01', '--ate=2026-01-02', '--lote-dias=40']), /Argumento/);
  assert.deepEqual(cargaVendas.lotes('2026-01-01', '2026-01-03'), [['2026-01-01', '2026-01-01'], ['2026-01-02', '2026-01-02'], ['2026-01-03', '2026-01-03']]);
  assert.throws(() => cargaVendas.parseArgs(['--de=2026-01-01', '--ate=2026-01-02', '--apply']), /--apply --by/);
  assert.throws(() => cargaVendas.parseArgs(['--verificar', '--apply']), /nao grava/);
  assert.throws(() => cargaVendas.parseArgs([]), /--de/);
  assert.deepEqual(cargaVendas.lotes('2026-01-01', '2026-03-05', 31),
    [['2026-01-01', '2026-01-31'], ['2026-02-01', '2026-03-03'], ['2026-03-04', '2026-03-05']]);
});

test('daily sales load runs once per day at the configured hour', async () => {
  assert.equal(vendasService.startVendasScheduler({ vendas: { cargaEnabled: false } }), null);
  const chamadas = [];
  const logger = { log: () => {}, error: () => {} };
  const hora = new Date().getHours();
  const interval = vendasService.startVendasScheduler({ vendas: { cargaEnabled: true, cargaHora: hora, cargaDias: 3 } },
    { logger, carregar: async (args) => { chamadas.push(args); return { linhas: 1 }; } });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const hoje = new Date().toLocaleDateString('sv-SE');
    // Um dia por consulta, do mais antigo (D-3) ao mais recente (D-1).
    assert.deepEqual(chamadas.map((item) => [item.de, item.ate, item.aplicar]), [
      [somarDias(hoje, -3), somarDias(hoje, -3), true], [somarDias(hoje, -2), somarDias(hoje, -2), true],
      [somarDias(hoje, -1), somarDias(hoje, -1), true]]);
  } finally {
    clearInterval(interval);
  }
});

test('sales values have their own profile page', () => {
  assert.ok(PERFIL_PAGES.some((pagina) => pagina.key === 'vendas-valor'));
});
