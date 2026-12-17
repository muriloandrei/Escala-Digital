const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { withConnection, oracledb } = require('../db/oracle');
const { getEnv } = require('../config/env');
const accessService = require('./accessService');

function pick(row, ...keys) {
  for (const key of keys) {
    if (row?.[key] !== undefined) return row[key];
  }
  return undefined;
}

async function getTableColumns(connection, tableName) {
  const result = await connection.execute(
    `select column_name
       from user_tab_columns
      where table_name = :tableName`,
    { tableName: String(tableName || '').toUpperCase() },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return new Set(result.rows.map((row) => pick(row, 'COLUMN_NAME', 'column_name')));
}

function isActiveStatus(status) {
  return String(status || '').trim().toUpperCase() === 'A';
}

function isBcryptHash(value) {
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(String(value || ''));
}

function md5Hex(value) {
  return crypto.createHash('md5').update(String(value || ''), 'utf8').digest('hex');
}

function isLegacyMd5Hash(value) {
  return /^[a-f0-9]{32}$/i.test(String(value || '').trim());
}

function isSupportedPasswordHash(value) {
  return isBcryptHash(value) || isLegacyMd5Hash(value);
}

async function verifyPasswordHash(password, senhaHash) {
  if (isBcryptHash(senhaHash)) {
    return bcrypt.compare(password, senhaHash);
  }
  if (isLegacyMd5Hash(senhaHash)) {
    return md5Hex(password) === String(senhaHash || '').trim().toLowerCase();
  }
  return false;
}

async function upgradeLegacyMd5Password(usuarioId, password, previousHash) {
  const senhaHash = await bcrypt.hash(password, 10);
  await withConnection(async (connection) => {
    await connection.execute(
      `update sgn_esc_usuario
          set senha_hash = :senhaHash
        where usuario_id = :usuarioId
          and senha_hash = :previousHash`,
      { usuarioId, senhaHash, previousHash },
      { autoCommit: true }
    );
  });
}

// Senha trocada na origem (SGN_USUARIO) durante o dia: a carga noturna ainda nao trouxe o hash novo.
// Na senha errada, o login confere a origem e, se ela mudou depois da ultima copia, aceita a senha
// digitada quando ela bate com o MD5 novo e grava o bcrypt na Escala.
const ORIGEM_OBJETO_RE = /^[A-Z][A-Z0-9_$#]{0,127}(\.[A-Z][A-Z0-9_$#]{0,127})?$/;
const PERFIS_SEM_SENHA_ORIGEM = ['ADMIN', 'CONTROLADORIA'];
let avisoOrigemIndisponivel = false;

function origemUsuarioObjeto() {
  const valor = String(getEnv().auth?.origemUsuarioObjeto ?? '').trim().toUpperCase();
  return ORIGEM_OBJETO_RE.test(valor) ? valor : null;
}

// Mesmo criterio de PKB_INTEGRA_USUARIOS: hash MD5 local diferente da origem, ou data da senha
// na origem posterior a ultima copia (ou a inclusao, quando nunca houve copia).
function senhaOrigemMaisNova({ senhaOrigem, dataOrigem, hashLocal, dataCopia, dataInclusao }) {
  if (!isLegacyMd5Hash(senhaOrigem)) return false;
  if (isLegacyMd5Hash(hashLocal)) {
    return String(hashLocal).trim().toLowerCase() !== String(senhaOrigem).trim().toLowerCase();
  }
  if (!dataOrigem) return false;
  const base = dataCopia || dataInclusao;
  if (!base) return true;
  return new Date(dataOrigem).getTime() > new Date(base).getTime();
}

async function refreshPasswordFromOrigin(user, password) {
  const perfil = normalizeText(pick(user, 'PERFIL', 'perfil'));
  const objeto = origemUsuarioObjeto();
  if (!objeto || PERFIS_SEM_SENHA_ORIGEM.includes(perfil)) return false;
  const usuarioId = pick(user, 'USUARIO_ID', 'usuario_id');
  const login = pick(user, 'LOGIN', 'login');

  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO');
    if (!columns.has('DT_HR_ULT_SENHA_ORIGEM')) return false;

    let origem;
    try {
      origem = await connection.execute(
        `select o.senha, o.dt_hr_ult_senha
           from ${objeto} o
          where o.usuario_id = :usuarioId
            and upper(trim(o.login)) = upper(trim(:login))`,
        { usuarioId, login },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
    } catch (error) {
      if (![942, 1031, 904].includes(Number(error?.errorNum))) throw error;
      if (!avisoOrigemIndisponivel) {
        avisoOrigemIndisponivel = true;
        console.warn(`Senha de origem indisponivel em ${objeto}: ${error.message}`);
      }
      return false;
    }
    if (origem.rows.length !== 1) return false;
    const senhaOrigem = String(pick(origem.rows[0], 'SENHA', 'senha') || '').trim().toLowerCase();
    const dataOrigem = pick(origem.rows[0], 'DT_HR_ULT_SENHA', 'dt_hr_ult_senha') || null;

    const local = await connection.execute(
      `select senha_hash, dt_hr_ult_senha_origem, dt_hr_incl
         from sgn_esc_usuario
        where usuario_id = :usuarioId`,
      { usuarioId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const atual = local.rows[0];
    if (!atual) return false;
    const hashLocal = pick(atual, 'SENHA_HASH', 'senha_hash');
    const maisNova = senhaOrigemMaisNova({
      senhaOrigem,
      dataOrigem,
      hashLocal,
      dataCopia: pick(atual, 'DT_HR_ULT_SENHA_ORIGEM', 'dt_hr_ult_senha_origem'),
      dataInclusao: pick(atual, 'DT_HR_INCL', 'dt_hr_incl')
    });
    if (!maisNova || md5Hex(password) !== senhaOrigem) return false;

    const senhaHash = await bcrypt.hash(password, 10);
    const result = await connection.execute(
      `update sgn_esc_usuario
          set senha_hash = :senhaHash,
              dt_hr_ult_senha_origem = nvl(:dataOrigem, dt_hr_ult_senha_origem)
        where usuario_id = :usuarioId
          and senha_hash = :hashLocal`,
      { usuarioId, senhaHash, dataOrigem, hashLocal },
      { autoCommit: true }
    );
    if (!result.rowsAffected) return false;
    console.info(`Senha do usuario_id ${usuarioId} atualizada a partir da origem no login.`);
    return true;
  });
}

function invalidLoginError() {
  const error = new Error('Usuario ou senha invalidos.');
  error.statusCode = 401;
  return error;
}

async function findUserByLogin(login) {
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO');
    const lojaPrincipalSelect = columns.has('LOJA_PRINCIPAL') ? ', u.loja_principal' : ', cast(null as number) as loja_principal';
    const result = await connection.execute(
      `select
          u.usuario_id,
          u.login,
          u.nome,
          u.senha_hash,
          u.perfil,
          u.status
          ${lojaPrincipalSelect}
       from sgn_esc_usuario u
       where upper(u.login) = upper(:login)`,
      { login },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows[0] || null;
  });
}

async function findUserById(usuarioId) {
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO');
    const lojaPrincipalSelect = columns.has('LOJA_PRINCIPAL') ? ', u.loja_principal' : ', cast(null as number) as loja_principal';
    const result = await connection.execute(
      `select
          u.usuario_id,
          u.login,
          u.nome,
          u.perfil,
          u.status
          ${lojaPrincipalSelect}
       from sgn_esc_usuario u
       where u.usuario_id = :usuarioId`,
      { usuarioId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows[0] || null;
  });
}

// Lojas diretas mais as lojas das regionais do usuario (quando a migration ja existe).
async function findUserStores(usuarioId) {
  return withConnection(async (connection) => {
    const regionais = await accessService.hasRegionais(connection);
    const result = await connection.execute(
      `select loja from (
         ${accessService.lojasEfetivasSql(':usuarioId', { regionais })}
       )
       order by loja`,
      { usuarioId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows.map((row) => Number(pick(row, 'LOJA', 'loja')));
  });
}

async function findAllStores() {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select loja
       from sgn_esc_loja
       order by loja`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows.map((row) => Number(pick(row, 'LOJA', 'loja'))).filter(Boolean);
  });
}

function resolveLojaPrincipal(user, lojas) {
  const permitidas = (lojas || []).map(Number).filter(Boolean);
  const atual = Number(pick(user, 'LOJA_PRINCIPAL', 'loja_principal') || 0);
  if (atual && permitidas.includes(atual)) return atual;
  return permitidas[0] || null;
}

function resolveLojasSessao(_user, lojas) {
  return [...new Set((lojas || []).map(Number).filter(Boolean))];
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

async function syncLojaPrincipal(usuarioId, lojaPrincipalAtual, lojaPrincipalResolvida) {
  if (!lojaPrincipalResolvida || Number(lojaPrincipalAtual || 0) === Number(lojaPrincipalResolvida)) return;
  await withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO');
    if (!columns.has('LOJA_PRINCIPAL')) return;
    await connection.execute(
      `update sgn_esc_usuario
          set loja_principal = :lojaPrincipal
        where usuario_id = :usuarioId`,
      { usuarioId, lojaPrincipal: lojaPrincipalResolvida },
      { autoCommit: true }
    );
  });
}

async function getSessionUserById(usuarioId) {
  const user = await findUserById(usuarioId);
  if (!user || !isActiveStatus(pick(user, 'STATUS', 'status'))) return null;

  const currentUsuarioId = pick(user, 'USUARIO_ID', 'usuario_id');
  const perfil = normalizeText(pick(user, 'PERFIL', 'perfil'));
  const lojas = perfil === 'CONTROLADORIA' ? await findAllStores() : await findUserStores(currentUsuarioId);
  const lojaPrincipalAtual = pick(user, 'LOJA_PRINCIPAL', 'loja_principal') || null;
  const lojaPrincipal = resolveLojaPrincipal(user, lojas);
  await syncLojaPrincipal(currentUsuarioId, lojaPrincipalAtual, lojaPrincipal);
  const lojasSessao = resolveLojasSessao(user, lojas, lojaPrincipal);
  const sessionUser = {
    sub: String(currentUsuarioId),
    login: pick(user, 'LOGIN', 'login'),
    nome: pick(user, 'NOME', 'nome'),
    perfil: pick(user, 'PERFIL', 'perfil'),
    lojas: lojasSessao,
    lojaPrincipal
  };
  sessionUser.permissoes = await getUserPermissions(sessionUser.perfil);
  return sessionUser;
}

function sessionTokenPayload(user) {
  return { sub: String(user.sub), login: user.login, perfil: user.perfil };
}

async function login({ login, password }) {
  const user = await findUserByLogin(login);
  if (!user || !isActiveStatus(pick(user, 'STATUS', 'status'))) {
    throw invalidLoginError();
  }

  const senhaHash = pick(user, 'SENHA_HASH', 'senha_hash');
  const hashSuportado = isSupportedPasswordHash(senhaHash);
  if (!hashSuportado) {
    console.warn(`Usuario ${pick(user, 'LOGIN', 'login')} sem SENHA_HASH suportado.`);
  }

  const passwordMatches = hashSuportado && await verifyPasswordHash(password, senhaHash);
  // Senha errada aqui pode ser senha trocada hoje na origem: confere a SGN_USUARIO antes de recusar.
  const senhaDaOrigem = !passwordMatches && await refreshPasswordFromOrigin(user, password);
  if (!passwordMatches && !senhaDaOrigem) {
    throw invalidLoginError();
  }

  const usuarioId = pick(user, 'USUARIO_ID', 'usuario_id');
  if (!senhaDaOrigem && isLegacyMd5Hash(senhaHash)) {
    await upgradeLegacyMd5Password(usuarioId, password, senhaHash);
  }

  const perfil = normalizeText(pick(user, 'PERFIL', 'perfil'));
  const lojas = perfil === 'CONTROLADORIA' ? await findAllStores() : await findUserStores(usuarioId);
  const lojaPrincipalAtual = pick(user, 'LOJA_PRINCIPAL', 'loja_principal') || null;
  const lojaPrincipal = resolveLojaPrincipal(user, lojas);
  await syncLojaPrincipal(usuarioId, lojaPrincipalAtual, lojaPrincipal);
  const lojasSessao = resolveLojasSessao(user, lojas, lojaPrincipal);
  const { auth } = getEnv();
  const payload = {
    sub: String(usuarioId),
    login: pick(user, 'LOGIN', 'login'),
    nome: pick(user, 'NOME', 'nome'),
    perfil: pick(user, 'PERFIL', 'perfil'),
    lojas: lojasSessao,
    lojaPrincipal
  };
  payload.permissoes = await getUserPermissions(payload.perfil);

  // O cookie leva so a identidade: permissoes e lojas sao relidas do banco a cada requisicao
  // (requireAuth). Com elas no token, perfis amplos passavam de 4096 bytes e o navegador
  // descartava o cookie em silencio.
  const token = jwt.sign(sessionTokenPayload(payload), auth.jwtSecret, { expiresIn: auth.jwtExpiresIn });
  return { token, user: payload };
}

async function getUserPermissions(perfil) {
  try {
    return await accessService.getPermissoesPerfil(perfil);
  } catch (error) {
    console.warn(`Permissoes do perfil ${perfil || '-'} indisponiveis: ${error.message}`);
    return [];
  }
}

async function updateLojaPrincipal(usuarioId, lojaPrincipal) {
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO');
    if (!columns.has('LOJA_PRINCIPAL')) {
      const error = new Error('Coluna SGN_ESC_USUARIO.LOJA_PRINCIPAL nao encontrada. Rode a migration de loja principal.');
      error.statusCode = 501;
      throw error;
    }

    await connection.execute(
      `update sgn_esc_usuario
          set loja_principal = :lojaPrincipal
        where usuario_id = :usuarioId`,
      { usuarioId, lojaPrincipal },
      { autoCommit: true }
    );

    return getSessionUserById(usuarioId);
  });
}

module.exports = {
  login,
  getSessionUserById,
  updateLojaPrincipal,
  _private: {
    sessionTokenPayload,
    isBcryptHash,
    isLegacyMd5Hash,
    isSupportedPasswordHash,
    md5Hex,
    verifyPasswordHash,
    getTableColumns,
    upgradeLegacyMd5Password,
    findAllStores,
    resolveLojasSessao,
    resolveLojaPrincipal,
    senhaOrigemMaisNova,
    origemUsuarioObjeto,
    refreshPasswordFromOrigin
  }
};
