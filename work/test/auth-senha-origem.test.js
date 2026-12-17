const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const bcrypt = require('bcryptjs');

const md5 = (texto) => crypto.createHash('md5').update(texto, 'utf8').digest('hex');

// Carrega o authService com banco e env falsos; a origem e a Escala vivem em `estado`.
function carregarAuth(estado, origemUsuarioObjeto = 'SAVEG.SGN_USUARIO') {
  const executados = [];
  const connection = {
    async execute(sql, binds) {
      executados.push(sql);
      if (/from user_tab_columns/i.test(sql)) {
        return { rows: estado.colunas.map((coluna) => ({ COLUMN_NAME: coluna })) };
      }
      if (/from SAVEG\.SGN_USUARIO/i.test(sql)) {
        if (estado.origemErro) throw estado.origemErro;
        return { rows: estado.origem ? [estado.origem] : [] };
      }
      if (/select senha_hash, dt_hr_ult_senha_origem/i.test(sql)) return { rows: [estado.local] };
      if (/update sgn_esc_usuario\s+set senha_hash = :senhaHash,\s+dt_hr_ult_senha_origem/i.test(sql)) {
        if (binds.hashLocal !== estado.local.SENHA_HASH) return { rowsAffected: 0 };
        estado.local.SENHA_HASH = binds.senhaHash;
        estado.local.DT_HR_ULT_SENHA_ORIGEM = binds.dataOrigem || estado.local.DT_HR_ULT_SENHA_ORIGEM;
        return { rowsAffected: 1 };
      }
      throw new Error(`SQL inesperado: ${sql}`);
    }
  };
  const module = { exports: {} };
  const dependencies = {
    bcryptjs: bcrypt,
    crypto,
    jsonwebtoken: require('jsonwebtoken'),
    '../db/oracle': { withConnection: (fn) => fn(connection), oracledb: { OUT_FORMAT_OBJECT: 4002 } },
    '../config/env': { getEnv: () => ({ auth: { origemUsuarioObjeto } }) },
    './accessService': {}
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/authService.js'), 'utf8');
  const quieto = { ...console, info: () => {}, warn: () => {} };
  vm.runInNewContext(source, { module, require: (name) => dependencies[name], console: quieto });
  return { auth: module.exports._private, executados };
}

function estadoBase() {
  const senhaAntiga = 'Antiga@2026';
  return {
    colunas: ['USUARIO_ID', 'LOGIN', 'SENHA_HASH', 'DT_HR_ULT_SENHA_ORIGEM', 'DT_HR_INCL'],
    origem: { SENHA: md5('Nova@2026').toUpperCase(), DT_HR_ULT_SENHA: new Date('2026-12-17T13:00:00Z') },
    local: {
      SENHA_HASH: bcrypt.hashSync(senhaAntiga, 4),
      DT_HR_ULT_SENHA_ORIGEM: new Date('2026-12-16T09:00:00Z'),
      DT_HR_INCL: new Date('2026-10-01T00:00:00Z')
    }
  };
}

const usuario = { USUARIO_ID: 10, LOGIN: 'LIDER.FRENTE35', PERFIL: 'LIDER' };

test('senha da origem conta como nova so pelo mesmo criterio da carga diaria', () => {
  const { auth } = carregarAuth(estadoBase());
  const base = { senhaOrigem: md5('x'), hashLocal: '$2a$10$' + 'a'.repeat(53), dataInclusao: new Date('2026-01-01') };
  assert.equal(auth.senhaOrigemMaisNova({ ...base, dataOrigem: new Date('2026-12-17'), dataCopia: new Date('2026-12-16') }), true);
  assert.equal(auth.senhaOrigemMaisNova({ ...base, dataOrigem: new Date('2026-12-16'), dataCopia: new Date('2026-12-16') }), false);
  assert.equal(auth.senhaOrigemMaisNova({ ...base, dataOrigem: null, dataCopia: new Date('2026-12-16') }), false);
  assert.equal(auth.senhaOrigemMaisNova({ ...base, dataOrigem: new Date('2026-02-01'), dataCopia: null }), true);
  assert.equal(auth.senhaOrigemMaisNova({ ...base, senhaOrigem: 'nao-e-md5', dataOrigem: new Date('2026-12-17') }), false);
  // Hash local ainda MD5 (nunca logou): vale a diferenca do hash, como na package.
  assert.equal(auth.senhaOrigemMaisNova({ senhaOrigem: md5('b'), hashLocal: md5('a') }), true);
  assert.equal(auth.senhaOrigemMaisNova({ senhaOrigem: md5('a'), hashLocal: md5('a').toUpperCase() }), false);
});

test('senha trocada hoje na origem e aceita e gravada como bcrypt com a data da origem', async () => {
  const estado = estadoBase();
  const { auth } = carregarAuth(estado);
  assert.equal(await auth.refreshPasswordFromOrigin(usuario, 'Nova@2026'), true);
  assert.equal(await bcrypt.compare('Nova@2026', estado.local.SENHA_HASH), true);
  assert.equal(estado.local.DT_HR_ULT_SENHA_ORIGEM.toISOString(), '2026-12-17T13:00:00.000Z');
});

test('senha errada continua recusada mesmo com senha nova na origem', async () => {
  const estado = estadoBase();
  const hashAntes = estado.local.SENHA_HASH;
  const { auth } = carregarAuth(estado);
  assert.equal(await auth.refreshPasswordFromOrigin(usuario, 'Chute@2026'), false);
  assert.equal(estado.local.SENHA_HASH, hashAntes);
});

test('origem sem mudanca depois da ultima copia nao troca a senha local', async () => {
  const estado = estadoBase();
  estado.origem.DT_HR_ULT_SENHA = new Date('2026-12-15T09:00:00Z');
  const hashAntes = estado.local.SENHA_HASH;
  const { auth } = carregarAuth(estado);
  assert.equal(await auth.refreshPasswordFromOrigin(usuario, 'Nova@2026'), false);
  assert.equal(estado.local.SENHA_HASH, hashAntes);
});

test('perfis globais, origem desligada ou sem grant nao consultam ou nao quebram o login', async () => {
  const estado = estadoBase();
  const ligada = carregarAuth(estado);
  assert.equal(await ligada.auth.refreshPasswordFromOrigin({ ...usuario, PERFIL: 'ADMIN' }, 'Nova@2026'), false);
  assert.equal(ligada.executados.length, 0);

  const desligada = carregarAuth(estado, '');
  assert.equal(await desligada.auth.refreshPasswordFromOrigin(usuario, 'Nova@2026'), false);
  assert.equal(desligada.executados.length, 0);

  const injecao = carregarAuth(estado, 'SGN_USUARIO u; drop table x');
  assert.equal(injecao.auth.origemUsuarioObjeto(), null);

  const semGrant = carregarAuth({ ...estado, origemErro: Object.assign(new Error('ORA-00942'), { errorNum: 942 }) });
  assert.equal(await semGrant.auth.refreshPasswordFromOrigin(usuario, 'Nova@2026'), false);
});
