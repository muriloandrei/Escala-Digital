// API da Escala v2 (escopo v2). Rotas finas: validam com zod, checam loja e as tres camadas da v2
// e chamam os servicos existentes. Etapa 1: so leitura da escala e cobertura com minimo manual.
const express = require('express');
const { z } = require('zod');
const { requireLojaAccess, requireAdmin } = require('../../middleware/auth');
const { resolveLojaRequest } = require('../../middleware/lojaRequest');
const { requireV2Access, requireV2AccessAlguma, v2Habilitada, temPermissaoPagina } = require('../../middleware/v2Access');
const accessService = require('../../services/accessService');
const catalogService = require('../../services/catalogService');
const coberturaService = require('../../services/coberturaService');
const escalaV2Service = require('../../services/escalaV2Service');
const escalaV2EdicaoService = require('../../services/escalaV2EdicaoService');
const escalaV2FuncionariosService = require('../../services/escalaV2FuncionariosService');
const { getEnv } = require('../../config/env');
const v2PilotoService = require('../../services/v2PilotoService');
const vendasService = require('../../services/vendasService');
const produtividadeService = require('../../services/produtividadeService');
const workRegimeService = require('../../services/workRegimeService');
const auditService = require('../../services/auditService');
const escalaService = require('../../services/escalaService');
const escalaEventService = require('../../services/escalaEventService');
const { isEditableMonth } = require('../../domain/editableMonth');
const { codSecaoBase } = require('../../../shared/rules/cobertura');

const router = express.Router();

const mesRefSchema = z.string().regex(/^\d{4}-\d{2}-01$/, 'Competencia invalida.');
const lojaQuery = z.object({ lojaId: z.coerce.number().int().positive() }).strict();
const coberturaQuery = z.object({ lojaId: z.coerce.number().int().positive(), mesRef: mesRefSchema }).strict();
const escalaQuery = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  secao: z.coerce.number().int().positive().optional()
}).strict();
const diaQuery = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  escfuncId: z.coerce.number().int().positive(),
  data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
}).strict();
const horaSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const sessaoBody = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  escsecaoId: z.number().int().positive()
}).strict();
const sessaoAcaoBody = z.object({ lojaId: z.coerce.number().int().positive() }).strict();
const concluirBody = z.object({
  lojaId: z.coerce.number().int().positive(),
  justificativa: z.string().trim().max(500).nullable().optional()
}).strict();
const alteracoesBody = z.object({
  sessaoId: z.number().int().positive(),
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  escsecaoId: z.number().int().positive(),
  operacoes: z.array(z.object({
    clientOpId: z.string().uuid(),
    escfuncId: z.number().int().positive(),
    data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    programacao: z.enum(['TRB', 'F', 'FDO', 'FDX']),
    horario: z.object({
      hrEnt1: horaSchema, hrSai1: horaSchema,
      hrEnt2: horaSchema.nullable().optional(), hrSai2: horaSchema.nullable().optional(),
      jornadaMinutos: z.number().int().min(1).max(1440).nullable().optional(),
      intervaloMinutos: z.number().int().min(0).max(600).nullable().optional()
    }).strict().nullable().optional(),
    revisaoBase: z.number().int().min(0)
  }).strict().refine((op) => op.programacao !== 'TRB' || Boolean(op.horario), 'Trabalho exige horario.')).min(1).max(200)
}).strict();
const funcionariosHorarioBody = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  escsecaoId: z.number().int().positive(),
  escfuncIds: z.array(z.number().int().positive()).min(1).max(300),
  horario: z.object({
    hrEnt1: horaSchema, hrSai1: horaSchema,
    hrEnt2: horaSchema.nullable().optional(), hrSai2: horaSchema.nullable().optional(),
    jornadaMinutos: z.number().int().min(1).max(1440).nullable().optional(),
    intervaloMinutos: z.number().int().min(0).max(600).nullable().optional()
  }).strict().refine((horario) => Boolean(horario.hrEnt2) === Boolean(horario.hrSai2), 'Informe a entrada e a saida do segundo trecho.')
}).strict();
const funcionariosRegimeBody = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  escsecaoId: z.number().int().positive(),
  escfuncIds: z.array(z.number().int().positive()).min(1).max(300),
  regime: z.enum(['5X2', '12X36']),
  dtAncora: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  horario: z.object({ hrEnt1: horaSchema, hrSai1: horaSchema, hrEnt2: horaSchema, hrSai2: horaSchema }).strict().nullable().optional(),
  regerar: z.boolean().optional()
}).strict().refine((body) => body.regime !== '12X36' || (Boolean(body.dtAncora) && Boolean(body.horario)),
  'No 12x36 informe a data do primeiro plantao e o horario.');
const regimeMistoBody = z.object({ habilitado: z.boolean() }).strict();
const minimoBody = z.object({
  lojaId: z.coerce.number().int().positive(),
  mesRef: mesRefSchema,
  codSecao: z.string().trim().min(1).max(30),
  itens: z.array(z.object({
    diaSemana: z.number().int().min(1).max(7),
    horaIni: z.number().int().min(0).max(23),
    horaFim: z.number().int().min(1).max(24),
    qtdeMin: z.number().int().min(0).max(999).nullable()
  }).strict()).max(7 * 24)
}).strict();
const pilotoBody = z.object({
  usuarioId: z.number().int().positive().nullable().optional(),
  recurso: z.enum(v2PilotoService.RECURSOS),
  dtIni: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dtFim: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  ativo: z.boolean().optional()
}).strict();

function invalido(res, error, mensagem) {
  if (error.name === 'ZodError') return res.status(400).json({ error: mensagem });
  return null;
}

// O que a interface pode mostrar para esta loja (links e rotas da v2). Nao libera nada sozinho.
router.get('/acesso', resolveLojaRequest, requireLojaAccess, async (req, res, next) => {
  try {
    const { lojaId } = lojaQuery.parse(req.query);
    if (!v2Habilitada()) return res.json({ enabled: false, recursos: [], paginas: {} });
    const { disponivel, recursos } = await v2PilotoService.recursosDoUsuario({ lojaId, usuarioId: req.user?.sub });
    const [escala, cobertura, coberturaEditar] = await Promise.all([
      temPermissaoPagina(req.user, 'escala-v2'), temPermissaoPagina(req.user, 'cobertura'),
      temPermissaoPagina(req.user, 'cobertura', 'editar')]);
    return res.json({ enabled: true, pilotoDisponivel: disponivel, recursos: [...recursos],
      paginas: { escalaV2: escala, cobertura, coberturaEditar } });
  } catch (error) {
    return invalido(res, error, 'Loja invalida.') || next(error);
  }
});

router.get('/cobertura', resolveLojaRequest, requireLojaAccess, requireV2Access('VISUALIZAR', 'cobertura'),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef } = coberturaQuery.parse(req.query);
      const [secoesPermitidas, piloto] = await Promise.all([accessService.getSecoesPermitidasUsuario(req.user, lojaId),
        v2PilotoService.recursosDoUsuario({ lojaId, usuarioId: req.user?.sub })]);
      return res.json(await coberturaService.getCobertura({ lojaId, mesRef, secoesPermitidas,
        usarVendas: piloto.recursos.has('VENDAS') }));
    } catch (error) {
      return invalido(res, error, 'Loja ou competencia invalidas.') || next(error);
    }
  });

// Movimento de vendas projetado da competencia (escopo v2, secao 3.4): indice 1-5 por dia e faixa para quem
// ve a Cobertura ou a escala v2 com o recurso VENDAS; cupons e R$ so com a pagina vendas-valor.
router.get('/movimento', resolveLojaRequest, requireLojaAccess, requireV2AccessAlguma('VENDAS', ['cobertura', 'escala-v2']),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef } = coberturaQuery.parse(req.query);
      const incluirValores = await temPermissaoPagina(req.user, 'vendas-valor');
      return res.json(await vendasService.getMovimento({ lojaId, mesRef, incluirValores }));
    } catch (error) {
      return invalido(res, error, 'Loja ou competencia invalidas.') || next(error);
    }
  });

router.get('/cobertura-minima', resolveLojaRequest, requireLojaAccess, requireV2Access('VISUALIZAR', 'cobertura'),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef } = coberturaQuery.parse(req.query);
      const minimos = await coberturaService.listarMinimos({ lojaId, mesRef });
      return res.json({ disponivel: minimos !== null, minimos: minimos || [],
        faixas: coberturaService.faixasDaLoja({ lojaId, mesRef }).map(([horaIni, horaFim]) => ({ horaIni, horaFim })) });
    } catch (error) {
      return invalido(res, error, 'Loja ou competencia invalidas.') || next(error);
    }
  });

router.put('/cobertura-minima', resolveLojaRequest, requireLojaAccess, requireV2Access('VISUALIZAR', 'cobertura', 'editar'),
  async (req, res, next) => {
    try {
      const payload = minimoBody.parse(req.body);
      // So secoes da loja que o usuario enxerga.
      const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(req.user, payload.lojaId);
      const secoes = await catalogService.listSecoesByLoja(payload.lojaId, { secoesPermitidas });
      const base = codSecaoBase(payload.codSecao);
      if (!secoes.some((secao) => codSecaoBase(secao.COD_SECAO || secao.cod_secao) === base)) {
        return res.status(403).json({ error: 'Usuario sem permissao para esta secao.' });
      }
      const minimos = await coberturaService.salvarMinimoSecao({ ...payload, usuario: req.user?.login });
      await auditService.registerAudit({ action: 'ALTERAR_COBERTURA_MINIMA', entity: 'COBERTURA', user: req.user,
        lojaId: payload.lojaId, mesRef: payload.mesRef, details: { codSecaoBase: base, faixas: payload.itens.length } });
      return res.json({ minimos });
    } catch (error) {
      return invalido(res, error, 'Dados do minimo invalidos.') || next(error);
    }
  });

// Escala v2 em Modo Visualizacao: uma leitura com grade, criticas, cobertura da secao e status no RM.
router.get('/escala', resolveLojaRequest, requireLojaAccess, requireV2Access('VISUALIZAR', 'escala-v2'),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef, secao } = escalaQuery.parse(req.query);
      const [secoesPermitidas, podeVerMotivoRm, paginaEditar, piloto] = await Promise.all([
        accessService.getSecoesPermitidasUsuario(req.user, lojaId), temPermissaoPagina(req.user, 'integracao-rm'),
        temPermissaoPagina(req.user, 'escala-v2', 'editar'), v2PilotoService.recursosDoUsuario({ lojaId, usuarioId: req.user?.sub })]);
      const edicaoPermitida = paginaEditar && piloto.recursos.has('EDITAR');
      const escala = await escalaV2Service.getEscalaVisualizacao({ lojaId, mesRef, escsecaoId: secao || null,
        secoesPermitidas, podeVerMotivoRm, incluirEdicao: edicaoPermitida, usarVendas: piloto.recursos.has('VENDAS'),
        reconciliar: getEnv().escala?.reconciliacaoNaLeitura !== false });
      const [regimeMisto, podeRegime] = edicaoPermitida
        ? await Promise.all([workRegimeService.getStoreEnabled(lojaId), temPermissaoPagina(req.user, 'funcionarios', 'editar')])
        : [false, false];
      // Retificacao: editar escala ja oficializada pede quem possa reoficializar (e ADMIN em meses anteriores).
      const retificacao = edicaoPermitida && (isEditableMonth(mesRef) || req.user?.perfil === 'ADMIN')
        && await temPermissaoPagina(req.user, 'escalas', 'oficializar');
      return res.json({ ...escala, edicao: { permitida: edicaoPermitida, regimeMisto, regime: regimeMisto && podeRegime,
        retificacao, alteraTipoOficializada: retificacao && escalaEventService.podeAlterarEscalaOficializada(req.user, mesRef),
        retroativo: escalaService.podeRetificarRetroativamente(req.user, 'EDITAR_DIA_ESCALA') } });
    } catch (error) {
      return invalido(res, error, 'Loja, competencia ou secao invalidas.') || next(error);
    }
  });

// Historico de um dia (painel de detalhes): quem alterou e quando. So leitura.
router.get('/escala/dia', resolveLojaRequest, requireLojaAccess, requireV2Access('VISUALIZAR', 'escala-v2'),
  async (req, res, next) => {
    try {
      const query = diaQuery.parse(req.query);
      const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(req.user, query.lojaId);
      return res.json({ historico: await escalaV2Service.historicoDia({ ...query, secoesPermitidas }) });
    } catch (error) {
      return invalido(res, error, 'Filtros do dia invalidos.') || next(error);
    }
  });

// Modo Edicao (etapa 2): sessao, heartbeat, conclusao e lote do auto-save. Exige o recurso EDITAR do
// piloto e a pagina escala-v2/editar; a regra de gravacao e a mesma da v1 (escalaService).
function erroEdicao(res, error, next, mensagem) {
  if (error.name === 'ZodError') return res.status(400).json({ error: mensagem });
  if (error.codigo && error.statusCode < 500) {
    return res.status(error.statusCode).json({ error: error.message, codigo: error.codigo,
      ...(Array.isArray(error.erros) ? { errors: error.erros } : {}),
      ...(error.funcionarios ? { funcionarios: error.funcionarios } : {}) });
  }
  return next(error);
}
const exigeEdicao = requireV2Access('EDITAR', 'escala-v2', 'editar');

router.post('/escala/sessao', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    const payload = sessaoBody.parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    return res.status(201).json(await escalaV2EdicaoService.abrirSessao({ ...payload, user: req.user }));
  } catch (error) {
    return erroEdicao(res, error, next, 'Escopo da sessao invalido.');
  }
});

router.post('/escala/sessao/:sessaoId/heartbeat', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    const { lojaId } = sessaoAcaoBody.parse(req.body);
    const sessaoId = z.coerce.number().int().positive().parse(req.params.sessaoId);
    return res.json(await escalaV2EdicaoService.heartbeat({ sessaoId, lojaId, user: req.user }));
  } catch (error) {
    return erroEdicao(res, error, next, 'Sessao invalida.');
  }
});

router.post('/escala/sessao/:sessaoId/concluir', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    const { lojaId, justificativa } = concluirBody.parse(req.body);
    const sessaoId = z.coerce.number().int().positive().parse(req.params.sessaoId);
    // Retificacao (etapa 3): concluir reoficializa; exige a mesma permissao do botao Oficializar da v1.
    const podeOficializar = await temPermissaoPagina(req.user, 'escalas', 'oficializar');
    return res.json(await escalaV2EdicaoService.concluirSessao({ sessaoId, lojaId, user: req.user, justificativa,
      podeOficializar }));
  } catch (error) {
    return erroEdicao(res, error, next, 'Sessao invalida.');
  }
});

router.post('/escala/alteracoes', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    const payload = alteracoesBody.parse(req.body);
    await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
    return res.json(await escalaV2EdicaoService.aplicarLote({ ...payload, user: req.user }));
  } catch (error) {
    return erroEdicao(res, error, next, 'Lote de alteracoes invalido.');
  }
});

// Aba Funcionarios (etapa 2, parte 2): horario-base e jornada em lote. A previa nao grava; a aplicacao
// reavalia tudo no servidor e grava os liberados numa transacao so.
async function escopoFuncionarios(req) {
  const payload = funcionariosHorarioBody.parse(req.body);
  await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
  const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(req.user, payload.lojaId);
  return { ...payload, secoesPermitidas, user: req.user };
}

router.post('/escala/funcionarios/horario/previa', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    return res.json(await escalaV2FuncionariosService.previaHorario(await escopoFuncionarios(req)));
  } catch (error) {
    return erroEdicao(res, error, next, 'Horario ou funcionarios invalidos.');
  }
});

router.post('/escala/funcionarios/horario', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    return res.json(await escalaV2FuncionariosService.aplicarHorario(await escopoFuncionarios(req)));
  } catch (error) {
    return erroEdicao(res, error, next, 'Horario ou funcionarios invalidos.');
  }
});

// Regime por funcionario (etapa 2b): alem da edicao da v2, exige editar funcionarios, como na v1.
async function escopoRegime(req, { comRegerar }) {
  if (!(await temPermissaoPagina(req.user, 'funcionarios', 'editar'))) {
    throw Object.assign(new Error('Usuario sem permissao para alterar o regime de funcionarios.'), { statusCode: 403, codigo: 'SEM_PERMISSAO' });
  }
  const payload = funcionariosRegimeBody.parse(req.body);
  await accessService.assertSecoesPermitidas(req.user, payload.lojaId, [payload.escsecaoId]);
  const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(req.user, payload.lojaId);
  const { regerar, ...resto } = payload;
  return { ...resto, ...(comRegerar ? { regerar: Boolean(regerar) } : {}), secoesPermitidas, user: req.user };
}

router.post('/escala/funcionarios/regime/previa', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    return res.json(await escalaV2FuncionariosService.previaRegime(await escopoRegime(req, { comRegerar: false })));
  } catch (error) {
    return erroEdicao(res, error, next, 'Regime ou funcionarios invalidos.');
  }
});

router.post('/escala/funcionarios/regime', resolveLojaRequest, requireLojaAccess, exigeEdicao, async (req, res, next) => {
  try {
    return res.json(await escalaV2FuncionariosService.aplicarRegime(await escopoRegime(req, { comRegerar: true })));
  } catch (error) {
    return erroEdicao(res, error, next, 'Regime ou funcionarios invalidos.');
  }
});

// Configuracao do piloto: so ADMIN, mesmo com a chave geral desligada (para preparar a liberacao).
router.get('/piloto/:lojaId', requireAdmin, resolveLojaRequest, async (req, res, next) => {
  try {
    const { lojaId } = lojaQuery.parse({ lojaId: req.params.lojaId });
    const [piloto, regimeMisto] = await Promise.all([v2PilotoService.listar(lojaId), workRegimeService.getStoreEnabled(lojaId)]);
    return res.json({ enabled: v2Habilitada(), piloto, regimeMisto });
  } catch (error) {
    return invalido(res, error, 'Loja invalida.') || next(error);
  }
});

// Recurso de regime misto (5x2 e 12x36 na mesma escala) por loja: so ADMIN. Desligar nao apaga configuracao;
// a escala volta a tratar todos como 5x2 no que for gerado ou validado depois.
router.put('/regime-misto/:lojaId', requireAdmin, resolveLojaRequest, async (req, res, next) => {
  try {
    const { lojaId } = lojaQuery.parse({ lojaId: req.params.lojaId });
    const { habilitado } = regimeMistoBody.parse(req.body);
    if (!(await workRegimeService.setStoreEnabled(lojaId, habilitado))) return res.status(404).json({ error: 'Loja nao encontrada.' });
    await auditService.registerAudit({ action: 'ALTERAR_REGIME_MISTO_LOJA', entity: 'LOJA', user: req.user, lojaId,
      details: { habilitado } });
    return res.json({ regimeMisto: habilitado });
  } catch (error) {
    if (error.statusCode === 503) return res.status(503).json({ error: error.message });
    return invalido(res, error, 'Configuracao invalida.') || next(error);
  }
});

router.put('/piloto/:lojaId', requireAdmin, resolveLojaRequest, async (req, res, next) => {
  try {
    const { lojaId } = lojaQuery.parse({ lojaId: req.params.lojaId });
    const payload = pilotoBody.parse(req.body);
    const piloto = await v2PilotoService.salvar({ lojaId, ...payload, usuario: req.user?.login });
    await auditService.registerAudit({ action: 'ALTERAR_PILOTO_V2', entity: 'LOJA', user: req.user, lojaId,
      details: { recurso: payload.recurso, usuarioId: payload.usuarioId || null, ativo: payload.ativo !== false } });
    return res.json({ enabled: v2Habilitada(), piloto });
  } catch (error) {
    return invalido(res, error, 'Dados do piloto invalidos.') || next(error);
  }
});

// ---- Etapa 4, parte 2: metas de produtividade, sugestao de minimo e datas especiais (escopo v2, secao 3) ----
const editarVendas = requireV2Access('VENDAS', 'cobertura', 'editar');
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// A secao precisa estar entre as que o usuario enxerga na loja (nunca pelo texto do login).
async function assertSecaoVisivel(user, lojaId, codSecao) {
  const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(user, lojaId);
  const secoes = await catalogService.listSecoesByLoja(lojaId, { secoesPermitidas });
  const base = codSecaoBase(codSecao);
  if (!base || !secoes.some((secao) => codSecaoBase(secao.COD_SECAO || secao.cod_secao) === base)) {
    const error = new Error('Usuario sem permissao para esta secao.');
    error.statusCode = 403;
    throw error;
  }
  return base;
}

router.get('/produtividade', resolveLojaRequest, requireLojaAccess, requireV2Access('VENDAS', 'cobertura'),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef } = coberturaQuery.parse(req.query);
      return res.json({ metas: await produtividadeService.listarMetas({ lojaId, mesRef }) });
    } catch (error) {
      return invalido(res, error, 'Loja ou competencia invalidas.') || next(error);
    }
  });

router.put('/produtividade', resolveLojaRequest, requireLojaAccess, editarVendas, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.coerce.number().int().positive(), mesRef: mesRefSchema,
      codSecao: z.string().trim().min(1).max(40), meta: z.number().positive().max(1000).nullable() }).strict().parse(req.body);
    const base = await assertSecaoVisivel(req.user, payload.lojaId, payload.codSecao);
    const meta = await produtividadeService.salvarMeta({ ...payload, usuario: req.user?.login });
    await auditService.registerAudit({ action: 'ALTERAR_META_PRODUTIVIDADE', entity: 'COBERTURA', user: req.user,
      lojaId: payload.lojaId, mesRef: payload.mesRef, details: { codSecaoBase: base, meta: payload.meta } });
    return res.json({ meta });
  } catch (error) {
    return invalido(res, error, 'Dados da meta invalidos.') || next(error);
  }
});

// Produtividade real da secao nas ultimas 8 semanas (base da meta sugerida).
router.get('/produtividade/observada', resolveLojaRequest, requireLojaAccess, editarVendas, async (req, res, next) => {
  try {
    const { lojaId, codSecao } = z.object({ lojaId: z.coerce.number().int().positive(),
      codSecao: z.string().trim().min(1).max(40) }).strict().parse(req.query);
    await assertSecaoVisivel(req.user, lojaId, codSecao);
    return res.json(await produtividadeService.produtividadeDaSecao({ lojaId, codSecao }));
  } catch (error) {
    return invalido(res, error, 'Loja ou secao invalidas.') || next(error);
  }
});

router.get('/cobertura-minima/sugestao', resolveLojaRequest, requireLojaAccess, editarVendas, async (req, res, next) => {
  try {
    const query = z.object({ lojaId: z.coerce.number().int().positive(), mesRef: mesRefSchema,
      codSecao: z.string().trim().min(1).max(40), meta: z.coerce.number().positive().max(1000).optional() }).strict().parse(req.query);
    await assertSecaoVisivel(req.user, query.lojaId, query.codSecao);
    return res.json(await produtividadeService.sugestaoMinimos({ ...query, meta: query.meta ?? null }));
  } catch (error) {
    return invalido(res, error, 'Dados da sugestao invalidos.') || next(error);
  }
});

router.get('/datas-especiais', resolveLojaRequest, requireLojaAccess, requireV2Access('VENDAS', 'cobertura'),
  async (req, res, next) => {
    try {
      const { lojaId, mesRef } = coberturaQuery.parse(req.query);
      const { inicio, fim } = require('../../domain/operationalPeriod').getOperationalPeriodIso(mesRef);
      return res.json({ datas: await vendasService.listarDatasEspeciais({ lojaId, de: inicio, ate: fim }),
        tipos: vendasService.TIPOS_DATA_ESPECIAL });
    } catch (error) {
      return invalido(res, error, 'Loja ou competencia invalidas.') || next(error);
    }
  });

// Data da loja: quem edita a cobertura. Data geral (todas as lojas): so ADMIN.
router.put('/datas-especiais', resolveLojaRequest, requireLojaAccess, editarVendas, async (req, res, next) => {
  try {
    const payload = z.object({ lojaId: z.coerce.number().int().positive(), data: dataIso,
      tipo: z.enum(vendasService.TIPOS_DATA_ESPECIAL), fator: z.number().positive().max(10),
      descr: z.string().trim().max(100).nullable().optional(), geral: z.boolean().optional() }).strict().parse(req.body);
    if (payload.geral && req.user?.perfil !== 'ADMIN') return res.status(403).json({ error: 'Somente ADMIN cadastra data para todas as lojas.' });
    const salvo = await vendasService.salvarDataEspecial({ lojaId: payload.geral ? null : payload.lojaId, data: payload.data,
      tipo: payload.tipo, fator: payload.fator, descr: payload.descr || null, usuario: req.user?.login });
    await auditService.registerAudit({ action: 'ALTERAR_DATA_ESPECIAL', entity: 'COBERTURA', user: req.user,
      lojaId: payload.lojaId, details: { data: payload.data, tipo: payload.tipo, fator: payload.fator, geral: Boolean(payload.geral) } });
    return res.json({ data: salvo });
  } catch (error) {
    return invalido(res, error, 'Dados da data especial invalidos.') || next(error);
  }
});

router.delete('/datas-especiais/:id', resolveLojaRequest, requireLojaAccess, editarVendas, async (req, res, next) => {
  try {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).strict().parse(req.params);
    const { lojaId } = lojaQuery.parse({ lojaId: req.query.lojaId });
    const resultado = await vendasService.desativarDataEspecial({ id, usuario: req.user?.login, autorizar: (loja) => {
      const permitido = loja === null ? req.user?.perfil === 'ADMIN' : Number(loja) === Number(lojaId);
      if (!permitido) {
        const error = new Error(loja === null ? 'Somente ADMIN remove data de todas as lojas.' : 'Data especial de outra loja.');
        error.statusCode = 403;
        throw error;
      }
    } });
    await auditService.registerAudit({ action: 'REMOVER_DATA_ESPECIAL', entity: 'COBERTURA', user: req.user, lojaId,
      details: { id, geral: resultado.loja === null } });
    return res.json(resultado);
  } catch (error) {
    return invalido(res, error, 'Data especial invalida.') || next(error);
  }
});

module.exports = router;
