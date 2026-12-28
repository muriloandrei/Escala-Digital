const { withConnection, oracledb } = require('../db/oracle');
const { appendEvent, createOperationId } = require('./escalaEventService');
const { isFolgaSemanal } = require('../../shared/rules/escalaRules');
const { trocasEntreRevisoes } = require('../domain/trocasFolga');

// A fila do RH e calculada na leitura, comparando as revisoes oficializadas (que nao sao reescritas).
// O visto continua em SGN_ESC_RH_VISTO (EVENTO_ID, DIA): EVENTO_ID e a edicao que colocou a folga nova
// e DIA e a data da folga nova.

const LOTE = 500;
const STATUS_SEM_REGISTRO = 'SEM_REGISTRO';

async function queryPorIds(connection, montarSql, ids, binds = {}, options = {}) {
  const unicos = [...new Set(ids)];
  const rows = [];
  for (let offset = 0; offset < unicos.length; offset += LOTE) {
    const idBinds = {};
    const lista = unicos.slice(offset, offset + LOTE).map((id, index) => {
      idBinds[`id${index}`] = id;
      return `:id${index}`;
    }).join(', ');
    const result = await connection.execute(montarSql(lista), { ...binds, ...idBinds },
      { outFormat: oracledb.OUT_FORMAT_OBJECT, ...options });
    rows.push(...(result.rows || []));
  }
  return rows;
}

const folgaSql = (coluna) => `case when upper(trim(${coluna})) in ('F', 'FOLGA', 'FXF', 'FOLGA_FIXA') then 1 else 0 end`;

// So os dias em que a folga semanal entrou ou saiu entre cada revisao oficializada e a oficializada
// imediatamente anterior do funcionario. A comparacao fica no Oracle porque ha lojas com dezenas de
// oficializacoes no mes; o pareamento das folgas e a regra pura de trocasFolga.
async function carregarTrocas(connection, { lojaId, mesRef, escfuncIds = null }) {
  const binds = { lojaId, mesRef };
  const sqlDias = (filtro) => `select escfunc_id, revisao, ant_revisao, to_char(dt, 'YYYY-MM-DD') as dia,
        programacao, hr_ent1, hr_sai1, hr_ent2, hr_sai2,
        ant_programacao, ant_hr_ent1, ant_hr_sai1, ant_hr_ent2, ant_hr_sai2
       from (
         select o.*, lag(o.posicao) over (partition by o.escfunc_id, o.dt order by o.posicao) as ant_posicao,
                ${['revisao', 'programacao', 'hr_ent1', 'hr_sai1', 'hr_ent2', 'hr_sai2'].map((coluna) =>
    `lag(o.${coluna}) over (partition by o.escfunc_id, o.dt order by o.posicao) as ant_${coluna}`).join(', ')}
           from (
             select p.escfunc_id, p.revisao, d.dt, d.programacao, d.hr_ent1, d.hr_sai1, d.hr_ent2, d.hr_sai2,
                    dense_rank() over (partition by p.escfunc_id order by p.revisao) as posicao
               from sgn_esc_prog p
               join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
              where p.loja = :lojaId and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
                and nvl(p.oficializada, 0) = 1 ${filtro}
           ) o
       )
      where posicao = ant_posicao + 1
        and ${folgaSql('programacao')} <> ${folgaSql('ant_programacao')}`;
  const rows = escfuncIds
    ? await queryPorIds(connection, (lista) => sqlDias(`and p.escfunc_id in (${lista})`), escfuncIds, binds)
    : (await connection.execute(sqlDias(''), binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchArraySize: 1000 })).rows || [];

  const porRevisao = new Map();
  for (const row of rows) {
    const chave = `${row.ESCFUNC_ID}|${row.REVISAO}`;
    if (!porRevisao.has(chave)) porRevisao.set(chave, { escfuncId: Number(row.ESCFUNC_ID), revisao: Number(row.REVISAO),
      revisaoAnterior: Number(row.ANT_REVISAO), anteriores: [], novos: [] });
    const grupo = porRevisao.get(chave);
    grupo.anteriores.push({ data: row.DIA, programacao: row.ANT_PROGRAMACAO, hrEnt1: row.ANT_HR_ENT1,
      hrSai1: row.ANT_HR_SAI1, hrEnt2: row.ANT_HR_ENT2, hrSai2: row.ANT_HR_SAI2 });
    grupo.novos.push({ data: row.DIA, programacao: row.PROGRAMACAO, hrEnt1: row.HR_ENT1,
      hrSai1: row.HR_SAI1, hrEnt2: row.HR_ENT2, hrSai2: row.HR_SAI2 });
  }
  return [...porRevisao.values()].flatMap(({ anteriores, novos, ...revisoes }) =>
    trocasEntreRevisoes(anteriores, novos).map((troca) => ({ ...troca, ...revisoes })));
}

// Edicao que representa a troca: a ultima que colocou a folga no dia novo entre as duas oficializacoes.
// Sem ela, vale a ultima que tocou o dia novo, depois o dia retirado. Eventos ja vem do mais novo ao mais antigo.
function eventoDaTroca(troca, eventos) {
  const candidatos = eventos.filter((evento) => evento.revisao > troca.revisaoAnterior && evento.revisao <= troca.revisao);
  const alteracao = (evento, data) => evento.alteracoes.find((item) => item.data === data);
  return candidatos.find((evento) => isFolgaSemanal(alteracao(evento, troca.incluida.data)?.novo))
    || candidatos.find((evento) => alteracao(evento, troca.incluida.data))
    || (troca.retirada && candidatos.find((evento) => alteracao(evento, troca.retirada.data)))
    || null;
}

async function carregarEventos(connection, { lojaId, mesRef, escfuncIds }) {
  const rows = await queryPorIds(connection, (lista) =>
    `select e.evento_id, e.escfunc_id, e.revisao_nova, e.login, e.detalhe,
            to_char(e.dt_hr_incl, 'YYYY-MM-DD"T"HH24:MI:SS') as dt_hr_incl
       from sgn_esc_evento e
      where e.loja = :lojaId and e.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
        and e.revisao_nova is not null and e.escfunc_id in (${lista})
      order by e.evento_id desc`,
  escfuncIds, { lojaId, mesRef }, { fetchInfo: { DETALHE: { type: oracledb.STRING } } });
  const porFuncionario = new Map();
  for (const row of rows) {
    const detalhe = JSON.parse(row.DETALHE || '{}');
    if (!Array.isArray(detalhe.alteracoes)) continue;
    const id = Number(row.ESCFUNC_ID);
    if (!porFuncionario.has(id)) porFuncionario.set(id, []);
    porFuncionario.get(id).push({ eventoId: Number(row.EVENTO_ID), revisao: Number(row.REVISAO_NOVA),
      login: row.LOGIN, dataModificacao: row.DT_HR_INCL, alteracoes: detalhe.alteracoes });
  }
  return porFuncionario;
}

async function vincularEventos(connection, { lojaId, mesRef, trocas }) {
  const eventos = await carregarEventos(connection, { lojaId, mesRef, escfuncIds: trocas.map((troca) => troca.escfuncId) });
  return trocas.map((troca) => ({ ...troca, evento: eventoDaTroca(troca, eventos.get(troca.escfuncId) || []) }));
}

async function carregarRetificacoes(connection, { lojaId, mesRef }) {
  const calculadas = await carregarTrocas(connection, { lojaId, mesRef });
  if (!calculadas.length) return [];
  const trocas = await vincularEventos(connection, { lojaId, mesRef, trocas: calculadas });

  const cabecalhos = await queryPorIds(connection, (lista) =>
    `select p.escfunc_id, p.revisao, p.escsecao_id, p.chapa,
            f.nome as funcionario_nome, s.descr as secao_nome, fun.descr as funcao_nome,
            to_char(nvl(r.dt_hr_incl, p.dt_hr_incl), 'YYYY-MM-DD"T"HH24:MI:SS') as dt_oficializacao,
            r.operacao_id
       from sgn_esc_prog p
       left join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id
       left join sgn_esc_secao s on s.escsecao_id = p.escsecao_id
       left join sgn_esc_funcao fun on fun.escfuncao_id = p.escfuncao_id
       left join sgn_esc_rm_envio r on r.loja = p.loja and r.mes_ref = p.mes_ref
         and r.escfunc_id = p.escfunc_id and r.revisao = p.revisao
      where p.loja = :lojaId and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
        and nvl(p.oficializada, 0) = 1 and p.escfunc_id in (${lista})`,
  trocas.map((troca) => troca.escfuncId), { lojaId, mesRef });
  const cabecalhoPorRevisao = new Map(cabecalhos.map((row) => [`${row.ESCFUNC_ID}|${row.REVISAO}`, row]));

  // Consulta separada: OPERACAO_ID nao tem indice, e o cruzamento por linha levava varios segundos.
  const oficializacoes = (await connection.execute(
    `select e.operacao_id, e.login, json_value(e.detalhe, '$.justificativa') as justificativa
       from sgn_esc_evento e
      where e.loja = :lojaId and e.mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and e.acao = 'OFICIALIZAR_ESCALA'`,
    { lojaId, mesRef }, { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchArraySize: 1000 })).rows || [];
  const oficializacaoPorOperacao = new Map(oficializacoes.map((row) => [row.OPERACAO_ID, row]));

  const eventoIds = trocas.filter((troca) => troca.evento).map((troca) => troca.evento.eventoId);
  const vistos = await queryPorIds(connection, (lista) =>
    `select v.evento_id, to_char(v.dia, 'YYYY-MM-DD') as dia, v.status, v.revisor_login, v.motivo, v.observacao,
            to_char(v.dt_hr_visto, 'YYYY-MM-DD"T"HH24:MI:SS') as dt_hr_visto,
            case when trunc(v.dt_hr_visto) = trunc(sysdate) then 1 else 0 end as visto_hoje
       from sgn_esc_rh_visto v where v.evento_id in (${lista})`, eventoIds);
  const vistoPorChave = new Map(vistos.map((row) => [`${row.EVENTO_ID}|${row.DIA}`, row]));

  return trocas.map((troca) => {
    const cabecalho = cabecalhoPorRevisao.get(`${troca.escfuncId}|${troca.revisao}`) || {};
    const oficializacao = oficializacaoPorOperacao.get(cabecalho.OPERACAO_ID) || {};
    const { evento, retirada, incluida } = troca;
    const visto = evento ? vistoPorChave.get(`${evento.eventoId}|${incluida.data}`) : null;
    const justificativaDoDia = (data) => evento?.alteracoes.find((item) => item.data === data)?.justificativa;
    return {
      id: `${troca.escfuncId}|${troca.revisao}|${incluida.data}`,
      eventoId: evento?.eventoId ?? null,
      dia: incluida.data,
      loja: lojaId,
      mesRef,
      escsecaoId: cabecalho.ESCSECAO_ID ?? null,
      escfuncId: troca.escfuncId,
      revisaoAnterior: troca.revisaoAnterior,
      revisao: troca.revisao,
      oficializadaEm: cabecalho.DT_OFICIALIZACAO || null,
      oficializador: oficializacao.LOGIN || null,
      dataModificacao: evento?.dataModificacao || null,
      autor: evento?.login || null,
      colaborador: cabecalho.FUNCIONARIO_NOME || null,
      chapa: cabecalho.CHAPA || null,
      secao: cabecalho.SECAO_NOME || null,
      cargo: cabecalho.FUNCAO_NOME || null,
      retirada,
      incluida,
      justificativa: justificativaDoDia(incluida.data) || (retirada && justificativaDoDia(retirada.data))
        || oficializacao.JUSTIFICATIVA || null,
      // Sem edicao registrada nao ha onde gravar o visto: aparece no total, fora dos pendentes.
      status: visto?.STATUS || (evento ? 'PENDENTE' : STATUS_SEM_REGISTRO),
      revisor: visto?.REVISOR_LOGIN || null,
      vistoEm: visto?.DT_HR_VISTO || null,
      vistoHoje: Number(visto?.VISTO_HOJE || 0) === 1,
      motivo: visto?.MOTIVO || null,
      observacao: visto?.OBSERVACAO || null
    };
  }).sort((a, b) => String(b.oficializadaEm || '').localeCompare(String(a.oficializadaEm || ''))
    || String(a.colaborador || '').localeCompare(String(b.colaborador || '')) || a.dia.localeCompare(b.dia));
}

async function listRetifications({ lojaId, mesRef, escsecaoId = null, status = 'PENDENTE', search = '', conferidasHoje = false, limit = 50, offset = 0 }) {
  const todas = await withConnection((connection) => carregarRetificacoes(connection, { lojaId, mesRef }));
  const termo = search.trim().toUpperCase();
  const escopo = todas.filter((row) => (!escsecaoId || Number(row.escsecaoId) === Number(escsecaoId))
    && (!termo || [row.colaborador, row.chapa, row.autor, row.oficializador]
      .some((value) => String(value || '').toUpperCase().includes(termo))));
  const conferidaHoje = (row) => row.status === 'CONFERIDO' && row.vistoHoje;
  const contar = (valor) => escopo.filter((row) => row.status === valor).length;
  const filtradas = escopo.filter((row) => (status === 'TODOS' || row.status === status)
    && (!conferidasHoje || conferidaHoje(row)));
  return {
    rows: filtradas.slice(offset, offset + limit),
    summary: {
      total: escopo.length,
      pendentes: contar('PENDENTE'),
      conferidas: contar('CONFERIDO'),
      contestadas: contar('CONTESTADO'),
      conferidas_hoje: escopo.filter(conferidaHoje).length
    }
  };
}

function naoEncontrada() {
  const error = new Error('Retificacao nao encontrada para esta loja e data. Atualize a lista.');
  error.statusCode = 404;
  return error;
}

async function reviewRetifications({ lojaId, items, status, motivo, observacao, actor }) {
  return withConnection(async (connection) => {
    try {
      const ordered = [...items].sort((a, b) => a.eventoId - b.eventoId || a.dia.localeCompare(b.dia));
      const eventos = new Map();
      for (const { eventoId } of ordered) {
        if (eventos.has(eventoId)) continue;
        const eventResult = await connection.execute(
          `select evento_id, to_char(mes_ref, 'YYYY-MM-DD') as mes_ref, escsecao_id, escfunc_id
             from sgn_esc_evento
            where evento_id = :eventoId and loja = :lojaId
            for update`,
          { eventoId, lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        const event = eventResult.rows?.[0];
        if (!event?.ESCFUNC_ID) throw naoEncontrada();
        eventos.set(eventoId, event);
      }
      // Recalcula as trocas sob bloqueio: so recebe visto o que ainda esta na fila.
      const trocaPorChave = new Map();
      for (const mesRef of new Set([...eventos.values()].map((event) => event.MES_REF))) {
        const escfuncIds = [...eventos.values()].filter((event) => event.MES_REF === mesRef)
          .map((event) => Number(event.ESCFUNC_ID));
        const trocas = await vincularEventos(connection, { lojaId, mesRef,
          trocas: await carregarTrocas(connection, { lojaId, mesRef, escfuncIds }) });
        for (const troca of trocas) {
          if (troca.evento) trocaPorChave.set(`${troca.evento.eventoId}|${troca.incluida.data}`, troca);
        }
      }
      for (const item of ordered) {
        const event = eventos.get(item.eventoId);
        const troca = trocaPorChave.get(`${item.eventoId}|${item.dia}`);
        if (!troca) throw naoEncontrada();
        const existing = await connection.execute(
          `select status from sgn_esc_rh_visto where evento_id = :eventoId and dia = to_date(:dia, 'YYYY-MM-DD')`,
          { eventoId: item.eventoId, dia: item.dia }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        if (existing.rows?.length) {
          const error = new Error('Uma retificacao selecionada ja foi analisada. Atualize a lista.'); error.statusCode = 409; throw error;
        }
        await connection.execute(
          `insert into sgn_esc_rh_visto
           (evento_id, dia, status, revisor_id, revisor_login, motivo, observacao, dt_hr_visto)
           values (:eventoId, to_date(:dia, 'YYYY-MM-DD'), :status, :revisorId, :revisorLogin, :motivo, :observacao, sysdate)`,
          { eventoId: item.eventoId, dia: item.dia, status, revisorId: Number(actor.sub),
            revisorLogin: actor.login, motivo: motivo || null, observacao: observacao || null },
          { autoCommit: false }
        );
        if (status === 'CONTESTADO') {
          await appendEvent(connection, { operacaoId: createOperationId(), lojaId,
            mesRef: event.MES_REF,
            escsecaoId: event.ESCSECAO_ID, escfuncId: event.ESCFUNC_ID,
            actor, acao: 'RETIFICACAO_CONTESTADA_RH', origem: 'RH', situacao: 'POS_OFICIALIZACAO',
            detalhe: { eventoId: item.eventoId, dia: item.dia, folgaRetirada: troca.retirada?.data || null, motivo, observacao } });
        }
      }
      await connection.commit();
      return { reviewed: ordered.length };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

module.exports = { listRetifications, reviewRetifications };
