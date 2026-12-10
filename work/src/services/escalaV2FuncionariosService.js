// Escala v2, aba Funcionarios (escopo v2, secao 2.5): horario-base e jornada em lote, com previa.
// Reaproveita a regra da v1 (updateHorarioFuncionarioEscalaComConnection): o cadastro do mes muda e os
// dias editaveis da escala em rascunho acompanham; fixos, folgas e dias passados ficam como estao.
// Regime 12x36 e escala oficializada ficam fora desta etapa (2b e 3).
const db = require('../db/oracle');
const catalogService = require('./catalogService');
const escalaService = require('./escalaService');
const escalaEventService = require('./escalaEventService');
const auditService = require('./auditService');
const { getRuleOptions } = require('./ruleOptionsService');
const { validarHorarioBaseSelecionado } = require('../domain/horarioBase');
const { effectiveRegime, TWELVE_THIRTY_SIX } = require('../domain/workRegime');
const { permiteEscala } = require('../domain/employeeStatus');
const { isEditableMonth } = require('../domain/editableMonth');
const { dataIso } = require('../../shared/rules/criticasLinha');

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
  if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) return 'Funcionario 12x36: o regime misto chega na etapa 2b.';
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

module.exports = { previaHorario, aplicarHorario, _private: { motivoCadastro, mesmoHorario, horarioDoPayload, resumir } };
