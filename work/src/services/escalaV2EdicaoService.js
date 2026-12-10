// Escala v2, Modo Edicao (escopo v2, secao 2.4): sessao de edicao e lote de pinturas idempotente.
// A regra de gravacao fica no escalaService (aplicarOperacoesV2ComConnection), que reaproveita o caminho
// de revisao da v1. Aqui ficam so a sessao, a idempotencia e a transacao do lote.
const db = require('../db/oracle');
const { oracledb } = db;
const escalaService = require('./escalaService');
const escalaEventService = require('./escalaEventService');

const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const EXPIRA_MINUTOS = 30;
const TABELAS = ['SGN_ESC_V2_SESSAO', 'SGN_ESC_V2_SESSAO_REV', 'SGN_ESC_V2_OPERACAO'];
let tabelasConfirmadas = false;
let tabelasAusentesEm = 0;

function erro(mensagem, statusCode, codigo = null) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  if (codigo) error.codigo = codigo;
  return error;
}

async function assertTabelas(connection) {
  if (tabelasConfirmadas) return;
  if (!tabelasAusentesEm || Date.now() - tabelasAusentesEm > 60000) {
    const result = await connection.execute(
      `select count(*) as total from user_tables where table_name in (${TABELAS.map((nome) => `'${nome}'`).join(', ')})`, {}, OPTIONS);
    tabelasConfirmadas = Number(result.rows?.[0]?.TOTAL) === TABELAS.length;
    if (tabelasConfirmadas) return;
    tabelasAusentesEm = Date.now();
  }
  throw erro('A edicao pela nova escala ainda nao esta disponivel neste servidor (migration 20261212_v2_sessao_edicao pendente).', 503);
}

function usuarioId(user) {
  const id = Number(user?.sub);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function expirarAntigas(connection, { lojaId, mesRef, escsecaoId }) {
  await connection.execute(
    `update sgn_esc_v2_sessao set status = 'EXPIRADA', dt_fim = sysdate
      where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escsecao_id = :escsecaoId
        and status = 'ABERTA' and dt_ult_atividade < sysdate - :minutos / 1440`,
    { lojaId, mesRef, escsecaoId, minutos: EXPIRA_MINUTOS }, { autoCommit: false });
}

async function outrasSessoes(connection, { lojaId, mesRef, escsecaoId, sessaoId }) {
  const result = await connection.execute(
    `select login, to_char(dt_ult_atividade, 'YYYY-MM-DD"T"HH24:MI:SS') as ultima_atividade
       from sgn_esc_v2_sessao
      where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escsecao_id = :escsecaoId
        and status = 'ABERTA' and sessao_id <> :sessaoId and dt_ult_atividade >= sysdate - :minutos / 1440
      order by dt_ult_atividade desc`,
    { lojaId, mesRef, escsecaoId, sessaoId, minutos: EXPIRA_MINUTOS }, OPTIONS);
  return (result.rows || []).map((row) => ({ login: row.LOGIN, ultimaAtividade: row.ULTIMA_ATIVIDADE }));
}

// Abrir o Modo Edicao: reaproveita a sessao aberta do mesmo usuario no mesmo escopo ou cria uma.
// Outra sessao aberta na secao so gera aviso; nao bloqueia.
async function abrirSessao({ lojaId, mesRef, escsecaoId, user }) {
  return db.withConnection(async (connection) => {
    try {
      await assertTabelas(connection);
      await expirarAntigas(connection, { lojaId, mesRef, escsecaoId });
      const existente = await connection.execute(
        `select sessao_id from sgn_esc_v2_sessao
          where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escsecao_id = :escsecaoId
            and status = 'ABERTA' and nvl(usuario_id, 0) = :usuarioId
          order by sessao_id desc fetch first 1 rows only`,
        { lojaId, mesRef, escsecaoId, usuarioId: usuarioId(user) || 0 }, OPTIONS);
      let sessaoId = Number(existente.rows?.[0]?.SESSAO_ID || 0);
      if (sessaoId) {
        await connection.execute('update sgn_esc_v2_sessao set dt_ult_atividade = sysdate where sessao_id = :sessaoId',
          { sessaoId }, { autoCommit: false });
      } else {
        const criada = await connection.execute(
          `insert into sgn_esc_v2_sessao (sessao_id, loja, mes_ref, escsecao_id, usuario_id, login, status)
           values (sgn_esc_v2_sessao_seq.nextval, :lojaId, to_date(:mesRef, 'YYYY-MM-DD'), :escsecaoId, :usuarioId, :login, 'ABERTA')
           returning sessao_id into :sessaoId`,
          { lojaId, mesRef, escsecaoId, usuarioId: usuarioId(user), login: String(user?.login || '').slice(0, 100),
            sessaoId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } }, { autoCommit: false });
        sessaoId = Number(criada.outBinds.sessaoId[0]);
      }
      const outras = await outrasSessoes(connection, { lojaId, mesRef, escsecaoId, sessaoId });
      await connection.commit();
      return { sessaoId, expiraMinutos: EXPIRA_MINUTOS, outras };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

async function carregarSessao(connection, { sessaoId, user, lojaId = null, bloquear = false }) {
  const result = await connection.execute(
    `select sessao_id, loja, to_char(mes_ref, 'YYYY-MM-DD') as mes_ref, escsecao_id, usuario_id, status,
            case when dt_ult_atividade < sysdate - :minutos / 1440 then 1 else 0 end as vencida
       from sgn_esc_v2_sessao where sessao_id = :sessaoId${bloquear ? ' for update wait 5' : ''}`,
    { sessaoId, minutos: EXPIRA_MINUTOS }, OPTIONS);
  const sessao = result.rows?.[0];
  if (!sessao || (lojaId && Number(sessao.LOJA) !== Number(lojaId))
    || Number(sessao.USUARIO_ID || 0) !== (usuarioId(user) || 0)) {
    throw erro('Sessao de edicao nao encontrada.', 404);
  }
  if (sessao.STATUS !== 'ABERTA' || Number(sessao.VENCIDA) === 1) {
    throw erro('Sessao de edicao encerrada ou expirada. Abra o Modo Edicao de novo.', 409, 'SESSAO_ENCERRADA');
  }
  return sessao;
}

async function heartbeat({ sessaoId, lojaId, user }) {
  return db.withConnection(async (connection) => {
    try {
      await assertTabelas(connection);
      const sessao = await carregarSessao(connection, { sessaoId, user, lojaId });
      await connection.execute('update sgn_esc_v2_sessao set dt_ult_atividade = sysdate where sessao_id = :sessaoId',
        { sessaoId }, { autoCommit: false });
      const outras = await outrasSessoes(connection, { lojaId: Number(sessao.LOJA), mesRef: sessao.MES_REF,
        escsecaoId: Number(sessao.ESCSECAO_ID), sessaoId });
      await connection.commit();
      return { sessaoId, outras };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

async function concluirSessao({ sessaoId, lojaId, user }) {
  return db.withConnection(async (connection) => {
    try {
      await assertTabelas(connection);
      const result = await connection.execute(
        `update sgn_esc_v2_sessao set status = 'CONCLUIDA', dt_fim = sysdate, dt_ult_atividade = sysdate
          where sessao_id = :sessaoId and loja = :lojaId and nvl(usuario_id, 0) = :usuarioId and status = 'ABERTA'`,
        { sessaoId, lojaId, usuarioId: usuarioId(user) || 0 }, { autoCommit: false });
      await connection.commit();
      return { sessaoId, concluida: result.rowsAffected > 0 };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

async function operacoesJaProcessadas(connection, ids) {
  if (!ids.length) return new Map();
  const binds = {};
  const placeholders = ids.map((id, index) => { binds[`op${index}`] = id; return `:op${index}`; });
  const result = await connection.execute(
    `select client_op_id, escfunc_id, to_char(dt, 'YYYY-MM-DD') as dt, status, motivo, revisao
       from sgn_esc_v2_operacao where client_op_id in (${placeholders.join(', ')})`, binds, OPTIONS);
  return new Map((result.rows || []).map((row) => [row.CLIENT_OP_ID, {
    clientOpId: row.CLIENT_OP_ID, escfuncId: Number(row.ESCFUNC_ID), data: row.DT, status: row.STATUS,
    motivo: row.MOTIVO || null, revisao: row.REVISAO === null ? null : Number(row.REVISAO), repetida: true
  }]));
}

function agruparPorFuncionario(operacoes) {
  const grupos = new Map();
  for (const op of operacoes) {
    if (!grupos.has(op.escfuncId)) grupos.set(op.escfuncId, []);
    grupos.get(op.escfuncId).push(op);
  }
  // Ordem fixa de travamento entre requisicoes concorrentes.
  return [...grupos.entries()].sort((a, b) => a[0] - b[0]);
}

function isViolacaoUnica(error) {
  return /ORA-00001/.test(String(error?.message || '')) || error?.errorNum === 1;
}

// Lote do auto-save. Operacao ja registrada (mesmo clientOpId) devolve o resultado gravado sem reaplicar.
async function aplicarLote({ sessaoId, lojaId, mesRef, escsecaoId, operacoes, user, hojeIso = undefined }) {
  return db.withConnection(async (connection) => {
    try {
      await assertTabelas(connection);
      const sessao = await carregarSessao(connection, { sessaoId, user, lojaId, bloquear: true });
      if (sessao.MES_REF !== mesRef || Number(sessao.ESCSECAO_ID) !== Number(escsecaoId)) {
        throw erro('O lote nao pertence ao escopo da sessao de edicao.', 409, 'SESSAO_ESCOPO');
      }
      const jaProcessadas = await operacoesJaProcessadas(connection, [...new Set(operacoes.map((op) => op.clientOpId))]);
      const novas = operacoes.filter((op) => !jaProcessadas.has(op.clientOpId));
      const operacaoId = escalaEventService.createOperationId();
      const resultados = new Map();
      const linhas = [];
      for (const [escfuncId, ops] of agruparPorFuncionario(novas)) {
        const revisaoBase = ops[0].revisaoBase;
        if (ops.some((op) => op.revisaoBase !== revisaoBase)) {
          ops.forEach((op) => resultados.set(op.clientOpId, { clientOpId: op.clientOpId, escfuncId, data: op.data,
            status: 'CONFLITO', motivo: 'Operacoes com revisoes-base diferentes no mesmo lote.' }));
          linhas.push({ escfuncId, conflito: true });
          continue;
        }
        const rev = await connection.execute(
          'select escprog_id, revisao from sgn_esc_v2_sessao_rev where sessao_id = :sessaoId and escfunc_id = :escfuncId',
          { sessaoId, escfuncId }, OPTIONS);
        const revisaoSessao = rev.rows?.[0]
          ? { escprogId: Number(rev.rows[0].ESCPROG_ID), revisao: Number(rev.rows[0].REVISAO) } : null;
        const aplicado = await escalaService.aplicarOperacoesV2ComConnection(connection, {
          lojaId, mesRef, escfuncId, escsecaoId, revisaoBase, operacoes: ops, revisaoSessao, actor: user, operacaoId,
          ...(hojeIso ? { hojeIso } : {})
        });
        if (aplicado.criada) {
          await connection.execute('delete from sgn_esc_v2_sessao_rev where sessao_id = :sessaoId and escfunc_id = :escfuncId',
            { sessaoId, escfuncId }, { autoCommit: false });
          await connection.execute(
            `insert into sgn_esc_v2_sessao_rev (sessao_id, escfunc_id, escprog_id, revisao)
             values (:sessaoId, :escfuncId, :escprogId, :revisao)`,
            { sessaoId, escfuncId, escprogId: Number(aplicado.escprogId), revisao: Number(aplicado.revisao) }, { autoCommit: false });
        }
        aplicado.resultados.forEach((item) => resultados.set(item.clientOpId, { ...item, escfuncId,
          revisao: aplicado.revisao ?? null }));
        linhas.push({ escfuncId, conflito: Boolean(aplicado.conflito), revisao: aplicado.revisao ?? null,
          dias: aplicado.dias || null });
      }
      const registros = novas.map((op) => resultados.get(op.clientOpId)).filter(Boolean);
      if (registros.length) {
        await connection.executeMany(
          `insert into sgn_esc_v2_operacao (operacao_v2_id, client_op_id, sessao_id, escfunc_id, dt, status, motivo, revisao, operacao_id)
           values (sgn_esc_v2_operacao_seq.nextval, :clientOpId, :sessaoId, :escfuncId, to_date(:data, 'YYYY-MM-DD'),
                   :status, :motivo, :revisao, :operacaoId)`,
          registros.map((item) => ({ clientOpId: item.clientOpId, sessaoId, escfuncId: item.escfuncId, data: item.data,
            status: item.status, motivo: item.motivo ? String(item.motivo).slice(0, 300) : null,
            revisao: item.revisao ?? null, operacaoId })), { autoCommit: false });
      }
      await connection.execute('update sgn_esc_v2_sessao set dt_ult_atividade = sysdate where sessao_id = :sessaoId',
        { sessaoId }, { autoCommit: false });
      await connection.commit();
      return {
        operacaoId: registros.some((item) => item.status === 'APLICADA') ? operacaoId : null,
        resultados: operacoes.map((op) => jaProcessadas.get(op.clientOpId) || resultados.get(op.clientOpId)).filter(Boolean),
        linhas
      };
    } catch (error) {
      await connection.rollback();
      if (isViolacaoUnica(error)) throw erro('Este lote ja esta sendo gravado. Tente de novo em instantes.', 409, 'LOTE_EM_ANDAMENTO');
      throw error;
    }
  });
}

module.exports = {
  abrirSessao, heartbeat, concluirSessao, aplicarLote, EXPIRA_MINUTOS,
  _private: { agruparPorFuncionario, isViolacaoUnica, operacoesJaProcessadas }
};
