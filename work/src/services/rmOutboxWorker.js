const os = require('node:os');

const MODOS = new Set(['sombra', 'ativo']);

// Worker da outbox RM: drena SGN_ESC_RM_ENVIO em segundo plano.
// - sombra: so registra em log o que enviaria; nao grava nada nem chama o RM.
// - ativo: processa as pendencias com o mesmo processarEnvioRm da oficializacao.
// INCERTO e FALHA nunca sao reenviados aqui; PROCESSANDO travado vira INCERTO. Pendencia AGUARD_RECONCILIACAO
// so segue depois que uma consulta ao RM confirma o INCERTO do funcionario (ou ele deixa de existir).
function createRmOutboxWorker({ config, getRmEnabled, service, logger = console, workerId = `${os.hostname()}:${process.pid}` }) {
  const cfg = normalizarConfig(config);
  let running = false;
  let interval = null;
  let filaDisponivel = false;
  const status = {
    workerId, enabled: cfg.enabled, modo: cfg.modo, lojas: cfg.lojas, intervalMs: cfg.intervalMs,
    ultimoCicloInicio: null, ultimoCicloFim: null, ultimoResultado: null, ultimoErro: null, ciclos: 0
  };

  function log(event, data = {}) {
    logger.log(JSON.stringify({ event, workerId, modo: cfg.modo, ...data }));
  }

  function cobreLoja(lojaId) {
    if (!cfg.enabled || cfg.modo !== 'ativo') return false;
    return !cfg.lojas.length || cfg.lojas.includes(Number(lojaId));
  }

  async function runCycle() {
    if (!cfg.enabled) return { skipped: 'desabilitado' };
    if (running) return { skipped: 'ciclo_em_andamento' };
    running = true;
    status.ultimoCicloInicio = new Date().toISOString();
    const resultado = { modo: cfg.modo, travados: 0, pendentes: 0, enviados: 0, reagendados: 0, falhas: 0, incertos: 0, superados: 0, ignorados: 0, erros: 0 };
    try {
      if (!filaDisponivel) {
        filaDisponivel = await service.filaWorkerDisponivel();
        if (!filaDisponivel) {
          status.ultimoErro = 'Migration 20261209_rm_envio_worker.sql nao aplicada; worker parado.';
          log('rm_worker_sem_migration');
          return { skipped: 'sem_migration' };
        }
      }
      const sombra = cfg.modo !== 'ativo';
      const travados = await service.recuperarProcessandoTravados({ lojas: cfg.lojas, minutos: 30, aplicar: !sombra });
      resultado.travados = travados.length;
      for (const row of travados) {
        log(sombra ? 'rm_worker_sombra_marcaria_incerto' : 'rm_worker_travado_incerto', { envioId: Number(row.ENVIO_ID), loja: Number(row.LOJA) });
      }
      // Pendencias atras de um INCERTO: so consulta ao RM (ativo) ou log do que faria (sombra).
      if (typeof service.reconciliarAguardando === 'function') {
        const aguardando = await service.reconciliarAguardando({ lojas: cfg.lojas, limite: cfg.lote, aplicar: !sombra && getRmEnabled() });
        resultado.aguardando = aguardando.length;
        for (const item of aguardando) log(sombra ? 'rm_worker_sombra_reconciliaria' : 'rm_worker_reconciliacao', item);
      }
      const pendentes = await service.listPendenciasWorker({ lojas: cfg.lojas, limite: cfg.lote });
      resultado.pendentes = pendentes.length;
      if (sombra) {
        for (const envio of pendentes) {
          log('rm_worker_sombra_enviaria', {
            envioId: Number(envio.ENVIO_ID), loja: Number(envio.LOJA), escfuncId: Number(envio.ESCFUNC_ID),
            revisao: Number(envio.REVISAO), tentativas: Number(envio.TENTATIVAS || 0)
          });
        }
        return resultado;
      }
      if (!getRmEnabled()) {
        // Sem RM habilitado nada e enviado: as pendencias ficam PENDENTE, como na oficializacao.
        log('rm_worker_rm_desabilitado', { pendentes: pendentes.length });
        return { ...resultado, skipped: 'rm_desabilitado' };
      }
      for (const envio of pendentes) {
        try {
          const rm = await service.processarEnvioRm(envio, { worker: { id: workerId, maxTentativas: cfg.maxTentativas } });
          if (rm.ignorado) resultado.ignorados += 1;
          else if (rm.reagendado) resultado.reagendados += 1;
          else if (rm.status === 'ENVIADO') resultado.enviados += 1;
          else if (rm.status === 'INCERTO') resultado.incertos += 1;
          else if (rm.status === 'SUPERADO') resultado.superados += 1;
          else resultado.falhas += 1;
          log('rm_worker_envio', { envioId: Number(envio.ENVIO_ID), loja: Number(envio.LOJA), status: rm.status,
            reagendado: Boolean(rm.reagendado), esperaMinutos: rm.esperaMinutos ?? null, motivos: rm.motivos || [] });
        } catch (error) {
          resultado.erros += 1;
          log('rm_worker_envio_erro', { envioId: Number(envio.ENVIO_ID), loja: Number(envio.LOJA), message: error.message });
        }
      }
      return resultado;
    } catch (error) {
      resultado.erros += 1;
      status.ultimoErro = error.message;
      log('rm_worker_ciclo_erro', { message: error.message });
      return resultado;
    } finally {
      running = false;
      status.ciclos += 1;
      status.ultimoCicloFim = new Date().toISOString();
      status.ultimoResultado = resultado;
      if (!resultado.erros && status.ultimoErro && filaDisponivel) status.ultimoErro = null;
    }
  }

  function start() {
    if (!cfg.enabled || interval) return interval;
    log('rm_worker_iniciado', { lojas: cfg.lojas, intervalMs: cfg.intervalMs, lote: cfg.lote });
    interval = setInterval(() => { runCycle().catch(() => {}); }, cfg.intervalMs);
    if (typeof interval.unref === 'function') interval.unref();
    return interval;
  }

  function stop() {
    if (interval) clearInterval(interval);
    interval = null;
  }

  return { runCycle, start, stop, cobreLoja, getStatus: () => ({ ...status, emExecucao: running }) };
}

function normalizarConfig(config = {}) {
  const modo = MODOS.has(String(config.modo || '').toLowerCase()) ? String(config.modo).toLowerCase() : 'sombra';
  return {
    enabled: config.enabled === true,
    modo,
    lojas: [...new Set((config.lojas || []).map(Number).filter((loja) => Number.isInteger(loja) && loja > 0))],
    intervalMs: Math.max(10000, Number(config.intervalMs) || 60000),
    lote: Math.min(100, Math.max(1, Number(config.lote) || 20)),
    maxTentativas: Math.min(20, Math.max(1, Number(config.maxTentativas) || 8))
  };
}

let instancia = null;

// Instancia unica do processo, montada a partir do .env (RM_WORKER_*).
function getRmOutboxWorker() {
  if (!instancia) {
    const { getEnv } = require('../config/env');
    const service = require('./rmIntegrationService');
    instancia = createRmOutboxWorker({ config: getEnv().rmWorker, getRmEnabled: () => getEnv().rm.enabled, service });
  }
  return instancia;
}

module.exports = { createRmOutboxWorker, getRmOutboxWorker, _private: { normalizarConfig } };
