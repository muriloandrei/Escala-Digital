const express = require('express');
const { z } = require('zod');
const { requireAdmin } = require('../middleware/auth');
const parametros = require('../domain/parametros');
const parametroService = require('../services/parametroService');

const router = express.Router();

// Vigencias gerais dos parametros que a interface usa (ex.: jornada padrao); qualquer usuario logado.
router.get('/', (req, res) => res.json({ parametros: parametros.vigenciasPublicas() }));

const efetivosSchema = z.object({
  lojaId: z.coerce.number().int().positive().optional(),
  escsecaoId: z.coerce.number().int().positive().optional(),
  mesRef: z.string().regex(/^\d{4}-\d{2}(-01)?$/)
}).strict();

// Diagnostico: valor efetivo de cada parametro para loja/secao/competencia e de onde veio.
router.get('/efetivos', requireAdmin, (req, res, next) => {
  try {
    const query = efetivosSchema.parse(req.query);
    return res.json({ status: parametroService.getStatus(), parametros: parametroService.listarEfetivos(query) });
  } catch (error) {
    if (error.name === 'ZodError') return res.status(400).json({ error: 'Loja, secao ou competencia invalidas.' });
    return next(error);
  }
});

module.exports = router;
