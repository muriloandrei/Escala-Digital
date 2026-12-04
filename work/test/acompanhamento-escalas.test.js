const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregateRows, buildQuery, sectionStage } = require('../src/services/acompanhamentoEscalasService');

function row(loja, escsecaoId, values = {}) {
  return {
    LOJA: loja, ESCSECAO_ID: escsecaoId, COD_SECAO: `02.0${escsecaoId}`, SECAO: `Secao ${escsecaoId}`,
    FUNCIONARIOS: 2, FUNCIONARIOS_COM_ESCALA: 2, FUNCIONARIOS_OFICIALIZADOS: 0,
    DIAS_PREENCHIDOS: 0, DIAS_ESPERADOS: 60, DIAS_TRABALHO: 0, TODAS_SECOES_HABILITADAS: 1, ...values
  };
}

test('acompanhamento classifica o momento de cada secao', () => {
  const base = { funcionarios: 2, funcionariosOficializados: 0, diasEsperados: 60 };
  assert.equal(sectionStage({ ...base, diasPreenchidos: 0, diasTrabalho: 0 }), 'NAO_INICIADA');
  // So ausencias gravadas pela liberacao mensal: ninguem mexeu ainda.
  assert.equal(sectionStage({ ...base, diasPreenchidos: 10, diasTrabalho: 0 }), 'NAO_INICIADA');
  assert.equal(sectionStage({ ...base, diasPreenchidos: 20, diasTrabalho: 15 }), 'INICIADA');
  assert.equal(sectionStage({ ...base, diasPreenchidos: 30, diasTrabalho: 22 }), 'EM_ANDAMENTO');
  assert.equal(sectionStage({ ...base, diasPreenchidos: 60, diasTrabalho: 44 }), 'PREENCHIDA');
  // Secao inteira de ferias fica preenchida mesmo sem dia de trabalho.
  assert.equal(sectionStage({ ...base, diasPreenchidos: 60, diasTrabalho: 0 }), 'PREENCHIDA');
  assert.equal(sectionStage({ ...base, funcionariosOficializados: 1, diasPreenchidos: 60, diasTrabalho: 44 }), 'PREENCHIDA');
  assert.equal(sectionStage({ ...base, funcionariosOficializados: 2, diasPreenchidos: 60, diasTrabalho: 44 }), 'OFICIALIZADA');
});

test('acompanhamento consolida a loja por secoes preenchidas', () => {
  const [loja] = aggregateRows([
    row(5, 1, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40, FUNCIONARIOS_OFICIALIZADOS: 2 }),
    row(5, 2, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40 }),
    row(5, 3, { DIAS_PREENCHIDOS: 20, DIAS_TRABALHO: 15 }),
    row(5, 4, { FUNCIONARIOS_COM_ESCALA: 0 })
  ]);
  assert.equal(loja.totalSecoes, 4);
  assert.equal(loja.secoesPreenchidas, 2);
  assert.equal(loja.secoesOficializadas, 1);
  assert.equal(loja.percentualSecoes, 50);
  assert.equal(loja.percentualPreenchimento, 58.3);
  assert.equal(loja.etapa, 'EM_ANDAMENTO');
  assert.deepEqual(loja.secoesPorEtapa, { NAO_INICIADA: 1, INICIADA: 1, EM_ANDAMENTO: 0, PREENCHIDA: 1, OFICIALIZADA: 1 });
  assert.equal(loja.secoes[2].percentualPreenchimento, 33.3);
});

test('acompanhamento define o momento da loja pelos extremos', () => {
  const etapa = (rows) => aggregateRows(rows)[0].etapa;
  assert.equal(etapa([row(1, 1), row(1, 2)]), 'NAO_INICIADA');
  assert.equal(etapa([row(1, 1, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40 }), row(1, 2), row(1, 3)]), 'INICIADA');
  assert.equal(etapa([row(1, 1, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40 }), row(1, 2)]), 'EM_ANDAMENTO');
  assert.equal(etapa([row(1, 1, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40 }),
    row(1, 2, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40, FUNCIONARIOS_OFICIALIZADOS: 2 })]), 'PREENCHIDA');
  assert.equal(etapa([row(1, 1, { DIAS_PREENCHIDOS: 60, DIAS_TRABALHO: 40, FUNCIONARIOS_OFICIALIZADOS: 2 })]), 'OFICIALIZADA');
});

test('acompanhamento respeita secoes liberadas e mostra Porteiro como secao propria', () => {
  const restrita = { TODAS_SECOES_HABILITADAS: 0 };
  const [loja] = aggregateRows([
    row(44, 1, { ...restrita, COD_SECAO: '044.02.006', SECAO: 'Mercearia' }),
    row(44, 2, { ...restrita, COD_SECAO: '044.02.002', SECAO: 'Frente de Caixa', FUNCIONARIOS: 38,
      FUNCIONARIOS_COM_ESCALA: 37, FUNCIONARIOS_OFICIALIZADOS: 36, DIAS_PREENCHIDOS: 1100, DIAS_ESPERADOS: 1140, DIAS_TRABALHO: 800 }),
    row(44, 3, { ...restrita, COD_SECAO: '044.02.012', SECAO: 'Estacionamento', FUNCIONARIOS: 4,
      FUNCIONARIOS_COM_ESCALA: 4, FUNCIONARIOS_OFICIALIZADOS: 3, DIAS_PREENCHIDOS: 90, DIAS_ESPERADOS: 120, DIAS_TRABALHO: 60 })
  ]);
  assert.equal(loja.totalSecoes, 2);
  assert.deepEqual(loja.secoes.map((secao) => secao.codSecao), ['044.02.002', '044.02.012']);
  assert.equal(loja.secoes[0].funcionarios, 38);
  assert.equal(loja.secoes[1].funcionarios, 4);
  assert.equal(loja.secoes[1].percentualPreenchimento, 75);
  // Quem esta na subsecao Porteiro da Frente de Caixa conta na linha Porteiro.
  const sub = { ...restrita, COD_SECAO: '044.02.002', SECAO: 'Frente de Caixa' };
  const [comSub] = aggregateRows([
    row(44, 2, { ...sub, FUNCIONARIOS: 36, FUNCIONARIOS_COM_ESCALA: 36, FUNCIONARIOS_OFICIALIZADOS: 36, DIAS_PREENCHIDOS: 1080, DIAS_ESPERADOS: 1080, DIAS_TRABALHO: 800 }),
    row(44, 2, { ...sub, PORTEIRO_SUB: 1, FUNCIONARIOS: 3, FUNCIONARIOS_COM_ESCALA: 3, FUNCIONARIOS_OFICIALIZADOS: 3, DIAS_PREENCHIDOS: 90, DIAS_ESPERADOS: 90, DIAS_TRABALHO: 60 }),
    row(44, 3, { ...restrita, COD_SECAO: '044.02.012', SECAO: 'Estacionamento', FUNCIONARIOS: 1, FUNCIONARIOS_COM_ESCALA: 1, DIAS_PREENCHIDOS: 0, DIAS_ESPERADOS: 30 })
  ]);
  assert.deepEqual(comSub.secoes.map((secao) => [secao.codSecao, secao.funcionarios, secao.etapa]),
    [['044.02.002', 36, 'OFICIALIZADA'], ['044.02.012', 4, 'EM_ANDAMENTO']]);
  // Sem secao 02.012 na loja, a subsecao Porteiro vira uma linha propria ligada a Frente de Caixa.
  const [semSecao] = aggregateRows([row(45, 2, { ...sub, COD_SECAO: '045.02.002' }), row(45, 2, { ...sub, COD_SECAO: '045.02.002', PORTEIRO_SUB: 1, FUNCIONARIOS: 3 })]);
  assert.deepEqual(semSecao.secoes.map((secao) => [secao.secao, secao.chave]), [['Frente de Caixa', '2'], ['Porteiro', '2-porteiro']]);
  // Loja so com secoes fora do escopo liberado nao aparece.
  assert.equal(aggregateRows([row(7, 1, { ...restrita, COD_SECAO: '007.02.006', SECAO: 'Mercearia' })]).length, 0);
  // Com todas as secoes liberadas, Mercearia entra.
  assert.equal(aggregateRows([row(7, 1, { COD_SECAO: '007.02.006', SECAO: 'Mercearia' })])[0].totalSecoes, 1);
  // Lojas ficam em ordem numerica.
  assert.deepEqual(aggregateRows([row(44, 1), row(5, 1), row(300, 1)]).map((item) => item.loja), [5, 44, 300]);
});

test('consulta de acompanhamento usa ultima revisao ativa, periodo operacional e escopo do lider', () => {
  const { sql, binds, periodo } = buildQuery({ mes: '2026-12' }, { perfil: 'LIDER', lojas: [35, 24] }, [4200]);
  assert.match(sql, /nvl\(p\.ativa, 1\) = 1/);
  assert.match(sql, /partition by p\.loja, p\.escfunc_id/);
  assert.match(sql, /order by p\.revisao desc, p\.escprog_id desc/);
  assert.match(sql, /p\.loja in \(:lojaPermitida0, :lojaPermitida1\)/);
  assert.match(sql, /f\.loja in \(:lojaPermitida0, :lojaPermitida1\)/);
  assert.match(sql, /b\.escsecao_id in \(:secaoPermitida0\)/);
  assert.equal(binds.mesRef, '2026-12-01');
  assert.equal(binds.inicio, periodo.inicio);
  assert.equal(binds.fim, periodo.fim);
  assert.equal(periodo.inicio, '2026-11-30');
  assert.equal(binds.secaoPermitida0, 4200);
  assert.match(buildQuery({ mes: '2026-12' }, { perfil: 'LIDER', lojas: [35] }, []).sql, /and 1 = 0/);
  const admin = buildQuery({ mes: '2026-12', loja: 7 }, { perfil: 'ADMIN', lojas: [] }, null);
  assert.doesNotMatch(admin.sql, /lojaPermitida|secaoPermitida|\/\*/);
  assert.equal(admin.binds.loja, 7);
});
