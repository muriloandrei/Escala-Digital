// Carrega SGN_ESC_PARAM_VIGENCIA para a memoria (src/domain/parametros.js) e recarrega de tempos em
// tempos. Sem a tabela (migration 20261210_param_vigencia.sql nao aplicada), valem os padroes do codigo.
const { withConnection, oracledb } = require('../db/oracle');
const parametros = require('../domain/parametros');

const status = { carregadoEm: null, origem: 'PADRAO', linhas: 0, recusados: [], ultimoErro: null };
let interval = null;

async function carregar({ logger = console } = {}) {
  try {
    const rows = await withConnection(async (connection) => {
      const tabela = await connection.execute(
        "select count(*) as total from user_tables where table_name = 'SGN_ESC_PARAM_VIGENCIA'",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!Number(tabela.rows?.[0]?.TOTAL)) return null;
      const result = await connection.execute(
        `select parametro, loja, escsecao_id, to_char(mes_ini, 'YYYY-MM-DD') as mes_ini,
                to_char(mes_fim, 'YYYY-MM-DD') as mes_fim, valor
           from sgn_esc_param_vigencia`,
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      return result.rows || [];
    });
    const { aceitos, recusados } = parametros.definirRegistros(rows || []);
    Object.assign(status, { carregadoEm: new Date().toISOString(), origem: rows ? 'TABELA' : 'PADRAO',
      linhas: aceitos, recusados, ultimoErro: null });
    for (const recusado of recusados) {
      logger.log(JSON.stringify({ event: 'parametro_vigencia_recusado', parametro: recusado.parametro,
        loja: recusado.loja, mesIni: recusado.mesIni, message: recusado.erro }));
    }
    return status;
  } catch (error) {
    // Mantem o ultimo conjunto carregado; a primeira falha deixa os padroes.
    status.ultimoErro = error.message;
    logger.log(JSON.stringify({ event: 'parametro_vigencia_erro', message: error.message }));
    return status;
  }
}

function iniciar({ intervalMs = 5 * 60 * 1000, logger = console } = {}) {
  if (interval) return interval;
  carregar({ logger }).catch(() => {});
  interval = setInterval(() => { carregar({ logger }).catch(() => {}); }, intervalMs);
  if (typeof interval.unref === 'function') interval.unref();
  return interval;
}

function parar() {
  if (interval) clearInterval(interval);
  interval = null;
}

function getStatus() {
  return { ...status };
}

function listarEfetivos({ lojaId = null, escsecaoId = null, mesRef }) {
  return Object.entries(parametros.CATALOGO).map(([nome, definicao]) => {
    const { valor, origem, registro } = parametros.resolver(nome, { mesRef, lojaId, escsecaoId });
    return { parametro: nome, descricao: definicao.descricao, valor, origem,
      mesIni: registro?.mesIni || null, mesFim: registro?.mesFim || null,
      loja: registro?.loja ?? null, escsecaoId: registro?.escsecaoId ?? null };
  });
}

module.exports = { carregar, iniciar, parar, getStatus, listarEfetivos };
