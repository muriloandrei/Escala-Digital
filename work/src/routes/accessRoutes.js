const express = require('express');
const { z } = require('zod');
const { requireAuth, requirePermission, requireAdmin } = require('../middleware/auth');
const accessService = require('../services/accessService');
const userAccessAdminService = require('../services/userAccessAdminService');
const auditService = require('../services/auditService');

const router = express.Router();

const usuarioUpdateSchema = z.object({
  NOME: z.string().min(1).max(100).optional(),
  PERFIL: z.string().min(1).max(30).optional(),
  STATUS: z.enum(['A', 'I']).optional(),
  LOJAS: z.array(z.number().int().positive()).optional(),
  PERFIL_MANUAL: z.union([z.literal(0), z.literal(1)]).optional()
}).strict();

const idParam = z.coerce.number().int().positive();
const lojasLista = z.array(z.number().int().positive()).max(2000)
  .refine((ids) => new Set(ids).size === ids.length, 'Lojas repetidas.');
const regionalSchema = z.object({
  nome: z.string().trim().min(2).max(60),
  status: z.enum(['A', 'I']).optional(),
  lojas: lojasLista
}).strict();
const codigoSecao = z.string().regex(/^\d{2}\.\d{3}$/);
const vinculosSchema = z.object({
  regionais: z.array(z.number().int().positive()).max(200).optional(),
  regrasSecao: z.array(codigoSecao).max(200).optional()
}).strict().refine((data) => data.regionais !== undefined || data.regrasSecao !== undefined, 'Nada para salvar.');
const loteSchema = z.object({
  tipo: z.enum(userAccessAdminService.TIPOS_LOTE),
  usuarios: z.array(z.number().int().positive()).min(1).max(500)
    .refine((ids) => new Set(ids).size === ids.length, 'Usuarios repetidos.'),
  valores: z.array(z.union([z.number().int().positive(), codigoSecao])).max(2000).optional(),
  perfil: z.string().min(1).max(30).optional(),
  status: z.enum(['A', 'I']).optional(),
  aplicar: z.boolean().default(false)
}).strict().superRefine((data, ctx) => {
  const precisaValores = !['DEFINIR_PERFIL', 'DEFINIR_STATUS'].includes(data.tipo);
  if (precisaValores && !data.valores?.length) ctx.addIssue({ code: 'custom', message: 'Informe os valores.' });
  if (data.tipo === 'DEFINIR_PERFIL' && !data.perfil) ctx.addIssue({ code: 'custom', message: 'Informe o perfil.' });
  if (data.tipo === 'DEFINIR_STATUS' && !data.status) ctx.addIssue({ code: 'custom', message: 'Informe o status.' });
});

function zodError(res, error, message) {
  return res.status(400).json({ error: message, details: error.errors });
}

const usuarioCreateSchema = z.object({
  LOGIN: z.string().min(3).max(60),
  NOME: z.string().min(1).max(100),
  PASSWORD: z.string().min(6).max(100),
  PERFIL: z.string().min(1).max(30),
  STATUS: z.enum(['A', 'I']).optional(),
  LOJAS: z.array(z.number().int().positive()).default([])
}).strict();

const permissaoSchema = z.object({
  PAGINA: z.string().min(1).max(60),
  PODE_VISUALIZAR: z.number().int().min(0).max(1).optional(),
  PODE_CRIAR: z.number().int().min(0).max(1).optional(),
  PODE_EDITAR: z.number().int().min(0).max(1).optional(),
  PODE_OFICIALIZAR: z.number().int().min(0).max(1).optional(),
  PODE_REPROCESSAR: z.number().int().min(0).max(1).optional(),
  PODE_EXCLUIR: z.number().int().min(0).max(1).optional(),
  PODE_ADMINISTRAR: z.number().int().min(0).max(1).optional()
}).strict();

const perfilSchema = z.object({
  NOME: z.string().min(1).max(30),
  DESCR: z.string().max(100).nullable().optional(),
  STATUS: z.enum(['A', 'I']).optional(),
  PERMISSOES: z.array(permissaoSchema).optional()
}).strict();

const liberacaoSecoesSchema = z.object({
  USUARIO_ID: z.number().int().positive(),
  LOJA: z.number().int().positive(),
  SECOES: z.array(z.number().int().positive()).default([])
}).strict();

const usuariosQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(20),
  search: z.string().max(100).optional().default(''),
  perfil: z.string().max(30).optional().default(''),
  loja: z.coerce.number().int().positive().optional()
}).strict();

router.use(requireAuth);

router.get('/perfis', requirePermission('roles', 'visualizar'), async (req, res, next) => {
  try {
    const result = await accessService.listPerfisAcesso();
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post('/perfis', requirePermission('roles', 'criar'), async (req, res, next) => {
  try {
    const data = perfilSchema.parse(req.body);
    const perfil = await accessService.createPerfilAcesso(data);
    await auditService.registerAudit({
      action: 'CRIAR_PERFIL',
      entity: 'ACESSO',
      user: req.user,
      referenceId: perfil.PERFIL_ID,
      details: { perfil: perfil.NOME, permissoes: (data.PERMISSOES || []).length }
    });
    return res.status(201).json({ perfil });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de perfil invalidos.', details: error.errors });
    return next(error);
  }
});

router.patch('/perfis/:perfilId', requirePermission('roles', 'editar'), async (req, res, next) => {
  try {
    const data = perfilSchema.partial().parse(req.body);
    const perfil = await accessService.updatePerfilAcesso(Number(req.params.perfilId), data);
    if (!perfil) return res.status(404).json({ error: 'Perfil nao encontrado.' });
    await auditService.registerAudit({
      action: data.STATUS === 'I' ? 'INATIVAR_PERFIL' : 'EDITAR_PERFIL',
      entity: 'ACESSO',
      user: req.user,
      referenceId: perfil.PERFIL_ID,
      details: { perfil: perfil.NOME, status: perfil.STATUS, permissoes: (data.PERMISSOES || []).length }
    });
    return res.json({ perfil });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Dados de perfil invalidos.', details: error.errors });
    return next(error);
  }
});


router.get('/usuarios', requirePermission('acessos', 'visualizar'), async (req, res, next) => {
  try {
    const query = usuariosQuerySchema.parse(req.query);
    const result = await accessService.listUsuariosAcessoPaginado(req.user, query);
    res.json(result);
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Parametros de listagem invalidos.', details: error.errors });
    }
    next(error);
  }
});

router.post('/usuarios', requirePermission('acessos', 'criar'), async (req, res, next) => {
  try {
    const data = usuarioCreateSchema.parse(req.body);
    const usuario = await accessService.createUsuarioAcesso({
      login: data.LOGIN,
      nome: data.NOME,
      password: data.PASSWORD,
      perfil: data.PERFIL,
      status: data.STATUS || 'A',
      lojas: data.LOJAS
    });
    await auditService.registerAudit({
      action: 'CRIAR_USUARIO',
      entity: 'ACESSO',
      user: req.user,
      referenceId: usuario.USUARIO_ID,
      details: { login: usuario.LOGIN, perfil: usuario.PERFIL, lojas: usuario.LOJAS.length }
    });
    return res.status(201).json({ usuario });
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Dados de usuario invalidos.', details: error.errors });
    }
    return next(error);
  }
});

router.patch('/usuarios/:usuarioId', requirePermission('acessos', 'editar'), async (req, res, next) => {
  try {
    const data = usuarioUpdateSchema.parse(req.body);
    const usuario = await accessService.updateUsuarioAcesso(Number(req.params.usuarioId), data);
    if (!usuario) {
      return res.status(404).json({ error: 'Usuario nao encontrado.' });
    }
    await auditService.registerAudit({
      action: data.STATUS === 'I' ? 'INATIVAR_USUARIO' : 'EDITAR_USUARIO',
      entity: 'ACESSO',
      user: req.user,
      referenceId: usuario.USUARIO_ID,
      details: { login: usuario.LOGIN, perfil: usuario.PERFIL, status: usuario.STATUS, lojas: usuario.LOJAS.length }
    });
    return res.json({ usuario });
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Dados de usuario invalidos.', details: error.errors });
    }
    return next(error);
  }
});

router.get('/secoes-usuario', requirePermission('liberacao-secoes', 'visualizar'), async (req, res, next) => {
  try {
    const lojaId = Number(req.query.lojaId);
    const usuarioId = req.query.usuarioId ? Number(req.query.usuarioId) : null;
    if (!lojaId) return res.status(400).json({ error: 'lojaId e obrigatorio.' });
    const result = await accessService.listLiberacaoSecoes({ requestUser: req.user, lojaId, usuarioId });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.put('/secoes-usuario', requirePermission('liberacao-secoes', 'editar'), async (req, res, next) => {
  try {
    const data = liberacaoSecoesSchema.parse(req.body);
    const result = await accessService.saveLiberacaoSecoes({
      requestUser: req.user,
      usuarioId: data.USUARIO_ID,
      lojaId: data.LOJA,
      secoes: data.SECOES
    });
    await auditService.registerAudit({
      action: 'LIBERAR_SECOES_USUARIO',
      entity: 'ACESSO',
      user: req.user,
      referenceId: data.USUARIO_ID,
      details: { loja: data.LOJA, secoes: data.SECOES.length }
    });
    return res.json(result);
  } catch (error) {
    if (error.name === 'ZodError') {
      return res.status(400).json({ error: 'Dados de liberacao invalidos.', details: error.errors });
    }
    return next(error);
  }
});

// ---------- Regionais, painel do usuario e acoes em lote (somente ADMIN) ----------

router.get('/regionais', requireAdmin, async (req, res, next) => {
  try { return res.json(await userAccessAdminService.listarRegionais()); } catch (error) { return next(error); }
});

router.post('/regionais', requireAdmin, async (req, res, next) => {
  try {
    const data = regionalSchema.parse(req.body);
    const regional = await userAccessAdminService.criarRegional(data);
    await auditService.registerAudit({ action: 'CRIAR_REGIONAL', entity: 'ACESSO', user: req.user,
      referenceId: regional.GRUPO_ID, details: { nome: regional.NOME, lojas: regional.LOJAS } });
    return res.status(201).json({ regional });
  } catch (error) {
    if (error.name === 'ZodError') return zodError(res, error, 'Dados da regional invalidos.');
    return next(error);
  }
});

router.put('/regionais/:grupoId', requireAdmin, async (req, res, next) => {
  try {
    const grupoId = idParam.parse(req.params.grupoId);
    const data = regionalSchema.partial().parse(req.body);
    const resultado = await userAccessAdminService.atualizarRegional(grupoId, data);
    await auditService.registerAudit({ action: 'EDITAR_REGIONAL', entity: 'ACESSO', user: req.user, referenceId: grupoId,
      details: { nome: resultado.regional?.NOME, status: resultado.regional?.STATUS,
        lojasIncluidas: resultado.incluidas, lojasRemovidas: resultado.removidas, usuariosAfetados: resultado.regional?.USUARIOS } });
    return res.json(resultado);
  } catch (error) {
    if (error.name === 'ZodError') return zodError(res, error, 'Dados da regional invalidos.');
    return next(error);
  }
});

router.get('/codigos-secao', requireAdmin, async (req, res, next) => {
  try { return res.json({ codigos: await userAccessAdminService.listarCodigosSecao() }); } catch (error) { return next(error); }
});

router.get('/usuarios/:usuarioId/painel', requireAdmin, async (req, res, next) => {
  try {
    const usuarioId = idParam.parse(req.params.usuarioId);
    return res.json(await userAccessAdminService.getPainelUsuario(req.user, usuarioId));
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Usuario invalido.' });
    return next(error);
  }
});

router.put('/usuarios/:usuarioId/vinculos', requireAdmin, async (req, res, next) => {
  try {
    const usuarioId = idParam.parse(req.params.usuarioId);
    const data = vinculosSchema.parse(req.body);
    const resultado = await userAccessAdminService.salvarUsuario(usuarioId, data);
    await auditService.registerAudit({ action: 'EDITAR_VINCULOS_USUARIO', entity: 'ACESSO', user: req.user,
      referenceId: usuarioId, details: resultado });
    return res.json(resultado);
  } catch (error) {
    if (error.name === 'ZodError') return zodError(res, error, 'Vinculos invalidos.');
    return next(error);
  }
});

router.post('/usuarios/lote', requireAdmin, async (req, res, next) => {
  try {
    const data = loteSchema.parse(req.body);
    const resultado = await userAccessAdminService.executarLote(req.user, data, { aplicar: data.aplicar });
    if (resultado.aplicado && resultado.resumo.alteracoes) {
      await auditService.registerAudit({ action: 'ACESSO_EM_LOTE', entity: 'ACESSO', user: req.user, details: {
        tipo: data.tipo, valores: data.valores, perfil: data.perfil, status: data.status,
        usuarios: resultado.plano.filter((item) => item.mudancas.length).map((item) => item.USUARIO_ID),
        alteracoes: resultado.resumo.alteracoes
      } });
    }
    return res.json(resultado);
  } catch (error) {
    if (error.name === 'ZodError') return zodError(res, error, 'Acao em lote invalida.');
    return next(error);
  }
});

module.exports = router;
