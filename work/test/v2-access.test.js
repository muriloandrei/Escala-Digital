const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const accessService = require('../src/services/accessService');
const v2PilotoService = require('../src/services/v2PilotoService');
const coberturaService = require('../src/services/coberturaService');
const { requireV2Access } = require('../src/middleware/v2Access');
const router = require('../src/routes/v2/v2Routes');

function resposta() {
  return { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

async function executar(middleware, req) {
  const res = resposta();
  let erro = null;
  let passou = false;
  await middleware(req, res, (error) => { if (error) erro = error; else passou = true; });
  return { res, erro, passou };
}

test('v2: as tres camadas sao exigidas', async (t) => {
  const originais = { permissao: accessService.getPermissaoPerfil, recursos: v2PilotoService.recursosDoUsuario };
  t.after(() => {
    accessService.getPermissaoPerfil = originais.permissao;
    v2PilotoService.recursosDoUsuario = originais.recursos;
    delete process.env.ESCALA_V2_ENABLED;
  });
  let pilotos = new Set(['VISUALIZAR']);
  let pagina = { PODE_VISUALIZAR: 1, PODE_EDITAR: 0 };
  accessService.getPermissaoPerfil = async () => pagina;
  v2PilotoService.recursosDoUsuario = async ({ lojaId, usuarioId }) => {
    assert.equal(lojaId, 35);
    assert.equal(usuarioId, '9');
    return { disponivel: true, recursos: pilotos };
  };
  const lider = { sub: '9', perfil: 'LIDER', login: 'qualquer.admin' };
  const middleware = requireV2Access('VISUALIZAR', 'cobertura');

  process.env.ESCALA_V2_ENABLED = 'false';
  assert.equal((await executar(middleware, { user: lider, params: {}, query: { lojaId: '35' } })).res.code, 404);

  process.env.ESCALA_V2_ENABLED = 'true';
  assert.equal((await executar(middleware, { user: lider, params: {}, query: { lojaId: '35' } })).passou, true);

  pagina = { PODE_VISUALIZAR: 0 };
  assert.equal((await executar(middleware, { user: lider, params: {}, query: { lojaId: '35' } })).res.code, 403,
    'sem a pagina na matriz, o login nao libera nada');

  pagina = { PODE_VISUALIZAR: 1, PODE_EDITAR: 0 };
  assert.equal((await executar(requireV2Access('VISUALIZAR', 'cobertura', 'editar'),
    { user: lider, params: {}, query: { lojaId: '35' } })).res.code, 403);

  pilotos = new Set();
  const semPiloto = await executar(middleware, { user: { ...lider, perfil: 'ADMIN' }, params: {}, query: { lojaId: '35' } });
  assert.equal(semPiloto.res.code, 403, 'ADMIN tambem precisa da loja no piloto');

  v2PilotoService.recursosDoUsuario = async () => ({ disponivel: false, recursos: new Set() });
  const semTabela = await executar(middleware, { user: lider, params: {}, query: { lojaId: '35' } });
  assert.equal(semTabela.erro.statusCode, 503);
});

test('v2: rotas de cobertura passam por loja e piloto; piloto so por ADMIN', () => {
  const nomes = (path, method) => router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])
    .route.stack.map((layer) => layer.handle.name);
  for (const [path, method] of [['/cobertura', 'get'], ['/cobertura-minima', 'get'], ['/cobertura-minima', 'put']]) {
    const handlers = nomes(path, method);
    assert.deepEqual(handlers.slice(0, 2), ['resolveLojaRequest', 'requireLojaAccess'], `${method} ${path}`);
  }
  assert.equal(nomes('/piloto/:lojaId', 'put')[0], 'requireAdmin');
  assert.equal(nomes('/piloto/:lojaId', 'get')[0], 'requireAdmin');
});

test('minimo de cobertura recusa competencia passada e faixa fora da loja antes de gravar', async () => {
  const hoje = new Date(2026, 11, 10);
  await assert.rejects(coberturaService.salvarMinimoSecao({ lojaId: 35, mesRef: '2026-11-01', codSecao: '35.02.002',
    itens: [], usuario: 'x', hoje }), (error) => error.statusCode === 422);
  await assert.rejects(coberturaService.salvarMinimoSecao({ lojaId: 35, mesRef: '2026-12-01', codSecao: '35.02.002',
    itens: [{ diaSemana: 1, horaIni: 7, horaFim: 9, qtdeMin: 2 }], usuario: 'x', hoje }),
  (error) => error.statusCode === 422 && /fora das faixas/.test(error.message));
  await assert.rejects(coberturaService.salvarMinimoSecao({ lojaId: 35, mesRef: '2026-12-01', codSecao: '35.02.002',
    itens: [{ diaSemana: 1, horaIni: 6, horaFim: 9, qtdeMin: 2 }, { diaSemana: 1, horaIni: 6, horaFim: 9, qtdeMin: 3 }],
    usuario: 'x', hoje }), (error) => error.statusCode === 422 && /repetida/.test(error.message));
});

test('periodo da cobertura segue o periodo operacional da competencia', () => {
  const { datasDoPeriodo } = coberturaService._private;
  const periodo = datasDoPeriodo('2027-01-01');
  assert.equal(periodo.inicio, '2027-01-04');
  assert.equal(periodo.datas[0], '2027-01-04');
  assert.equal(periodo.datas.at(-1), periodo.fim);
});
