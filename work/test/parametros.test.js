const test = require('node:test');
const assert = require('node:assert/strict');
const parametros = require('../src/domain/parametros');
const { priorSundayRef } = require('../src/services/previousSundayService');

test.afterEach(() => parametros.definirRegistros([]));

test('sem tabela os padroes reproduzem o comportamento anterior', () => {
  parametros.definirRegistros([]);
  assert.equal(parametros.valor('JORNADA_PADRAO_MINUTOS', { mesRef: '2026-11-01' }), 528);
  assert.equal(parametros.valor('JORNADA_PADRAO_MINUTOS', { mesRef: '2026-12-01' }), 504);
  assert.equal(parametros.valor('JORNADA_PADRAO_MINUTOS', { mesRef: '2027-03' }), 504);
  assert.equal(parametros.valor('DOMINGO_ANTERIOR_HABILITADO', { mesRef: '2026-11-01' }), false);
  assert.equal(parametros.valor('FIXOS_MATERIALIZACAO_HABILITADA', { mesRef: '2026-12-01' }), true);
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2026-12-01', lojaId: 1 }), 'AVISO');
  assert.equal(parametros.valor('COBERTURA_MIN_PERCENTUAL', { mesRef: '2026-12-01' }), null);
  assert.equal(parametros.lojaNasFaixas('GERENCIA_APRENDIZ_LOJAS', 450), true);
  assert.equal(parametros.lojaNasFaixas('GERENCIA_APRENDIZ_LOJAS', 701), true);
  assert.equal(parametros.lojaNasFaixas('GERENCIA_APRENDIZ_LOJAS', 35), false);
  assert.equal(parametros.faixasSql('GERENCIA_APRENDIZ_LOJAS', 'p.loja'),
    '(p.loja between 400 and 499 or p.loja between 700 and 799)');
  assert.equal(parametros.descreverFaixas('GERENCIA_APRENDIZ_LOJAS'), '400–499 e 700–799');
});

test('linha mais especifica vence e, no mesmo nivel, a vigencia mais recente', () => {
  const { aceitos, recusados } = parametros.definirRegistros([
    { PARAMETRO: 'COBERTURA_MODO', LOJA: null, ESCSECAO_ID: null, MES_INI: '2026-12-01', VALOR: 'AVISO' },
    { PARAMETRO: 'COBERTURA_MODO', LOJA: 18, ESCSECAO_ID: null, MES_INI: '2027-01-01', VALOR: 'BLOQUEIO' },
    { PARAMETRO: 'COBERTURA_MODO', LOJA: 18, ESCSECAO_ID: 77, MES_INI: '2027-01-01', MES_FIM: '2027-02-01', VALOR: 'AVISO' },
    { PARAMETRO: 'JORNADA_PADRAO_MINUTOS', LOJA: null, ESCSECAO_ID: null, MES_INI: '2027-06-01', VALOR: '480' }
  ]);
  assert.equal(aceitos, 4);
  assert.deepEqual(recusados, []);
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2026-12-01', lojaId: 18 }), 'AVISO');
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2027-01-01', lojaId: 18 }), 'BLOQUEIO');
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2027-01-01', lojaId: 18, escsecaoId: 77 }), 'AVISO');
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2027-03-01', lojaId: 18, escsecaoId: 77 }), 'BLOQUEIO');
  assert.equal(parametros.valor('COBERTURA_MODO', { mesRef: '2027-01-01', lojaId: 19 }), 'AVISO');
  // Linha da tabela vence o padrao do codigo; antes dela, vale o padrao.
  assert.equal(parametros.valor('JORNADA_PADRAO_MINUTOS', { mesRef: '2027-06-01' }), 480);
  assert.equal(parametros.resolver('JORNADA_PADRAO_MINUTOS', { mesRef: '2027-05-01' }).origem, 'PADRAO');
});

test('valores invalidos da tabela sao recusados e nao entram no SQL', () => {
  const { aceitos, recusados } = parametros.definirRegistros([
    { PARAMETRO: 'GERENCIA_APRENDIZ_LOJAS', MES_INI: '2026-01-01', VALOR: '400-499; drop table x' },
    { PARAMETRO: 'JORNADA_PADRAO_MINUTOS', MES_INI: '2026-01-01', VALOR: '9999' },
    { PARAMETRO: 'COBERTURA_MODO', MES_INI: '2026-01-01', VALOR: 'TALVEZ' },
    { PARAMETRO: 'INEXISTENTE', MES_INI: '2026-01-01', VALOR: '1' },
    { PARAMETRO: 'COBERTURA_MODO', MES_INI: '2027-02-01', MES_FIM: '2027-01-01', VALOR: 'AVISO' }
  ]);
  assert.equal(aceitos, 0);
  assert.equal(recusados.length, 5);
  assert.equal(parametros.faixasSql('GERENCIA_APRENDIZ_LOJAS', 'loja'), '(loja between 400 and 499 or loja between 700 and 799)');
});

test('faixa vazia desliga a Gerencia com aprendiz sem quebrar o SQL', () => {
  parametros.definirRegistros([{ PARAMETRO: 'GERENCIA_APRENDIZ_LOJAS', MES_INI: '2000-01-01', VALOR: '' }]);
  assert.equal(parametros.faixasSql('GERENCIA_APRENDIZ_LOJAS', 'loja'), '1 = 0');
  assert.equal(parametros.lojaNasFaixas('GERENCIA_APRENDIZ_LOJAS', 450), false);
});

test('domingo anterior generalizado: vale de 12/2026 em diante e vem da competencia anterior', () => {
  assert.equal(priorSundayRef('2026-11-01'), null);
  assert.deepEqual({ ...priorSundayRef('2026-12-01') }, { date: '2026-11-29', mesRefAnterior: '2026-11-01' });
  assert.deepEqual({ ...priorSundayRef('2027-01-01') }, { date: '2027-01-03', mesRefAnterior: '2026-12-01' });
  assert.deepEqual({ ...priorSundayRef('2027-03-01') }, { date: '2027-02-28', mesRefAnterior: '2027-02-01' });
  parametros.definirRegistros([{ PARAMETRO: 'DOMINGO_ANTERIOR_HABILITADO', MES_INI: '2027-01-01', VALOR: 'N' }]);
  assert.equal(priorSundayRef('2027-01-01'), null);
  assert.equal(priorSundayRef(null), null);
});
