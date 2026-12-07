const { withConnection, oracledb } = require('../db/oracle');
const accessService = require('./accessService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { activeSectionSql, eligibleManagementEmployeeSql } = require('../domain/sectionRollout');
const { selectProgressSections } = require('./officializationService');
const { statusPermiteEscalaSql } = require('../domain/employeeStatus');

// Momentos da escala, do menos ao mais avancado.
const ETAPAS = ['NAO_INICIADA', 'INICIADA', 'EM_ANDAMENTO', 'PREENCHIDA', 'OFICIALIZADA'];

// Universo de cada secao na competencia:
// - funcionarios com a revisao ativa mais recente da competencia, na secao atual do cadastro
//   (como a tela de oficializacao); demitidos ou de outra loja ficam na secao da escala;
// - funcionarios ativos de secao ainda nao liberada no mes (nenhuma escala gravada nela), para
//   mostrar a secao como nao iniciada. Em secao ja liberada, quem ficou sem escala nao tinha dias
//   elegiveis na liberacao (afastamento, suspensao) e nao entra na conta.
// Dia preenchido = dia gravado dentro do periodo operacional (ausencias contam, pois ja estao definidas).
// Dia esperado = dias do periodo operacional entre admissao e demissao do funcionario.
const SQL = `with revisoes as (
  select p.escprog_id, p.loja, p.escfunc_id, p.escsecao_id, nvl(p.oficializada, 0) as oficializada,
         row_number() over (
           partition by p.loja, p.escfunc_id
           order by p.revisao desc, p.escprog_id desc
         ) as rn
    from sgn_esc_prog p
   where nvl(p.ativa, 1) = 1
     and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
     and (:loja is null or p.loja = :loja)
     /*LOJAS_PROG*/
), atuais as (
  select * from revisoes where rn = 1
), dias as (
  select a.escprog_id,
         count(d.escprogdia_id) as dias_gravados,
         sum(case when upper(trim(d.programacao)) = 'TRB' then 1 else 0 end) as dias_trabalho
    from atuais a
    join sgn_esc_prog_dia d on d.escprog_id = a.escprog_id
   where d.dt between to_date(:inicio, 'YYYY-MM-DD') and to_date(:fim, 'YYYY-MM-DD')
   group by a.escprog_id
), pessoas as (
  select a.loja,
         case when f.loja = a.loja and f.dt_demiss is null
                and ${statusPermiteEscalaSql('f.status')}
              then f.escsecao_id else a.escsecao_id end as escsecao_id,
         case when f.loja = a.loja and f.dt_demiss is null
                and ${statusPermiteEscalaSql('f.status')}
              then f.escsubsecao_id end as escsubsecao_id,
         a.escfunc_id, a.oficializada, 1 as com_escala,
         nvl(dd.dias_gravados, 0) as dias_gravados, nvl(dd.dias_trabalho, 0) as dias_trabalho,
         f.dt_admiss, f.dt_demiss
    from atuais a
    left join dias dd on dd.escprog_id = a.escprog_id
    left join sgn_esc_funcionario f on f.escfunc_id = a.escfunc_id
  union all
  select f.loja, f.escsecao_id, f.escsubsecao_id, f.escfunc_id, 0, 0, 0, 0, f.dt_admiss, f.dt_demiss
    from sgn_esc_funcionario f
    join sgn_esc_secao s on s.escsecao_id = f.escsecao_id
                        and s.codfilial = f.loja
                        and s.codcoligada = f.codcoligada
    left join sgn_esc_funcao fu on fu.escfuncao_id = f.escfuncao_id
   where f.dt_demiss is null
     and ${statusPermiteEscalaSql('f.status')}
     and (f.dt_admiss is null or trunc(f.dt_admiss) <= to_date(:fim, 'YYYY-MM-DD'))
     and (:loja is null or f.loja = :loja)
     /*LOJAS_FUNC*/
     and ${activeSectionSql('s', 'f.loja')}
     and ${eligibleManagementEmployeeSql('s', 'fu', 'f.loja')}
     and not exists (select 1 from atuais a where a.loja = f.loja and a.escfunc_id = f.escfunc_id)
     and not exists (select 1 from atuais a where a.loja = f.loja and a.escsecao_id = f.escsecao_id)
), base as (
  select p.*,
         greatest(0, least(to_date(:fim, 'YYYY-MM-DD'), nvl(trunc(p.dt_demiss), to_date(:fim, 'YYYY-MM-DD')))
           - greatest(to_date(:inicio, 'YYYY-MM-DD'), nvl(trunc(p.dt_admiss), to_date(:inicio, 'YYYY-MM-DD'))) + 1) as dias_esperados,
         case when upper(trim(sub.descr)) = 'PORTEIRO' then 1 else 0 end as porteiro_sub
    from pessoas p
    left join sgn_esc_subsecao sub on sub.escsubsecao_id = p.escsubsecao_id and sub.escsecao_id = p.escsecao_id
)
select b.loja,
       b.escsecao_id,
       b.porteiro_sub,
       s.cod_secao,
       trim(replace(replace(s.descr, chr(13), ''), chr(10), '')) as secao,
       count(*) as funcionarios,
       sum(b.com_escala) as funcionarios_com_escala,
       sum(case when b.com_escala = 1 and b.oficializada = 1 then 1 else 0 end) as funcionarios_oficializados,
       sum(least(b.dias_gravados, b.dias_esperados)) as dias_preenchidos,
       sum(b.dias_esperados) as dias_esperados,
       sum(b.dias_trabalho) as dias_trabalho,
       max(nvl(l.todas_secoes_habilitadas, 0)) as todas_secoes_habilitadas
  from base b
  left join sgn_esc_secao s on s.escsecao_id = b.escsecao_id
  left join sgn_esc_loja l on l.loja = b.loja
 where (b.dias_esperados > 0 or b.dias_gravados > 0)
   /*SECOES_PERMITIDAS*/
 group by b.loja, b.escsecao_id, b.porteiro_sub, s.cod_secao, s.descr
 order by b.loja, s.cod_secao`;

function inClause(field, values, binds, prefix) {
  const unique = [...new Set((values || []).map(Number).filter(Number.isInteger))];
  if (!unique.length) return 'and 1 = 0';
  return `and ${field} in (${unique.map((value, index) => {
    const key = `${prefix}${index}`;
    binds[key] = value;
    return `:${key}`;
  }).join(', ')})`;
}

function buildQuery({ mes, loja }, requestUser, sectionIds) {
  const mesRef = `${mes}-01`;
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const binds = { mesRef, inicio, fim, loja: loja ?? null };
  const stores = accessService.isGlobalStoreAccessUser(requestUser) ? null : (requestUser?.lojas || []);
  const progStores = stores === null ? '' : inClause('p.loja', stores, binds, 'lojaPermitida');
  const funcStores = stores === null ? '' : progStores.replace('p.loja', 'f.loja');
  const sectionFilter = sectionIds === null ? '' : inClause('b.escsecao_id', sectionIds, binds, 'secaoPermitida');
  return {
    sql: SQL.replace('/*LOJAS_PROG*/', progStores)
      .replace('/*LOJAS_FUNC*/', funcStores)
      .replace('/*SECOES_PERMITIDAS*/', sectionFilter),
    binds,
    periodo: { inicio, fim }
  };
}

function percent(part, total) {
  if (!total) return 0;
  return Math.min(100, Math.round(1000 * part / total) / 10);
}

function sectionStage({ funcionarios, funcionariosOficializados, diasPreenchidos, diasEsperados, diasTrabalho }) {
  if (funcionarios > 0 && funcionariosOficializados === funcionarios) return 'OFICIALIZADA';
  if (diasEsperados > 0 && diasPreenchidos >= diasEsperados) return 'PREENCHIDA';
  // Liberacao mensal grava so ausencias e dias fixos: sem nenhum dia de trabalho, ninguem gerou a escala.
  if (!diasPreenchidos || !diasTrabalho) return 'NAO_INICIADA';
  return percent(diasPreenchidos, diasEsperados) < 50 ? 'INICIADA' : 'EM_ANDAMENTO';
}

function storeStage(secoes, percentualPreenchimento) {
  if (!secoes.length) return 'NAO_INICIADA';
  if (secoes.every((secao) => secao.etapa === 'OFICIALIZADA')) return 'OFICIALIZADA';
  if (secoes.every((secao) => ['PREENCHIDA', 'OFICIALIZADA'].includes(secao.etapa))) return 'PREENCHIDA';
  if (secoes.every((secao) => secao.etapa === 'NAO_INICIADA')) return 'NAO_INICIADA';
  return percentualPreenchimento < 50 ? 'INICIADA' : 'EM_ANDAMENTO';
}

function mapSection(row) {
  const secao = {
    escsecaoId: Number(row.ESCSECAO_ID),
    chave: String(row.ESCSECAO_ID),
    codSecao: row.COD_SECAO || '',
    secao: row.SECAO || 'Secao nao cadastrada',
    funcionarios: Number(row.FUNCIONARIOS || 0),
    funcionariosComEscala: Number(row.FUNCIONARIOS_COM_ESCALA || 0),
    funcionariosOficializados: Number(row.FUNCIONARIOS_OFICIALIZADOS || 0),
    diasPreenchidos: Number(row.DIAS_PREENCHIDOS || 0),
    diasEsperados: Number(row.DIAS_ESPERADOS || 0),
    diasTrabalho: Number(row.DIAS_TRABALHO || 0)
  };
  return {
    ...secao,
    percentualPreenchimento: percent(secao.diasPreenchidos, secao.diasEsperados),
    etapa: sectionStage(secao)
  };
}

const SECAO_SOMAVEL = ['funcionarios', 'funcionariosComEscala', 'funcionariosOficializados',
  'diasPreenchidos', 'diasEsperados', 'diasTrabalho'];

// Mesmo escopo da tela de progresso/oficializacao: sem "Todas as secoes" liberado,
// so as secoes operacionais (frente de caixa, servico ao cliente, transporte, portaria).
function inReleasedScope(row) {
  return selectProgressSections([{ COD_SECAO: row.COD_SECAO || '', DESCR: row.SECAO || '' }],
    Number(row.LOJA), Number(row.TODAS_SECOES_HABILITADAS) === 1).length > 0;
}

// Porteiro e uma secao propria no acompanhamento: a secao xxx.02.012 soma quem esta na
// subsecao "Porteiro" da Frente de Caixa (para onde o cadastro moveu os porteiros desde 15/10).
function somar(destino, origem) {
  const total = { ...destino };
  SECAO_SOMAVEL.forEach((campo) => { total[campo] = destino[campo] + origem[campo]; });
  return { ...total, percentualPreenchimento: percent(total.diasPreenchidos, total.diasEsperados), etapa: sectionStage(total) };
}

function separarPortaria(secoes, porteirosSubsecao) {
  if (!porteirosSubsecao.length) return secoes;
  const resultado = [...secoes];
  for (const porteiro of porteirosSubsecao) {
    const prefixo = porteiro.codSecao.trim().replace(/[.]02[.]002$/, '');
    const indice = resultado.findIndex((secao) => secao.codSecao.trim() === `${prefixo}.02.012`);
    if (indice >= 0) resultado[indice] = somar(resultado[indice], porteiro);
    else resultado.push({ ...porteiro, chave: `${porteiro.escsecaoId}-porteiro`, secao: 'Porteiro' });
  }
  return resultado.sort((x, y) => x.codSecao.localeCompare(y.codSecao) || x.secao.localeCompare(y.secao));
}

function aggregateRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!inReleasedScope(row)) continue;
    const loja = Number(row.LOJA);
    if (!groups.has(loja)) groups.set(loja, { secoes: [], porteiros: [] });
    const porteiroSubsecao = Number(row.PORTEIRO_SUB) === 1 && /[.]02[.]002$/.test(String(row.COD_SECAO || '').trim());
    const destino = groups.get(loja)[porteiroSubsecao ? 'porteiros' : 'secoes'];
    const secao = mapSection(row);
    const existente = destino.findIndex((item) => item.escsecaoId === secao.escsecaoId);
    if (existente >= 0) destino[existente] = somar(destino[existente], secao);
    else destino.push(secao);
  }
  return [...groups.entries()].map(([loja, grupo]) => {
    const secoes = separarPortaria(grupo.secoes, grupo.porteiros);
    const sum = (field) => secoes.reduce((total, secao) => total + secao[field], 0);
    const diasPreenchidos = sum('diasPreenchidos');
    const diasEsperados = sum('diasEsperados');
    const percentualPreenchimento = percent(diasPreenchidos, diasEsperados);
    const secoesPreenchidas = secoes.filter((secao) => ['PREENCHIDA', 'OFICIALIZADA'].includes(secao.etapa)).length;
    const porEtapa = Object.fromEntries(ETAPAS.map((etapa) => [etapa, secoes.filter((secao) => secao.etapa === etapa).length]));
    return {
      loja,
      etapa: storeStage(secoes, percentualPreenchimento),
      totalSecoes: secoes.length,
      secoesPreenchidas,
      secoesOficializadas: porEtapa.OFICIALIZADA,
      percentualSecoes: percent(secoesPreenchidas, secoes.length),
      percentualPreenchimento,
      funcionarios: sum('funcionarios'),
      funcionariosOficializados: sum('funcionariosOficializados'),
      diasPreenchidos,
      diasEsperados,
      secoesPorEtapa: porEtapa,
      secoes
    };
  }).sort((a, b) => a.loja - b.loja);
}

async function getAcompanhamentoEscalas(params, requestUser) {
  const sectionIds = await accessService.getSecoesPermitidasUsuario(requestUser, params.loja || null);
  const { sql, binds, periodo } = buildQuery(params, requestUser, sectionIds);
  const rows = await withConnection(async (connection) => {
    const result = await connection.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows;
  });
  return { mes: params.mes, periodo, lojas: aggregateRows(rows) };
}

module.exports = { getAcompanhamentoEscalas, aggregateRows, buildQuery, sectionStage, storeStage, ETAPAS };
