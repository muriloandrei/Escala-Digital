const bcrypt = require('bcryptjs');
const { withConnection, oracledb } = require('../db/oracle');
const { activeSectionSql } = require('../domain/sectionRollout');

function pick(row, ...keys) {
  for (const key of keys) {
    if (row?.[key] !== undefined) return row[key];
  }
  return undefined;
}

function normalizeUser(usuario, lojas) {
  return {
    USUARIO_ID: pick(usuario, 'USUARIO_ID', 'usuario_id'),
    LOGIN: pick(usuario, 'LOGIN', 'login'),
    NOME: pick(usuario, 'NOME', 'nome'),
    PERFIL: pick(usuario, 'PERFIL', 'perfil'),
    STATUS: pick(usuario, 'STATUS', 'status'),
    LOJAS: lojas
  };
}

const PERFIL_PAGES = [
  { key: 'escalas', label: 'Escalas Geradas' },
  { key: 'escala-v2', label: 'Nova Escala (v2, piloto)' },
  { key: 'cobertura', label: 'Cobertura (v2, piloto)' },
  { key: 'vendas-valor', label: 'Valores de vendas (cupons e R$)' },
  { key: 'adesao-escalas', label: 'Acompanhamento de Escalas' },
  { key: 'escalas-funcionarios', label: 'Escalas por Funcionario' },
  { key: 'funcionarios', label: 'Funcionarios' },
  { key: 'secoes', label: 'Secoes' },
  { key: 'turnos-secao', label: 'Turnos por Secao' },
  { key: 'historico', label: 'Historico' },
  { key: 'regras', label: 'Regras da Escala' },
  { key: 'tipos-descanso', label: 'Tipos de Descanso' },
  { key: 'horarios-padrao', label: 'Horarios Padrao' },
  { key: 'integracao-rm', label: 'Integracao RM' },
  { key: 'acessos', label: 'Controle de Acesso' },
  { key: 'liberacao-secoes', label: 'Liberacao de Secoes' },
  { key: 'roles', label: 'Perfil de Acesso' },
  { key: 'configuracoes', label: 'Configuracoes' }
];

const BASE_PERMISSION_FIELDS = ['PODE_VISUALIZAR', 'PODE_EDITAR', 'PODE_EXCLUIR'];
const EXTRA_PERMISSION_FIELDS = ['PODE_CRIAR', 'PODE_OFICIALIZAR', 'PODE_REPROCESSAR', 'PODE_ADMINISTRAR'];
const ALL_PERMISSION_FIELDS = [...BASE_PERMISSION_FIELDS, ...EXTRA_PERMISSION_FIELDS];
const permissionColumnsCache = new Map();

function isMissingObjectError(error) {
  return error?.errorNum === 942 || error?.code === 'ORA-00942';
}

const missingTableCache = new Map();
const MISSING_TABLE_TTL_MS = 60000;

// fresh: ignora o cache. Usado nas gravacoes que dependem de colunas novas (ORIGEM, PERFIL_MANUAL),
// para que a migration valha sem reiniciar o servico.
async function getTableColumns(connection, tableName, { fresh = false } = {}) {
  const key = String(tableName || '').toUpperCase();
  if (!fresh && permissionColumnsCache.has(key)) return permissionColumnsCache.get(key);
  const missingAt = missingTableCache.get(key);
  if (!fresh && missingAt && Date.now() - missingAt < MISSING_TABLE_TTL_MS) return new Set();
  const result = await connection.execute(
    `select column_name from user_tab_columns where table_name = :tableName`,
    { tableName: key },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const columns = new Set(result.rows.map((row) => pick(row, 'COLUMN_NAME', 'column_name')));
  // Tabela ausente fica em cache so por 60s: a migration pode ser aplicada com o servico no ar.
  if (columns.size) permissionColumnsCache.set(key, columns);
  else missingTableCache.set(key, Date.now());
  return columns;
}

// Regionais (grupos de lojas) e regras de secao por codigo sao resolvidas na leitura,
// para que a sincronizacao de usuarios nao consiga desfaze-las.
async function hasRegionais(connection) {
  const [grupo, item] = await Promise.all([
    getTableColumns(connection, 'SGN_ESC_USUARIO_GRUPO'),
    getTableColumns(connection, 'SGN_ESC_GRUPO_LOJA_ITEM')
  ]);
  return grupo.has('GRUPO_ID') && item.has('GRUPO_ID');
}

async function hasRegrasSecao(connection) {
  return (await getTableColumns(connection, 'SGN_ESC_USUARIO_SECAO_REGRA')).has('COD_SECAO_BASE');
}

async function hasOrigemVinculo(connection, tableName) {
  return (await getTableColumns(connection, tableName, { fresh: true })).has('ORIGEM');
}

function lojasRegionaisSql(usuarioExpr) {
  return `select gi.loja
       from sgn_esc_usuario_grupo ug
       join sgn_esc_grupo_loja g on g.grupo_id = ug.grupo_id and g.status = 'A'
       join sgn_esc_grupo_loja_item gi on gi.grupo_id = ug.grupo_id
      where ug.usuario_id = ${usuarioExpr}`;
}

function lojasEfetivasSql(usuarioExpr, { regionais = false } = {}) {
  const diretas = `select ule.loja from sgn_esc_usuario_loja ule where ule.usuario_id = ${usuarioExpr}`;
  return regionais ? `${diretas}\n      union\n      ${lojasRegionaisSql(usuarioExpr)}` : diretas;
}

// "Usuario tem acesso a uma loja que satisfaz a condicao", sem view inline correlacionada.
function lojaEfetivaExistsSql(usuarioExpr, condicao, { regionais = false } = {}) {
  const direta = `exists (select 1 from sgn_esc_usuario_loja ule
          where ule.usuario_id = ${usuarioExpr} and ${condicao('ule.loja')})`;
  if (!regionais) return direta;
  return `(${direta}
        or exists (select 1
             from sgn_esc_usuario_grupo ug
             join sgn_esc_grupo_loja g on g.grupo_id = ug.grupo_id and g.status = 'A'
             join sgn_esc_grupo_loja_item gi on gi.grupo_id = ug.grupo_id
            where ug.usuario_id = ${usuarioExpr} and ${condicao('gi.loja')}))`;
}

// Secao "02.002" casa com "02.002" e com "64.02.002", mas nao com "64.102.002".
function secaoRegraMatchSql(secaoAlias, regraAlias) {
  return `(trim(${secaoAlias}.cod_secao) = ${regraAlias}.cod_secao_base
        or trim(${secaoAlias}.cod_secao) like ('%.' || ${regraAlias}.cod_secao_base))`;
}

function codigoSecaoBase(codigo) {
  const match = String(codigo || '').trim().match(/(\d{2}\.\d{3})$/);
  return match ? match[1] : null;
}

async function getPermissionColumns(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_PERFIL_PERMISSAO');
  return ALL_PERMISSION_FIELDS.filter((field) => columns.has(field));
}

function buildPermissionSelect(permissionColumns) {
  return permissionColumns
    .map((field) => `pp.${field.toLowerCase()}`)
    .join(', ');
}

function getOperationalPermissionDefaults(perfilNome = '', pagina = '') {
  const perfil = String(perfilNome || '').trim().toUpperCase();
  const page = String(pagina || '').trim();
  const empty = {
    PODE_VISUALIZAR: 0,
    PODE_CRIAR: 0,
    PODE_EDITAR: 0,
    PODE_OFICIALIZAR: 0,
    PODE_REPROCESSAR: 0,
    PODE_EXCLUIR: 0,
    PODE_ADMINISTRAR: 0
  };

  if (perfil === 'ADMIN') {
    return Object.fromEntries(Object.keys(empty).map((field) => [field, 1]));
  }

  if (perfil === 'GERENTE' || perfil === 'RH' || perfil === 'CONTROLADORIA') {
    if (page === 'escalas') return { ...empty, PODE_VISUALIZAR: 1, PODE_CRIAR: 1, PODE_EDITAR: 1 };
    if (page === 'escalas-funcionarios') return { ...empty, PODE_VISUALIZAR: 1, PODE_EDITAR: 1 };
    if (page === 'secoes') return { ...empty, PODE_VISUALIZAR: 1 };
  }

  if (perfil === 'LIDER') {
    if (page === 'escalas') return { ...empty, PODE_VISUALIZAR: 1, PODE_EDITAR: 1 };
    if (page === 'escalas-funcionarios') return { ...empty, PODE_VISUALIZAR: 1, PODE_EDITAR: 1 };
    if (page === 'secoes') return { ...empty, PODE_VISUALIZAR: 1 };
  }

  return empty;
}

function normalizePermission(rawPermission = {}, perfilNome = '') {
  const isAdmin = String(perfilNome || '').toUpperCase() === 'ADMIN';
  if (isAdmin) {
    return {
      PAGINA: rawPermission.PAGINA,
      PODE_VISUALIZAR: 1,
      PODE_CRIAR: 1,
      PODE_EDITAR: 1,
      PODE_OFICIALIZAR: 1,
      PODE_REPROCESSAR: 1,
      PODE_EXCLUIR: 1,
      PODE_ADMINISTRAR: 1
    };
  }
  const defaults = getOperationalPermissionDefaults(perfilNome, rawPermission.PAGINA);
  return {
    PAGINA: rawPermission.PAGINA,
    ...Object.fromEntries(ALL_PERMISSION_FIELDS.map((field) => [field, Number(rawPermission[field] ?? defaults[field])])),
    PODE_OFICIALIZAR: rawPermission.PAGINA === 'escalas'
      ? Number(rawPermission.PODE_OFICIALIZAR ?? defaults.PODE_OFICIALIZAR) : 0
  };
}

function canSeeUser(requestUser, lojas) {
  if (isAdminUser(requestUser) || isControladoriaUser(requestUser)) return true;
  const permitidas = new Set((requestUser?.lojas || []).map(Number));
  return lojas.some((loja) => permitidas.has(Number(loja)));
}

function assertLojaAcesso(requestUser, lojaId) {
  if (isAdminUser(requestUser) || isControladoriaUser(requestUser)) return;
  const permitidas = new Set((requestUser?.lojas || []).map(Number));
  if (!permitidas.has(Number(lojaId))) {
    const error = new Error('Usuario sem acesso a loja informada.');
    error.statusCode = 403;
    throw error;
  }
}

function normalizePerfilName(userOrPerfil) {
  const perfil = typeof userOrPerfil === 'string' ? userOrPerfil : userOrPerfil?.perfil;
  return String(perfil || '').trim().toUpperCase();
}

function isAdminUser(requestUser) {
  return normalizePerfilName(requestUser) === 'ADMIN';
}

function isControladoriaUser(requestUser) {
  return normalizePerfilName(requestUser) === 'CONTROLADORIA';
}

function isGlobalStoreAccessUser(requestUser) {
  const perfil = normalizePerfilName(requestUser);
  return perfil === 'CONTROLADORIA' || perfil === 'ADMIN';
}

function buildInClause(field, values, binds, prefix) {
  const normalized = [...new Set((values || []).map(Number).filter(Boolean))];
  if (normalized.length === 0) return '1 = 0';
  const placeholders = normalized.map((value, index) => {
    const key = `${prefix}${index}`;
    binds[key] = value;
    return `:${key}`;
  });
  return `${field} in (${placeholders.join(', ')})`;
}

function buildUsuariosAcessoBaseSql(requestUser, search = '', { regionais = false, perfil = '', lojaFiltro = null } = {}) {
  const binds = {};
  const filters = [];

  if (!isAdminUser(requestUser)) {
    const lojasPermitidas = (requestUser?.lojas || []).map(Number).filter(Boolean);
    filters.push(lojasPermitidas.length
      ? lojaEfetivaExistsSql('u.usuario_id', (column) => buildInClause(column, lojasPermitidas, binds, 'lojaUsuario'), { regionais })
      : '1 = 0');
  }
  if (perfil) {
    binds.perfilFiltro = String(perfil).trim().toUpperCase();
    filters.push('upper(u.perfil) = :perfilFiltro');
  }
  if (lojaFiltro) {
    binds.lojaFiltro = Number(lojaFiltro);
    filters.push(lojaEfetivaExistsSql('u.usuario_id', (column) => `${column} = :lojaFiltro`, { regionais }));
  }

  const searchText = String(search || '').trim().toLowerCase();
  if (searchText) {
    binds.search = `%${searchText}%`;
    filters.push(`(
      lower(u.login) like :search
      or lower(u.nome) like :search
      or lower(u.perfil) like :search
      or lower(u.status) like :search
      or exists (
        select 1
          from sgn_esc_usuario_loja uls
         where uls.usuario_id = u.usuario_id
           and to_char(uls.loja) like :search
      )
    )`);
  }

  const whereSql = filters.length ? `where ${filters.join(' and ')}` : '';

  const gruposSelect = regionais
    ? `(select listagg(g.nome, ', ') within group (order by g.nome)
           from sgn_esc_usuario_grupo ug
           join sgn_esc_grupo_loja g on g.grupo_id = ug.grupo_id
          where ug.usuario_id = a.usuario_id and g.status = 'A')`
    : 'cast(null as varchar2(4000))';

  return {
    binds,
    sql: `with usuarios_agg as (
      select
          u.usuario_id,
          u.login,
          u.nome,
          u.perfil,
          u.status,
          listagg(ul.loja, ', ') within group (order by ul.loja) as lojas
       from sgn_esc_usuario u
       left join sgn_esc_usuario_loja ul on ul.usuario_id = u.usuario_id
       ${whereSql}
       group by u.usuario_id, u.login, u.nome, u.perfil, u.status
    ), usuarios_base as (
      select a.*, ${gruposSelect} as grupos
        from usuarios_agg a
    )`
  };
}

function normalizeUsuarioRows(rows = []) {
  return rows.map((row) => {
    const lojas = pick(row, 'LOJAS', 'lojas')
      ? String(pick(row, 'LOJAS', 'lojas')).split(',').map((loja) => Number(loja.trim()))
      : [];
    const grupos = pick(row, 'GRUPOS', 'grupos');
    return { ...normalizeUser(row, lojas), GRUPOS: grupos ? String(grupos).split(', ') : [] };
  });
}

async function getSecoesPermitidasUsuario(requestUser, lojaId = null) {
  if (isGlobalStoreAccessUser(requestUser)) return null;
  if (lojaId) assertLojaAcesso(requestUser, lojaId);
  if (normalizePerfilName(requestUser) !== 'LIDER') return null;

  const usuarioId = Number(requestUser?.sub || requestUser?.id || requestUser?.usuarioId || requestUser?.USUARIO_ID || 0);
  const lojas = [...new Set((requestUser?.lojas || []).map(Number).filter(Boolean))];
  if (!usuarioId || !lojas.length) return [];

  return withConnection(async (connection) => {
    const columns = await getUsuarioSecaoColumns(connection);
    if (!columns) return [];

    const lojaColumn = await getSecaoLojaColumn(connection);
    const binds = { usuarioId };
    const filters = ['us.usuario_id = :usuarioId'];
    if (columns.has('STATUS')) filters.push("nvl(us.status, 'A') = 'A'");
    let lojaFilter;
    if (lojaId) {
      binds.lojaId = Number(lojaId);
      lojaFilter = `s.${lojaColumn.toLowerCase()} = :lojaId`;
    } else {
      lojaFilter = buildInClause(`s.${lojaColumn.toLowerCase()}`, lojas, binds, 'lojaPermitida');
    }
    filters.push(lojaFilter);

    const regraSql = await hasRegrasSecao(connection)
      ? `
       union
       select s.escsecao_id
         from sgn_esc_usuario_secao_regra r
         join sgn_esc_secao s on ${secaoRegraMatchSql('s', 'r')}
        where r.usuario_id = :usuarioId and ${lojaFilter}`
      : '';
    const result = await connection.execute(
      `select us.escsecao_id
         from sgn_esc_usuario_secao us
         join sgn_esc_secao s on s.escsecao_id = us.escsecao_id
        where ${filters.join(' and ')}${regraSql}`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return [...new Set(result.rows.map((row) => Number(pick(row, 'ESCSECAO_ID', 'escsecao_id'))).filter(Boolean))];
  });
}

async function assertSecoesPermitidas(requestUser, lojaId, secaoIds = []) {
  if (isGlobalStoreAccessUser(requestUser)) return;

  const permitidas = await getSecoesPermitidasUsuario(requestUser, lojaId);
  const solicitadas = [...new Set((secaoIds || []).map(Number).filter(Boolean))];
  if (permitidas === null && solicitadas.length) {
    const binds = { lojaId: Number(lojaId) };
    const total = await withConnection(async (connection) => {
      const lojaColumn = await getSecaoLojaColumn(connection);
      const filter = buildInClause('escsecao_id', solicitadas, binds, 'secao');
      const result = await connection.execute(
        `select count(*) as total from sgn_esc_secao
          where ${lojaColumn.toLowerCase()} = :lojaId and ${filter}`,
        binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      return Number(pick(result.rows[0], 'TOTAL', 'total'));
    });
    if (total === solicitadas.length) return;
  }
  const permitidasSet = new Set((permitidas || []).map(Number));
  const bloqueadas = solicitadas.filter((secaoId) => !permitidasSet.has(secaoId));
  if (bloqueadas.length === 0 && solicitadas.length > 0) return;

  const error = new Error(
    bloqueadas.length
      ? 'Usuario sem acesso a uma ou mais secoes informadas.'
      : 'Usuario sem secoes liberadas para esta loja.'
  );
  error.statusCode = 403;
  error.details = bloqueadas;
  throw error;
}

async function assertFuncionariosPermitidos(requestUser, lojaId, funcionarios = []) {
  if (isGlobalStoreAccessUser(requestUser)) return;
  const secaoIds = (funcionarios || [])
    .map((funcionario) => funcionario?.escsecaoId || funcionario?.ESCSECAO_ID)
    .filter(Boolean);
  await assertSecoesPermitidas(requestUser, lojaId, secaoIds);
}

async function getSecaoLojaColumn(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  if (columns.has('CODFILIAL')) return 'CODFILIAL';
  if (columns.has('LOJA')) return 'LOJA';
  throw new Error('Tabela SGN_ESC_SECAO sem coluna CODFILIAL/LOJA.');
}

async function getUsuarioSecaoColumns(connection) {
  try {
    const columns = await getTableColumns(connection, 'SGN_ESC_USUARIO_SECAO');
    return columns.size ? columns : null;
  } catch (error) {
    if (isMissingObjectError(error)) return null;
    throw error;
  }
}

async function listSecoesPorLojaInConnection(connection, lojaId) {
  const lojaColumn = await getSecaoLojaColumn(connection);
  const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  const statusSql = secaoColumns.has('STATUS')
    ? `and ${activeSectionSql('sgn_esc_secao', ':lojaId')}` : '';
  const result = await connection.execute(
    `select escsecao_id, cod_secao, descr, ${lojaColumn.toLowerCase()} as loja
       from sgn_esc_secao
      where ${lojaColumn.toLowerCase()} = :lojaId
        ${statusSql}
      order by cod_secao, descr`,
    { lojaId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  return result.rows.map((row) => ({
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao'),
    DESCR: pick(row, 'DESCR', 'descr'),
    LOJA: pick(row, 'LOJA', 'loja')
  }));
}

async function listLiberacaoSecoes({ requestUser, lojaId, usuarioId = null }) {
  assertLojaAcesso(requestUser, lojaId);

  return withConnection(async (connection) => {
    const columns = await getUsuarioSecaoColumns(connection);
    const usuariosDaLoja = await listUsuariosAcesso(requestUser, { lojaFiltro: lojaId });
    const secoes = await listSecoesPorLojaInConnection(connection, lojaId);
    const usuarioAlvo = usuarioId
      ? usuariosDaLoja.find((usuario) => Number(usuario.USUARIO_ID) === Number(usuarioId))
      : null;

    if (usuarioId && !usuarioAlvo) {
      return {
        tableReady: !!columns,
        usuarios: usuariosDaLoja,
        secoes,
        secoesLiberadas: [],
        usuarioInvalido: true
      };
    }

    if (!columns || !usuarioId) {
      return {
        tableReady: !!columns,
        usuarios: usuariosDaLoja,
        secoes,
        secoesLiberadas: []
      };
    }

    const hasStatus = columns.has('STATUS');
    const lojaColumn = await getSecaoLojaColumn(connection);
    const result = await connection.execute(
      `select us.escsecao_id
         from sgn_esc_usuario_secao us
         join sgn_esc_secao s on s.escsecao_id = us.escsecao_id
        where us.usuario_id = :usuarioId
          and s.${lojaColumn.toLowerCase()} = :lojaId
          ${hasStatus ? "and nvl(us.status, 'A') = 'A'" : ''}`,
      { usuarioId, lojaId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return {
      tableReady: true,
      usuarios: usuariosDaLoja,
      secoes,
      secoesLiberadas: result.rows.map((row) => Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')))
    };
  });
}

async function saveLiberacaoSecoes({ requestUser, usuarioId, lojaId, secoes }) {
  assertLojaAcesso(requestUser, lojaId);

  return withConnection(async (connection) => {
    const columns = await getUsuarioSecaoColumns(connection);
    if (!columns) {
      const error = new Error('Tabela SGN_ESC_USUARIO_SECAO nao encontrada.');
      error.statusCode = 409;
      throw error;
    }

    const usuarios = await listUsuariosAcesso(requestUser, { lojaFiltro: lojaId });
    const usuarioAlvo = usuarios.find((usuario) => Number(usuario.USUARIO_ID) === Number(usuarioId));
    if (!usuarioAlvo) {
      const error = new Error('Usuario nao encontrado ou sem acesso a loja informada.');
      error.statusCode = 404;
      throw error;
    }

    const secoesLoja = await listSecoesPorLojaInConnection(connection, lojaId);
    const permitidas = new Set(secoesLoja.map((secao) => Number(secao.ESCSECAO_ID)));
    const selecionadas = [...new Set((secoes || []).map(Number).filter((secaoId) => permitidas.has(secaoId)))];
    const lojaColumn = await getSecaoLojaColumn(connection);
    const hasStatus = columns.has('STATUS');
    const hasDtHrIncl = columns.has('DT_HR_INCL');
    const hasOrigem = await hasOrigemVinculo(connection, 'SGN_ESC_USUARIO_SECAO');

    // Remove so o que saiu e inclui so o que entrou: vinculos mantidos preservam a origem.
    const atuais = await connection.execute(
      `select us.escsecao_id${hasStatus ? ", nvl(us.status, 'A') as status" : ''}
         from sgn_esc_usuario_secao us
         join sgn_esc_secao s on s.escsecao_id = us.escsecao_id
        where us.usuario_id = :usuarioId and s.${lojaColumn.toLowerCase()} = :lojaId`,
      { usuarioId, lojaId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const atuaisMap = new Map((atuais.rows || []).map((row) => [
      Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')), String(pick(row, 'STATUS', 'status') || 'A')
    ]));
    const selecionadasSet = new Set(selecionadas);
    const remover = [...atuaisMap.keys()].filter((id) => !selecionadasSet.has(id));
    const incluir = selecionadas.filter((id) => !atuaisMap.has(id));
    const reativar = selecionadas.filter((id) => atuaisMap.has(id) && atuaisMap.get(id) !== 'A');

    if (remover.length) {
      await connection.executeMany(
        'delete from sgn_esc_usuario_secao where usuario_id = :usuarioId and escsecao_id = :escsecaoId',
        remover.map((escsecaoId) => ({ usuarioId, escsecaoId })),
        { autoCommit: false }
      );
    }
    if (reativar.length && hasStatus) {
      await connection.executeMany(
        "update sgn_esc_usuario_secao set status = 'A' where usuario_id = :usuarioId and escsecao_id = :escsecaoId",
        reativar.map((escsecaoId) => ({ usuarioId, escsecaoId })),
        { autoCommit: false }
      );
    }
    if (incluir.length) {
      await connection.executeMany(
        `insert into sgn_esc_usuario_secao (
           usuario_id, escsecao_id${hasStatus ? ', status' : ''}${hasDtHrIncl ? ', dt_hr_incl' : ''}${hasOrigem ? ', origem' : ''}
         ) values (
           :usuarioId, :escsecaoId${hasStatus ? ", 'A'" : ''}${hasDtHrIncl ? ', sysdate' : ''}${hasOrigem ? ", 'MANUAL'" : ''}
         )`,
        incluir.map((escsecaoId) => ({ usuarioId, escsecaoId })),
        { autoCommit: false }
      );
    }

    await connection.commit();
    return listLiberacaoSecoes({ requestUser, lojaId, usuarioId });
  });
}

// lojaFiltro: so usuarios com acesso efetivo (direto ou por regional) a essa loja.
async function listUsuariosAcesso(requestUser, { lojaFiltro = null } = {}) {
  return withConnection(async (connection) => {
    const regionais = await hasRegionais(connection);
    const base = buildUsuariosAcessoBaseSql(requestUser, '', { regionais, lojaFiltro });
    const result = await connection.execute(
      `${base.sql}
       select usuario_id, login, nome, perfil, status, lojas, grupos
         from usuarios_base
        order by lower(login), usuario_id`,
      base.binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const usuarios = normalizeUsuarioRows(result.rows);
    // Com regionais, o acesso pode vir so do grupo; o filtro de loja ja foi feito no SQL.
    return regionais ? usuarios : usuarios.filter((usuario) => canSeeUser(requestUser, usuario.LOJAS));
  });
}

async function listUsuariosAcessoPaginado(requestUser, options = {}) {
  const page = Math.max(1, Number(options.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(options.pageSize) || 20));
  const startRow = ((page - 1) * pageSize) + 1;
  const endRow = page * pageSize;

  return withConnection(async (connection) => {
    const regionais = await hasRegionais(connection);
    const base = buildUsuariosAcessoBaseSql(requestUser, options.search || '', {
      regionais, perfil: options.perfil || '', lojaFiltro: options.loja || null
    });
    const totalResult = await connection.execute(
      `${base.sql}
       select count(*) as total
         from usuarios_base`,
      base.binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const total = Number(pick(totalResult.rows[0], 'TOTAL', 'total') || 0);
    const result = await connection.execute(
      `${base.sql}
       select usuario_id, login, nome, perfil, status, lojas, grupos
         from (
           select usuarios_base.*,
                  row_number() over (order by lower(login), usuario_id) as rn
             from usuarios_base
         )
        where rn between :startRow and :endRow
        order by rn`,
      { ...base.binds, startRow, endRow },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return {
      usuarios: normalizeUsuarioRows(result.rows),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      }
    };
  });
}

// Troca as lojas diretas do usuario alterando so a diferenca. Lojas incluidas pela tela ficam
// com ORIGEM = 'MANUAL', que a sincronizacao (package ajustada) nao remove.
async function setLojasDiretasInConnection(connection, usuarioId, lojas) {
  const desejadas = [...new Set((lojas || []).map(Number).filter(Boolean))];
  const atuais = await connection.execute(
    'select loja from sgn_esc_usuario_loja where usuario_id = :usuarioId',
    { usuarioId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const atuaisSet = new Set((atuais.rows || []).map((row) => Number(pick(row, 'LOJA', 'loja'))));
  const desejadasSet = new Set(desejadas);
  const remover = [...atuaisSet].filter((loja) => !desejadasSet.has(loja));
  const incluir = desejadas.filter((loja) => !atuaisSet.has(loja));
  if (remover.length) {
    await connection.executeMany(
      'delete from sgn_esc_usuario_loja where usuario_id = :usuarioId and loja = :loja',
      remover.map((loja) => ({ usuarioId, loja })), { autoCommit: false }
    );
  }
  if (incluir.length) {
    const origem = await hasOrigemVinculo(connection, 'SGN_ESC_USUARIO_LOJA');
    await connection.executeMany(
      `insert into sgn_esc_usuario_loja (usuario_id, loja${origem ? ', origem' : ''})
       values (:usuarioId, :loja${origem ? ", 'MANUAL'" : ''})`,
      incluir.map((loja) => ({ usuarioId, loja })), { autoCommit: false }
    );
  }
  return { incluidas: incluir, removidas: remover };
}

async function updateUsuarioAcesso(usuarioId, updates) {
  const allowed = ['NOME', 'PERFIL', 'STATUS', 'LOJAS', 'PERFIL_MANUAL'];
  const data = Object.fromEntries(Object.entries(updates || {}).filter(([field]) => allowed.includes(field)));

  return withConnection(async (connection) => {
    const fields = [];
    const binds = { usuarioId };
    for (const field of ['NOME', 'PERFIL', 'STATUS']) {
      if (data[field] !== undefined) {
        fields.push(`${field.toLowerCase()} = :${field}`);
        binds[field] = data[field];
      }
    }
    if (data.PERFIL !== undefined || data.PERFIL_MANUAL !== undefined) {
      const usuarioColumns = await getTableColumns(connection, 'SGN_ESC_USUARIO', { fresh: true });
      if (usuarioColumns.has('PERFIL_MANUAL')) {
        // Perfil escolhido na tela fica protegido da sincronizacao, salvo pedido explicito.
        fields.push('perfil_manual = :PERFIL_MANUAL');
        binds.PERFIL_MANUAL = data.PERFIL_MANUAL !== undefined ? Number(data.PERFIL_MANUAL) : 1;
      }
    }

    if (fields.length > 0) {
      const result = await connection.execute(
        `update sgn_esc_usuario set ${fields.join(', ')} where usuario_id = :usuarioId`,
        binds,
        { autoCommit: false }
      );
      if (result.rowsAffected === 0) {
        await connection.rollback();
        return null;
      }
    }

    if (data.LOJAS !== undefined) {
      await setLojasDiretasInConnection(connection, usuarioId, data.LOJAS);
    }

    await connection.commit();
    const usuarios = await listUsuariosAcesso({ perfil: 'ADMIN' });
    return usuarios.find((usuario) => Number(usuario.USUARIO_ID) === Number(usuarioId)) || null;
  });
}

async function createUsuarioAcesso({ login, nome, password, perfil, status = 'A', lojas = [] }) {
  const senhaHash = await bcrypt.hash(password, 10);

  return withConnection(async (connection) => {
    const result = await connection.execute(
      `insert into sgn_esc_usuario (usuario_id, login, nome, senha_hash, perfil, status, dt_hr_incl)
       values (sgn_esc_usuario_seq.nextval, :login, :nome, :senhaHash, :perfil, :status, sysdate)
       returning usuario_id into :usuarioId`,
      {
        login,
        nome,
        senhaHash,
        perfil,
        status,
        usuarioId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
      },
      { autoCommit: false }
    );
    const usuarioId = result.outBinds.usuarioId[0];

    if ((await getTableColumns(connection, 'SGN_ESC_USUARIO', { fresh: true })).has('PERFIL_MANUAL')) {
      await connection.execute(
        'update sgn_esc_usuario set perfil_manual = 1 where usuario_id = :usuarioId',
        { usuarioId }, { autoCommit: false }
      );
    }
    if (lojas.length > 0) {
      await setLojasDiretasInConnection(connection, usuarioId, lojas);
    }

    await connection.commit();
    return { USUARIO_ID: usuarioId, LOGIN: login, NOME: nome, PERFIL: perfil, STATUS: status, LOJAS: lojas };
  });
}

async function listPerfisAcesso() {
  return withConnection(async (connection) => {
    try {
      const permissionColumns = await getPermissionColumns(connection);
      const permissionSelect = buildPermissionSelect(permissionColumns);
      const result = await connection.execute(
        `select p.perfil_id, p.nome, p.descr, p.status, p.dt_hr_incl,
                pp.pagina${permissionSelect ? `, ${permissionSelect}` : ''}
         from sgn_esc_perfil p
         left join sgn_esc_perfil_permissao pp on pp.perfil_id = p.perfil_id
         order by p.nome, pp.pagina`,
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const map = new Map();
      result.rows.forEach((row) => {
        const id = pick(row, "PERFIL_ID", "perfil_id");
        if (!map.has(String(id))) {
          map.set(String(id), {
            PERFIL_ID: id,
            NOME: pick(row, "NOME", "nome"),
            DESCR: pick(row, "DESCR", "descr"),
            STATUS: pick(row, "STATUS", "status"),
            DT_HR_INCL: pick(row, "DT_HR_INCL", "dt_hr_incl"),
            PERMISSOES: []
          });
        }
        const pagina = pick(row, "PAGINA", "pagina");
        if (pagina) {
          const permission = {
            PAGINA: pagina,
          };
          permissionColumns.forEach((field) => {
            permission[field] = Number(pick(row, field, field.toLowerCase()) || 0);
          });
          map.get(String(id)).PERMISSOES.push(normalizePermission(permission, pick(row, "NOME", "nome")));
        }
      });
      return { perfis: Array.from(map.values()).map(completarPermissoesPerfil), paginas: PERFIL_PAGES };
    } catch (error) {
      if (!isMissingObjectError(error)) throw error;
      const usuarios = await listUsuariosAcesso({ perfil: "ADMIN" });
      const nomes = [...new Set(usuarios.map((usuario) => usuario.PERFIL || "OPERADOR"))];
      return { perfis: nomes.map((nome, index) => completarPermissoesPerfil({ PERFIL_ID: index + 1, NOME: nome, DESCR: "Perfil legado", STATUS: "A", PERMISSOES: [] })), paginas: PERFIL_PAGES };
    }
  });
}

function completarPermissoesPerfil(perfil) {
  const existentes = new Map((perfil.PERMISSOES || []).map((permissao) => [String(permissao.PAGINA), permissao]));
  return {
    ...perfil,
    PERMISSOES: PERFIL_PAGES.map((pagina) => {
      const atual = existentes.get(pagina.key);
      if (atual) return normalizePermission(atual, perfil.NOME);
      return normalizePermission({ PAGINA: pagina.key }, perfil.NOME);
    })
  };
}

async function createPerfilAcesso(data) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `insert into sgn_esc_perfil (perfil_id, nome, descr, status, dt_hr_incl)
       values (sgn_esc_perfil_seq.nextval, :nome, :descr, :status, sysdate)
       returning perfil_id into :perfilId`,
      { nome: data.NOME, descr: data.DESCR || null, status: data.STATUS || "A", perfilId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } },
      { autoCommit: false }
    );
    const perfilId = result.outBinds.perfilId[0];
    await savePerfilPermissoesInConnection(connection, perfilId, data.PERMISSOES || []);
    await connection.commit();
    return { PERFIL_ID: perfilId, NOME: data.NOME, DESCR: data.DESCR || null, STATUS: data.STATUS || "A" };
  });
}

async function savePerfilPermissoesInConnection(connection, perfilId, permissoes) {
  const permissionColumns = await getPermissionColumns(connection);
  await connection.execute("delete from sgn_esc_perfil_permissao where perfil_id = :perfilId", { perfilId }, { autoCommit: false });
  if (!Array.isArray(permissoes) || permissoes.length === 0) return;
  const insertColumns = ['perfil_id', 'pagina', ...permissionColumns.map((field) => field.toLowerCase()), 'dt_hr_incl'];
  const insertValues = [':perfilId', ':pagina', ...permissionColumns.map((field) => `:${field.toLowerCase()}`), 'sysdate'];
  await connection.executeMany(
    `insert into sgn_esc_perfil_permissao (${insertColumns.join(', ')})
     values (${insertValues.join(', ')})`,
    permissoes.map((permissao) => {
      const normalized = normalizePermission(permissao);
      return {
        perfilId,
        pagina: normalized.PAGINA,
        ...Object.fromEntries(permissionColumns.map((field) => [field.toLowerCase(), normalized[field] ? 1 : 0]))
      };
    }),
    { autoCommit: false }
  );
}

async function updatePerfilAcesso(perfilId, data) {
  return withConnection(async (connection) => {
    const fields = [];
    const binds = { perfilId };
    if (data.NOME !== undefined) { fields.push("nome = :nome"); binds.nome = data.NOME; }
    if (data.DESCR !== undefined) { fields.push("descr = :descr"); binds.descr = data.DESCR || null; }
    if (data.STATUS !== undefined) { fields.push("status = :status"); binds.status = data.STATUS; }
    if (fields.length) {
      const result = await connection.execute(`update sgn_esc_perfil set ${fields.join(", ")} where perfil_id = :perfilId`, binds, { autoCommit: false });
      if (!result.rowsAffected) { await connection.rollback(); return null; }
    }
    if (data.PERMISSOES !== undefined) await savePerfilPermissoesInConnection(connection, perfilId, data.PERMISSOES);
    await connection.commit();
    const { perfis } = await listPerfisAcesso();
    return perfis.find((perfil) => Number(perfil.PERFIL_ID) === Number(perfilId)) || null;
  });
}

async function getPermissaoPerfil(perfilNome, pagina) {
  const normalizedPerfil = String(perfilNome || '').trim().toUpperCase();
  if (normalizedPerfil === 'ADMIN') {
    return normalizePermission({ PAGINA: pagina, PODE_VISUALIZAR: 1, PODE_EDITAR: 1, PODE_EXCLUIR: 1 }, 'ADMIN');
  }

  const { perfis } = await listPerfisAcesso();
  const perfil = perfis.find((item) => String(item.NOME || '').trim().toUpperCase() === normalizedPerfil);
  if (!perfil) {
    return { PAGINA: pagina, ...Object.fromEntries(ALL_PERMISSION_FIELDS.map((field) => [field, 0])) };
  }

  return (perfil.PERMISSOES || []).find((permissao) => String(permissao.PAGINA) === String(pagina))
    || { PAGINA: pagina, ...Object.fromEntries(ALL_PERMISSION_FIELDS.map((field) => [field, 0])) };
}

async function getPermissoesPerfil(perfilNome) {
  const normalizedPerfil = String(perfilNome || '').trim().toUpperCase();
  if (normalizedPerfil === 'ADMIN') {
    return PERFIL_PAGES.map((pagina) => normalizePermission({
      PAGINA: pagina.key,
      LABEL: pagina.label,
      PODE_VISUALIZAR: 1,
      PODE_EDITAR: 1,
      PODE_EXCLUIR: 1
    }, 'ADMIN'));
  }

  const { perfis } = await listPerfisAcesso();
  const perfil = perfis.find((item) => String(item.NOME || '').trim().toUpperCase() === normalizedPerfil);
  return perfil?.PERMISSOES || PERFIL_PAGES.map((pagina) => ({
    PAGINA: pagina.key,
    LABEL: pagina.label,
    ...Object.fromEntries(ALL_PERMISSION_FIELDS.map((field) => [field, 0]))
  }));
}

module.exports = {
  PERFIL_PAGES,
  normalizePerfilName,
  isAdminUser,
  isControladoriaUser,
  isGlobalStoreAccessUser,
  buildInClause,
  getSecoesPermitidasUsuario,
  assertSecoesPermitidas,
  assertFuncionariosPermitidos,
  listUsuariosAcesso,
  listUsuariosAcessoPaginado,
  updateUsuarioAcesso,
  createUsuarioAcesso,
  listPerfisAcesso,
  createPerfilAcesso,
  updatePerfilAcesso,
  listLiberacaoSecoes,
  saveLiberacaoSecoes,
  getPermissaoPerfil,
  getPermissoesPerfil,
  getTableColumns,
  hasRegionais,
  hasRegrasSecao,
  hasOrigemVinculo,
  lojasEfetivasSql,
  lojaEfetivaExistsSql,
  secaoRegraMatchSql,
  codigoSecaoBase,
  setLojasDiretasInConnection,
  _private: { normalizePermission, completarPermissoesPerfil, buildUsuariosAcessoBaseSql }
};
