const dotenv = require('dotenv');
const { parseAllowedLogins } = require('./reactUiAccess');

dotenv.config(process.env.ESCALA_ENV_FILE ? { path: process.env.ESCALA_ENV_FILE } : undefined);

function parseTrustProxy(value) {
  const normalized = String(value || 'false').trim().toLowerCase();
  if (!normalized || normalized === 'false' || normalized === '0' || normalized === 'off') return false;
  if (normalized === 'true' || normalized === 'on') return 1;
  if (/^\d+$/.test(normalized)) return Number(normalized);
  return value;
}

function parseNonNegativeNumber(value, fallback) {
  if (value === undefined || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parsePositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getEnv() {
  const required = ['JWT_SECRET', 'ORACLE_USER', 'ORACLE_PASSWORD', 'ORACLE_CONNECT_STRING'];

  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Variaveis de ambiente obrigatorias ausentes: ${missing.join(', ')}`);
  }

  const sessionMaxAgeHours = parsePositiveNumber(process.env.SESSION_MAX_AGE_HOURS, 4);
  const sessionMaxAgeMs = parsePositiveNumber(
    process.env.SESSION_MAX_AGE_MS,
    sessionMaxAgeHours * 60 * 60 * 1000
  );

  return {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: Number(process.env.PORT || 3000),
    oracle: {
      user: process.env.ORACLE_USER,
      password: process.env.ORACLE_PASSWORD,
      connectString: process.env.ORACLE_CONNECT_STRING,
      poolMin: Number(process.env.ORACLE_POOL_MIN || 1),
      poolMax: Number(process.env.ORACLE_POOL_MAX || 10),
      poolIncrement: Number(process.env.ORACLE_POOL_INCREMENT || 1),
      // Espera maxima por conexao livre no pool (60 s e o padrao do node-oracledb).
      queueTimeoutMs: parseNonNegativeNumber(process.env.ORACLE_QUEUE_TIMEOUT_MS, 60000),
      // Tempo maximo de cada ida ao banco; 0 = sem limite (comportamento atual).
      callTimeoutMs: parseNonNegativeNumber(process.env.ORACLE_CALL_TIMEOUT_MS, 0)
    },
    auth: {
      jwtSecret: process.env.JWT_SECRET,
      jwtExpiresIn: process.env.JWT_EXPIRES_IN || `${sessionMaxAgeHours}h`,
      sessionMaxAgeMs,
      cookieSecure: String(process.env.COOKIE_SECURE || 'false') === 'true',
      // Tabela/visao de origem das senhas (SGN_USUARIO). Vazio desliga a busca da senha nova no login.
      origemUsuarioObjeto: process.env.AUTH_ORIGEM_USUARIO_OBJETO ?? 'SAVEG.SGN_USUARIO'
    },
    rateLimit: {
      apiWindowMs: Number(process.env.RATE_LIMIT_API_WINDOW_MS || 15 * 60 * 1000),
      apiLimit: Number(process.env.RATE_LIMIT_API_MAX || 1500),
      loginWindowMs: Number(process.env.RATE_LIMIT_LOGIN_WINDOW_MS || 15 * 60 * 1000),
      loginLimit: Number(process.env.RATE_LIMIT_LOGIN_MAX || 30)
    },
    ui: {
      reactDefault: String(process.env.REACT_DEFAULT_UI || 'false').trim().toLowerCase() === 'true',
      reactAllowedLogins: parseAllowedLogins(process.env.REACT_ALLOWED_LOGINS)
    },
    rm: {
      enabled: String(process.env.RM_API_ENABLED || 'false').trim().toLowerCase() === 'true',
      baseUrl: process.env.RM_API_BASE_URL || '',
      username: process.env.RM_API_USER || '',
      password: process.env.RM_API_PASSWORD || '',
      timeoutMs: Number(process.env.RM_API_TIMEOUT_MS || 15000),
      retries: Number(process.env.RM_API_RETRIES || 2),
      funcionarioPath: process.env.RM_API_FUNCIONARIO_PATH || '/api/framework/v1/consultaSQLServer/RealizaConsulta/INTEG_ESCALA/0/P',
      folgasPath: process.env.RM_API_FOLGAS_PATH || '/rmsrestdataserver/rest/PtoAdtTabFolgaData',
      folgasMasterPath: process.env.RM_API_FOLGAS_MASTER_PATH || '/rmsrestdataserver/rest/PtoTabFolgaData',
      folgasPostCodcoligada: process.env.RM_API_FOLGAS_POST_CODCOLIGADA || '0',
      timezoneOffset: process.env.RM_API_TIMEZONE_OFFSET || '-03:00'
    },
    rmWorker: {
      enabled: String(process.env.RM_WORKER_ENABLED || 'false').trim().toLowerCase() === 'true',
      modo: String(process.env.RM_WORKER_MODO || 'sombra').trim().toLowerCase(),
      lojas: String(process.env.RM_WORKER_LOJAS || '').split(',').map((item) => Number(item.trim())).filter((loja) => Number.isInteger(loja) && loja > 0),
      intervalMs: Number(process.env.RM_WORKER_INTERVAL_MS || 60000),
      lote: Number(process.env.RM_WORKER_LOTE || 20),
      maxTentativas: Number(process.env.RM_WORKER_MAX_TENTATIVAS || 8)
    },
    v2: {
      // Chave geral da Escala v2 (escopo v2, secao 1.3). Desligada, as rotas /api/v2 respondem 404.
      enabled: String(process.env.ESCALA_V2_ENABLED || 'false').trim().toLowerCase() === 'true'
    },
    vendas: {
      // View de vendas loja x dia x hora (escopo v2, secao 3.1); SCHEMA.VIEW quando nao houver sinonimo.
      fonte: process.env.VENDAS_FONTE || 'SGN_V_VENDA_LOJA_HORA',
      cargaEnabled: String(process.env.VENDAS_CARGA_ENABLED || 'false').trim().toLowerCase() === 'true',
      cargaHora: Number(process.env.VENDAS_CARGA_HORA || 3),
      // Dias recarregados a cada execucao (D-1 ate D-N), para pegar correcoes da fonte.
      cargaDias: Math.min(31, Math.max(1, Number(process.env.VENDAS_CARGA_DIAS || 3)))
    },
    escala: {
      // true = a leitura da escala mensal ainda aplica o recorte de desligados (comportamento atual).
      reconciliacaoNaLeitura: String(process.env.ESCALA_RECONCILIACAO_LEITURA || 'true').trim().toLowerCase() !== 'false',
      reconciliacaoJobEnabled: String(process.env.ESCALA_RECONCILIACAO_JOB_ENABLED || 'false').trim().toLowerCase() === 'true',
      reconciliacaoJobIntervalMs: Number(process.env.ESCALA_RECONCILIACAO_JOB_INTERVAL_MS || 60 * 60 * 1000)
    },
    scheduler: {
      monthlyReleaseEnabled: String(process.env.ESCALA_MONTHLY_RELEASE_ENABLED || 'false').trim().toLowerCase() === 'true',
      monthlyReleaseHour: Number(process.env.ESCALA_MONTHLY_RELEASE_HOUR || 1),
      monthlyReleaseMinute: Number(process.env.ESCALA_MONTHLY_RELEASE_MINUTE || 0),
      monthlyReleaseDay: Number(process.env.ESCALA_MONTHLY_RELEASE_DAY || 1),
      monthlyReleaseIntervalMs: Number(process.env.ESCALA_MONTHLY_RELEASE_INTERVAL_MS || 60 * 1000)
    },
    subsectionTransfers: {
      enabled: String(process.env.ESCALA_TRANSFER_SCHEDULER_ENABLED || 'false').trim().toLowerCase() === 'true',
      intervalMs: parsePositiveNumber(process.env.ESCALA_TRANSFER_INTERVAL_MS, 60 * 1000)
    },
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY)
  };
}

module.exports = { getEnv, parseTrustProxy, parsePositiveNumber };
