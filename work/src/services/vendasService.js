// Movimento de vendas (escopo v2, secao 3): carga D-1 da view de vendas para SGN_ESC_VENDA_HORA e leitura
// do movimento projetado da competencia. So dados agregados (loja x dia x hora), sem cliente ou cupom.
const { withConnection, oracledb } = require('../db/oracle');
const { getEnv } = require('../config/env');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { listNationalHolidays } = require('../domain/nationalHolidays');
const parametros = require('../domain/parametros');
const { perfilSemanal, projetarMovimento, somarDias } = require('../../shared/rules/movimento');

const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const SEMANAS_PERFIL = 8;
const MAX_DIAS_CARGA = 400;
let tabelaConfirmada = false;
let tabelaAusenteEm = 0;

function erro(mensagem, statusCode = 422) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  return error;
}

// Nome da view vem do ambiente: so identificador Oracle (opcionalmente SCHEMA.OBJETO), nunca texto livre no SQL.
function nomeFonte(valor = getEnv().vendas?.fonte) {
  const nome = String(valor || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_$#]{0,127}(\.[A-Z][A-Z0-9_$#]{0,127})?$/.test(nome)) {
    throw erro('VENDAS_FONTE invalida: use o nome da view (ou SCHEMA.VIEW).', 500);
  }
  return nome;
}

function dataValida(valor, campo) {
  const texto = String(valor || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto) || Number.isNaN(new Date(`${texto}T12:00:00Z`).getTime())) {
    throw erro(`${campo} invalida (AAAA-MM-DD).`);
  }
  return texto;
}

function diasEntre(de, ate) {
  return Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / 86400000);
}

async function hasTabela(connection) {
  if (tabelaConfirmada) return true;
  if (tabelaAusenteEm && Date.now() - tabelaAusenteEm < 60000) return false;
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_VENDA_HORA'", {}, OPTIONS);
  tabelaConfirmada = Number(result.rows?.[0]?.TOTAL) > 0;
  if (!tabelaConfirmada) tabelaAusenteEm = Date.now();
  return tabelaConfirmada;
}

function filtroLojas(lojas, binds) {
  if (!Array.isArray(lojas) || !lojas.length) return '';
  return `and v.nroempresa in (${[...new Set(lojas.map(Number).filter(Boolean))].map((loja, index) => {
    binds[`loja${index}`] = loja;
    return `:loja${index}`;
  }).join(', ')})`;
}

// Agregado da fonte por loja x dia x hora. A hora pode vir como numero ou texto ("8", "08", "08:00").
function selectFonte(fonte, lojasSql) {
  return `select v.nroempresa as loja, trunc(v.data_movimento) as data,
                 to_number(regexp_substr(to_char(v.hora), '^[0-9]{1,2}')) as hora,
                 sum(nvl(v.qtd_cupons, 0)) as qtde_cupons, sum(nvl(v.qtd_itens, 0)) as qtde_itens,
                 sum(nvl(v.valor_venda, 0)) as valor_venda
            from ${fonte} v
           where v.data_movimento >= to_date(:de, 'YYYY-MM-DD')
             and v.data_movimento < to_date(:ate, 'YYYY-MM-DD') + 1
             ${lojasSql}
           group by v.nroempresa, trunc(v.data_movimento), to_number(regexp_substr(to_char(v.hora), '^[0-9]{1,2}'))`;
}

// Confere se o usuario da aplicacao le a view e quanto tempo leva um dia de uma loja (so leitura).
async function verificarFonte({ lojaId = null, data = null } = {}) {
  const fonte = nomeFonte();
  const dia = data || somarDias(new Date().toISOString().slice(0, 10), -1);
  return withConnection(async (connection) => {
    const inicio = Date.now();
    try {
      const binds = { de: dia, ate: dia };
      const result = await connection.execute(
        `select count(*) as linhas, nvl(sum(qtde_cupons), 0) as cupons from (${selectFonte(fonte, filtroLojas(lojaId ? [lojaId] : null, binds))})`,
        binds, OPTIONS);
      return { fonte, acessivel: true, data: dia, lojaId, linhas: Number(result.rows[0].LINHAS),
        cupons: Number(result.rows[0].CUPONS), ms: Date.now() - inicio };
    } catch (error) {
      return { fonte, acessivel: false, data: dia, lojaId, erro: String(error.message).split('\n')[0], ms: Date.now() - inicio };
    }
  });
}

// Carga idempotente (MERGE) de um intervalo. aplicar = false so conta o que viria da fonte.
async function carregarPeriodo({ de, ate, lojas = null, aplicar = false }) {
  const inicio = dataValida(de, 'Data inicial');
  const fim = dataValida(ate, 'Data final');
  if (fim < inicio) throw erro('A data final deve ser igual ou posterior a inicial.');
  if (diasEntre(inicio, fim) >= MAX_DIAS_CARGA) throw erro(`Carga limitada a ${MAX_DIAS_CARGA} dias por execucao.`);
  const fonte = nomeFonte();
  return withConnection(async (connection) => {
    const binds = { de: inicio, ate: fim };
    const origem = selectFonte(fonte, filtroLojas(lojas, binds));
    if (!aplicar) {
      const previa = await connection.execute(
        `select count(*) as linhas, count(distinct loja) as lojas, count(distinct data) as dias, nvl(sum(qtde_cupons), 0) as cupons
           from (${origem})`, binds, OPTIONS);
      const row = previa.rows[0];
      return { aplicar: false, de: inicio, ate: fim, fonte, linhas: Number(row.LINHAS), lojas: Number(row.LOJAS),
        dias: Number(row.DIAS), cupons: Number(row.CUPONS) };
    }
    if (!(await hasTabela(connection))) throw erro('Vendas indisponiveis: aplique a migration 20261215_vendas.sql.', 503);
    const result = await connection.execute(
      `merge into sgn_esc_venda_hora d
       using (select * from (${origem}) where hora between 0 and 23) s
          on (d.loja = s.loja and d.data = s.data and d.hora = s.hora and d.cod_secao_base is null)
        when matched then update set d.qtde_cupons = s.qtde_cupons, d.qtde_itens = s.qtde_itens,
             d.valor_venda = s.valor_venda, d.dt_hr_carga = sysdate
        when not matched then insert (loja, data, hora, cod_secao_base, qtde_cupons, qtde_itens, valor_venda, dt_hr_carga)
             values (s.loja, s.data, s.hora, null, s.qtde_cupons, s.qtde_itens, s.valor_venda, sysdate)`,
      binds, { autoCommit: true });
    return { aplicar: true, de: inicio, ate: fim, fonte, linhas: result.rowsAffected || 0 };
  });
}

function datasDoPeriodo(inicio, fim) {
  const datas = [];
  for (let data = inicio; data <= fim; data = somarDias(data, 1)) datas.push(data);
  return datas;
}

// Movimento projetado da competencia para a loja. Sem tabela ou sem carga, devolve semDados = true.
async function getMovimento({ lojaId, mesRef, incluirValores = false, hojeIso = new Date().toISOString().slice(0, 10) }) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const datas = datasDoPeriodo(inicio, fim);
  const faixas = parametros.valor('COBERTURA_FAIXAS', { lojaId, mesRef }) || [];
  // Competencia futura: o perfil usa as ultimas semanas ja vendidas.
  const ate = inicio < hojeIso ? inicio : hojeIso;
  const deAnterior = somarDias(inicio, -364);
  const ateAnterior = somarDias(fim, -364);
  const base = { lojaId: Number(lojaId), mesRef, periodo: { inicio, fim }, incluirValores };
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) {
      return { ...base, indisponivel: true, ...projetarMovimento({ datas, faixas, perfil: null }) };
    }
    const linhas = await connection.execute(
      `select to_char(data, 'YYYY-MM-DD') as data, hora, qtde_cupons, qtde_itens, valor_venda
         from sgn_esc_venda_hora
        where loja = :lojaId and cod_secao_base is null
          and ((data >= to_date(:dePerfil, 'YYYY-MM-DD') and data < to_date(:ate, 'YYYY-MM-DD'))
            or (data between to_date(:deAnterior, 'YYYY-MM-DD') and to_date(:ateAnterior, 'YYYY-MM-DD')))`,
      { lojaId: Number(lojaId), dePerfil: somarDias(ate, -7 * SEMANAS_PERFIL), ate, deAnterior, ateAnterior }, OPTIONS);
    const rows = linhas.rows || [];
    const especiais = await connection.execute(
      `select to_char(data, 'YYYY-MM-DD') as data, loja, tipo, fator, descr, ativo
         from sgn_esc_data_especial
        where (loja = :lojaId or loja is null) and ativo = 1
          and data between to_date(:inicio, 'YYYY-MM-DD') and to_date(:fim, 'YYYY-MM-DD')`,
      { lojaId: Number(lojaId), inicio, fim }, OPTIONS);
    const ultima = await connection.execute(
      `select to_char(max(data), 'YYYY-MM-DD') as ultima_data, to_char(max(dt_hr_carga), 'YYYY-MM-DD"T"HH24:MI:SS') as ultima_carga
         from sgn_esc_venda_hora where loja = :lojaId`, { lojaId: Number(lojaId) }, OPTIONS);
    const perfil = perfilSemanal(rows.filter((row) => row.DATA < ate), { ate, semanas: SEMANAS_PERFIL });
    const projecao = projetarMovimento({ datas, faixas, perfil,
      anoAnterior: rows.filter((row) => row.DATA >= deAnterior && row.DATA <= ateAnterior),
      datasEspeciais: (especiais.rows || []).map((row) => ({ ...row, LOJA: row.LOJA === null ? null : Number(row.LOJA) })),
      feriados: listNationalHolidays(inicio, fim), incluirValores });
    return { ...base, ultimaData: ultima.rows?.[0]?.ULTIMA_DATA || null, ultimaCarga: ultima.rows?.[0]?.ULTIMA_CARGA || null,
      perfil: { de: perfil.inicio, ate: perfil.fim }, ...projecao };
  });
}

// Linhas brutas de uma loja num intervalo [de, ate) (perfil, produtividade observada).
async function linhasDaLoja({ lojaId, de, ate }) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) return [];
    const result = await connection.execute(
      `select to_char(data, 'YYYY-MM-DD') as data, hora, qtde_cupons, qtde_itens, valor_venda
         from sgn_esc_venda_hora
        where loja = :lojaId and cod_secao_base is null
          and data >= to_date(:de, 'YYYY-MM-DD') and data < to_date(:ate, 'YYYY-MM-DD')`,
      { lojaId: Number(lojaId), de, ate }, OPTIONS);
    return result.rows || [];
  });
}

// Perfil de 8 semanas da loja ate a data (exclusiva), para a sugestao de minimo.
async function perfilDaLoja({ lojaId, ate }) {
  const linhas = await linhasDaLoja({ lojaId, de: somarDias(ate, -7 * SEMANAS_PERFIL), ate });
  return perfilSemanal(linhas, { ate, semanas: SEMANAS_PERFIL });
}

const TIPOS_DATA_ESPECIAL = ['FERIADO', 'VESPERA', 'PAGAMENTO', 'PROMOCAO', 'OUTRO'];

async function tabelaDatasEspeciais(connection) {
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_DATA_ESPECIAL'", {}, OPTIONS);
  if (!Number(result.rows?.[0]?.TOTAL)) throw erro('Datas especiais indisponiveis: aplique a migration 20261215_vendas.sql.', 503);
}

// Datas especiais vigentes da loja (e as gerais, loja nula) num intervalo.
async function listarDatasEspeciais({ lojaId, de, ate }) {
  return withConnection(async (connection) => {
    await tabelaDatasEspeciais(connection);
    const result = await connection.execute(
      `select data_especial_id, loja, to_char(data, 'YYYY-MM-DD') as data, tipo, fator, descr, usuario_alter
         from sgn_esc_data_especial
        where (loja = :lojaId or loja is null) and ativo = 1
          and data between to_date(:de, 'YYYY-MM-DD') and to_date(:ate, 'YYYY-MM-DD')
        order by data, loja nulls first, tipo`,
      { lojaId: Number(lojaId), de, ate }, OPTIONS);
    return (result.rows || []).map((row) => ({ id: Number(row.DATA_ESPECIAL_ID), loja: row.LOJA === null ? null : Number(row.LOJA),
      data: row.DATA, tipo: row.TIPO, fator: Number(row.FATOR), descr: row.DESCR || null, usuario: row.USUARIO_ALTER || null }));
  });
}

// Grava (ou reativa) a data especial; loja null = vale para todas as lojas.
async function salvarDataEspecial({ lojaId = null, data, tipo, fator = 1, descr = null, usuario }) {
  dataValida(data, 'Data');
  if (!TIPOS_DATA_ESPECIAL.includes(tipo)) throw erro('Tipo de data especial invalido.');
  if (!(Number(fator) > 0 && Number(fator) <= 10)) throw erro('Fator deve ficar entre 0 e 10.');
  return withConnection(async (connection) => {
    await tabelaDatasEspeciais(connection);
    await connection.execute(
      `merge into sgn_esc_data_especial d
       using (select :lojaId as loja, to_date(:data, 'YYYY-MM-DD') as data, :tipo as tipo from dual) s
          on (nvl(d.loja, 0) = nvl(s.loja, 0) and d.data = s.data and d.tipo = s.tipo)
        when matched then update set d.fator = :fator, d.descr = :descr, d.ativo = 1, d.usuario_alter = :usuario, d.dt_hr_alter = sysdate
        when not matched then insert (data_especial_id, loja, data, tipo, fator, descr, ativo, usuario_alter)
             values (sgn_esc_data_especial_seq.nextval, s.loja, s.data, s.tipo, :fator, :descr, 1, :usuario)`,
      { lojaId: lojaId === null ? null : Number(lojaId), data, tipo, fator: Number(fator),
        descr: descr ? String(descr).slice(0, 100) : null, usuario: String(usuario || '').slice(0, 60) },
      { autoCommit: true });
    return { lojaId, data, tipo, fator: Number(fator), descr };
  });
}

// Desativa (nao apaga) a data especial; autorizar(loja) confere o escopo antes e lanca erro se nao puder.
async function desativarDataEspecial({ id, usuario, autorizar }) {
  return withConnection(async (connection) => {
    await tabelaDatasEspeciais(connection);
    const atual = await connection.execute('select loja from sgn_esc_data_especial where data_especial_id = :id', { id }, OPTIONS);
    if (!atual.rows?.length) throw erro('Data especial nao encontrada.', 404);
    const loja = atual.rows[0].LOJA === null ? null : Number(atual.rows[0].LOJA);
    await autorizar(loja);
    await connection.execute(
      `update sgn_esc_data_especial set ativo = 0, usuario_alter = :usuario, dt_hr_alter = sysdate
        where data_especial_id = :id`, { id, usuario: String(usuario || '').slice(0, 60) }, { autoCommit: true });
    return { id, loja };
  });
}

// Carga diaria: recarrega os ultimos dias (a fonte pode corrigir o dia anterior) uma vez por dia na hora configurada.
function startVendasScheduler(env = getEnv(), { logger = console, carregar = carregarPeriodo } = {}) {
  const cfg = env.vendas || {};
  if (!cfg.cargaEnabled) return null;
  let ultimaData = '';
  let rodando = false;
  const tick = async () => {
    const agora = new Date();
    const hoje = agora.toLocaleDateString('sv-SE');
    if (rodando || ultimaData === hoje || agora.getHours() !== cfg.cargaHora) return;
    rodando = true;
    ultimaData = hoje;
    try {
      // Um dia por consulta: a view nao escala para periodos longos da rede inteira.
      let linhas = 0;
      for (let dias = cfg.cargaDias; dias >= 1; dias -= 1) {
        const dia = somarDias(hoje, -dias);
        linhas += (await carregar({ de: dia, ate: dia, aplicar: true })).linhas || 0;
      }
      logger.log(JSON.stringify({ event: 'vendas_carga_concluida', de: somarDias(hoje, -cfg.cargaDias), ate: somarDias(hoje, -1), linhas }));
    } catch (error) {
      logger.error(JSON.stringify({ event: 'vendas_carga_falhou', message: error.message }));
    } finally {
      rodando = false;
    }
  };
  const interval = setInterval(tick, 60 * 1000);
  interval.unref?.();
  tick();
  return interval;
}

module.exports = { verificarFonte, carregarPeriodo, getMovimento, startVendasScheduler, linhasDaLoja, perfilDaLoja,
  listarDatasEspeciais, salvarDataEspecial, desativarDataEspecial, TIPOS_DATA_ESPECIAL,
  SEMANAS_PERFIL,
  _private: { nomeFonte, selectFonte, dataValida } };
