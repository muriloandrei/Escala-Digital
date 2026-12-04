const express = require('express');
const { z } = require('zod');
const { requireAdmin } = require('../middleware/auth');
const catalogService = require('../services/catalogService');
const lojaConfigService = require('../services/lojaConfigService');
const auditService = require('../services/auditService');

const router = express.Router();

const lojaParam = z.object({ lojaId: z.coerce.number().int().positive() }).strict();
const horariosSchema = z.object({
  horarios: z.array(z.number().int().positive()).max(500)
    .refine((ids) => new Set(ids).size === ids.length, 'Horarios repetidos.')
}).strict();

// Mesmo nivel de acesso das opcoes por loja ja existentes (oficializacao, todas as secoes, domingo).
router.get('/:lojaId', requireAdmin, async (req, res, next) => {
  try {
    const { lojaId } = lojaParam.parse(req.params);
    return res.json(await lojaConfigService.getPainelLoja(lojaId));
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Loja invalida.' });
    return next(error);
  }
});

router.put('/:lojaId/horarios', requireAdmin, async (req, res, next) => {
  try {
    const { lojaId } = lojaParam.parse(req.params);
    const { horarios } = horariosSchema.parse(req.body);
    const lojas = await catalogService.listLojas();
    const loja = lojas.find((item) => Number(item.LOJA) === lojaId);
    if (!loja) return res.status(404).json({ error: 'Loja nao encontrada no catalogo da escala.' });
    const resultado = await lojaConfigService.setHorariosLoja(lojaId, horarios);
    if (resultado.incluidos.length || resultado.removidos.length) {
      await auditService.registerAudit({ action: 'ALTERAR_HORARIOS_LOJA', user: req.user, lojaId,
        details: { incluidos: resultado.incluidos, removidos: resultado.removidos } });
    }
    return res.json(resultado);
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Lista de horarios invalida.' });
    return next(error);
  }
});

module.exports = router;
