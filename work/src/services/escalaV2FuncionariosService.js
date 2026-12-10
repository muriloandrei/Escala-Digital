// Escala v2, aba Funcionarios (escopo v2, secao 2.5): horario-base e jornada em lote, com previa.
// Reaproveita a regra da v1 (updateHorarioFuncionarioEscalaComConnection): o cadastro do mes muda e os
// dias editaveis da escala em rascunho acompanham; fixos, folgas e dias passados ficam como estao.
// Regime (etapa 2b): troca de 5x2/12x36 em lote, com ancora e horario do plantao. Escala oficializada fica para a etapa 3.
const db = require('../db/oracle');
const catalogService = require('./catalogService');
const escalaService = require('./escalaService');
const escalaEventService = require('./escalaEventService');
const auditService = require('./auditService');
const { getRuleOptions } = require('./ruleOptionsService');
const { validarHorarioBaseSelecionado, isAprendiz } = require('../domain/horarioBase');
const { effectiveRegime, TWELVE_THIRTY_SIX } = require('../domain/workRegime');
const { permiteEscala } = require('../domain/employeeStatus');
const { isEditableMonth } = require('../domain/editableMonth');
const { dataIso } = require('../../shared/rules/criticasLinha');
const workRegimeService = require('./workRegimeService');
const { validate12x36Shift } = require('../domain/shiftValidation');

function erro(mensagem, statusCode, codigo = null) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  if (codigo) error.codigo = codigo;
  return error;
}

function hojeSaoPaulo() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

function horarioDoPayload(horario) {
  return {
    HR_ENT1: horario.hrEnt1, HR_SAI1: horario.hrSai1,
    HR_ENT2: horario.hrEnt2 || null, HR_SAI2: horario.hrSai2 || null,
    jornadaMinutos: horario.jornadaMinutos ?? null, intervaloMinutos: horario.intervaloMinutos ?? null
  };
}

// Motivo que impede aplicar o horario a um funcionario, antes de olhar a escala.
function motivoCadastro(funcionario, horario, regras, hoje) {
  if (!funcionario) return 'Funcionario fora desta secao ou sem acesso.';
  if (funcionario.SEM_CADASTRO) return 'Linha sem cadastro vinculado.';
  if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) return 'Funcionario 12x36: o horario do plantao muda na troca de regime.';
  if (!permiteEscala(funcionario.STATUS)) return 'Funcionario inativo no RM.';
  const demissao = dataIso(funcionario.DT_DEMISS);
  if (demissao && demissao <= hoje) return 'Funcionario desligado.';
  const erros = validarHorarioBaseSelecionado(horario, funcionario, regras);
  return erros.length ? String(erros[0]) : null;
}

function mesmoHorario(funcionario, horario) {
  const campo = (valor) => valor || null;
  return campo(funcionario.HR_ENT1) === campo(horario.HR_ENT1) && campo(funcionario.HR_SAI1) === campo(horario.HR_SAI1)
    && campo(funcionario.HR_ENT2) === campo(horario.HR_ENT2) && campo(funcionario.HR_SAI2) === campo(horario.HR_SAI2);
}

async function carregarEscopo({ lojaId, mesRef, escsecaoId, escfuncIds, secoesPermitidas }) {
  if (!isEditableMonth(mesRef)) throw erro('Horarios de meses anteriores nao podem ser alterados.', 422);
  const funcionarios = await catalogService.listFuncionariosByLoja(lojaId, { mesRef, secoesPermitidas });
  const daSecao = new Map(funcionarios.filter((item) => Number(item.ESCSECAO_ID) === Number(escsecaoId))
    .map((item) => [Number(item.ESCFUNC_ID), item]));
  // Ordem fixa de travamento entre requisicoes concorrentes.
  return [...new Set(escfuncIds.map(Number))].sort((a, b) => a - b)
    .map((id) => ({ escfuncId: id, funcionario: daSecao.get(id) || null }));
}

// Avalia cada funcionario na conexao dada: motivo de bloqueio ou o impacto na escala desta competencia.
async function avaliar(connection, { lojaId, mesRef, alvos, horario, regras, hoje, actor }) {
  const itens = [];
  for (const { escfuncId, funcionario } of alvos) {
    const base = { escfuncId, nome: funcionario?.NOME || null, chapa: funcionario?.CHAPA || null };
    const motivo = motivoCadastro(funcionario, horario, regras, hoje);
    if (motivo) { itens.push({ ...base, situacao: 'BLOQUEADO', motivo }); continue; }
    const impacto = await escalaService.previewHorarioFuncionarioEscalaComConnection(connection,
      { lojaId, mesRef, escfuncId, horario, actor });
    if (impacto.oficializada && impacto.diasAlterados) {
      itens.push({ ...base, situacao: 'BLOQUEADO', motivo: 'Escala oficializada: a retificacao pela nova escala chega na etapa 3. Use a escala atual.' });
      continue;
    }
    const semMudanca = !impacto.diasAlterados && mesmoHorario(funcionario, horario);
    itens.push({ ...base, situacao: semMudanca ? 'SEM_MUDANCA' : 'APLICAR', motivo: null,
      diasAlterados: impacto.diasAlterados, diasFixos: impacto.diasFixos, possuiEscala: impacto.possuiEscala,
      revisao: impacto.revisao, funcionario });
  }
  return itens;
}

function resumir(itens) {
  const aplicar = itens.filter((item) => item.situacao === 'APLICAR');
  return {
    itens: itens.map(({ funcionario, ...item }) => item),
    totais: {
      afetados: aplicar.length,
      diasAlterados: aplicar.reduce((total, item) => total + (item.diasAlterados || 0), 0),
      diasFixosPreservados: aplicar.reduce((total, item) => total + (item.diasFixos || 0), 0),
      bloqueados: itens.filter((item) => item.situacao === 'BLOQUEADO').length,
      semMudanca: itens.filter((item) => item.situacao === 'SEM_MUDANCA').length,
      // Competencias oficializadas ficam bloqueadas nesta etapa; a lista existe para a etapa 3.
      competenciasParaReoficializar: []
    }
  };
}

async function previaHorario({ lojaId, mesRef, escsecaoId, escfuncIds, horario: entrada, secoesPermitidas, user }) {
  const horario = horarioDoPayload(entrada);
  const [alvos, regras] = await Promise.all([
    carregarEscopo({ lojaId, mesRef, escsecaoId, escfuncIds, secoesPermitidas }),
    getRuleOptions(lojaId)
  ]);
  const itens = await db.withConnection((connection) => avaliar(connection, {
    lojaId, mesRef, alvos, horario, regras, hoje: hojeSaoPaulo(), actor: user }));
  return resumir(itens);
}

// Grava todos numa transacao: ou todos os liberados mudam, ou nenhum. Bloqueados sao pulados e devolvidos.
async function aplicarHorario({ lojaId, mesRef, escsecaoId, escfuncIds, horario: entrada, secoesPermitidas, user }) {
  const horario = horarioDoPayload(entrada);
  const [alvos, regras] = await Promise.all([
    carregarEscopo({ lojaId, mesRef, escsecaoId, escfuncIds, secoesPermitidas }),
    getRuleOptions(lojaId)
  ]);
  const operacaoId = escalaEventService.createOperationId();
  const { itens, gravados } = await db.withConnection(async (connection) => {
    try {
      const avaliados = await avaliar(connection, { lojaId, mesRef, alvos, horario, regras, hoje: hojeSaoPaulo(), actor: user });
      const salvos = [];
      for (const item of avaliados.filter((entry) => entry.situacao === 'APLICAR')) {
        const resultado = await escalaService.updateHorarioFuncionarioEscalaComConnection(connection, {
          lojaId, mesRef, funcionario: item.funcionario, horario, actor: user, operacaoId, acaoEvento: 'EDITAR_HORARIO_BASE_V2' });
        item.revisao = resultado.saved?.revisao ?? item.revisao;
        item.diasAlterados = resultado.diasAlterados;
        salvos.push({ item, resultado });
      }
      await connection.commit();
      return { itens: avaliados, gravados: salvos };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
  for (const { item, resultado } of gravados) {
    await auditService.registerAudit({
      action: 'EDITAR_HORARIO_FUNCIONARIO', user, lojaId, mesRef, revisao: resultado.saved?.revisao || null,
      referenceId: resultado.saved?.escprogId || item.escfuncId,
      details: { escfuncId: item.escfuncId, chapa: item.chapa, horario, origem: 'V2_FUNCIONARIOS', operacaoId,
        escalaAtualizada: Boolean(resultado.saved), diasAlterados: resultado.diasAlterados, mesesAtualizados: resultado.mesesAtualizados }
    });
  }
  return { operacaoId: gravados.length ? operacaoId : null, ...resumir(itens) };
}

// ---- Regime (etapa 2b) ----

function horasDoPlantao(horario) {
  return horario ? { HR_ENT1: horario.hrEnt1, HR_SAI1: horario.hrSai1, HR_ENT2: horario.hrEnt2 || null, HR_SAI2: horario.hrSai2 || null } : null;
}

function motivoRegime(funcionario, regime) {
  if (!funcionario) return 'Funcionario fora desta secao ou sem acesso.';
  if (funcionario.SEM_CADASTRO) return 'Linha sem cadastro vinculado.';
  if (!permiteEscala(funcionario.STATUS)) return 'Funcionario inativo no RM.';
  if (dataIso(funcionario.DT_DEMISS)) return 'Funcionario desligado nao pode mudar de regime.';
  if (regime === TWELVE_THIRTY_SIX && isAprendiz(funcionario)) return 'Aprendiz nao pode ter plantao 12x36.';
  return null;
}

function mesmoRegime(funcionario, { regime, dtAncora, horas }) {
  if (effectiveRegime(funcionario) !== regime) return false;
  if (regime !== TWELVE_THIRTY_SIX) return true;
  const campo = (valor) => valor || null;
  return dataIso(funcionario.DT_ANCORA_12X36) === dtAncora
    && ['HR_ENT1', 'HR_SAI1', 'HR_ENT2', 'HR_SAI2'].every((nome) => campo(funcionario[nome]) === campo(horas[nome]));
}

async function situacaoEscala(connection, { lojaId, mesRef, escfuncId }) {
  const result = await connection.execute(
    `select nvl(max(case when nvl(p.oficializada, 0) = 1 and p.mes_ref >= to_date(:mesRef, 'YYYY-MM-DD') then 1 else 0 end), 0) as oficializada,
            nvl(max(case when p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD') then 1 else 0 end), 0) as rascunho
       from sgn_esc_prog p
      where p.loja = :lojaId and p.escfunc_id = :escfuncId and nvl(p.ativa, 1) = 1
        and p.mes_ref >= to_date(:mesRef, 'YYYY-MM-DD')`,
    { lojaId: Number(lojaId), escfuncId: Number(escfuncId), mesRef }, { outFormat: db.oracledb.OUT_FORMAT_OBJECT });
  const row = result.rows?.[0] || {};
  return { oficializada: Number(row.OFICIALIZADA) === 1, rascunho: Number(row.RASCUNHO) === 1 };
}

function validarPedidoRegime({ regime, dtAncora, horario }) {
  if (regime !== TWELVE_THIRTY_SIX) return { regime, dtAncora: null, horas: null };
  if (!dtAncora || !horario) throw erro('No 12x36 informe a data do primeiro plantao e o horario do plantao.', 422);
  const horas = horasDoPlantao(horario);
  const erros = validate12x36Shift(horas);
  if (erros.length) throw Object.assign(erro(String(erros[0]), 422), { details: erros });
  return { regime, dtAncora, horas };
}

async function avaliarRegime(connection, { lojaId, mesRef, alvos, pedido }) {
  if (!(await workRegimeService.regimeMistoHabilitado(connection, lojaId))) {
    throw erro('Regime misto nao habilitado para esta loja. Peca ao administrador para liga-lo no painel da loja.', 422, 'REGIME_MISTO_DESLIGADO');
  }
  const itens = [];
  for (const { escfuncId, funcionario } of alvos) {
    const base = { escfuncId, nome: funcionario?.NOME || null, chapa: funcionario?.CHAPA || null,
      regimeAtual: funcionario ? effectiveRegime(funcionario) : null };
    const motivo = motivoRegime(funcionario, pedido.regime);
    if (motivo) { itens.push({ ...base, situacao: 'BLOQUEADO', motivo }); continue; }
    if (mesmoRegime(funcionario, pedido)) { itens.push({ ...base, situacao: 'SEM_MUDANCA', motivo: null }); continue; }
    const escala = await situacaoEscala(connection, { lojaId, mesRef, escfuncId });
    if (escala.oficializada) {
      itens.push({ ...base, situacao: 'BLOQUEADO', motivo: 'Existe escala oficializada a partir desta competencia.' });
      continue;
    }
    itens.push({ ...base, situacao: 'APLICAR', motivo: null, possuiRascunho: escala.rascunho });
  }
  return itens;
}

function resumirRegime(itens) {
  const aplicar = itens.filter((item) => item.situacao === 'APLICAR');
  return {
    itens,
    totais: {
      afetados: aplicar.length,
      comRascunho: aplicar.filter((item) => item.possuiRascunho).length,
      bloqueados: itens.filter((item) => item.situacao === 'BLOQUEADO').length,
      semMudanca: itens.filter((item) => item.situacao === 'SEM_MUDANCA').length
    }
  };
}

async function previaRegime({ lojaId, mesRef, escsecaoId, escfuncIds, regime, dtAncora = null, horario = null, secoesPermitidas }) {
  const pedido = validarPedidoRegime({ regime, dtAncora, horario });
  const alvos = await carregarEscopo({ lojaId, mesRef, escsecaoId, escfuncIds, secoesPermitidas });
  const itens = await db.withConnection((connection) => avaliarRegime(connection, { lojaId, mesRef, alvos, pedido }));
  return resumirRegime(itens);
}

// Grava as configuracoes numa transacao. Nao reescreve revisao; com regerar=true, depois do commit, regera o
// rascunho de quem tinha escala na competencia (mesmo reset por funcionario da escala atual, dias passados e
// fixos preservados). Falha na regeracao nao desfaz o regime gravado: volta no resultado.
async function aplicarRegime({ lojaId, mesRef, escsecaoId, escfuncIds, regime, dtAncora = null, horario = null, regerar = false,
  secoesPermitidas, user }) {
  const pedido = validarPedidoRegime({ regime, dtAncora, horario });
  const alvos = await carregarEscopo({ lojaId, mesRef, escsecaoId, escfuncIds, secoesPermitidas });
  const operacaoId = escalaEventService.createOperationId();
  const itens = await db.withConnection(async (connection) => {
    try {
      const avaliados = await avaliarRegime(connection, { lojaId, mesRef, alvos, pedido });
      for (const item of avaliados.filter((entry) => entry.situacao === 'APLICAR')) {
        await workRegimeService.configurarComConnection(connection, { lojaId, escfuncId: item.escfuncId, mesInicio: mesRef,
          regime: pedido.regime, dtAncora: pedido.dtAncora, horas: pedido.horas, actor: user, operacaoId });
      }
      await connection.commit();
      return avaliados;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
  const aplicados = itens.filter((item) => item.situacao === 'APLICAR');
  for (const item of aplicados) {
    await auditService.registerAudit({ action: 'CONFIGURAR_REGIME', user, lojaId, mesRef, referenceId: item.escfuncId,
      details: { escfuncId: item.escfuncId, chapa: item.chapa, anterior: item.regimeAtual, regime: pedido.regime,
        dtAncora: pedido.dtAncora, horas: pedido.horas, origem: 'V2_FUNCIONARIOS', operacaoId } });
  }
  let regeracao = null;
  const paraRegerar = aplicados.filter((item) => item.possuiRascunho).map((item) => item.escfuncId);
  if (regerar && paraRegerar.length) {
    try {
      const resultado = await require('./monthlyReleaseService').resetarEscalaSecao({ lojaId, mesRef, escsecaoId,
        escfuncIds: paraRegerar, actor: user });
      await auditService.registerAudit({ action: 'RESETAR_ESCALA_SECAO', user, lojaId, mesRef,
        details: { ...resultado, origem: 'V2_REGIME', operacaoId } });
      regeracao = { ok: Boolean(resultado.resetada), funcionarios: resultado.funcionarios || 0, motivo: resultado.motivo || null };
    } catch (error) {
      regeracao = { ok: false, funcionarios: 0, motivo: error.statusCode && error.statusCode < 500 ? error.message
        : 'Falha ao regerar o rascunho; o regime foi gravado. Regere a secao pela escala atual.' };
    }
  }
  return { operacaoId: aplicados.length ? operacaoId : null, ...resumirRegime(itens), regeracao };
}

module.exports = {
  previaHorario, aplicarHorario, previaRegime, aplicarRegime,
  _private: { motivoCadastro, mesmoHorario, horarioDoPayload, resumir, motivoRegime, mesmoRegime, validarPedidoRegime }
};
