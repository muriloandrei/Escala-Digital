const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const escalaV2Service = require('../src/services/escalaV2Service');
const escalaEventService = require('../src/services/escalaEventService');
const router = require('../src/routes/v2/v2Routes');
const { validateEscalaPayload } = require('../shared/rules/escalaRules');

const { criticasDaSecao, statusRmPorFuncionario, resumoRm, diaGrade } = escalaV2Service._private;

function semana(escfuncId, inicio, programacoes) {
  return programacoes.map((programacao, index) => {
    const data = new Date(`${inicio}T12:00:00Z`);
    data.setUTCDate(data.getUTCDate() + index);
    const trb = programacao === 'TRB';
    return { ESCFUNC_ID: escfuncId, DT: data.toISOString().slice(0, 10), PROGRAMACAO: programacao,
      HR_ENT1: trb ? '08:00' : programacao, HR_SAI1: trb ? '12:00' : programacao,
      HR_ENT2: trb ? '13:00' : programacao, HR_SAI2: trb ? '17:20' : programacao };
  });
}

test('criticas da v2 sao as mesmas da v1, com datas e bloqueio pela data', () => {
  const periodo = { inicio: '2026-12-07', fim: '2027-01-03' };
  const funcionarios = [
    { ESCFUNC_ID: 1, NOME: 'Pessoa Um', REGIME_ESCALA: '5X2' },
    { ESCFUNC_ID: 2, NOME: 'Pessoa Dois', REGIME_ESCALA: '5X2' }
  ];
  const dias = [];
  for (let s = 0; s < 4; s += 1) {
    const inicio = new Date(Date.UTC(2026, 11, 7 + s * 7)).toISOString().slice(0, 10);
    dias.push(...semana(1, inicio, ['TRB', 'TRB', 'TRB', 'TRB', 'TRB', 'TRB', 'TRB']));
  }
  const criticas = criticasDaSecao({ funcionarios, dias, periodo, options: {}, hoje: '2026-12-01' });
  const daPessoaUm = criticas.filter((item) => item.escfuncId === 1);
  const v1 = validateEscalaPayload({ lojaId: 1, mesRef: '2026-12-01', funcionarios: [{ escfuncId: 1, nome: 'Pessoa Um',
    regimeEscala: '5X2', dias: dias.filter((dia) => dia.ESCFUNC_ID === 1) }] }, { lojaId: 1 });
  assert.ok(daPessoaUm.length > 0);
  assert.deepEqual(daPessoaUm.map((item) => item.mensagem), v1, 'mesma lista de mensagens da v1');
  assert.ok(daPessoaUm.some((item) => item.datas.length > 0), 'criticas com datas marcam a celula');
  assert.ok(daPessoaUm.every((item) => item.bloqueante), 'datas futuras bloqueiam');

  const passadas = criticasDaSecao({ funcionarios: [funcionarios[0]], dias, periodo, options: {}, hoje: '2027-02-01' });
  assert.ok(passadas.filter((item) => item.datas.length).every((item) => !item.bloqueante), 'datas passadas nao bloqueiam');

  const semDias = criticas.find((item) => item.escfuncId === 2);
  assert.match(semDias.mensagem, /sem dias gerados/);
  assert.equal(semDias.bloqueante, true);
});

test('status RM: ultimo envio por funcionario, revisao superada e motivo so com permissao', () => {
  const envios = [
    { ENVIO_ID: 10, ESCFUNC_ID: 1, STATUS: 'FALHA', REVISAO: 1, ERRO: 'Tempo esgotado', TENTATIVAS: 2 },
    { ENVIO_ID: 12, ESCFUNC_ID: 1, STATUS: 'ENVIADO', REVISAO: 2 },
    { ENVIO_ID: 11, ESCFUNC_ID: 2, STATUS: 'INCERTO', REVISAO: 1, ERRO: 'Resposta ambigua' },
    { ENVIO_ID: 13, ESCFUNC_ID: 3, STATUS: 'PROCESSANDO', REVISAO: 4 }
  ];
  const revisaoAtual = new Map([[1, 2], [2, 3], [3, 4]]);
  const semMotivo = statusRmPorFuncionario(envios, { revisaoAtual });
  assert.equal(semMotivo[1].status, 'ENVIADO');
  assert.equal(semMotivo[2].status, 'INCERTO');
  assert.equal(semMotivo[2].revisaoSuperada, true);
  assert.equal(semMotivo[2].motivo, undefined);
  assert.equal(semMotivo[3].status, 'NA_FILA');
  assert.equal(statusRmPorFuncionario(envios, { revisaoAtual, comMotivo: true })[2].motivo, 'Resposta ambigua');
  assert.deepEqual(resumoRm(semMotivo, [1, 2, 3, 4]), { ENVIADO: 1, NA_FILA: 1, FALHA: 0, INCERTO: 1, SEM_ENVIO: 1 });
});

test('dia da grade traz ausencia projetada e fixo sem alterar a programacao', () => {
  const dia = diaGrade({ ESCFUNC_ID: '5', DT: new Date(2026, 11, 9), PROGRAMACAO: 'FER', HR_ENT1: 'FER',
    AUSENCIA_OBRIGATORIA: 1, MOTIVO_AUSENCIA: 'Ferias', FIXO_ESCALA: 1, REVISAO: 3 });
  assert.equal(dia.data, '2026-12-09');
  assert.equal(dia.escfuncId, 5);
  assert.equal(dia.ausencia, true);
  assert.equal(dia.fixo, true);
  assert.equal(dia.programacao, 'FER');
});

test('historico do dia filtra eventos que mexeram naquela data', async (t) => {
  const original = escalaEventService.listEvents;
  t.after(() => { escalaEventService.listEvents = original; });
  let escopo = null;
  escalaEventService.listEvents = async (scope) => {
    escopo = scope;
    return [
      { EVENTO_ID: 2, DT_HR_INCL: '2026-12-08T10:00:00Z', LOGIN: 'lider', ACAO: 'EDITAR_DIA_ESCALA', ORIGEM: 'USUARIO',
        SITUACAO: 'RASCUNHO', DETALHE: { alteracoes: [{ data: '2026-12-09', anterior: { programacao: 'TRB' }, novo: { programacao: 'F' } }] } },
      { EVENTO_ID: 1, DT_HR_INCL: '2026-12-07T10:00:00Z', LOGIN: 'lider', ACAO: 'EDITAR_DIA_ESCALA', ORIGEM: 'USUARIO',
        SITUACAO: 'RASCUNHO', DETALHE: { alteracoes: [{ data: '2026-12-10' }] } }
    ];
  };
  const historico = await escalaV2Service.historicoDia({ lojaId: 35, mesRef: '2026-12-01', escfuncId: 9, data: '2026-12-09',
    secoesPermitidas: [4] });
  assert.equal(historico.length, 1);
  assert.equal(historico[0].novo.programacao, 'F');
  assert.deepEqual(escopo.secoesPermitidas, [4], 'respeita as secoes do usuario');
  assert.deepEqual(escopo.lojasPermitidas, [35]);
});

test('rotas da escala v2 so leem e passam por loja e piloto', () => {
  for (const path of ['/escala', '/escala/dia']) {
    const layer = router.stack.find((item) => item.route?.path === path);
    assert.ok(layer, path);
    assert.deepEqual(Object.keys(layer.route.methods), ['get'], `${path} so GET`);
    assert.deepEqual(layer.route.stack.slice(0, 2).map((item) => item.handle.name), ['resolveLojaRequest', 'requireLojaAccess']);
  }
});
