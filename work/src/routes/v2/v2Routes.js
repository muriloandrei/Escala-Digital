// API da Escala v2 (escopo v2). Rotas finas: validam com zod, checam loja e as tres camadas da v2
// e chamam os servicos existentes. Etapa 1: so leitura da escala e cobertura com minimo manual.
const express = require('express');
const { z } = require('zod');
const { requireLojaAccess, requireAdmin } = require('../../middleware/auth');
const { resolveLojaRequest } = require('../../middleware/lojaRequest');
const { requireV2Access, v2Habilitada, temPermissaoPagina } = require('../../middleware/v2Access');
const accessService = require('../../services/accessService');
const catalogService = require('../../services/catalogService');
const coberturaService = require('../../services/coberturaService');
const escalaV2Service = require('../../services/escalaV2Service');
const { getEnv } = require('../../config/env');
const v2PilotoService = require('../../services/v2PilotoService');
const auditService = require('../../services/auditService');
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
      const secoesPermitidas = await accessService.getSecoesPermitidasUsuario(req.user, lojaId);
      return res.json(await coberturaService.getCobertura({ lojaId, mesRef, secoesPermitidas }));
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
      const [secoesPermitidas, podeVerMotivoRm] = await Promise.all([
        accessService.getSecoesPermitidasUsuario(req.user, lojaId), temPermissaoPagina(req.user, 'integracao-rm')]);
      return res.json(await escalaV2Service.getEscalaVisualizacao({ lojaId, mesRef, escsecaoId: secao || null,
        secoesPermitidas, podeVerMotivoRm, reconciliar: getEnv().escala?.reconciliacaoNaLeitura !== false }));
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

// Configuracao do piloto: so ADMIN, mesmo com a chave geral desligada (para preparar a liberacao).
router.get('/piloto/:lojaId', requireAdmin, resolveLojaRequest, async (req, res, next) => {
  try {
    const { lojaId } = lojaQuery.parse({ lojaId: req.params.lojaId });
    return res.json({ enabled: v2Habilitada(), piloto: await v2PilotoService.listar(lojaId) });
  } catch (error) {
    return invalido(res, error, 'Loja invalida.') || next(error);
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

module.exports = router;
