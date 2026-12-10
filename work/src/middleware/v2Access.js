const { getEnv } = require('../config/env');
const accessService = require('../services/accessService');
const v2PilotoService = require('../services/v2PilotoService');

const CAMPOS = { visualizar: 'PODE_VISUALIZAR', editar: 'PODE_EDITAR' };

function v2Habilitada() {
  return getEnv().v2?.enabled === true;
}

async function temPermissaoPagina(user, pagina, acao = 'visualizar') {
  if (user?.perfil === 'ADMIN') return true;
  const permissao = await accessService.getPermissaoPerfil(user?.perfil, pagina);
  return Number(permissao?.[CAMPOS[acao] || 'PODE_EDITAR'] || 0) === 1;
}

// As tres camadas do escopo v2 (secao 1.3): chave geral, piloto da loja/usuario e permissao de pagina.
// Rodar depois de resolveLojaRequest e requireLojaAccess. Nunca decide pelo texto do login.
function requireV2Access(recurso, pagina, acao = 'visualizar') {
  return async (req, res, next) => {
    if (!v2Habilitada()) return res.status(404).json({ error: 'Recurso nao encontrado.' });
    try {
      if (!(await temPermissaoPagina(req.user, pagina, acao))) {
        return res.status(403).json({ error: 'Usuario sem permissao para esta acao.' });
      }
      const lojaId = Number(req.params.lojaId || req.query.lojaId || req.body?.lojaId);
      if (!lojaId) return res.status(400).json({ error: 'Loja obrigatoria.' });
      const { disponivel, recursos } = await v2PilotoService.recursosDoUsuario({ lojaId, usuarioId: req.user?.sub });
      if (!disponivel) return next(v2PilotoService._private.semTabelaError());
      if (!recursos.has(recurso)) {
        return res.status(403).json({ error: 'A nova escala ainda nao foi liberada para esta loja ou usuario.' });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

// Variante para recursos vistos em mais de uma tela (ex.: movimento na Cobertura e na escala v2):
// basta a permissao de visualizar uma das paginas.
function requireV2AccessAlguma(recurso, paginas) {
  return async (req, res, next) => {
    if (!v2Habilitada()) return res.status(404).json({ error: 'Recurso nao encontrado.' });
    try {
      const permitidas = await Promise.all(paginas.map((pagina) => temPermissaoPagina(req.user, pagina)));
      if (!permitidas.some(Boolean)) return res.status(403).json({ error: 'Usuario sem permissao para esta acao.' });
      const lojaId = Number(req.params.lojaId || req.query.lojaId || req.body?.lojaId);
      if (!lojaId) return res.status(400).json({ error: 'Loja obrigatoria.' });
      const { disponivel, recursos } = await v2PilotoService.recursosDoUsuario({ lojaId, usuarioId: req.user?.sub });
      if (!disponivel) return next(v2PilotoService._private.semTabelaError());
      if (!recursos.has(recurso)) {
        return res.status(403).json({ error: 'O movimento de vendas ainda nao foi liberado para esta loja ou usuario.' });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = { requireV2Access, requireV2AccessAlguma, v2Habilitada, temPermissaoPagina };
