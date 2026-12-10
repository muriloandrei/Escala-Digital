// Piloto da Escala v2 por loja e usuario (SGN_ESC_V2_PILOTO, escopo v2 secao 1.3).
const { withConnection, oracledb } = require('../db/oracle');

const RECURSOS = ['VISUALIZAR', 'EDITAR', 'VENDAS', 'AUTO_OFICIALIZAR'];
const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };
let tabelaConfirmada = false;
let tabelaAusenteEm = 0;

async function hasTabela(connection) {
  if (tabelaConfirmada) return true;
  if (tabelaAusenteEm && Date.now() - tabelaAusenteEm < 60000) return false;
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_V2_PILOTO'", {}, OPTIONS);
  tabelaConfirmada = Number(result.rows?.[0]?.TOTAL) > 0;
  if (!tabelaConfirmada) tabelaAusenteEm = Date.now();
  return tabelaConfirmada;
}

function semTabelaError() {
  const error = new Error('Piloto da v2 indisponivel: aplique a migration 20261211_v2_piloto_cobertura.sql.');
  error.statusCode = 503;
  return error;
}

// Recursos vigentes hoje para o usuario na loja. Linha sem usuario vale para todos da loja.
// EDITAR inclui VISUALIZAR.
async function recursosDoUsuario({ lojaId, usuarioId }) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) return { disponivel: false, recursos: new Set() };
    const result = await connection.execute(
      `select distinct recurso from sgn_esc_v2_piloto
        where loja = :lojaId and ativo = 1
          and (usuario_id is null or usuario_id = :usuarioId)
          and trunc(sysdate) between trunc(dt_ini) and trunc(nvl(dt_fim, date '9999-12-31'))`,
      { lojaId: Number(lojaId), usuarioId: Number(usuarioId) || 0 }, OPTIONS);
    const recursos = new Set((result.rows || []).map((row) => row.RECURSO));
    if (recursos.has('EDITAR')) recursos.add('VISUALIZAR');
    return { disponivel: true, recursos };
  });
}

async function listar(lojaId) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw semTabelaError();
    const result = await connection.execute(
      `select p.piloto_id, p.loja, p.usuario_id, u.login, u.nome, p.recurso,
              to_char(p.dt_ini, 'YYYY-MM-DD') as dt_ini, to_char(p.dt_fim, 'YYYY-MM-DD') as dt_fim,
              p.ativo, p.usuario_alter, to_char(nvl(p.dt_hr_alter, p.dt_hr_incl), 'YYYY-MM-DD"T"HH24:MI:SS') as alterado_em
         from sgn_esc_v2_piloto p
         left join sgn_esc_usuario u on u.usuario_id = p.usuario_id
        where p.loja = :lojaId
        order by p.recurso, p.usuario_id nulls first`,
      { lojaId: Number(lojaId) }, OPTIONS);
    return result.rows || [];
  });
}

// Cria ou atualiza a linha (LOJA, USUARIO, RECURSO); a UK garante uma so.
async function salvar({ lojaId, usuarioId = null, recurso, dtIni, dtFim = null, ativo = true, usuario }) {
  if (!RECURSOS.includes(recurso)) {
    const error = new Error('Recurso do piloto invalido.');
    error.statusCode = 422;
    throw error;
  }
  if (dtFim && dtFim < dtIni) {
    const error = new Error('Fim do piloto antes do inicio.');
    error.statusCode = 422;
    throw error;
  }
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw semTabelaError();
    if (usuarioId) {
      const existe = await connection.execute(
        'select count(*) as total from sgn_esc_usuario where usuario_id = :usuarioId', { usuarioId }, OPTIONS);
      if (!Number(existe.rows?.[0]?.TOTAL)) {
        const error = new Error('Usuario nao encontrado.');
        error.statusCode = 422;
        throw error;
      }
    }
    const binds = { lojaId: Number(lojaId), usuarioId: usuarioId || null, recurso, dtIni, dtFim: dtFim || null,
      ativo: ativo ? 1 : 0, usuario: String(usuario || '').slice(0, 60) };
    try {
      const update = await connection.execute(
        `update sgn_esc_v2_piloto
            set dt_ini = to_date(:dtIni, 'YYYY-MM-DD'), dt_fim = to_date(:dtFim, 'YYYY-MM-DD'), ativo = :ativo,
                usuario_alter = :usuario, dt_hr_alter = sysdate
          where loja = :lojaId and nvl(usuario_id, 0) = nvl(:usuarioId, 0) and recurso = :recurso`,
        binds, { autoCommit: false });
      if (!update.rowsAffected) {
        await connection.execute(
          `insert into sgn_esc_v2_piloto (piloto_id, loja, usuario_id, recurso, dt_ini, dt_fim, ativo, usuario_alter)
           values (sgn_esc_v2_piloto_seq.nextval, :lojaId, :usuarioId, :recurso, to_date(:dtIni, 'YYYY-MM-DD'),
                   to_date(:dtFim, 'YYYY-MM-DD'), :ativo, :usuario)`,
          binds, { autoCommit: false });
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    return listar(lojaId);
  });
}

// Lojas com o recurso vigente na data, so pelas linhas da loja toda (sem usuario): usado pelos jobs.
async function lojasComRecurso(recurso, dataIso) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) return [];
    const result = await connection.execute(
      `select distinct loja from sgn_esc_v2_piloto
        where recurso = :recurso and ativo = 1 and usuario_id is null
          and to_date(:dataIso, 'YYYY-MM-DD') between trunc(dt_ini) and trunc(nvl(dt_fim, date '9999-12-31'))
        order by loja`,
      { recurso, dataIso }, OPTIONS);
    return (result.rows || []).map((row) => Number(row.LOJA)).filter(Boolean);
  });
}

module.exports = { RECURSOS, recursosDoUsuario, lojasComRecurso, listar, salvar, _private: { semTabelaError } };
