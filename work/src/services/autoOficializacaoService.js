// Fechamento mensal do dia 1 (escopo v2, secao 4.2): oficializa sozinho a competencia do mes nas lojas
// com o recurso AUTO_OFICIALIZAR. Usa o mesmo servico da oficializacao manual (revalidacao sob bloqueio,
// pendencia RM e evento na mesma transacao); secao incompleta, com critica bloqueante ou pendencia RM
// nao e oficializada e fica no painel "Oficializacao pendente". O job nao chama o RM: o worker drena a fila.
const { withConnection, oracledb } = require('../db/oracle');

const JOB = 'FECHAMENTO_MENSAL';
const ORIGEM_DETALHE = 'AUTO_DIA1';
const SISTEMA = Object.freeze({ sub: null, login: 'SISTEMA', nome: 'Sistema', perfil: 'SISTEMA', lojas: [] });
const STATUS_PENDENTES = ['PENDENTE_CRITICA', 'ERRO'];
const OPTIONS = { outFormat: oracledb.OUT_FORMAT_OBJECT };

let tabelaConfirmada = false;
let tabelaAusenteEm = 0;

async function hasTabela(connection) {
  if (tabelaConfirmada) return true;
  if (tabelaAusenteEm && Date.now() - tabelaAusenteEm < 60000) return false;
  const result = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_JOB_EXECUCAO'", {}, OPTIONS);
  tabelaConfirmada = Number(result.rows?.[0]?.TOTAL) > 0;
  if (!tabelaConfirmada) tabelaAusenteEm = Date.now();
  return tabelaConfirmada;
}

function semTabelaError() {
  const error = new Error('Fechamento mensal indisponivel: aplique a migration 20261214_job_execucao.sql.');
  error.statusCode = 503;
  return error;
}

// Regra pura: o que o job faz com cada secao do progresso de oficializacao.
function classificarSecao(secao = {}) {
  if (secao.oficializada) return { status: 'SEM_ALTERACAO', motivo: 'Secao ja oficializada.' };
  const ids = Array.isArray(secao.escfuncIds) ? secao.escfuncIds : [];
  if (!secao.completa) {
    const faltam = Math.max(0, Number(secao.previstos || 0) - Number(secao.preenchidos || 0));
    return { status: 'PENDENTE_CRITICA', motivo: faltam
      ? `Escala incompleta: ${faltam} dia(s) sem programacao.` : 'Escala incompleta ou nao gerada.' };
  }
  if (Number(secao.criticasBloqueantes || 0) > 0) {
    return { status: 'PENDENTE_CRITICA', motivo: `${secao.criticasBloqueantes} critica(s) bloqueante(s).` };
  }
  if (!ids.length) return { status: 'PENDENTE_CRITICA', motivo: 'Nenhum funcionario com escala gerada na secao.' };
  return { status: 'OFICIALIZAR', motivo: null };
}

function detalheJson(detalhe) {
  return { val: JSON.stringify(detalhe || {}).slice(0, 100000), type: oracledb.CLOB };
}

// Reserva a secao para esta execucao; null quando o job ja passou por ela (indice unico).
async function reservar({ lojaId, mesRef, escsecaoId, operador }) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw semTabelaError();
    try {
      const result = await connection.execute(
        `insert into sgn_esc_job_execucao (execucao_id, job, loja, mes_ref, escsecao_id, status, dt_ini, usuario_alter)
         values (sgn_esc_job_execucao_seq.nextval, :job, :lojaId, to_date(:mesRef, 'YYYY-MM-DD'), :escsecaoId,
           'EM_EXECUCAO', sysdate, :operador)
         returning execucao_id into :execucaoId`,
        { job: JOB, lojaId, mesRef, escsecaoId, operador: String(operador || 'SISTEMA').slice(0, 60),
          execucaoId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } },
        { autoCommit: true });
      return Number(result.outBinds.execucaoId[0] ?? result.outBinds.execucaoId);
    } catch (error) {
      if (error.errorNum === 1 || /ORA-00001/.test(String(error.message))) return null;
      throw error;
    }
  });
}

async function concluir(execucaoId, status, detalhe) {
  return withConnection((connection) => connection.execute(
    `update sgn_esc_job_execucao set status = :status, detalhe = :detalhe, dt_fim = sysdate
      where execucao_id = :execucaoId`,
    { execucaoId, status, detalhe: detalheJson(detalhe) }, { autoCommit: true }));
}

async function oficializarSecao({ lojaId, mesRef, secao, deps }) {
  const escsecaoId = Number(secao.escsecaoId);
  const escfuncIds = secao.escfuncIds;
  const requisitos = await deps.rmIntegrationService.validarPreRequisitosRm({ lojaId, mesRef, escsecaoId, escfuncIds });
  if (requisitos.errors?.length) {
    return { status: 'PENDENTE_CRITICA', detalhe: { motivo: 'Pendencias antes de enviar ao RM.',
      erros: requisitos.errors.slice(0, 50) } };
  }
  try {
    const result = await deps.escalaService.oficializarEscala({ lojaId, mesRef, escsecaoId, escfuncIds,
      actor: SISTEMA, origem: 'SISTEMA', origemDetalhe: ORIGEM_DETALHE });
    if (!result.affectedRows) return { status: 'SEM_ALTERACAO', detalhe: { motivo: 'Nada a oficializar na secao.' } };
    return { status: 'OFICIALIZADA', detalhe: { revisao: result.revisao, operacaoId: result.operacaoId,
      funcionarios: result.affectedRows, statusRm: result.statusRm } };
  } catch (error) {
    if (error.statusCode >= 400 && error.statusCode < 500) {
      const erros = Array.isArray(error.details) ? error.details.slice(0, 50).map((item) =>
        (typeof item === 'string' ? item : item?.message || JSON.stringify(item))) : [];
      return { status: 'PENDENTE_CRITICA', detalhe: { motivo: error.message, erros } };
    }
    return { status: 'ERRO', detalhe: { motivo: 'Falha inesperada ao oficializar.', erro: String(error.message).slice(0, 500) } };
  }
}

function dependencias(deps = {}) {
  return {
    escalaService: deps.escalaService || require('./escalaService'),
    officializationService: deps.officializationService || require('./officializationService'),
    rmIntegrationService: deps.rmIntegrationService || require('./rmIntegrationService'),
    v2PilotoService: deps.v2PilotoService || require('./v2PilotoService'),
    worker: deps.worker || require('./rmOutboxWorker').getRmOutboxWorker(),
    v2Habilitada: deps.v2Habilitada || require('../middleware/v2Access').v2Habilitada,
    reservar: deps.reservar || reservar,
    concluir: deps.concluir || concluir
  };
}

// aplicar = false so devolve o que faria (previa), sem gravar nada.
async function executarFechamentoMensal({ mesRef, lojas = null, hojeIso, aplicar = false, operador = 'SISTEMA',
  deps: depsEntrada = {} } = {}) {
  if (!/^\d{4}-\d{2}-01$/.test(String(mesRef || ''))) throw new Error('Competencia invalida (AAAA-MM-01).');
  const deps = dependencias(depsEntrada);
  const hoje = hojeIso || new Date().toISOString().slice(0, 10);
  if (!deps.v2Habilitada()) return { mesRef, aplicar, ignorado: 'Escala v2 desligada (ESCALA_V2_ENABLED).', lojas: [] };
  const alvo = lojas?.length ? [...new Set(lojas.map(Number).filter(Boolean))]
    : await deps.v2PilotoService.lojasComRecurso('AUTO_OFICIALIZAR', hoje);
  const resultado = { mesRef, aplicar, lojas: [] };
  for (const lojaId of alvo) {
    const item = { lojaId, secoes: [] };
    resultado.lojas.push(item);
    // Sem o worker ativo a fila nao seria drenada: a loja fica de fora (sem registro, para rodar de novo depois).
    // Na previa a classificacao das secoes aparece mesmo assim, com o aviso.
    if (!deps.worker.cobreLoja(lojaId)) {
      const aviso = 'Worker RM nao esta ativo para a loja (RM_WORKER_MODO=ativo).';
      if (aplicar) {
        item.ignorada = aviso;
        continue;
      }
      item.aviso = aviso;
    }
    try {
      const progresso = await deps.officializationService.getProgress({ lojaId, mesRef });
      if (!progresso.habilitada) {
        item.ignorada = 'Oficializacao nao habilitada para a loja.';
        continue;
      }
      for (const secao of progresso.secoes || []) {
        const escsecaoId = Number(secao.escsecaoId);
        const classe = classificarSecao(secao);
        const linha = { escsecaoId, secao: secao.secao, previsto: classe.status, motivo: classe.motivo };
        item.secoes.push(linha);
        if (!aplicar) continue;
        const execucaoId = await deps.reservar({ lojaId, mesRef, escsecaoId, operador });
        if (!execucaoId) {
          linha.status = 'JA_PROCESSADA';
          continue;
        }
        let final;
        try {
          final = classe.status === 'OFICIALIZAR'
            ? await oficializarSecao({ lojaId, mesRef, secao, deps })
            : { status: classe.status, detalhe: { motivo: classe.motivo,
              diasPendentes: (secao.diasPendentes || []).length, criticasBloqueantes: secao.criticasBloqueantes || 0 } };
        } catch (error) {
          final = { status: 'ERRO', detalhe: { motivo: 'Falha inesperada ao oficializar.', erro: String(error.message).slice(0, 500) } };
        }
        await deps.concluir(execucaoId, final.status, final.detalhe);
        linha.status = final.status;
        linha.motivo = final.detalhe?.motivo || null;
      }
    } catch (error) {
      item.erro = String(error.message).slice(0, 500);
    }
  }
  return resultado;
}

// Oficializacao manual posterior tira a secao do painel (chamado depois do commit da oficializacao).
async function marcarResolvida({ lojaId, mesRef, escsecaoId, actor }) {
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) return 0;
    const result = await connection.execute(
      `update sgn_esc_job_execucao set status = 'RESOLVIDA', dt_hr_alter = sysdate, usuario_alter = :login
        where job = :job and loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escsecao_id = :escsecaoId
          and status in ('PENDENTE_CRITICA', 'ERRO')`,
      { job: JOB, lojaId: Number(lojaId), mesRef, escsecaoId: Number(escsecaoId),
        login: String(actor?.login || 'SISTEMA').slice(0, 60) }, { autoCommit: true });
    return result.rowsAffected || 0;
  });
}

// Painel "Oficializacao pendente": lojas null = todas; secoes null = todas as secoes das lojas.
async function listarPendentes({ lojas = null, secoes = null, mesRef = null } = {}) {
  if (Array.isArray(lojas) && !lojas.length) return [];
  if (Array.isArray(secoes) && !secoes.length) return [];
  return withConnection(async (connection) => {
    if (!(await hasTabela(connection))) throw semTabelaError();
    const binds = { job: JOB };
    const filtroLista = (coluna, valores, prefixo) => {
      if (!Array.isArray(valores)) return '';
      return `and ${coluna} in (${valores.map((valor, index) => {
        binds[`${prefixo}${index}`] = Number(valor);
        return `:${prefixo}${index}`;
      }).join(', ')})`;
    };
    if (mesRef) binds.mesRef = mesRef;
    const result = await connection.execute(
      `select j.execucao_id, j.loja, to_char(j.mes_ref, 'YYYY-MM-DD') as mes_ref, j.escsecao_id, s.descr as secao,
              j.status, j.detalhe, to_char(j.dt_ini, 'YYYY-MM-DD"T"HH24:MI:SS') as dt_ini
         from sgn_esc_job_execucao j
         left join sgn_esc_secao s on s.escsecao_id = j.escsecao_id
        where j.job = :job and j.status in ('PENDENTE_CRITICA', 'ERRO')
          ${mesRef ? "and j.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')" : ''}
          ${filtroLista('j.loja', lojas, 'loja')}
          ${filtroLista('j.escsecao_id', secoes, 'secao')}
        order by j.mes_ref desc, j.loja, s.descr
        fetch first 500 rows only`,
      binds, { ...OPTIONS, fetchInfo: { DETALHE: { type: oracledb.STRING } } });
    return (result.rows || []).map((row) => {
      let detalhe = {};
      try { detalhe = JSON.parse(row.DETALHE || '{}'); } catch { detalhe = {}; }
      return { execucaoId: Number(row.EXECUCAO_ID), lojaId: Number(row.LOJA), mesRef: row.MES_REF,
        escsecaoId: Number(row.ESCSECAO_ID), secao: row.SECAO || null, status: row.STATUS,
        motivo: detalhe.motivo || null, erros: Array.isArray(detalhe.erros) ? detalhe.erros.slice(0, 20) : [],
        dtIni: row.DT_INI };
    });
  });
}

module.exports = { JOB, SISTEMA, STATUS_PENDENTES, executarFechamentoMensal, marcarResolvida, listarPendentes,
  _private: { classificarSecao, oficializarSecao, semTabelaError } };
