// Meta de produtividade por loja e secao (escopo v2, secao 3.2, SGN_ESC_PRODUTIVIDADE): converte movimento de
// vendas em pessoas. A meta e definida pela Operacao; o sistema sugere a partir da produtividade real.
const { withConnection, oracledb } = require('../db/oracle');
const catalogService = require('./catalogService');
const escalaService = require('./escalaService');
const vendasService = require('./vendasService');
const parametros = require('../domain/parametros');
const { codSecaoBase, intervalosPresenca } = require('../../shared/rules/cobertura');
const { produtividadeObservada, sugerirMinimos, somarDias } = require('../../shared/rules/movimento');

const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const UNIDADE = 'CUPONS_HORA';
let tabelaConfirmada = false;
let tabelaAusenteEm = 0;

function erro(mensagem, statusCode = 422) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  return error;
}

async function hasTabela(connection) {
  if (tabelaConfirmada) return true;
  if (tabelaAusenteEm && Date.now() - tabelaAusenteEm < 60000) return false;
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_PRODUTIVIDADE'", {}, OPTIONS);
  tabelaConfirmada = Number(result.rows?.[0]?.TOTAL) > 0;
  if (!tabelaConfirmada) tabelaAusenteEm = Date.now();
  return tabelaConfirmada;
}

function mesAtualIso(hoje = new Date()) {
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-01`;
}

// Metas vigentes na competencia, uma por secao base (a de inicio mais recente). Sem tabela: lista vazia.
async function listarMetas({ lojaId, mesRef }) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) return [];
    const result = await connection.execute(
      `select cod_secao_base, meta_por_pessoa, to_char(mes_ini, 'YYYY-MM-DD') as mes_ini, usuario_alter
         from sgn_esc_produtividade
        where loja = :lojaId and unidade = :unidade
          and mes_ini <= to_date(:mesRef, 'YYYY-MM-DD')
          and (mes_fim is null or mes_fim >= to_date(:mesRef, 'YYYY-MM-DD'))
        order by cod_secao_base, mes_ini desc`,
      { lojaId: Number(lojaId), unidade: UNIDADE, mesRef }, OPTIONS);
    const vistas = new Set();
    return (result.rows || []).filter((row) => !vistas.has(row.COD_SECAO_BASE) && vistas.add(row.COD_SECAO_BASE))
      .map((row) => ({ codSecaoBase: row.COD_SECAO_BASE, meta: Number(row.META_POR_PESSOA), mesIni: row.MES_INI,
        usuario: row.USUARIO_ALTER || null }));
  });
}

// Grava a meta a partir de uma competencia (fecha a anterior); meta null remove a partir dela.
async function salvarMeta({ lojaId, mesRef, codSecao, meta, usuario, hoje = new Date() }) {
  if (mesRef < mesAtualIso(hoje)) throw erro('A meta so pode ser alterada a partir da competencia atual.');
  const base = codSecaoBase(codSecao);
  if (!base) throw erro('Secao invalida.');
  if (meta !== null && !(Number(meta) > 0 && Number(meta) <= 1000)) throw erro('Meta por pessoa deve ficar entre 0 e 1000 cupons por hora.');
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw erro('Metas indisponiveis: aplique a migration 20261216_produtividade.sql.', 503);
    const binds = { lojaId: Number(lojaId), base, unidade: UNIDADE, mesRef };
    try {
      await connection.execute(
        `update sgn_esc_produtividade set mes_fim = add_months(to_date(:mesRef, 'YYYY-MM-DD'), -1), dt_hr_alter = sysdate
          where loja = :lojaId and cod_secao_base = :base and unidade = :unidade
            and mes_ini < to_date(:mesRef, 'YYYY-MM-DD')
            and (mes_fim is null or mes_fim >= to_date(:mesRef, 'YYYY-MM-DD'))`, binds, { autoCommit: false });
      await connection.execute(
        `delete from sgn_esc_produtividade
          where loja = :lojaId and cod_secao_base = :base and unidade = :unidade and mes_ini = to_date(:mesRef, 'YYYY-MM-DD')`,
        binds, { autoCommit: false });
      if (meta !== null) {
        await connection.execute(
          `insert into sgn_esc_produtividade (produtividade_id, loja, cod_secao_base, unidade, meta_por_pessoa, mes_ini, usuario_alter)
           values (sgn_esc_produtividade_seq.nextval, :lojaId, :base, :unidade, :meta, to_date(:mesRef, 'YYYY-MM-DD'), :usuario)`,
          { ...binds, meta: Number(meta), usuario: String(usuario || '').slice(0, 60) }, { autoCommit: false });
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    return { codSecaoBase: base, meta: meta === null ? null : Number(meta), mesIni: mesRef };
  });
}

// Pessoas presentes no meio de cada hora (data|hora -> quantidade), so TRB sem ausencia.
function presencasPorHora(dias) {
  const porData = new Map();
  for (const dia of dias) {
    const data = String(dia.DT || dia.dt || '').slice(0, 10);
    if (!data) continue;
    const intervalos = intervalosPresenca(dia);
    if (!intervalos.length) continue;
    if (!porData.has(data)) porData.set(data, []);
    porData.get(data).push(intervalos);
  }
  const presencas = {};
  for (const [data, pessoas] of porData) {
    for (let hora = 0; hora < 24; hora += 1) {
      const meio = hora * 60 + 30;
      const total = pessoas.filter((intervalos) => intervalos.some(([a, b]) => a <= meio && b > meio)).length;
      if (total) presencas[`${data}|${hora}`] = total;
    }
  }
  return presencas;
}

// Competencias que podem conter dias do intervalo (a do mes anterior cobre os primeiros dias do mes).
function competenciasEntre(de, ate) {
  const meses = [];
  const cursor = new Date(`${de.slice(0, 7)}-01T12:00:00Z`);
  cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  while (cursor.toISOString().slice(0, 7) <= ate.slice(0, 7)) {
    meses.push(`${cursor.toISOString().slice(0, 7)}-01`);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return meses;
}

// Produtividade real da secao nas ultimas 8 semanas: cupons da loja por hora / pessoas da secao presentes.
async function produtividadeDaSecao({ lojaId, codSecao, hojeIso = new Date().toISOString().slice(0, 10), mesRef = null }) {
  const base = codSecaoBase(codSecao);
  const ate = hojeIso;
  const de = somarDias(ate, -7 * vendasService.SEMANAS_PERFIL);
  const secoes = (await catalogService.listSecoesByLoja(lojaId))
    .filter((secao) => codSecaoBase(secao.COD_SECAO) === base).map((secao) => Number(secao.ESCSECAO_ID)).filter(Boolean);
  if (!secoes.length) throw erro('Secao nao encontrada na loja.', 404);
  const dias = [];
  for (const competencia of competenciasEntre(de, ate)) {
    const escala = await escalaService.getEscalaMensal({ lojaId, mesRef: competencia, secoesPermitidas: secoes, reconciliar: false });
    for (const dia of escala.dias || []) {
      const data = String(dia.DT || '').slice(0, 10);
      if (data >= de && data < ate && secoes.includes(Number(dia.ESCSECAO_ID))) dias.push(dia);
    }
  }
  const vendas = await vendasService.linhasDaLoja({ lojaId, de, ate });
  const faixas = parametros.valor('COBERTURA_FAIXAS', { lojaId, mesRef: mesRef || `${ate.slice(0, 7)}-01` }) || [];
  return { lojaId: Number(lojaId), codSecaoBase: base, de, ate,
    diasEscala: new Set(dias.map((dia) => String(dia.DT).slice(0, 10))).size,
    ...produtividadeObservada({ vendas, presencas: presencasPorHora(dias), faixas }) };
}

// Minimo sugerido por dia da semana x faixa a partir do perfil de vendas e da meta (informada ou vigente).
async function sugestaoMinimos({ lojaId, mesRef, codSecao, meta = null, hojeIso = new Date().toISOString().slice(0, 10) }) {
  const base = codSecaoBase(codSecao);
  const metaUsada = meta ?? (await listarMetas({ lojaId, mesRef })).find((item) => item.codSecaoBase === base)?.meta ?? null;
  if (!metaUsada) throw erro('Cadastre a meta por pessoa da secao antes de pedir a sugestao.');
  const perfil = await vendasService.perfilDaLoja({ lojaId, ate: hojeIso });
  if (!Object.keys(perfil.porDiaHora).length) throw erro('Sem dados de vendas carregados para a loja.');
  const faixas = parametros.valor('COBERTURA_FAIXAS', { lojaId, mesRef }) || [];
  return { codSecaoBase: base, meta: metaUsada, perfil: { de: perfil.inicio, ate: perfil.fim },
    itens: sugerirMinimos({ perfil, faixas, meta: metaUsada }) };
}

module.exports = { listarMetas, salvarMeta, produtividadeDaSecao, sugestaoMinimos,
  _private: { presencasPorHora, competenciasEntre } };
