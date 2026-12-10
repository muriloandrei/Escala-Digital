const express = require('express');
const { z } = require('zod');
const { requireAuth, requireLojaAccess, requireAdmin, requirePermission } = require('../middleware/auth');
const escalaService = require('../services/escalaService');
const catalogService = require('../services/catalogService');
const accessService = require('../services/accessService');
const auditService = require('../services/auditService');
const escalaEventService = require('../services/escalaEventService');
const rhRetificationService = require('../services/rhRetificationService');
const rmIntegrationService = require('../services/rmIntegrationService');
const { getRmOutboxWorker } = require('../services/rmOutboxWorker');
const { getEnv } = require('../config/env');

// Enquanto o job de reconciliacao nao estiver ligado, a leitura continua aplicando o recorte de desligados.
function reconciliarNaLeitura() {
  return getEnv().escala?.reconciliacaoNaLeitura !== false;
}
const officializationService = require('../services/officializationService');
const previousSundayService = require('../services/previousSundayService');
const sectionRolloutService = require('../services/sectionRolloutService');
const sundayShiftService = require('../services/sundayShiftService');
const sundayAlternationService = require('../services/sundayAlternationService');
const workRegimeService = require('../services/workRegimeService');
const postSimulationService = require('../services/postSimulationService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { validateStandardShift, validateApprenticeShift, validate12x36Shift } = require('../domain/shiftValidation');
const { effectiveRegime, isDutyDay, TWELVE_THIRTY_SIX } = require('../domain/workRegime');
const monthlyReleaseService = require('../services/monthlyReleaseService');
const { REGRAS_VIGENTES, validateEscalaPayload, validarCriticasEscopo, agruparCriticasPorSubsecao } = require('../rules/escalaRules');
const { buildDiaAlteracoes, normalizeScheduleDay } = require('../utils/scheduleDiff');
const { listNationalHolidays } = require('../domain/nationalHolidays');
const { validateQuickRestWorkEdit } = require('../domain/quickEdit');
const { isEditableMonth } = require('../domain/editableMonth');

const router = express.Router();

async function getRuleOptions(lojaId, { includeInactive = false } = {}) {
  const [domingo1x1, allowedProfiles, apprenticeProfiles] = await Promise.all([
    sundayAlternationService.getStoreEnabled(lojaId),
    catalogService.getAllowedProfileKeys(lojaId, null, { includeInactive }),
    catalogService.getAllowedProfileKeys(lojaId, null, { apprentice: true, includeInactive })
  ]);
  return { domingo6h: false, domingo1x1, allowedProfiles, apprenticeProfiles };
}

function requireRhReview(req, res, next) {
  return escalaEventService.podeRetificarEscalaOficializada(req.user)
    ? next() : res.status(403).json({ error: 'Conferencia restrita ao RH.' });
}

const saveSchema = z.object({
  lojaId: z.number().int().positive(),
  mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  operacaoId: z.string().uuid().optional(),
  edicaoRapida: z.boolean().optional(),
  edicaoPontual: z.boolean().optional(),
  edicaoEmLote: z.boolean().optional(),
  escalaOrigemId: z.number().int().positive().optional(),
  funcionarios: z.array(z.object({
    escfuncId: z.number().int().positive(),
    revisaoBase: z.number().int().min(0).optional(),
    chapa: z.string().min(1).max(8),
    nome: z.string().max(100).optional(),
    funcao: z.string().max(100).nullable().optional(),
    FUNCAO_DESCR: z.string().max(100).nullable().optional(),
    funcaoDescr: z.string().max(100).nullable().optional(),
    cargo: z.string().max(100).nullable().optional(),
    aprendiz: z.boolean().optional(),
    APRENDIZ: z.boolean().optional(),
    dtAdmiss: z.string().nullable().optional(),
    dtHrIncl: z.string().nullable().optional(),
    dtTransferencia: z.string().nullable().optional(),
    escsecaoId: z.coerce.number().int().positive().nullable().optional(),
    ESCSECAO_ID: z.coerce.number().int().positive().nullable().optional(),
    escfuncaoId: z.coerce.number().int().positive().nullable().optional(),
    ESCFUNCAO_ID: z.coerce.number().int().positive().nullable().optional(),
    escsecaoTurnoId: z.coerce.number().int().positive().nullable().optional(),
    dias: z.array(z.object({
      data: z.string().min(10).max(10),
      jornadaMinutos: z.number().int().positive().nullable().optional(),
      intervaloMinutos: z.number().int().min(0).nullable().optional(),
      hrEnt1: z.string().max(5).nullable().optional(),
      hrSai1: z.string().max(5).nullable().optional(),
      hrEnt2: z.string().max(5).nullable().optional(),
      hrSai2: z.string().max(5).nullable().optional(),
      programacao: z.string().max(3).nullable().optional(),
      justificativa: z.string().max(500).nullable().optional()
    }))
  })),
  oficializada: z.number().int().min(0).max(1).optional(),
  justificativa: z.string().max(500).nullable().optional()
});
const diaSchema = z.object({
  HR_ENT1: z.string().max(5),
  HR_SAI1: z.string().max(5),
  HR_ENT2: z.string().max(5),
  HR_SAI2: z.string().max(5),
  PROGRAMACAO: z.string().max(3).optional().default('TRB')
}).strict();

const syncFuncionarioRmSchema = z.object({
  lojaId: z.number().int().positive(),
  mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  escfuncId: z.number().int().positive()
});
const horarioFuncionarioSchema = z.object({
  lojaId: z.number().int().positive(),
  mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  escfuncId: z.number().int().positive(),
  aplicarNaEscala: z.boolean().optional().default(true),
  jornadaMinutos: z.number().int().positive().nullable().optional(),
  intervaloMinutos: z.number().int().min(0).nullable().optional(),
  HR_ENT1: z.string().regex(/^\d{2}:\d{2}$/),
  HR_SAI1: z.string().regex(/^\d{2}:\d{2}$/),
  HR_ENT2: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
  HR_SAI2: z.string().regex(/^\d{2}:\d{2}$/).nullable()
}).strict();
function validarHorarioBaseSelecionado(payload, funcionario, { allowedProfiles = null, apprenticeProfiles = null } = {}) {
  if (/APRENDIZ/i.test(String(funcionario.FUNCAO_DESCR || ''))) return validateApprenticeShift(payload, apprenticeProfiles);
  const workMinutes = Number(payload.jornadaMinutos) || 528;
  const intervalMinutes = payload.intervaloMinutos == null ? 70 : Number(payload.intervaloMinutos);
  if (allowedProfiles && !allowedProfiles.has(`${workMinutes}:${intervalMinutes}`)) return ['Jornada nao atribuida a esta loja.'];
  return validateStandardShift(payload, { workMinutes, intervalMinutes,
    exactInterval: Boolean(payload.jornadaMinutos), allowProfiles: false, profileKeys: allowedProfiles });
}
const fixoEscalaSchema = z.object({
  lojaId: z.number().int().positive(),
  mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  escfuncId: z.number().int().positive(),
  escsecaoId: z.number().int().positive(),
  DT: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  PROGRAMACAO: z.string().max(3).optional().default('TRB'),
  jornadaMinutos: z.number().int().positive().nullable().optional(),
  intervaloMinutos: z.number().int().min(0).nullable().optional(),
  HR_ENT1: z.string().max(5).nullable().optional(),
  HR_SAI1: z.string().max(5).nullable().optional(),
  HR_ENT2: z.string().max(5).nullable().optional(),
  HR_SAI2: z.string().max(5).nullable().optional(),
  JUSTIFICATIVA: z.string().max(500).nullable().optional()
});

router.use(requireAuth);

const simulationScopeSchema = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: z.string().regex(/^\d{4}-\d{2}-01$/),
  escsecaoId: z.coerce.number().int().positive()
});
const simulationHoursSchema = z.object({
  HR_ENT1: z.string().regex(/^\d{2}:\d{2}$/),
  HR_SAI1: z.string().regex(/^\d{2}:\d{2}$/),
  HR_ENT2: z.string().regex(/^\d{2}:\d{2}$/),
  HR_SAI2: z.string().regex(/^\d{2}:\d{2}$/)
});

router.get('/simulacao-12x36', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const scope = simulationScopeSchema.parse(req.query);
      await accessService.assertSecoesPermitidas(req.user, scope.lojaId, [scope.escsecaoId]);
      return res.json({ dias: await postSimulationService.list(scope) });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.post('/simulacao-12x36/gerar', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const payload = simulationScopeSchema.extend({ escfuncIds: z.array(z.number().int().positive()).min(1) }).parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await postSimulationService.generate({ ...payload, actor: req.user });
      await auditService.registerAudit({ action: 'GERAR_SIMULACAO_12X36', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef, details: { escsecaoId: payload.escsecaoId, ...resultado } });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.post('/simulacao-12x36/resetar', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const payload = simulationScopeSchema.extend({ escfuncIds: z.array(z.number().int().positive()).min(1) }).parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await postSimulationService.reset(payload);
      await auditService.registerAudit({ action: 'RESETAR_ESCALA_12X36', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef, details: { escsecaoId: payload.escsecaoId, ...resultado } });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de reset da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.put('/simulacao-12x36/funcionario', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const payload = simulationScopeSchema.extend({ escfuncId: z.number().int().positive(),
        anchor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), hours: simulationHoursSchema }).parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await postSimulationService.configureEmployee({ ...payload, actor: req.user });
      await auditService.registerAudit({ action: 'AJUSTAR_SIMULACAO_12X36', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef, details: { escsecaoId: payload.escsecaoId, escfuncId: payload.escfuncId, anchor: payload.anchor } });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.put('/simulacao-12x36/funcionario/alternancia', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const payload = simulationScopeSchema.extend({ escfuncId: z.number().int().positive(),
        anchor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        hours: simulationHoursSchema.optional() }).parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await postSimulationService.invertEmployee({ ...payload, actor: req.user });
      await auditService.registerAudit({ action: 'INVERTER_ALTERNANCIA_12X36', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef,
        details: { escsecaoId: payload.escsecaoId, escfuncId: payload.escfuncId, anchor: payload.anchor } });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.patch('/simulacao-12x36/dia', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess,
  async (req, res, next) => {
    try {
      const payload = simulationScopeSchema.extend({ escfuncId: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), hours: simulationHoursSchema }).parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await postSimulationService.editDay({ ...payload, actor: req.user });
      await auditService.registerAudit({ action: 'EDITAR_DIA_SIMULACAO_12X36', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef, details: { escsecaoId: payload.escsecaoId, escfuncId: payload.escfuncId, date: payload.date } });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros da escala 12x36 invalidos.' });
      return next(error);
    }
  });

router.get('/feriados', requirePermission('escalas', 'visualizar'), (req, res) => {
  const { inicio, fim } = req.query;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(inicio || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(fim || '')) || String(fim) < String(inicio)) {
    return res.status(400).json({ error: 'Informe um periodo valido para consultar feriados.' });
  }
  return res.json({ feriados: listNationalHolidays(inicio, fim) });
});

router.get('/regras', requirePermission('regras', 'visualizar'), async (req, res) => {
  res.json({ regras: REGRAS_VIGENTES });
});

router.post('/liberar-mensal', requireAdmin, requirePermission('escalas', 'criar'), async (req, res, next) => {
  try {
    const payload = z.object({
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      lojas: z.array(z.number().int().positive()).optional()
    }).parse(req.body);
    const lojasPermitidas = await getLojasPermitidas(req, 'all');
    const lojasSolicitadas = payload.lojas?.length ? payload.lojas : lojasPermitidas;
    const permitidasSet = new Set(lojasPermitidas.map(Number));
    const lojas = lojasSolicitadas.map(Number).filter((loja) => permitidasSet.has(loja));
    if (!lojas.length) return res.status(403).json({ error: 'Nenhuma loja permitida para liberacao.' });

    const resultados = await monthlyReleaseService.liberarEscalasMensais({ mesRef: payload.mesRef, lojas });
    await auditService.registerAudit({
      action: 'LIBERAR_ESCALA_MENSAL',
      user: req.user,
      mesRef: payload.mesRef,
      details: { lojas, resultados }
    });
    return res.json({ resultados });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de liberacao invalidos.', details: error.errors });
    return next(error);
  }
});

router.post('/gerar-secao', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      escsecaoId: z.number().int().positive(),
      escfuncIds: z.array(z.number().int().positive()).optional(),
      hojeIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    const resultado = await monthlyReleaseService.gerarEscalaSecao({ ...payload, actor: req.user });
    await auditService.registerAudit({
      action: 'GERAR_ESCALA_SECAO',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      details: resultado
    });
    return res.status(resultado.criada ? 201 : 422).json({ resultado });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de geracao da secao invalidos.', details: error.errors });
    return next(error);
  }
});

router.post('/resetar-secao', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      escsecaoId: z.number().int().positive(),
      escfuncIds: z.array(z.number().int().positive()).optional()
    }).parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    const resultado = await monthlyReleaseService.resetarEscalaSecao({ ...payload, actor: req.user });
    await auditService.registerAudit({
      action: 'RESETAR_ESCALA_SECAO',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      details: resultado
    });
    return res.status(resultado.resetada ? 200 : 422).json({ resultado });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de reset da secao invalidos.', details: error.errors });
    return next(error);
  }
});

router.post('/fixos', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = fixoEscalaSchema.parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    const funcionario = Number(payload.lojaId) >= 700 && Number(payload.lojaId) <= 799
      || String(payload.PROGRAMACAO).toUpperCase() === 'TRB'
      ? await getFuncionarioParaEdicaoHorario(req, payload) : null;
    const is12x36 = effectiveRegime(funcionario) === TWELVE_THIRTY_SIX;
    if (is12x36 && String(payload.PROGRAMACAO).toUpperCase() !== 'TRB'
      && isDutyDay(funcionario.DT_ANCORA_12X36, payload.DT)) {
      return res.status(422).json({ error: 'Plantao 12x36 previsto neste dia; folga fixa nao e permitida.' });
    }
    if (String(payload.PROGRAMACAO).toUpperCase() === 'TRB') {
      const { allowedProfiles, apprenticeProfiles } = await getRuleOptions(payload.lojaId);
      if (is12x36 && !isDutyDay(funcionario.DT_ANCORA_12X36, payload.DT)) {
        return res.status(422).json({ error: 'Descanso 12x36 obrigatorio neste dia.' });
      }
      const errors = is12x36 ? validate12x36Shift(payload) : validarHorarioBaseSelecionado(payload, funcionario,
        { allowedProfiles, apprenticeProfiles });
      if (errors.length) return res.status(422).json({ error: 'Horario fixo invalido.', details: errors });
    }
    const fixo = await escalaService.saveFixoEscala({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      escfuncId: payload.escfuncId,
      escsecaoId: payload.escsecaoId,
      data: payload,
      actor: req.user
    });
    await auditService.registerAudit({
      action: 'CADASTRAR_FIXO_ESCALA',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      referenceId: fixo?.ESCFIXO_ID || fixo?.escfixo_id || null,
      details: {
        escfuncId: payload.escfuncId,
        escsecaoId: payload.escsecaoId,
        data: payload.DT,
        programacao: payload.PROGRAMACAO
      }
    });
    return res.status(201).json({ fixo });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados do fixo invalidos.', details: error.errors });
    return next(error);
  }
});

router.post('/fixos/limpar-horarios-secao', requirePermission('escalas', 'editar'),
  requirePermission('escalas-funcionarios', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
    try {
      const payload = z.object({
        lojaId: z.number().int().positive(),
        mesRef: z.string().regex(/^\d{4}-\d{2}-01$/),
        escsecaoId: z.number().int().positive()
      }).strict().parse(req.body);
      await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
      const resultado = await escalaService.limparHorariosFixosSecao({ ...payload, actor: req.user });
      return res.json({ resultado });
    } catch (error) {
      if (error.name === 'ZodError') return res.status(400).json({ error: 'Escopo da limpeza invalido.', details: error.errors });
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
  });

router.post('/fixos/remover', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      escfuncId: z.number().int().positive(),
      escsecaoId: z.number().int().positive(),
      DT: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    const result = await escalaService.deleteFixoEscala({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      escfuncId: payload.escfuncId,
      escsecaoId: payload.escsecaoId,
      dt: payload.DT,
      actor: req.user
    });
    await auditService.registerAudit({
      action: 'REMOVER_FIXO_ESCALA',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      details: payload
    });
    return res.json({ result });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados da remocao do fixo invalidos.', details: error.errors });
    return next(error);
  }
});

async function resolveLojaRequest(req, res, next) {
  try {
    const rawLojaId = Number(req.params.lojaId || req.query.lojaId || req.body.lojaId);
    if (rawLojaId) {
      const lojaCodigo = await catalogService.resolveLojaCodigo(rawLojaId);
      if (req.params.lojaId) req.params.lojaId = String(lojaCodigo);
      if (req.query.lojaId) req.query.lojaId = String(lojaCodigo);
      if (req.body.lojaId) req.body.lojaId = lojaCodigo;
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

function canAccessLoja(req, loja) {
  const lojas = req.user?.lojas || [];
  return lojas.includes(Number(loja)) || accessService.isGlobalStoreAccessUser(req.user);
}

function getLojasPermitidasParaConsulta(req) {
  if (accessService.isGlobalStoreAccessUser(req.user)) return null;
  return req.user?.lojas || [];
}

async function getLojasPermitidas(req, requestedLojaId = 'all') {
  if (requestedLojaId && requestedLojaId !== 'all') {
    const lojaCodigo = await catalogService.resolveLojaCodigo(Number(requestedLojaId));
    if (!canAccessLoja(req, lojaCodigo)) {
      const error = new Error('Usuario sem permissao para esta loja.');
      error.statusCode = 403;
      throw error;
    }
    return [lojaCodigo];
  }

  if (accessService.isGlobalStoreAccessUser(req.user)) {
    const lojas = await catalogService.listLojas();
    return lojas.map((loja) => Number(loja.LOJA)).filter(Boolean);
  }

  return [...new Set((req.user?.lojas || []).map(Number).filter(Boolean))];
}

async function getSecoesPermitidas(req, lojaId = null) {
  return accessService.getSecoesPermitidasUsuario(req.user, lojaId);
}

async function assertPayloadDentroDoEscopo(req, payload) {
  await accessService.assertFuncionariosPermitidos(req.user, payload.lojaId, payload.funcionarios || []);
  if (Number(payload.lojaId) < 700 || Number(payload.lojaId) > 799) return;
  const funcionarios = await catalogService.listFuncionariosByLoja(payload.lojaId, { mesRef: payload.mesRef });
  const byId = new Map(funcionarios.map((person) => [Number(person.ESCFUNC_ID), person]));
  for (const item of payload.funcionarios || []) {
    const person = byId.get(Number(item.escfuncId));
    if (!person) {
      const error = new Error('Funcionario nao encontrado no cadastro do posto.');
      error.statusCode = 404;
      throw error;
    }
    item.regimeEscala = person.REGIME_ESCALA || '5X2';
    item.dtAncora12x36 = person.DT_ANCORA_12X36 || null;
  }
}

router.get('/resumo', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = req.query.lojaId ? Number(req.query.lojaId) : null;
    const mesRef = req.query.mesRef || null;
    const lojasPermitidas = getLojasPermitidasParaConsulta(req);
    const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
    const escalas = await escalaService.listEscalasResumo({ lojaId, mesRef, lojasPermitidas, secoesPermitidas,
      escopoPorLoja: Array.isArray(secoesPermitidas) });
    return res.json({ escalas });
  } catch (error) {
    return next(error);
  }
});

router.get('/revisoes', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = Number(req.query.lojaId);
    const mesRef = req.query.mesRef;
    if (!lojaId || !mesRef) {
      return res.status(400).json({ error: 'lojaId e mesRef sao obrigatorios.' });
    }

    const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
    const revisoes = await escalaService.listEscalaRevisoes({ lojaId, mesRef, secoesPermitidas });
    return res.json({ revisoes });
  } catch (error) {
    return next(error);
  }
});


router.get('/historico', requireAdmin, requirePermission('historico', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = req.query.lojaId ? Number(req.query.lojaId) : null;
    const mesRef = req.query.mesRef || null;
    const lojasPermitidas = getLojasPermitidasParaConsulta(req);
    const historico = await escalaService.listHistoricoEscala({ lojaId, mesRef, lojasPermitidas });
    return res.json({ historico });
  } catch (error) {
    console.warn('Falha ao consultar historico de escala:', error?.message || error);
    return res.status(503).json({ error: 'Historico de auditoria indisponivel. Tente novamente mais tarde.' });
  }
});

router.get('/retificacoes-rh', requireRhReview, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const query = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/),
      escsecaoId: z.coerce.number().int().positive().optional(),
      status: z.enum(['PENDENTE', 'CONFERIDO', 'CONTESTADO', 'TODOS']).optional(),
      trocaFolga: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
      conferidasHoje: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
      search: z.string().trim().max(100).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      offset: z.coerce.number().int().min(0).optional()
    }).parse(req.query);
    return res.json(await rhRetificationService.listRetifications(query));
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Filtros de retificacoes invalidos.' });
    return next(error);
  }
});

router.post('/retificacoes-rh/conferir', requireRhReview, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const body = z.object({
      lojaId: z.number().int().positive(),
      items: z.array(z.object({
        eventoId: z.number().int().positive(),
        dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
      }).strict()).min(1).max(100),
      status: z.enum(['CONFERIDO', 'CONTESTADO']),
      motivo: z.string().trim().min(1).max(80).optional(),
      observacao: z.string().trim().max(500).optional()
    }).strict().refine((value) => value.status !== 'CONTESTADO' || (value.items.length === 1 && Boolean(value.motivo)),
      'Contestacao exige motivo e um unico dia.').parse(req.body);
    const unique = new Set(body.items.map((item) => `${item.eventoId}|${item.dia}`));
    if (unique.size !== body.items.length) return res.status(400).json({ error: 'Retificacoes duplicadas na selecao.' });
    return res.json(await rhRetificationService.reviewRetifications({ ...body, actor: req.user }));
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de conferencia invalidos.', details: error.issues });
    return next(error);
  }
});

router.get('/eventos', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const query = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      escfuncId: z.coerce.number().int().positive().optional(),
      escsecaoId: z.coerce.number().int().positive().optional(),
      escsubsecaoId: z.coerce.number().int().positive().optional(),
      acao: z.string().trim().max(80).optional(),
      origem: z.string().trim().max(40).optional(),
      situacao: z.string().trim().max(40).optional(),
      login: z.string().trim().max(100).optional(),
      funcionario: z.string().trim().max(100).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
      offset: z.coerce.number().int().min(0).optional()
    }).parse(req.query);
    const scope = {
      ...query,
      lojasPermitidas: [query.lojaId],
      secoesPermitidas: await getSecoesPermitidas(req, query.lojaId)
    };
    const [eventos, resumo] = await Promise.all([
      escalaEventService.listEvents(scope),
      (query.offset || 0) === 0 ? escalaEventService.summarizeEvents(scope) : Promise.resolve(null)
    ]);
    return res.json({ eventos, resumo });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Filtros de eventos invalidos.' });
    return next(error);
  }
});

router.get('/mensal', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = Number(req.query.lojaId);
    const mesRef = req.query.mesRef;
    if (!lojaId || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(String(mesRef || ''))) {
      return res.status(400).json({ error: 'lojaId e mesRef validos sao obrigatorios.' });
    }

    const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
    const escala = await escalaService.getEscalaMensal({ lojaId, mesRef, secoesPermitidas, reconciliar: reconciliarNaLeitura() });
    const progresso = await officializationService.getProgress({ lojaId, mesRef, secoesPermitidas, escala });
    const employeeIds = (escala.funcionarios || []).map((person) => Number(person.ESCFUNC_ID));
    const domingoAnterior = await previousSundayService.getPriorSunday({ lojaId, mesRef, employeeIds });
    const diaAnterior = domingoAnterior;
    const domingo6hHabilitado = false;
    return res.json({ escala, periodo: getOperationalPeriodIso(mesRef), progresso, domingoAnterior, diaAnterior, domingo6hHabilitado });
  } catch (error) {
    return next(error);
  }
});

router.get('/progresso', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const podeOficializar = req.user?.permissoes?.some((permissao) =>
      permissao.PAGINA === 'escalas' && Number(permissao.PODE_OFICIALIZAR) === 1);
    if (!['ADMIN', 'RH', 'GERENTE'].includes(String(req.user?.perfil || '').toUpperCase()) && !podeOficializar) {
      return res.status(403).json({ error: 'Perfil sem permissao para consultar o progresso.' });
    }
    const query = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      includeEmpty: z.string().optional()
    }).parse(req.query);
    const secoesPermitidas = await getSecoesPermitidas(req, query.lojaId);
    const relatorioAdmin = String(req.user?.perfil || '').toUpperCase() === 'ADMIN' && query.includeEmpty === '1';
    const progresso = await officializationService.getProgress({ ...query, secoesPermitidas,
      includeEmpty: relatorioAdmin, includeCritiques: !relatorioAdmin, reconciliar: reconciliarNaLeitura() });
    return res.json({ progresso });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Loja ou mes invalidos.' });
    return next(error);
  }
});

router.put('/oficializacao-loja', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.number().int().positive(), habilitada: z.boolean() }).parse(req.body);
    const found = await officializationService.setStoreEnabled(payload.lojaId, payload.habilitada);
    if (!found) return res.status(404).json({ error: 'Loja nao encontrada.' });
    await auditService.registerAudit({ action: 'ALTERAR_OFICIALIZACAO_LOJA', user: req.user,
      lojaId: payload.lojaId, details: { habilitada: payload.habilitada } });
    return res.json({ ok: true, habilitada: payload.habilitada });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Configuracao invalida.' });
    return next(error);
  }
});

router.put('/escopo-secoes-loja', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.number().int().positive(), habilitada: z.boolean() }).parse(req.body);
    const found = await sectionRolloutService.setStoreEnabled(payload.lojaId, payload.habilitada);
    if (!found) return res.status(404).json({ error: 'Loja nao encontrada.' });
    await auditService.registerAudit({ action: 'ALTERAR_ESCOPO_SECOES_LOJA', user: req.user,
      lojaId: payload.lojaId, details: { habilitada: payload.habilitada } });
    return res.json({ ok: true, habilitada: payload.habilitada });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Configuracao invalida.' });
    return next(error);
  }
});

router.put('/domingo-6h-loja', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.number().int().positive(), habilitada: z.boolean() }).parse(req.body);
    const found = await sundayShiftService.setStoreEnabled(payload.lojaId, payload.habilitada);
    if (!found) return res.status(404).json({ error: 'Loja nao encontrada.' });
    await auditService.registerAudit({ action: 'ALTERAR_DOMINGO_6H_LOJA', user: req.user,
      lojaId: payload.lojaId, details: { habilitada: payload.habilitada } });
    return res.json({ ok: true, habilitada: payload.habilitada });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Configuracao invalida.' });
    return next(error);
  }
});

router.put('/domingo-1x1-loja', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.number().int().positive(), habilitada: z.boolean() }).parse(req.body);
    const found = await sundayAlternationService.setStoreEnabled(payload.lojaId, payload.habilitada);
    if (!found) return res.status(404).json({ error: 'Loja nao encontrada.' });
    await auditService.registerAudit({ action: 'ALTERAR_DOMINGO_1X1_LOJA', user: req.user,
      lojaId: payload.lojaId, details: { habilitada: payload.habilitada } });
    return res.json({ ok: true, habilitada: payload.habilitada });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Configuracao invalida.' });
    return next(error);
  }
});

router.get('/criticas', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const query = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      escsecaoId: z.coerce.number().int().positive(),
      escfuncIds: z.string().regex(/^\d+(,\d+)*$/).optional()
    }).parse(req.query);
    const secoesPermitidas = await getSecoesPermitidas(req, query.lojaId);
    const escala = await escalaService.getEscalaMensal({ lojaId: query.lojaId, mesRef: query.mesRef, secoesPermitidas, reconciliar: reconciliarNaLeitura() });
    if (!(escala.secoes || []).some((secao) => Number(secao.ESCSECAO_ID) === query.escsecaoId)) {
      return res.status(404).json({ error: 'Secao nao encontrada na escala acessivel.' });
    }
    const ids = query.escfuncIds ? new Set(query.escfuncIds.split(',').map(Number)) : null;
    const funcionarios = (escala.funcionarios || [])
      .filter((funcionario) => Number(funcionario.ESCSECAO_ID) === query.escsecaoId
        && (!ids || ids.has(Number(funcionario.ESCFUNC_ID))))
      .map((funcionario) => ({
        escfuncId: Number(funcionario.ESCFUNC_ID), chapa: funcionario.CHAPA,
        nome: funcionario.NOME, funcao: funcionario.FUNCAO_DESCR,
        dtAdmiss: funcionario.DT_ADMISS, dtHrIncl: funcionario.DT_HR_INCL,
        dtTransferencia: funcionario.DT_TRANSFERENCIA,
        regimeEscala: funcionario.REGIME_ESCALA, dtAncora12x36: funcionario.DT_ANCORA_12X36,
        dias: (escala.dias || []).filter((dia) => Number(dia.ESCFUNC_ID) === Number(funcionario.ESCFUNC_ID))
      }));
    const { domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles } = await getRuleOptions(query.lojaId, { includeInactive: true });
    const domingoAnterior = await previousSundayService.getPriorSunday({ lojaId: query.lojaId, mesRef: query.mesRef,
      employeeIds: funcionarios.map((person) => person.escfuncId) });
    const domingoAnteriorPorFuncionario = previousSundayService.priorSundayByEmployee(domingoAnterior);
    const periodo = getOperationalPeriodIso(query.mesRef);
    const criticas = validarCriticasEscopo({ lojaId: query.lojaId, mesRef: query.mesRef, funcionarios,
      domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles, domingoAnteriorPorFuncionario, periodo });
    const grupos = agruparCriticasPorSubsecao({ escala, lojaId: query.lojaId, domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles, domingoAnteriorPorFuncionario, periodo })
      .filter((grupo) => Number(grupo.escsecaoId) === query.escsecaoId);
    return res.json({ criticas, grupos });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Filtros de criticas invalidos.' });
    return next(error);
  }
});

router.get('/mensal-lote', requirePermission('escalas', 'visualizar'), async (req, res, next) => {
  try {
    const mesRef = req.query.mesRef;
    if (!mesRef) {
      return res.status(400).json({ error: 'mesRef e obrigatorio.' });
    }

    const lojas = await getLojasPermitidas(req, req.query.lojaId || 'all');
    const escalas = [];
    for (const lojaId of lojas) {
      const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
      const escala = await escalaService.getEscalaMensal({ lojaId, mesRef, secoesPermitidas, reconciliar: reconciliarNaLeitura() });
      escalas.push({ lojaId, escala });
    }
    return res.json({ escalas });
  } catch (error) {
    return next(error);
  }
});

router.get('/rm/logs', requirePermission('integracao-rm', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojasPermitidas = getLojasPermitidasParaConsulta(req);
    const logs = await rmIntegrationService.listRmLogs({
      lojaId: req.query.lojaId ? Number(req.query.lojaId) : null,
      mesRef: req.query.mesRef || null,
      lojasPermitidas
    });
    return res.json({ logs });
  } catch (error) {
    return next(error);
  }
});

router.post('/rm/reprocessar', requirePermission('integracao-rm', 'reprocessar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      revisao: z.number().int().min(0),
      escfuncId: z.number().int().positive(),
      envioId: z.number().int().positive().optional()
    }).parse(req.body);
    const rm = await rmIntegrationService.reprocessarEnvioRm(payload);
    await auditService.registerAudit({
      action: 'REPROCESSAR_RM',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: payload.revisao,
      details: rm
    });
    return res.json({ ok: true, rm });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de reprocessamento invalidos.', details: error.errors });
    return next(error);
  }
});

router.get('/rm/reenvio-candidatos', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/)
    }).parse(req.query);
    const candidatos = await rmIntegrationService.listarCandidatosReenvioRm(payload);
    return res.json({ candidatos, periodo: getOperationalPeriodIso(payload.mesRef) });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Informe loja e competencia validas.' });
    return next(error);
  }
});

router.post('/rm/reenviar-revisao', requireAdmin, resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/),
      escfuncId: z.number().int().positive(),
      revisaoEsperada: z.number().int().min(0)
    }).strict().parse(req.body);
    const resultado = await rmIntegrationService.reenviarRevisaoAtualRm(payload);
    await auditService.registerAudit({ action: 'REENVIAR_REVISAO_RM', user: req.user,
      lojaId: payload.lojaId, mesRef: payload.mesRef, revisao: payload.revisaoEsperada,
      details: { escfuncId: payload.escfuncId, chapa: resultado.chapa, status: resultado.status,
        oficializada: resultado.oficializada, erros: resultado.erros?.join('; ') || null } });
    return res.json({ ok: resultado.status === 'ENVIADO', resultado });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de reenvio invalidos.' });
    return next(error);
  }
});

router.get('/rm/worker', requireAdmin, async (req, res, next) => {
  try {
    const worker = getRmOutboxWorker().getStatus();
    let fila = null;
    try {
      fila = await rmIntegrationService.resumoFilaRm();
    } catch (error) {
      fila = { erro: 'Nao foi possivel ler a fila RM.' };
    }
    return res.json({ worker, fila });
  } catch (error) {
    return next(error);
  }
});

router.get('/rm/envios', requirePermission('integracao-rm', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = req.query.lojaId ? Number(req.query.lojaId) : null;
    const envios = await rmIntegrationService.listEnviosRm({
      lojaId, mesRef: req.query.mesRef || null,
      lojasPermitidas: getLojasPermitidasParaConsulta(req)
    });
    return res.json({ envios });
  } catch (error) {
    return next(error);
  }
});

router.post('/oficializar', requirePermission('escalas', 'oficializar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      escsecaoId: z.number().int().positive()
    }).strict().parse(req.body);

    if (!isEditableMonth(payload.mesRef) && req.user.perfil !== 'ADMIN') {
      return res.status(403).json({ error: 'Somente Admin pode reoficializar escalas de meses anteriores.' });
    }
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    const progresso = await officializationService.getProgress({
      lojaId: payload.lojaId, mesRef: payload.mesRef,
      secoesPermitidas: await getSecoesPermitidas(req, payload.lojaId)
    });
    if (!progresso.habilitada) return res.status(403).json({ error: 'Oficializacao nao habilitada para esta loja.' });
    const secao = progresso.secoes.find((item) => item.escsecaoId === payload.escsecaoId);
    if (!secao || !secao.completa || secao.criticasBloqueantes || !Array.isArray(secao.escfuncIds) || !secao.escfuncIds.length) {
      return res.status(422).json({ error: 'Gere todos os dias e resolva as criticas da secao antes de oficializar.' });
    }

    const preRequisitosRm = await rmIntegrationService.validarPreRequisitosRm({ ...payload,
      escfuncIds: secao.escfuncIds });
    if (preRequisitosRm.errors?.length) {
      return res.status(422).json({
        error: 'Existem pendencias antes de oficializar a escala no RM.',
        errors: preRequisitosRm.errors,
        details: preRequisitosRm
      });
    }

    const relacionadas = [];
    const prontas = [];
    for (const candidata of officializationService.readyLinkedSections(
      progresso.secoes, payload.escsecaoId, payload.lojaId
    )) {
      if (!Array.isArray(candidata.escfuncIds) || !candidata.escfuncIds.length) continue;
      try {
        await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [candidata.escsecaoId]);
        const requisitos = await rmIntegrationService.validarPreRequisitosRm({
          lojaId: payload.lojaId, mesRef: payload.mesRef, escsecaoId: candidata.escsecaoId,
          escfuncIds: candidata.escfuncIds
        });
        if (requisitos.errors?.length) {
          relacionadas.push({ escsecaoId: candidata.escsecaoId, secao: candidata.secao,
            status: 'IGNORADA', motivo: requisitos.errors.join(' ') });
        } else prontas.push(candidata);
      } catch (error) {
        console.error(JSON.stringify({ event: 'related_officialization_preflight_error',
          lojaId: payload.lojaId, escsecaoId: candidata.escsecaoId, message: error.message }));
        relacionadas.push({ escsecaoId: candidata.escsecaoId, secao: candidata.secao,
          status: 'IGNORADA', motivo: 'Nao foi possivel validar esta secao; tente novamente.' });
      }
    }

    const result = await escalaService.oficializarEscala({ ...payload, escfuncIds: secao.escfuncIds, actor: req.user });
    if (!result.affectedRows) return res.status(404).json({ error: 'Escala ativa nao encontrada.' });
    const aprovadas = [{ secao, result }];
    for (const candidata of prontas) {
      try {
        const adicional = await escalaService.oficializarEscala({ ...payload,
          escsecaoId: candidata.escsecaoId, escfuncIds: candidata.escfuncIds, actor: req.user });
        if (adicional.affectedRows) aprovadas.push({ secao: candidata, result: adicional });
        else relacionadas.push({ escsecaoId: candidata.escsecaoId, secao: candidata.secao,
          status: 'IGNORADA', motivo: 'A escala mudou durante a oficializacao; recarregue o progresso.' });
      } catch (error) {
        console.error(JSON.stringify({ event: 'related_officialization_error',
          lojaId: payload.lojaId, escsecaoId: candidata.escsecaoId, message: error.message }));
        relacionadas.push({ escsecaoId: candidata.escsecaoId, secao: candidata.secao,
          status: 'IGNORADA', motivo: error.statusCode === 409 || error.statusCode === 422
            ? error.message : 'Nao foi possivel oficializar esta secao; verifique os logs.' });
      }
    }
    let rm;
    // Com o worker ativo para a loja, o envio fica na fila e a oficializacao responde sem esperar o RM.
    const envioAssincrono = getRmOutboxWorker().cobreLoja(payload.lojaId);
    for (const aprovada of aprovadas) {
      let resultadoRm;
      try {
        resultadoRm = envioAssincrono
          ? { enabled: true, status: 'PENDENTE', assincrono: true, pendentes: aprovada.result.affectedRows, enviados: 0, falhas: 0 }
          : await rmIntegrationService.processarOperacaoRm({ operacaoId: aprovada.result.operacaoId });
      } catch (error) {
        resultadoRm = { enabled: true, status: 'PENDENTE', pendentes: aprovada.result.affectedRows,
          enviados: 0, falhas: 0, error: error.message };
      }
      await auditService.registerAudit({
        action: 'OFICIALIZAR_ESCALA', user: req.user, lojaId: payload.lojaId, mesRef: payload.mesRef,
        revisao: aprovada.result.revisao,
        details: { escsecaoId: aprovada.secao.escsecaoId, oficializada: 1, rmStatus: resultadoRm.status,
          rmEnviados: resultadoRm.enviados, rmFalhas: resultadoRm.falhas, operacaoId: aprovada.result.operacaoId }
      });
      if (aprovada.secao.escsecaoId === payload.escsecaoId) rm = resultadoRm;
      else relacionadas.push({ escsecaoId: aprovada.secao.escsecaoId, secao: aprovada.secao.secao,
        status: 'OFICIALIZADA', affectedRows: aprovada.result.affectedRows, operacaoId: aprovada.result.operacaoId,
        rm: resultadoRm });
    }
    return res.json({ ok: true, revisao: result.revisao, affectedRows: result.affectedRows,
      operacaoId: result.operacaoId, rm, relacionadas });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de oficializacao invalidos.', details: error.errors });
    if (error.statusCode === 422 && Array.isArray(error.details)) {
      return res.status(422).json({ error: error.message, errors: error.details });
    }
    return next(error);
  }
});

router.post('/inativar', requireAdmin, requirePermission('escalas', 'inativar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = z.object({
      lojaId: z.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).parse(req.body);

    const result = await escalaService.inativarEscala({ ...payload, actor: req.user });
    if (!result.affectedRows) return res.status(404).json({ error: 'Escala ativa nao encontrada.' });
    await auditService.registerAudit({
      action: 'INATIVAR_ESCALA',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: result.revisao,
      details: { ativa: 0, oficializada: 0 }
    });
    return res.json({ ok: true, revisao: result.revisao, affectedRows: result.affectedRows });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de inativacao invalidos.', details: error.errors });
    return next(error);
  }
});
router.get('/', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const lojaId = req.query.lojaId ? Number(req.query.lojaId) : null;
    const mesRef = req.query.mesRef;
    if (!lojaId || !mesRef) {
      const lojasPermitidas = getLojasPermitidasParaConsulta(req);
      const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
      const escalas = await escalaService.listEscalasResumo({ lojaId, mesRef, lojasPermitidas, secoesPermitidas,
        escopoPorLoja: Array.isArray(secoesPermitidas) });
      return res.json({ escalas });
    }

    const secoesPermitidas = await getSecoesPermitidas(req, lojaId);
    const escalas = await escalaService.listEscalas({ lojaId, mesRef, secoesPermitidas });
    return res.json({ escalas });
  } catch (error) {
    return next(error);
  }
});

router.post('/validar', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = saveSchema.parse(req.body);
    await assertPayloadDentroDoEscopo(req, payload);
    if (payload.edicaoEmLote && payload.funcionarios.length !== 1) {
      return res.status(422).json({ error: 'A edicao em lote exige um funcionario por operacao.' });
    }
    const anteriores = await Promise.all(payload.funcionarios.map((funcionario) => escalaService.getEscalaFuncionarioAtual({
      lojaId: payload.lojaId, mesRef: payload.mesRef, escfuncId: funcionario.escfuncId
    })));
    const ruleErrors = validateEscalaPayload(payload, await getRuleOptions(payload.lojaId));
    const ausenciaErrors = await escalaService.validateAusencias({
      lojaId: payload.lojaId,
      funcionarios: payload.funcionarios, anteriores
    });
    const errors = [...ruleErrors, ...ausenciaErrors];
    return res.json({ ok: ausenciaErrors.length === 0 && (payload.edicaoEmLote || ruleErrors.length === 0), errors });
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Formato da escala invalido.', details: error.errors });
    }
    return next(error);
  }
});

router.post('/funcionarios/revisao', requirePermission('escalas-funcionarios', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = saveSchema.parse(req.body);
    if (!payload.funcionarios.length || payload.funcionarios.length > 500) {
      return res.status(400).json({ error: 'Informe de 1 a 500 funcionarios alterados.' });
    }
    if (payload.edicaoEmLote && payload.funcionarios.length !== 1) {
      return res.status(422).json({ error: 'A edicao em lote exige um funcionario por operacao.' });
    }
    await assertPayloadDentroDoEscopo(req, payload);
    let anteriores;
    if (payload.edicaoRapida || payload.edicaoPontual) {
      if (payload.funcionarios.length !== 1 || payload.funcionarios[0].dias.length !== 1) {
        return res.status(422).json({ error: 'A edicao rapida exige exatamente um funcionario e um dia.' });
      }
      anteriores = [await escalaService.getEscalaFuncionarioAtual({
        lojaId: payload.lojaId, mesRef: payload.mesRef, escfuncId: payload.funcionarios[0].escfuncId
      })];
      if (!anteriores[0]) return res.status(422).json({ error: 'A edicao rapida exige uma escala existente para um funcionario.' });
      const diaEditado = payload.funcionarios[0].dias[0];
      const diaAnterior = anteriores[0].dias.find((dia) => normalizeScheduleDay(dia).data === diaEditado.data);
      if (diaAnterior) {
        if (diaEditado.jornadaMinutos === undefined) diaEditado.jornadaMinutos = diaAnterior.JORNADA_MINUTOS ?? null;
        if (diaEditado.intervaloMinutos === undefined) diaEditado.intervaloMinutos = diaAnterior.INTERVALO_MINUTOS ?? null;
      }
      const quickError = validateQuickRestWorkEdit(payload.funcionarios[0], anteriores[0].dias,
        { allowShiftChange: payload.edicaoPontual === true,
          lojaId: payload.lojaId,
          apprenticeProfiles: await catalogService.getAllowedProfileKeys(payload.lojaId, null, { apprentice: true }),
          allowedProfiles: await catalogService.getAllowedProfileKeys(payload.lojaId) });
      if (quickError) return res.status(422).json({ error: quickError });
      const alteracao = buildDiaAlteracoes(anteriores[0].dias, payload.funcionarios[0].dias)[0];
      const fixos = await escalaService.listFixosEscala({ lojaId: payload.lojaId, mesRef: payload.mesRef,
        escsecaoId: Number(payload.funcionarios[0].escsecaoId) });
      if (fixos.some((fixo) => Number(fixo.ESCFUNC_ID) === payload.funcionarios[0].escfuncId
        && normalizeScheduleDay(fixo).data === alteracao.data)) {
        return res.status(422).json({ error: 'Dia com fixo deve ser alterado pelo editor de fixos.' });
      }
      const dias = anteriores[0].dias.map(normalizeScheduleDay).map((dia) =>
        dia.data === alteracao.data ? payload.funcionarios[0].dias[0] : dia);
      payload.funcionarios[0].dias = dias;
    }
    if (!anteriores) anteriores = await Promise.all(payload.funcionarios.map((funcionario) =>
      escalaService.getEscalaFuncionarioAtual({
        lojaId: payload.lojaId, mesRef: payload.mesRef, escfuncId: funcionario.escfuncId
      })
    ));
    const errors = validateEscalaPayload(payload, await getRuleOptions(payload.lojaId));
    const ausenciaErrors = await escalaService.validateAusencias({ funcionarios: payload.funcionarios, anteriores });
    if (ausenciaErrors.length || (!payload.edicaoRapida && !payload.edicaoPontual && !payload.edicaoEmLote && errors.length)) return res.status(422).json({ errors: [...errors, ...ausenciaErrors] });
    const operacaoId = payload.operacaoId || escalaEventService.createOperationId();
    const saved = await escalaService.saveEscalasFuncionariosRevision({ ...payload, oficializada: 0, operacaoId, actor: req.user });
    await Promise.all(saved.map((item, index) => auditService.registerAudit({
      action: 'EDITAR_ESCALA_FUNCIONARIO',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: item.revisao,
      referenceId: item.escprogId,
      details: {
        operacaoId,
        escfuncId: payload.funcionarios[index].escfuncId,
        chapa: payload.funcionarios[index].chapa,
        revisaoAnterior: anteriores[index]?.revisao ?? null,
        revisaoNova: item.revisao,
        alteracoes: buildDiaAlteracoes(anteriores[index]?.dias || [], payload.funcionarios[index].dias)
      }
    })));
    return res.status(201).json({ saved, operacaoId, criticas: payload.edicaoRapida || payload.edicaoPontual || payload.edicaoEmLote ? errors : [] });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Formato da escala invalido.', details: error.errors });
    return next(error);
  }
});

router.get('/operacoes/:operacaoId', requirePermission('escalas', 'visualizar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const query = z.object({
      lojaId: z.coerce.number().int().positive(),
      mesRef: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).parse(req.query);
    const operacaoId = z.string().uuid().parse(req.params.operacaoId);
    const confirmacao = await escalaService.getCommittedDraftOperation({
      ...query, operacaoId, usuarioId: Number(req.user.sub)
    });
    return res.json({ confirmada: Boolean(confirmacao), confirmacao });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados da operacao invalidos.' });
    return next(error);
  }
});

router.post('/funcionario/revisao', requirePermission('escalas-funcionarios', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = saveSchema.parse(req.body);
    if (payload.funcionarios.length !== 1) {
      return res.status(400).json({ error: 'Informe exatamente um funcionario para a revisao individual.' });
    }
    await assertPayloadDentroDoEscopo(req, payload);
    const funcionarioPayload = payload.funcionarios[0];
    const escalaAnterior = await escalaService.getEscalaFuncionarioAtual({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      escfuncId: funcionarioPayload.escfuncId
    });
    const ruleErrors = validateEscalaPayload(payload, await getRuleOptions(payload.lojaId));
    if (ruleErrors.length > 0) return res.status(422).json({ errors: ruleErrors });
    const ausenciaErrors = await escalaService.validateAusencias({ funcionarios: payload.funcionarios, anteriores: [escalaAnterior] });
    if (ausenciaErrors.length > 0) return res.status(422).json({ errors: ausenciaErrors });
    const alteracoes = buildDiaAlteracoes(escalaAnterior?.dias || [], funcionarioPayload.dias);
    const saved = await escalaService.saveEscalaFuncionarioRevision({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      funcionario: funcionarioPayload,
      dias: funcionarioPayload.dias,
      oficializada: 0,
      actor: req.user
    });
    await auditService.registerAudit({
      action: 'EDITAR_ESCALA_FUNCIONARIO',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: saved.revisao,
      referenceId: saved.escprogId,
      details: {
        escfuncId: funcionarioPayload.escfuncId,
        chapa: funcionarioPayload.chapa,
        revisaoAnterior: escalaAnterior?.revisao ?? null,
        revisaoNova: saved.revisao,
        diasRecebidos: funcionarioPayload.dias.length,
        diasAlterados: alteracoes.length,
        alteracoes,
        programacoes: [...new Set(funcionarioPayload.dias.map((dia) => dia.programacao || 'TRB'))],
        justificativa: payload.justificativa || funcionarioPayload.dias.find((dia) => dia.justificativa)?.justificativa || null
      }
    });
    return res.status(201).json({ saved: [saved] });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Formato da escala invalido.', details: error.errors });
    return next(error);
  }
});

async function getFuncionarioParaEdicaoHorario(req, payload) {
  const secoesPermitidas = await getSecoesPermitidas(req, payload.lojaId);
  const funcionarios = await catalogService.listFuncionariosByLoja(payload.lojaId, {
    mesRef: payload.mesRef, secoesPermitidas
  });
  const funcionario = funcionarios.find((item) => Number(item.ESCFUNC_ID) === Number(payload.escfuncId));
  if (!funcionario) {
    const error = new Error('Funcionario nao encontrado para a loja ou secoes permitidas.');
    error.statusCode = 404;
    throw error;
  }
  await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [Number(funcionario.ESCSECAO_ID)]);
  return funcionario;
}

router.post('/funcionario/horario/preview', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    if (!req.body?.mesRef || req.body?.aplicarNaEscala === false) {
      return res.status(422).json({ error: 'Informe o mes da escala. O horario-base e os dias editaveis devem ser atualizados juntos.' });
    }
    const payload = horarioFuncionarioSchema.parse(req.body);
    if (!isEditableMonth(payload.mesRef) && req.user?.perfil !== 'ADMIN') return res.status(422).json({ error: 'Horarios de meses anteriores nao podem ser alterados.' });
    const funcionario = await getFuncionarioParaEdicaoHorario(req, payload);
    if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) return res.status(422).json({ error: 'Altere o horario 12x36 na configuracao do regime do funcionario.' });
    const errors = validarHorarioBaseSelecionado(payload, funcionario, await getRuleOptions(payload.lojaId));
    if (errors.length) return res.status(422).json({ error: 'Horario do funcionario invalido.', details: errors });
    const impacto = await escalaService.previewHorarioFuncionarioEscala({
      lojaId: payload.lojaId, mesRef: payload.mesRef, escfuncId: payload.escfuncId,
      horario: payload,
      actor: req.user
    });
    return res.json({ impacto });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de horario invalidos.', details: error.errors });
    return next(error);
  }
});

router.patch('/funcionario/horario', requirePermission('escalas', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    if (!req.body?.mesRef || req.body?.aplicarNaEscala === false) {
      return res.status(422).json({ error: 'Informe o mes da escala. O horario-base e os dias editaveis devem ser atualizados juntos.' });
    }
    const payload = horarioFuncionarioSchema.parse(req.body);
    if (!isEditableMonth(payload.mesRef) && req.user?.perfil !== 'ADMIN') return res.status(422).json({ error: 'Horarios de meses anteriores nao podem ser alterados.' });
    const funcionario = await getFuncionarioParaEdicaoHorario(req, payload);
    if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) return res.status(422).json({ error: 'Altere o horario 12x36 na configuracao do regime do funcionario.' });
    const errors = validarHorarioBaseSelecionado(payload, funcionario, await getRuleOptions(payload.lojaId));
    if (errors.length) return res.status(422).json({ error: 'Horario do funcionario invalido.', details: errors });

    const horario = {
      HR_ENT1: payload.HR_ENT1,
      HR_SAI1: payload.HR_SAI1,
      HR_ENT2: payload.HR_ENT2,
      HR_SAI2: payload.HR_SAI2,
      jornadaMinutos: payload.jornadaMinutos ?? null,
      intervaloMinutos: payload.intervaloMinutos ?? null
    };
    const atualizacao = await escalaService.updateHorarioFuncionarioEscala({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      funcionario,
      horario,
      actor: req.user
    });
    const { funcionario: funcionarioAtualizado, saved, diasAlterados, mesesAtualizados } = atualizacao;

    await auditService.registerAudit({
      action: 'EDITAR_HORARIO_FUNCIONARIO',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef || null,
      revisao: saved?.revisao || null,
      referenceId: saved?.escprogId || payload.escfuncId,
      details: {
        escfuncId: payload.escfuncId,
        chapa: funcionarioAtualizado.CHAPA || funcionario.CHAPA,
        horario,
        aplicarNaEscala: true,
        escalaAtualizada: Boolean(saved),
        diasAlterados,
        mesesAtualizados
      }
    });

    return res.json({ funcionario: funcionarioAtualizado, escalaAtualizada: Boolean(saved), saved, diasAlterados, mesesAtualizados });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de horario invalidos.', details: error.errors });
    return next(error);
  }
});

router.post('/funcionario/sincronizar-rm', requirePermission('escalas-funcionarios', 'editar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = syncFuncionarioRmSchema.parse(req.body);
    const secoesPermitidas = await getSecoesPermitidas(req, payload.lojaId);
    const funcionarios = await catalogService.listFuncionariosByLoja(payload.lojaId, { mesRef: payload.mesRef, secoesPermitidas });
    const funcionario = funcionarios.find((item) => Number(item.ESCFUNC_ID) === Number(payload.escfuncId));
    if (!funcionario) return res.status(404).json({ error: 'Funcionario nao encontrado para a loja informada.' });
    if (!funcionario.CPF) {
      return res.status(422).json({ error: `CPF nao cadastrado para o funcionario ${funcionario.CHAPA}. Atualize SGN_ESC_FUNCIONARIO.CPF antes de sincronizar com o RM.` });
    }

    const periodo = getOperationalPeriodIso(payload.mesRef);
    const consultaRm = await rmIntegrationService.consultarFolgasFuncionarioMes({
      cpf: funcionario.CPF,
      inicio: periodo.inicio,
      fim: periodo.fim,
      codColigadaFallback: funcionario.CODCOLIGADA
    });

    const saved = await escalaService.sincronizarEscalaFuncionarioComRm({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      escfuncId: payload.escfuncId,
      rmFolgaDatas: consultaRm.datas,
      actor: req.user
    });

    await auditService.registerAudit({
      action: 'SINCRONIZAR_FUNCIONARIO_RM',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: saved.revisao,
      referenceId: saved.escprogId,
      details: {
        escfuncId: payload.escfuncId,
        chapa: funcionario.CHAPA,
        codTabFolga: consultaRm.codTabFolga,
        periodo,
        folgasRm: consultaRm.datas.length,
        alterado: saved.alterado,
        alteracoes: saved.alteracoes?.length || 0,
        revisaoAnterior: saved.revisaoAnterior ?? null,
        revisaoNova: saved.revisao
      }
    });

    return res.json({
      ok: true,
      funcionario: { escfuncId: payload.escfuncId, chapa: funcionario.CHAPA, nome: funcionario.NOME },
      rm: { codTabFolga: consultaRm.codTabFolga, folgas: consultaRm.datas, periodo },
      saved
    });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Parametros de sincronizacao invalidos.', details: error.errors });
    return next(error);
  }
});

router.get('/:escprogId/dias', requirePermission('escalas', 'visualizar'), async (req, res, next) => {
  try {
    const header = await escalaService.getEscalaHeader(Number(req.params.escprogId));
    if (!header) {
      return res.status(404).json({ error: 'Escala nao encontrada.' });
    }

    const loja = Number(header.LOJA);
    if (!canAccessLoja(req, loja)) {
      return res.status(403).json({ error: 'Usuario sem permissao para esta escala.' });
    }
    await accessService.assertSecoesPermitidas(req.user, loja, [header.ESCSECAO_ID || header.escsecao_id]);

    const dias = await escalaService.getEscalaDias(Number(req.params.escprogId));
    res.json({ dias });
  } catch (error) {
    return next(error);
  }
});

router.patch('/:escprogId/dias/:escprogdiaId', requirePermission('escalas', 'editar'), async (req, res, next) => {
  try {
    const header = await escalaService.getEscalaHeader(Number(req.params.escprogId));
    if (!header) {
      return res.status(404).json({ error: 'Escala nao encontrada.' });
    }

    const loja = Number(header.LOJA);
    if (!canAccessLoja(req, loja)) {
      return res.status(403).json({ error: 'Usuario sem permissao para esta escala.' });
    }
    await accessService.assertSecoesPermitidas(req.user, loja, [header.ESCSECAO_ID || header.escsecao_id]);

    const data = diaSchema.parse(req.body);
    const diasAntes = await escalaService.getEscalaDias(Number(req.params.escprogId));
    const diaAnterior = diasAntes.find((item) => Number(item.ESCPROGDIA_ID || item.escprogdia_id) === Number(req.params.escprogdiaId));
    const dia = await escalaService.updateEscalaDia({
      escprogId: Number(req.params.escprogId),
      escprogdiaId: Number(req.params.escprogdiaId),
      data,
      actor: req.user
    });

    if (!dia) {
      return res.status(404).json({ error: 'Dia da escala nao encontrado.' });
    }

    const alteracoes = buildDiaAlteracoes(diaAnterior ? [diaAnterior] : [], [dia]);
    await auditService.registerAudit({
      action: 'EDITAR_DIA_ESCALA',
      user: req.user,
      lojaId: loja,
      mesRef: header.MES_REF,
      revisao: dia.REVISAO || header.REVISAO,
      referenceId: dia.NEW_ESCPROG_ID || Number(req.params.escprogId),
      details: {
        escprogId: Number(req.params.escprogId),
        escprogdiaId: Number(req.params.escprogdiaId),
        revisaoAnterior: header.REVISAO,
        revisaoNova: dia.REVISAO || header.REVISAO,
        alteracoes,
        programacao: data.PROGRAMACAO
      }
    });

    return res.json({ dia });
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Campos do dia invalidos.', details: error.errors });
    }
    return next(error);
  }
});

router.post('/', requirePermission('escalas', 'criar'), resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const payload = saveSchema.parse(req.body);
    await assertPayloadDentroDoEscopo(req, payload);
    const ruleErrors = validateEscalaPayload(payload, await getRuleOptions(payload.lojaId));
    if (ruleErrors.length > 0) {
      return res.status(422).json({ errors: ruleErrors });
    }

    const ausenciaErrors = await escalaService.validateAusencias({
      lojaId: payload.lojaId,
      funcionarios: payload.funcionarios
    });
    if (ausenciaErrors.length > 0) {
      return res.status(422).json({ errors: ausenciaErrors });
    }

    const saved = await escalaService.saveEscalasBatch({
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      escalaOrigemId: payload.escalaOrigemId,
      funcionarios: payload.funcionarios,
      oficializada: payload.oficializada || 0,
      actor: req.user
    });

    await auditService.registerAudit({
      action: 'SALVAR_ESCALA',
      user: req.user,
      lojaId: payload.lojaId,
      mesRef: payload.mesRef,
      revisao: saved[0]?.revisao,
      referenceId: saved[0]?.escprogId,
      details: {
        funcionarios: payload.funcionarios.length,
        secoes: new Set(payload.funcionarios.map((funcionario) => funcionario.escsecaoId || funcionario.ESCSECAO_ID).filter(Boolean)).size,
        oficializada: payload.oficializada || 0
      }
    });

    return res.status(201).json({ saved });
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Formato da escala invalido.', details: error.errors });
    }
    return next(error);
  }
});

module.exports = router;
