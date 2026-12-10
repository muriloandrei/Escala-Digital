// Regime por funcionario (5x2 ou 12x36) na escala operacional.
// Isolado em 11/11/2026 (f41f6e3); volta na v2, etapa 2b (escopo v2, secao 2.5), com duas travas:
// - so vale na loja com SGN_ESC_LOJA.REGIME_MISTO_HABILITADO = 1 (sem faixa de loja fixa no codigo);
// - so le linhas gravadas pela v2 (ORIGEM = 'V2'); as antigas continuam preservadas e fora da escala.
// A simulacao dos postos (SGN_ESC_SIM_12X36, postSimulationService) segue separada.
const db = require('../db/oracle');
const escalaEventService = require('./escalaEventService');
const { REGULAR, TWELVE_THIRTY_SIX, isIsoDate } = require('../domain/workRegime');
const { validate12x36Shift } = require('../domain/shiftValidation');

const { oracledb } = db;
const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };

function isPostStore(lojaId) {
  const loja = Number(lojaId);
  return Number.isInteger(loja) && loja >= 700 && loja <= 799;
}

function erro(mensagem, statusCode = 422) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  return error;
}

// Coluna ausente (migration 20261213 pendente) equivale a recurso desligado.
function isColunaAusente(error) {
  return /ORA-00904/.test(String(error?.message || '')) || error?.errorNum === 904;
}

async function regimeMistoHabilitado(connection, lojaId) {
  try {
    const result = await connection.execute(
      'select regime_misto_habilitado from sgn_esc_loja where loja = :lojaId', { lojaId: Number(lojaId) }, OPTIONS);
    return Number(result.rows?.[0]?.REGIME_MISTO_HABILITADO) === 1;
  } catch (error) {
    if (isColunaAusente(error)) return false;
    throw error;
  }
}

async function getStoreEnabled(lojaId) {
  return db.withConnection((connection) => regimeMistoHabilitado(connection, lojaId));
}

async function setStoreEnabled(lojaId, enabled) {
  return db.withConnection(async (connection) => {
    try {
      const result = await connection.execute(
        'update sgn_esc_loja set regime_misto_habilitado = :enabled where loja = :lojaId',
        { lojaId: Number(lojaId), enabled: enabled ? 1 : 0 }, { autoCommit: false });
      if (!result.rowsAffected) { await connection.rollback(); return false; }
      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      if (isColunaAusente(error)) throw erro('Regime misto indisponivel: aplique a migration 20261213_v2_regime_misto.', 503);
      throw error;
    }
  });
}

// Configuracao vigente no mes por funcionario: a mais recente com MES_INICIO <= mes, so ORIGEM = 'V2'.
async function listEffective(connection, { lojaId, mesRef }) {
  if (!mesRef || !(await regimeMistoHabilitado(connection, lojaId))) return new Map();
  const result = await connection.execute(
    `select escfunc_id, regime, to_char(mes_inicio, 'YYYY-MM-DD') mes_inicio,
            to_char(dt_ancora, 'YYYY-MM-DD') dt_ancora, hr_ent1, hr_sai1, hr_ent2, hr_sai2
       from (
         select r.*, row_number() over (partition by r.escfunc_id order by r.mes_inicio desc, r.regime_id desc) rn
           from sgn_esc_regime_func r
          where r.loja = :lojaId and r.origem = 'V2' and r.mes_inicio <= to_date(:mesRef, 'YYYY-MM-DD')
       ) where rn = 1`,
    { lojaId: Number(lojaId), mesRef }, OPTIONS);
  return new Map((result.rows || []).map((row) => [Number(row.ESCFUNC_ID), row]));
}

// Grava uma configuracao nova (sem commit). Nao reescreve revisao: vale para o que for gerado ou regerado.
async function configurarComConnection(connection, { lojaId, escfuncId, mesInicio, regime, dtAncora = null, horas = null,
  actor, operacaoId = escalaEventService.createOperationId() }) {
  if (!isIsoDate(mesInicio) || !mesInicio.endsWith('-01') || ![REGULAR, TWELVE_THIRTY_SIX].includes(regime)
    || (regime === TWELVE_THIRTY_SIX && !isIsoDate(dtAncora))) {
    throw erro('Regime, mes de inicio ou data ancora invalidos.');
  }
  if (regime === TWELVE_THIRTY_SIX) {
    const erros = validate12x36Shift(horas || {});
    if (erros.length) throw Object.assign(erro(erros[0]), { details: erros });
  }
  if (!(await regimeMistoHabilitado(connection, lojaId))) throw erro('Regime misto nao habilitado para esta loja.');
  const funcionario = await connection.execute(
    `select escfunc_id, chapa, escsecao_id, dt_demiss from sgn_esc_funcionario
      where loja = :lojaId and escfunc_id = :escfuncId for update wait 5`,
    { lojaId: Number(lojaId), escfuncId: Number(escfuncId) }, OPTIONS);
  const pessoa = funcionario.rows?.[0];
  if (!pessoa) throw erro('Funcionario nao encontrado para a loja.', 404);
  if (pessoa.DT_DEMISS) throw erro('Funcionario desligado nao pode mudar de regime.');
  const oficial = await connection.execute(
    `select count(*) total from sgn_esc_prog p
      where p.loja = :lojaId and p.escfunc_id = :escfuncId and p.mes_ref >= to_date(:mesInicio, 'YYYY-MM-DD')
        and nvl(p.ativa, 1) = 1 and nvl(p.oficializada, 0) = 1`,
    { lojaId: Number(lojaId), escfuncId: Number(escfuncId), mesInicio }, OPTIONS);
  if (Number(oficial.rows?.[0]?.TOTAL || 0) > 0) {
    throw erro('Existem escalas oficializadas a partir desta vigencia. Revise-as antes de alterar o regime.');
  }
  const anterior = (await listEffective(connection, { lojaId, mesRef: mesInicio })).get(Number(escfuncId)) || { REGIME: REGULAR };
  const plantao = regime === TWELVE_THIRTY_SIX;
  await connection.execute(
    `insert into sgn_esc_regime_func
       (regime_id, escfunc_id, loja, mes_inicio, regime, dt_ancora, hr_ent1, hr_sai1, hr_ent2, hr_sai2, login, dt_hr_incl, origem)
     values (sgn_esc_regime_func_seq.nextval, :escfuncId, :lojaId, to_date(:mesInicio, 'YYYY-MM-DD'), :regime,
       to_date(:dtAncora, 'YYYY-MM-DD'), :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :login, sysdate, 'V2')`,
    { escfuncId: Number(escfuncId), lojaId: Number(lojaId), mesInicio, regime, dtAncora: plantao ? dtAncora : null,
      hrEnt1: plantao ? horas.HR_ENT1 : null, hrSai1: plantao ? horas.HR_SAI1 : null,
      hrEnt2: plantao ? horas.HR_ENT2 : null, hrSai2: plantao ? horas.HR_SAI2 : null,
      login: String(actor?.login || 'SISTEMA').slice(0, 100) }, { autoCommit: false });
  await escalaEventService.appendEvent(connection, {
    operacaoId, lojaId, mesRef: mesInicio, escfuncId, escsecaoId: Number(pessoa.ESCSECAO_ID), actor,
    acao: 'CONFIGURAR_REGIME', origem: 'USUARIO', situacao: 'CADASTRO',
    detalhe: { chapa: pessoa.CHAPA, anterior, novo: { regime, dtAncora: plantao ? dtAncora : null, horas: plantao ? horas : null } }
  });
  return { regime, mesInicio, dtAncora: plantao ? dtAncora : null, anterior };
}

module.exports = {
  isPostStore, listEffective, regimeMistoHabilitado, getStoreEnabled, setStoreEnabled, configurarComConnection,
  _private: { isColunaAusente }
};
