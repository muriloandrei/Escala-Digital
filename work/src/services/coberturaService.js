// Cobertura da loja (escopo v2, secao 3.6) e cadastro do minimo manual (SGN_ESC_COBERTURA_MIN).
const { withConnection, oracledb } = require('../db/oracle');
const escalaService = require('./escalaService');
const parametros = require('../domain/parametros');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { calcularCobertura, codSecaoBase } = require('../../shared/rules/cobertura');
const { necessidadePorMeta } = require('../../shared/rules/movimento');

const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };
let tabelaConfirmada = false;
let tabelaAusenteEm = 0;

async function hasTabela(connection) {
  if (tabelaConfirmada) return true;
  if (tabelaAusenteEm && Date.now() - tabelaAusenteEm < 60000) return false;
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_COBERTURA_MIN'", {}, OPTIONS);
  tabelaConfirmada = Number(result.rows?.[0]?.TOTAL) > 0;
  if (!tabelaConfirmada) tabelaAusenteEm = Date.now();
  return tabelaConfirmada;
}

function erro(mensagem, statusCode) {
  const error = new Error(mensagem);
  error.statusCode = statusCode;
  return error;
}

function datasDoPeriodo(mesRef) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const datas = [];
  const atual = new Date(`${inicio}T12:00:00Z`);
  const ultima = new Date(`${fim}T12:00:00Z`);
  while (atual <= ultima && datas.length < 42) {
    datas.push(atual.toISOString().slice(0, 10));
    atual.setUTCDate(atual.getUTCDate() + 1);
  }
  return { inicio, fim, datas };
}

function mesAtualIso(hoje = new Date()) {
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-01`;
}

// Minimo vigente na competencia: por secao base, dia da semana e faixa, vale a linha que comecou por ultimo.
async function listarMinimosComConnection(connection, { lojaId, mesRef }) {
  if (!(await hasTabela(connection))) return null;
  const result = await connection.execute(
    `select cod_secao_base, dia_semana, hora_ini, hora_fim, qtde_min, origem,
            to_char(mes_ini, 'YYYY-MM-DD') as mes_ini, to_char(mes_fim, 'YYYY-MM-DD') as mes_fim
       from sgn_esc_cobertura_min
      where loja = :lojaId and mes_ini <= to_date(:mesRef, 'YYYY-MM-DD')
        and (mes_fim is null or mes_fim >= to_date(:mesRef, 'YYYY-MM-DD'))
      order by cod_secao_base, dia_semana, hora_ini, mes_ini desc`,
    { lojaId: Number(lojaId), mesRef }, OPTIONS);
  const vistos = new Set();
  return (result.rows || []).filter((row) => {
    const chave = `${row.COD_SECAO_BASE}|${row.DIA_SEMANA}|${row.HORA_INI}`;
    if (vistos.has(chave)) return false;
    vistos.add(chave);
    return true;
  }).map((row) => ({ ...row, DIA_SEMANA: Number(row.DIA_SEMANA), HORA_INI: Number(row.HORA_INI),
    HORA_FIM: Number(row.HORA_FIM), QTDE_MIN: Number(row.QTDE_MIN) }));
}

async function listarMinimos({ lojaId, mesRef }) {
  return withConnection((connection) => listarMinimosComConnection(connection, { lojaId, mesRef }));
}

function faixasDaLoja({ lojaId, mesRef }) {
  return parametros.valor('COBERTURA_FAIXAS', { lojaId, mesRef }) || [];
}

// Necessidade por vendas (etapa 4, parte 2): para cada secao com meta, pessoas = pico por hora da faixa / meta.
// So com o recurso VENDAS na loja e movimento carregado; sem isso, a necessidade e so o minimo cadastrado.
async function necessidadesPorVendas({ lojaId, mesRef, bases }) {
  const produtividadeService = require('./produtividadeService');
  const vendasService = require('./vendasService');
  const metas = (await produtividadeService.listarMetas({ lojaId, mesRef }))
    .filter((meta) => !bases || bases.has(meta.codSecaoBase));
  if (!metas.length) return { metas, necessidades: [], movimentoAtivo: false };
  const movimento = await vendasService.getMovimento({ lojaId, mesRef, incluirValores: true });
  if (movimento.semDados) return { metas, necessidades: [], movimentoAtivo: false };
  const necessidades = [];
  for (const meta of metas) {
    for (const dia of movimento.dias) {
      for (const faixa of dia.faixas) {
        const pessoas = necessidadePorMeta(faixa.picoHora, meta.meta);
        if (pessoas !== null) necessidades.push({ COD_SECAO_BASE: meta.codSecaoBase, data: dia.data,
          horaIni: faixa.horaIni, horaFim: faixa.horaFim, pessoas, indice: faixa.indice });
      }
    }
  }
  return { metas, necessidades, movimentoAtivo: true };
}

// Cobertura sobre uma escala ja lida (a tela v2 da escala reaproveita a mesma leitura).
async function coberturaDaEscala({ lojaId, mesRef, escala, secoes, usarVendas = false }) {
  const minimos = await listarMinimos({ lojaId, mesRef });
  const periodo = datasDoPeriodo(mesRef);
  const bases = new Set(secoes.map((secao) => codSecaoBase(secao.COD_SECAO)));
  const vendas = usarVendas ? await necessidadesPorVendas({ lojaId, mesRef, bases })
    .catch((error) => {
      console.warn(JSON.stringify({ event: 'cobertura_vendas_falhou', lojaId, mesRef, message: error.message }));
      return { metas: [], necessidades: [], movimentoAtivo: false };
    }) : { metas: [], necessidades: [], movimentoAtivo: false };
  const resultado = calcularCobertura({
    dias: escala.dias || [], secoes, datas: periodo.datas, faixas: faixasDaLoja({ lojaId, mesRef }), minimos: minimos || [],
    necessidades: vendas.necessidades
  });
  return { periodo, minimos, resultado, ...vendas };
}

async function getCobertura({ lojaId, mesRef, secoesPermitidas = null, usarVendas = false }) {
  const escala = await escalaService.getEscalaMensal({ lojaId, mesRef, secoesPermitidas, reconciliar: false });
  const permitidas = secoesPermitidas ? new Set(secoesPermitidas.map(Number)) : null;
  const secoes = (escala.secoes || []).filter((secao) => !permitidas || permitidas.has(Number(secao.ESCSECAO_ID)))
    .sort((a, b) => String(a.COD_SECAO || '').localeCompare(String(b.COD_SECAO || '')));
  const { periodo, minimos, resultado, metas, movimentoAtivo } = await coberturaDaEscala({ lojaId, mesRef, escala, secoes, usarVendas });
  return {
    lojaId: Number(lojaId),
    mesRef,
    periodo: { inicio: periodo.inicio, fim: periodo.fim },
    escalaGerada: escala.revisao !== null && escala.revisao !== undefined,
    oficializada: Number(escala.oficializada || 0) === 1,
    minimoDisponivel: minimos !== null,
    semDadosMovimento: !movimentoAtivo,
    metas,
    modo: parametros.valor('COBERTURA_MODO', { lojaId, mesRef }),
    ...resultado
  };
}

// Grava o minimo de uma secao a partir de uma competencia: fecha o que vinha antes e substitui o que
// comecava nela. Item sem quantidade = sem minimo naquela faixa. Competencia passada nao muda.
async function salvarMinimoSecao({ lojaId, mesRef, codSecao, itens, usuario, hoje = new Date() }) {
  if (mesRef < mesAtualIso(hoje)) throw erro('O minimo so pode ser alterado a partir da competencia atual.', 422);
  const faixas = faixasDaLoja({ lojaId, mesRef });
  const validas = new Set(faixas.map(([ini, fim]) => `${ini}|${fim}`));
  const base = codSecaoBase(codSecao);
  if (!base) throw erro('Secao invalida.', 422);
  const chaves = new Set();
  for (const item of itens) {
    if (!validas.has(`${item.horaIni}|${item.horaFim}`)) throw erro(`Faixa ${item.horaIni}-${item.horaFim} fora das faixas da loja.`, 422);
    const chave = `${item.diaSemana}|${item.horaIni}`;
    if (chaves.has(chave)) throw erro('Faixa repetida no mesmo dia.', 422);
    chaves.add(chave);
  }
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw erro('Cobertura minima indisponivel: aplique a migration 20261211_v2_piloto_cobertura.sql.', 503);
    const binds = { lojaId: Number(lojaId), base, mesRef };
    try {
      await connection.execute(
        `update sgn_esc_cobertura_min
            set mes_fim = add_months(to_date(:mesRef, 'YYYY-MM-DD'), -1), dt_hr_alter = sysdate
          where loja = :lojaId and cod_secao_base = :base
            and mes_ini < to_date(:mesRef, 'YYYY-MM-DD')
            and (mes_fim is null or mes_fim >= to_date(:mesRef, 'YYYY-MM-DD'))`,
        binds, { autoCommit: false });
      await connection.execute(
        `delete from sgn_esc_cobertura_min
          where loja = :lojaId and cod_secao_base = :base and mes_ini = to_date(:mesRef, 'YYYY-MM-DD')`,
        binds, { autoCommit: false });
      for (const item of itens.filter((linha) => linha.qtdeMin !== null && linha.qtdeMin !== undefined)) {
        await connection.execute(
          `insert into sgn_esc_cobertura_min
             (cobmin_id, loja, cod_secao_base, dia_semana, hora_ini, hora_fim, qtde_min, origem, mes_ini, usuario_alter)
           values (sgn_esc_cobertura_min_seq.nextval, :lojaId, :base, :diaSemana, :horaIni, :horaFim, :qtdeMin,
                   'MANUAL', to_date(:mesRef, 'YYYY-MM-DD'), :usuario)`,
          { ...binds, diaSemana: item.diaSemana, horaIni: item.horaIni, horaFim: item.horaFim,
            qtdeMin: item.qtdeMin, usuario: String(usuario || '').slice(0, 60) },
          { autoCommit: false });
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    return (await listarMinimosComConnection(connection, { lojaId, mesRef })).filter((row) => row.COD_SECAO_BASE === base);
  });
}

module.exports = {
  coberturaDaEscala, getCobertura, listarMinimos, salvarMinimoSecao, faixasDaLoja, _private: { datasDoPeriodo, mesAtualIso } };
