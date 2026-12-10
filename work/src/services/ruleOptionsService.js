// Opcoes de regra da loja usadas nas criticas (v1 e v2 leem daqui, sem copia).
const catalogService = require('./catalogService');
const sundayAlternationService = require('./sundayAlternationService');

async function getRuleOptions(lojaId, { includeInactive = false } = {}) {
  const [domingo1x1, allowedProfiles, apprenticeProfiles] = await Promise.all([
    sundayAlternationService.getStoreEnabled(lojaId),
    catalogService.getAllowedProfileKeys(lojaId, null, { includeInactive }),
    catalogService.getAllowedProfileKeys(lojaId, null, { apprentice: true, includeInactive })
  ]);
  return { domingo6h: false, domingo1x1, allowedProfiles, apprenticeProfiles };
}

module.exports = { getRuleOptions };
