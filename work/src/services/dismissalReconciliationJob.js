// Job que aplica o recorte de funcionarios desligados ou inativos no RM (antes feito na leitura da
// escala mensal). Roda loja por loja, cada uma na sua transacao, e e idempotente: sem candidatos,
// nada e gravado. Ligar com ESCALA_RECONCILIACAO_JOB_ENABLED antes de desligar a leitura.
function createDismissalReconciliationJob({ config = {}, service, logger = console }) {
  const enabled = config.enabled === true;
  const intervalMs = Math.max(5 * 60 * 1000, Number(config.intervalMs) || 60 * 60 * 1000);
  let running = false;
  let interval = null;
  const status = { enabled, intervalMs, ultimoInicio: null, ultimoFim: null, ultimoResultado: null };

  function log(event, data = {}) {
    logger.log(JSON.stringify({ event, ...data }));
  }

  async function runCycle() {
    if (!enabled) return { skipped: 'desabilitado' };
    if (running) return { skipped: 'ciclo_em_andamento' };
    running = true;
    status.ultimoInicio = new Date().toISOString();
    const resultado = { escopos: 0, funcionarios: 0, dias: 0, oficializadas: 0, erros: 0 };
    try {
      const escopos = await service.listarEscoposReconciliacao();
      for (const { lojaId, mesRef } of escopos) {
        resultado.escopos += 1;
        try {
          const resumo = await service.reconciliarDesligamentos({ lojaId, mesRef });
          resultado.funcionarios += Number(resumo?.funcionarios || 0);
          resultado.dias += Number(resumo?.dias || 0);
          resultado.oficializadas += Number(resumo?.oficializadas || 0);
          if (resumo?.funcionarios) log('reconciliacao_desligamentos_aplicada', { lojaId, mesRef, ...resumo });
        } catch (error) {
          resultado.erros += 1;
          log('reconciliacao_desligamentos_erro', { lojaId, mesRef, message: error.message });
        }
      }
      return resultado;
    } catch (error) {
      resultado.erros += 1;
      log('reconciliacao_desligamentos_ciclo_erro', { message: error.message });
      return resultado;
    } finally {
      running = false;
      status.ultimoFim = new Date().toISOString();
      status.ultimoResultado = resultado;
      log('reconciliacao_desligamentos_ciclo', resultado);
    }
  }

  function start() {
    if (!enabled || interval) return interval;
    interval = setInterval(() => { runCycle().catch(() => {}); }, intervalMs);
    if (typeof interval.unref === 'function') interval.unref();
    setTimeout(() => { runCycle().catch(() => {}); }, 30 * 1000).unref?.();
    return interval;
  }

  function stop() {
    if (interval) clearInterval(interval);
    interval = null;
  }

  return { runCycle, start, stop, getStatus: () => ({ ...status, emExecucao: running }) };
}

module.exports = { createDismissalReconciliationJob };
