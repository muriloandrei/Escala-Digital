const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Conexao falsa: responde por regex e registra o que foi executado.
function fakeConnection({ tables = {}, handlers = [] } = {}) {
  const statements = [];
  const operations = [];
  const connection = {
    async execute(sql, binds = {}, options = {}) {
      statements.push({ sql, binds, options });
      if (/from user_tab_columns/i.test(sql)) {
        const columns = tables[binds.tableName] || [];
        return { rows: columns.map((COLUMN_NAME) => ({ COLUMN_NAME })) };
      }
      for (const [pattern, result] of handlers) {
        if (pattern.test(sql)) return typeof result === 'function' ? result(sql, binds) : result;
      }
      if (/^\s*(delete|insert|update)/i.test(sql)) return { rowsAffected: 1 };
      return { rows: [] };
    },
    async executeMany(sql, rows, options) {
      statements.push({ sql, rows, options, many: true });
      return { rowsAffected: rows.length };
    },
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); }
  };
  return { connection, statements, operations };
}

function loadAccess(connection) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/accessService.js'), 'utf8');
  vm.runInNewContext(source, { module, require: (name) => name === '../db/oracle'
    ? { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, NUMBER: 2, BIND_OUT: 3 } }
    : name === '../domain/sectionRollout' ? require('../src/domain/sectionRollout') : require(name) });
  return module.exports;
}

function loadAdmin(connection, accessService) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/userAccessAdminService.js'), 'utf8');
  vm.runInNewContext(source, { module, require: (name) => ({
    '../db/oracle': { withConnection: async (work) => work(connection), oracledb: { OUT_FORMAT_OBJECT: 1, NUMBER: 2, BIND_OUT: 3 } },
    './accessService': accessService
  })[name] });
  return module.exports;
}

const TABELAS_COMPLETAS = {
  SGN_ESC_SECAO: ['CODFILIAL', 'STATUS'],
  SGN_ESC_USUARIO: ['USUARIO_ID', 'PERFIL', 'PERFIL_MANUAL'],
  SGN_ESC_USUARIO_LOJA: ['USUARIO_ID', 'LOJA', 'ORIGEM'],
  SGN_ESC_USUARIO_SECAO: ['USUARIO_ID', 'ESCSECAO_ID', 'STATUS', 'DT_HR_INCL', 'ORIGEM'],
  SGN_ESC_USUARIO_GRUPO: ['USUARIO_ID', 'GRUPO_ID'],
  SGN_ESC_GRUPO_LOJA_ITEM: ['GRUPO_ID', 'LOJA'],
  SGN_ESC_USUARIO_SECAO_REGRA: ['USUARIO_ID', 'COD_SECAO_BASE']
};

test('migration de regionais e idempotente, so adiciona e marca vinculos antigos como LEGADO', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../db/migrations/20261204_regionais_regras_secao_usuario.sql'), 'utf8');
  const mirror = fs.readFileSync(path.join(__dirname, '../docker/oracle/migrations/20261204_regionais_regras_secao_usuario.sql'), 'utf8');
  assert.equal(sql, mirror);
  assert.doesNotMatch(sql, /\b(drop|truncate)\b|delete from/i);
  assert.match(sql, /add \(origem varchar2\(10\) default ''LEGADO'' not null\)[\s\S]*modify \(origem default ''SYNC''\)/);
  assert.match(sql, /perfil_manual number\(1\) default 0 not null/);
  assert.match(sql, /\^\[0-9\]\{2\}\[\.\]\[0-9\]\{3\}\$/);
  for (const tabela of ['SGN_ESC_GRUPO_LOJA', 'SGN_ESC_GRUPO_LOJA_ITEM', 'SGN_ESC_USUARIO_GRUPO', 'SGN_ESC_USUARIO_SECAO_REGRA']) {
    assert.match(sql, new RegExp(`existe_tabela\\('${tabela}'\\)`));
  }
});

test('codigo base da secao ignora o prefixo da loja', () => {
  const access = loadAccess(fakeConnection().connection);
  assert.equal(access.codigoSecaoBase('64.02.002'), '02.002');
  assert.equal(access.codigoSecaoBase('02.012'), '02.012');
  assert.equal(access.codigoSecaoBase('sem codigo'), null);
  const match = access.secaoRegraMatchSql('s', 'r');
  assert.match(match, /trim\(s\.cod_secao\) = r\.cod_secao_base/);
  assert.match(match, /like \('%\.' \|\| r\.cod_secao_base\)/);
});

test('lider recebe secoes da regra por codigo alem das liberacoes diretas', async () => {
  const fake = fakeConnection({ tables: TABELAS_COMPLETAS, handlers: [
    [/from sgn_esc_usuario_secao us/i, (sql, binds) => {
      assert.match(sql, /union\s+select s\.escsecao_id\s+from sgn_esc_usuario_secao_regra r/i);
      assert.equal(binds.lojaId, 64);
      return { rows: [{ ESCSECAO_ID: 10 }, { ESCSECAO_ID: 11 }, { ESCSECAO_ID: 10 }] };
    }]
  ] });
  const access = loadAccess(fake.connection);
  const secoes = await access.getSecoesPermitidasUsuario({ sub: 5, perfil: 'LIDER', lojas: [64] }, 64);
  assert.deepEqual([...secoes], [10, 11]);
});

test('sem a migration, a consulta de secoes do lider nao muda', async () => {
  const fake = fakeConnection({ tables: { SGN_ESC_SECAO: ['CODFILIAL'], SGN_ESC_USUARIO_SECAO: ['STATUS'] }, handlers: [
    [/from sgn_esc_usuario_secao us/i, (sql) => { assert.doesNotMatch(sql, /secao_regra/i); return { rows: [{ ESCSECAO_ID: 3 }] }; }]
  ] });
  const access = loadAccess(fake.connection);
  assert.deepEqual([...await access.getSecoesPermitidasUsuario({ sub: 5, perfil: 'LIDER', lojas: [2] }, 2)], [3]);
});

test('filtro de loja efetiva usa EXISTS sem view inline correlacionada', () => {
  const access = loadAccess(fakeConnection().connection);
  const sql = access.lojaEfetivaExistsSql('u.usuario_id', (column) => `${column} = :loja`, { regionais: true });
  assert.match(sql, /exists \(select 1 from sgn_esc_usuario_loja ule/);
  assert.match(sql, /or exists \(select 1\s+from sgn_esc_usuario_grupo ug/);
  assert.doesNotMatch(sql, /from \(/);
  const base = access._private.buildUsuariosAcessoBaseSql({ perfil: 'RH', lojas: [64, 65] }, '', { regionais: true });
  assert.match(base.sql, /gi\.loja in \(:lojaUsuario0, :lojaUsuario1\)/);
  assert.deepEqual([base.binds.lojaUsuario0, base.binds.lojaUsuario1], [64, 65]);
});

test('salvar lojas do usuario altera so a diferenca e marca inclusoes como MANUAL', async () => {
  const fake = fakeConnection({ tables: TABELAS_COMPLETAS, handlers: [
    [/select loja from sgn_esc_usuario_loja where usuario_id = :usuarioId$/i, { rows: [{ LOJA: 64 }, { LOJA: 65 }] }]
  ] });
  const access = loadAccess(fake.connection);
  const resultado = await access.setLojasDiretasInConnection(fake.connection, 7, [65, 66]);
  assert.deepEqual([...resultado.incluidas], [66]);
  assert.deepEqual([...resultado.removidas], [64]);
  const inserts = fake.statements.filter((item) => item.many && /insert into sgn_esc_usuario_loja/i.test(item.sql));
  assert.equal(inserts.length, 1);
  assert.match(inserts[0].sql, /'MANUAL'/);
  const deletes = fake.statements.filter((item) => item.many && /delete from sgn_esc_usuario_loja/i.test(item.sql));
  assert.deepEqual([...deletes[0].rows.map((row) => row.loja)], [64]);
  assert.equal(fake.statements.some((item) => /delete from sgn_esc_usuario_loja where usuario_id = :usuarioId'?$/i.test(item.sql)), false);
});

test('trocar perfil pela tela protege o perfil da sincronizacao', async () => {
  const fake = fakeConnection({ tables: TABELAS_COMPLETAS, handlers: [
    [/^\s*update sgn_esc_usuario set/i, (sql, binds) => {
      assert.match(sql, /perfil_manual = :PERFIL_MANUAL/);
      assert.equal(binds.PERFIL_MANUAL, 1);
      return { rowsAffected: 1 };
    }]
  ] });
  const access = loadAccess(fake.connection);
  await access.updateUsuarioAcesso(7, { PERFIL: 'RH' });
  assert.ok(fake.operations.includes('commit'));
});

test('plano em lote mostra so o que muda e nao altera o proprio perfil', () => {
  const admin = loadAdmin(fakeConnection().connection, loadAccess(fakeConnection().connection));
  const alvos = new Map([
    [1, { USUARIO_ID: 1, LOGIN: 'A', PERFIL: 'RH', STATUS: 'A', LOJAS: new Set([64]), REGIONAIS: new Set(), REGRAS: new Set(['02.002']) }],
    [2, { USUARIO_ID: 2, LOGIN: 'B', PERFIL: 'GERENTE', STATUS: 'A', LOJAS: new Set(), REGIONAIS: new Set([3]), REGRAS: new Set() }]
  ]);
  const lojas = admin._private.planejarLote(alvos, { tipo: 'ADICIONAR_LOJAS', valores: [64, 65] }, { sub: '9' });
  assert.equal(JSON.stringify(lojas.map((item) => item.mudancas)), JSON.stringify([['+ loja 65'], ['+ loja 64', '+ loja 65']]));
  const regra = admin._private.planejarLote(alvos, { tipo: 'ADICIONAR_REGRA_SECAO', valores: ['02.002'] }, { sub: '9' });
  assert.deepEqual([...regra.map((item) => item.mudancas.length)], [0, 1]);
  const perfil = admin._private.planejarLote(alvos, { tipo: 'DEFINIR_PERFIL', perfil: 'RH' }, { sub: '2' });
  assert.equal(perfil[0].mudancas.length, 0);
  assert.match(perfil[1].ignorado, /próprio/);
});

function loteConnection() {
  return fakeConnection({ tables: TABELAS_COMPLETAS, handlers: [
    [/select loja from sgn_esc_loja/i, { rows: [{ LOJA: 64 }, { LOJA: 65 }] }],
    [/from sgn_esc_usuario where usuario_id in/i, { rows: [
      { USUARIO_ID: 1, LOGIN: 'GERENTE64', PERFIL: 'GERENTE', STATUS: 'A' },
      { USUARIO_ID: 2, LOGIN: 'GERENTE65', PERFIL: 'GERENTE', STATUS: 'A' }] }],
    [/select usuario_id, loja from sgn_esc_usuario_loja where usuario_id in/i, { rows: [
      { USUARIO_ID: 1, LOJA: 64 }, { USUARIO_ID: 2, LOJA: 65 }] }],
    [/select loja from sgn_esc_usuario_loja where usuario_id = :usuarioId$/i, (sql, binds) => ({ rows: [{ LOJA: binds.usuarioId === 1 ? 64 : 65 }] })]
  ] });
}

test('previa em lote nao grava nada', async () => {
  const fake = loteConnection();
  const admin = loadAdmin(fake.connection, loadAccess(fake.connection));
  const resultado = await admin.executarLote({ sub: '9', perfil: 'ADMIN' }, { tipo: 'ADICIONAR_LOJAS', usuarios: [1, 2], valores: [64] });
  assert.equal(resultado.aplicado, false);
  assert.equal(resultado.resumo.comAlteracao, 1);
  assert.equal(fake.statements.some((item) => /^\s*(insert|delete|update)/i.test(item.sql)), false);
  assert.deepEqual(fake.operations, []);
});

test('aplicar em lote grava numa unica transacao e recusa loja fora do catalogo', async () => {
  const fake = loteConnection();
  const admin = loadAdmin(fake.connection, loadAccess(fake.connection));
  const resultado = await admin.executarLote({ sub: '9', perfil: 'ADMIN' }, { tipo: 'ADICIONAR_LOJAS', usuarios: [1, 2], valores: [64] }, { aplicar: true });
  assert.equal(resultado.aplicado, true);
  const inserts = fake.statements.filter((item) => item.many && /insert into sgn_esc_usuario_loja/i.test(item.sql));
  assert.equal(inserts.length, 1);
  assert.equal(JSON.stringify(inserts[0].rows), JSON.stringify([{ usuarioId: 2, loja: 64 }]));
  assert.deepEqual(fake.operations, ['commit']);

  const outra = loteConnection();
  const admin2 = loadAdmin(outra.connection, loadAccess(outra.connection));
  await assert.rejects(admin2.executarLote({ sub: '9' }, { tipo: 'ADICIONAR_LOJAS', usuarios: [1], valores: [99] }, { aplicar: true }),
    (error) => error.statusCode === 422 && /99/.test(error.message));
  assert.deepEqual(outra.operations, []);
});

test('regionais exigem a migration antes de gravar', async () => {
  const fake = fakeConnection({ tables: { SGN_ESC_USUARIO: ['USUARIO_ID'] } });
  const admin = loadAdmin(fake.connection, loadAccess(fake.connection));
  await assert.rejects(admin.criarRegional({ nome: 'Regional Norte', lojas: [64] }), (error) => error.statusCode === 409);
  const lista = await admin.listarRegionais();
  assert.equal(lista.disponivel, false);
});
