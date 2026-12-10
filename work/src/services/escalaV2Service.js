// Leitura da escala v2 em Modo Visualizacao (escopo v2, secao 2.2). So le: reaproveita a leitura mensal,
// as regras de shared/rules, a cobertura e a fila do RM. Nenhuma funcao daqui grava.
const escalaService = require('./escalaService');
const coberturaService = require('./coberturaService');
const previousSundayService = require('./previousSundayService');
const rmIntegrationService = require('./rmIntegrationService');
const escalaEventService = require('./escalaEventService');
const { getRuleOptions } = require('./ruleOptionsService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { listNationalHolidays } = require('../domain/nationalHolidays');
const { validarRegrasFuncionario } = require('../../shared/rules/escalaRules');

function erro(mensagem, statusCode) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  return error;
}

function dataIso(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : null;
}

function hojeIso(hoje = new Date()) {
  return dataIso(hoje);
}

// Linha de dia enxuta para a grade: so o que a tela mostra.
function diaGrade(row) {
  return {
    escfuncId: Number(row.ESCFUNC_ID),
    data: dataIso(row.DT),
    programacao: row.PROGRAMACAO || null,
    ent1: row.HR_ENT1 || null,
    sai1: row.HR_SAI1 || null,
    ent2: row.HR_ENT2 || null,
    sai2: row.HR_SAI2 || null,
    jornadaMinutos: row.JORNADA_MINUTOS ?? null,
    intervaloMinutos: row.INTERVALO_MINUTOS ?? null,
    revisao: row.REVISAO ?? null,
    fixo: Number(row.FIXO_ESCALA || 0) === 1,
    justificativa: row.JUSTIFICATIVA_ALTERACAO || null,
    ausencia: Number(row.AUSENCIA_OBRIGATORIA || 0) === 1,
    motivoAusencia: row.MOTIVO_AUSENCIA || null
  };
}

// Mesmas criticas da v1 (validateEscalaPayload chama validarRegrasFuncionario por pessoa), mas com as datas,
// para marcar a celula. Bloqueante segue a oficializacao: sem data ou com alguma data de hoje em diante.
function criticasDaSecao({ funcionarios, dias, periodo, options, hoje }) {
  const diasPorFuncionario = new Map();
  for (const dia of dias) {
    const data = dataIso(dia.DT);
    if (!data || data < periodo.inicio || data > periodo.fim) continue;
    const id = Number(dia.ESCFUNC_ID);
    if (!diasPorFuncionario.has(id)) diasPorFuncionario.set(id, []);
    diasPorFuncionario.get(id).push(dia);
  }
  const criticas = [];
  for (const funcionario of funcionarios) {
    const escfuncId = Number(funcionario.ESCFUNC_ID);
    const pessoa = {
      escfuncId, chapa: funcionario.CHAPA, nome: funcionario.NOME, funcao: funcionario.FUNCAO_DESCR,
      dtAdmiss: funcionario.DT_ADMISS, dtHrIncl: funcionario.DT_HR_INCL, dtTransferencia: funcionario.DT_TRANSFERENCIA,
      regimeEscala: funcionario.REGIME_ESCALA, dtAncora12x36: funcionario.DT_ANCORA_12X36,
      dias: diasPorFuncionario.get(escfuncId) || []
    };
    if (!pessoa.dias.length) {
      criticas.push({ escfuncId, mensagem: `${pessoa.nome || pessoa.chapa || escfuncId}: escala sem dias gerados.`, datas: [], bloqueante: true });
      continue;
    }
    validarRegrasFuncionario(pessoa, ({ mensagem, datas }) => {
      const lista = (datas || []).map(dataIso).filter(Boolean);
      criticas.push({ escfuncId, mensagem, datas: lista, bloqueante: !lista.length || lista.some((data) => data >= hoje) });
    }, options);
  }
  return criticas;
}

const RM_STATUS = {
  ENVIADO: 'ENVIADO', PENDENTE: 'NA_FILA', PROCESSANDO: 'NA_FILA', FALHA: 'FALHA', INCERTO: 'INCERTO'
};

// Ultimo envio de cada funcionario na competencia. O motivo do erro so vai para quem ve a integracao RM.
function statusRmPorFuncionario(envios, { revisaoAtual = new Map(), comMotivo = false } = {}) {
  const porFuncionario = new Map();
  for (const envio of envios) {
    const id = Number(envio.ESCFUNC_ID);
    const atual = porFuncionario.get(id);
    if (atual && Number(atual.ENVIO_ID) > Number(envio.ENVIO_ID)) continue;
    porFuncionario.set(id, envio);
  }
  const resultado = {};
  for (const [id, envio] of porFuncionario) {
    const revisao = revisaoAtual.get(id);
    resultado[id] = {
      status: RM_STATUS[envio.STATUS] || envio.STATUS,
      revisao: envio.REVISAO ?? null,
      revisaoSuperada: revisao !== undefined && revisao !== null && Number(envio.REVISAO) < Number(revisao),
      tentativas: Number(envio.TENTATIVAS || 0),
      atualizadoEm: envio.DT_HR_ALTER || envio.DT_HR_INCL || null,
      ...(comMotivo && envio.ERRO ? { motivo: String(envio.ERRO).slice(0, 300) } : {})
    };
  }
  return resultado;
}

function resumoRm(statusPorFuncionario, ids) {
  const resumo = { ENVIADO: 0, NA_FILA: 0, FALHA: 0, INCERTO: 0, SEM_ENVIO: 0 };
  for (const id of ids) {
    const status = statusPorFuncionario[id]?.status || 'SEM_ENVIO';
    resumo[status] = (resumo[status] || 0) + 1;
  }
  return resumo;
}

function ordenarSecoes(secoes) {
  return [...secoes].sort((a, b) => String(a.COD_SECAO || '').localeCompare(String(b.COD_SECAO || ''))
    || String(a.DESCR || '').localeCompare(String(b.DESCR || '')));
}

async function getEscalaVisualizacao({ lojaId, mesRef, escsecaoId = null, secoesPermitidas = null, reconciliar = true,
  podeVerMotivoRm = false, hoje = new Date() }) {
  const escala = await escalaService.getEscalaMensal({ lojaId, mesRef, secoesPermitidas, reconciliar });
  const periodo = getOperationalPeriodIso(mesRef);
  const permitidas = Array.isArray(secoesPermitidas) ? new Set(secoesPermitidas.map(Number)) : null;
  const secoes = ordenarSecoes((escala.secoes || []).filter((secao) => !permitidas || permitidas.has(Number(secao.ESCSECAO_ID))));
  const base = {
    lojaId: Number(lojaId), mesRef, periodo, status: escala.status || null,
    escalaGerada: escala.revisao !== null && escala.revisao !== undefined,
    feriados: listNationalHolidays(periodo.inicio, periodo.fim),
    secoes: secoes.map((secao) => ({ ESCSECAO_ID: Number(secao.ESCSECAO_ID), COD_SECAO: secao.COD_SECAO, DESCR: secao.DESCR,
      FUNCIONARIOS: secao.FUNCIONARIOS, OFICIALIZADA: Number(secao.OFICIALIZADA || 0) }))
  };
  if (!secoes.length) return { ...base, secao: null, funcionarios: [], dias: [], criticas: [], cobertura: null, rm: { porFuncionario: {}, resumo: null } };

  const secao = escsecaoId ? secoes.find((item) => Number(item.ESCSECAO_ID) === Number(escsecaoId)) : secoes[0];
  if (!secao) throw erro('Secao nao encontrada na escala acessivel.', 404);
  const idSecao = Number(secao.ESCSECAO_ID);
  const funcionarios = (escala.funcionarios || []).filter((pessoa) => Number(pessoa.ESCSECAO_ID) === idSecao)
    .sort((a, b) => String(a.NOME || '').localeCompare(String(b.NOME || ''), 'pt-BR'));
  const ids = new Set(funcionarios.map((pessoa) => Number(pessoa.ESCFUNC_ID)));
  const diasSecao = (escala.dias || []).filter((dia) => ids.has(Number(dia.ESCFUNC_ID)));

  const [regras, domingoAnterior, cobertura, envios] = await Promise.all([
    getRuleOptions(lojaId, { includeInactive: true }),
    previousSundayService.getPriorSunday({ lojaId, mesRef, employeeIds: [...ids] }),
    coberturaService.coberturaDaEscala({ lojaId, mesRef, escala: { dias: diasSecao }, secoes: [secao] }),
    rmIntegrationService.listEnviosRm({ lojaId, mesRef })
  ]);
  const criticas = criticasDaSecao({ funcionarios, dias: diasSecao, periodo, hoje: hojeIso(hoje), options: {
    ...regras, lojaId, domingoAnteriorPorFuncionario: previousSundayService.priorSundayByEmployee(domingoAnterior) } });
  const revisaoAtual = new Map();
  for (const dia of diasSecao) if (dia.REVISAO !== undefined && dia.REVISAO !== null) revisaoAtual.set(Number(dia.ESCFUNC_ID), Number(dia.REVISAO));
  const porFuncionario = statusRmPorFuncionario((envios || []).filter((envio) => ids.has(Number(envio.ESCFUNC_ID))),
    { revisaoAtual, comMotivo: podeVerMotivoRm });

  return {
    ...base,
    secao: { ESCSECAO_ID: idSecao, COD_SECAO: secao.COD_SECAO, DESCR: secao.DESCR, OFICIALIZADA: Number(secao.OFICIALIZADA || 0) },
    funcionarios: funcionarios.map((pessoa) => ({
      ESCFUNC_ID: Number(pessoa.ESCFUNC_ID), CHAPA: pessoa.CHAPA || null, NOME: pessoa.NOME || null,
      FUNCAO_DESCR: pessoa.FUNCAO_DESCR || null, ESCSUBSECAO_ID: pessoa.ESCSUBSECAO_ID ? Number(pessoa.ESCSUBSECAO_ID) : null,
      SUBSECAO_DESCR: pessoa.SUBSECAO_DESCR || null, REGIME_ESCALA: pessoa.REGIME_ESCALA || '5X2',
      DT_ADMISS: dataIso(pessoa.DT_ADMISS), DT_DEMISS: dataIso(pessoa.DT_DEMISS), STATUS: pessoa.STATUS || null,
      REVISAO: revisaoAtual.get(Number(pessoa.ESCFUNC_ID)) ?? null,
      // Cabecalho sem cadastro: a linha aparece, sem nome inventado (regra do projeto).
      SEM_CADASTRO: !pessoa.NOME
    })),
    dias: diasSecao.map(diaGrade).filter((dia) => dia.data),
    criticas,
    cobertura: {
      minimoDisponivel: cobertura.minimos !== null,
      faixas: cobertura.resultado.faixas,
      dias: cobertura.resultado.secoes[0]?.dias || {},
      resumo: cobertura.resultado.secoes[0]?.resumo || null
    },
    rm: { porFuncionario, resumo: resumoRm(porFuncionario, ids) }
  };
}

// Historico de um dia: eventos do funcionario na competencia que mexeram naquela data.
async function historicoDia({ lojaId, mesRef, escfuncId, data, secoesPermitidas = null }) {
  const eventos = await escalaEventService.listEvents({ lojasPermitidas: [lojaId], secoesPermitidas, lojaId, mesRef,
    escfuncId, limit: 200 });
  return eventos.flatMap((evento) => {
    const alteracoes = Array.isArray(evento.DETALHE?.alteracoes) ? evento.DETALHE.alteracoes : [];
    const item = alteracoes.find((alteracao) => dataIso(alteracao?.data) === data);
    if (!item) return [];
    return [{ eventoId: evento.EVENTO_ID, quando: evento.DT_HR_INCL, login: evento.LOGIN, acao: evento.ACAO,
      origem: evento.ORIGEM, situacao: evento.SITUACAO, anterior: item.anterior || null, novo: item.novo || null,
      justificativa: item.justificativa || null }];
  }).slice(0, 20);
}

module.exports = {
  getEscalaVisualizacao, historicoDia,
  _private: { diaGrade, criticasDaSecao, statusRmPorFuncionario, resumoRm, dataIso }
};
