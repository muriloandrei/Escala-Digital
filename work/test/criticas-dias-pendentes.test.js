const test = require('node:test');
const assert = require('node:assert/strict');
const { criticasDiasPendentes } = require('../shared/rules/escalaRules');
const { buildProgress } = require('../src/services/officializationService');

function dias(inicio, fim) {
  const lista = [];
  for (let d = new Date(`${inicio}T12:00:00Z`); d.toISOString().slice(0, 10) <= fim; d.setUTCDate(d.getUTCDate() + 1)) {
    lista.push(d.toISOString().slice(0, 10));
  }
  return lista;
}

test('dias pendentes viram uma critica por funcionario, com as datas em faixas', () => {
  const pendentes = [...dias('2026-12-15', '2027-01-03'), '2026-12-10'].map((data) => ({
    escfuncId: 7, chapa: '060.0026', nome: 'OPERADORA TESTE', data, motivo: 'SEM_PROGRAMACAO' }));
  const [critica, ...resto] = criticasDiasPendentes(pendentes);
  assert.equal(resto.length, 0);
  assert.equal(critica.escfuncId, 7);
  assert.equal(critica.datas.length, 21);
  assert.equal(critica.datas[0], '2026-12-10');
  assert.match(critica.mensagem, /^OPERADORA TESTE: sem escala em 10\/12, 15\/12 a 03\/01 \(21 dia\(s\)\)\./);
  assert.match(critica.mensagem, /nao pode ser oficializada nem impressa/);
});

test('motivos diferentes geram criticas separadas e lista vazia nao gera nada', () => {
  assert.deepEqual(criticasDiasPendentes([]), []);
  assert.deepEqual(criticasDiasPendentes(undefined), []);
  const criticas = criticasDiasPendentes([
    { escfuncId: 1, chapa: 'A', data: '2026-12-20', motivo: 'FIXO_NAO_MATERIALIZADO' },
    { escfuncId: 1, chapa: 'A', data: '2026-12-21', motivo: 'AUSENCIA_NAO_GRAVADA' }
  ]);
  assert.equal(criticas.length, 2);
  assert.match(criticas[0].mensagem, /^A: dia fixo ainda nao gravado em 20\/12/);
  assert.match(criticas[1].mensagem, /^A: ausencia ainda nao gravada na escala em 21\/12/);
});

test('volta de afastamento sem escala: progresso aponta os dias e a critica nasce deles', () => {
  // Afastada ate 14/12 (dias projetados), sem programacao depois: antes nao havia critica nenhuma.
  const periodo = { inicio: '2026-12-01', fim: '2026-12-20' };
  const secoes = [{ ESCSECAO_ID: 10, DESCR: 'Frente de Caixa', COD_SECAO: '060.02.002' }];
  const pessoa = { ESCFUNC_ID: 7, ESCSECAO_ID: 10, CHAPA: '060.0026', NOME: 'OPERADORA TESTE', STATUS: 'A',
    DT_ADMISS: '2023-09-06', FUNCAO_DESCR: 'OPERADOR DE CAIXA' };
  const escala = { status: 'MODIFICADA', funcionarios: [pessoa], fixos: [],
    ausencias: [{ ESCFUNC_ID: 7, DT_INIC: '2026-11-30', DT_FIM: '2026-12-14' }],
    dias: dias('2026-12-01', '2026-12-14').map((dt) => ({ ESCFUNC_ID: 7, ESCSECAO_ID: 10, DT: dt,
      AUSENCIA_PROJETADA: 1, MOTIVO_AUSENCIA: 'AFASTAMENTO' })) };
  const { secoes: [secao] } = buildProgress({ escala, secoes, pessoas: [pessoa], periodo, lojaId: 60,
    mesRef: '2026-12-01', todayIso: '2026-12-10', includeCritiques: false });
  assert.equal(secao.completa, false);
  assert.equal(secao.oficializada, false);
  const [critica] = criticasDiasPendentes(secao.diasPendentes);
  assert.deepEqual(critica.datas, dias('2026-12-15', '2026-12-20'));
  assert.match(critica.mensagem, /sem escala em 15\/12 a 20\/12 \(6 dia\(s\)\)/);
});
