const fs = require('node:fs');

// Carrega um modulo TypeScript puro do frontend. Usa o Vite, ja presente no projeto, porque
// module.stripTypeScriptTypes nao existe no Node 20. `prepare` ajusta o fonte antes da conversao.
async function loadTypeScript(file, prepare = (source) => source) {
  const { transformWithOxc } = await import('vite');
  const { code } = await transformWithOxc(prepare(fs.readFileSync(file, 'utf8')), file, { sourcemap: false });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

module.exports = { loadTypeScript };
