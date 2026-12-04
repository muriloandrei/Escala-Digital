const { withConnection, oracledb } = require('../db/oracle');
const accessService = require('./accessService');

// Painel do usuario, regionais (grupos de lojas), regras de secao por codigo e acoes em lote.
// Regionais e regras sao resolvidas na leitura (accessService), por isso valem para lojas novas.

const OUT = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const COD_BASE = /^\d{2}\.\d{3}$/;
const TIPOS_LOTE = ['ADICIONAR_LOJAS', 'REMOVER_LOJAS', 'ADICIONAR_REGIONAL', 'REMOVER_REGIONAL',
  'ADICIONAR_REGRA_SECAO', 'REMOVER_REGRA_SECAO', 'DEFINIR_PERFIL', 'DEFINIR_STATUS'];

function pick(row, ...keys) {
  for (const key of keys) if (row?.[key] !== undefined) return row[key];
  return undefined;
}

function httpError(statusCode, message, details) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (details) error.details = details;
  return error;
}

function inList(values, binds, prefix) {
  const unique = [...new Set(values)];
  if (!unique.length) return 'null';
  return unique.map((value, index) => { binds[`${prefix}${index}`] = value; return `:${prefix}${index}`; }).join(', ');
}

async function recursos(connection) {
  const [regionais, regras, origem, usuarioColumns] = await Promise.all([
    accessService.hasRegionais(connection),
    accessService.hasRegrasSecao(connection),
    accessService.hasOrigemVinculo(connection, 'SGN_ESC_USUARIO_LOJA'),
    accessService.getTableColumns(connection, 'SGN_ESC_USUARIO', { fresh: true })
  ]);
  return { regionais, regras, origem, perfilManual: usuarioColumns.has('PERFIL_MANUAL') };
}

function exigir(recurso, nome) {
  if (!recurso) throw httpError(409, `Aplique a migration 20261204_regionais_regras_secao_usuario.sql antes de usar ${nome}.`);
}

async function listarLojasCatalogo(connection) {
  const result = await connection.execute('select loja from sgn_esc_loja order by loja', {}, OUT);
  return new Set((result.rows || []).map((row) => Number(pick(row, 'LOJA', 'loja'))).filter(Boolean));
}

async function validarLojas(connection, lojas) {
  const catalogo = await listarLojasCatalogo(connection);
  const invalidas = [...new Set(lojas.map(Number))].filter((loja) => !catalogo.has(loja));
  if (invalidas.length) throw httpError(422, `Loja(s) fora do catalogo da escala: ${invalidas.join(', ')}.`);
}

// ---------- Regionais ----------

async function listarRegionaisInConnection(connection) {
  const grupos = await connection.execute(
    `select g.grupo_id, g.nome, g.status,
            (select count(*) from sgn_esc_usuario_grupo ug where ug.grupo_id = g.grupo_id) as usuarios
       from sgn_esc_grupo_loja g
      order by g.status, upper(g.nome)`, {}, OUT
  );
  const itens = await connection.execute('select grupo_id, loja from sgn_esc_grupo_loja_item order by loja', {}, OUT);
  const lojasPorGrupo = new Map();
  for (const row of itens.rows || []) {
    const id = Number(pick(row, 'GRUPO_ID', 'grupo_id'));
    if (!lojasPorGrupo.has(id)) lojasPorGrupo.set(id, []);
    lojasPorGrupo.get(id).push(Number(pick(row, 'LOJA', 'loja')));
  }
  return (grupos.rows || []).map((row) => {
    const id = Number(pick(row, 'GRUPO_ID', 'grupo_id'));
    return {
      GRUPO_ID: id,
      NOME: pick(row, 'NOME', 'nome'),
      STATUS: pick(row, 'STATUS', 'status') || 'A',
      USUARIOS: Number(pick(row, 'USUARIOS', 'usuarios') || 0),
      LOJAS: lojasPorGrupo.get(id) || []
    };
  });
}

async function listarRegionais() {
  return withConnection(async (connection) => {
    const disponivel = await accessService.hasRegionais(connection);
    return { disponivel, regionais: disponivel ? await listarRegionaisInConnection(connection) : [] };
  });
}

async function setLojasRegionalInConnection(connection, grupoId, lojas) {
  const atuais = await connection.execute('select loja from sgn_esc_grupo_loja_item where grupo_id = :grupoId', { grupoId }, OUT);
  const atuaisSet = new Set((atuais.rows || []).map((row) => Number(pick(row, 'LOJA', 'loja'))));
  const desejadas = [...new Set(lojas.map(Number))];
  const desejadasSet = new Set(desejadas);
  const remover = [...atuaisSet].filter((loja) => !desejadasSet.has(loja));
  const incluir = desejadas.filter((loja) => !atuaisSet.has(loja));
  if (remover.length) {
    await connection.executeMany('delete from sgn_esc_grupo_loja_item where grupo_id = :grupoId and loja = :loja',
      remover.map((loja) => ({ grupoId, loja })), { autoCommit: false });
  }
  if (incluir.length) {
    await connection.executeMany('insert into sgn_esc_grupo_loja_item (grupo_id, loja) values (:grupoId, :loja)',
      incluir.map((loja) => ({ grupoId, loja })), { autoCommit: false });
  }
  return { incluidas: incluir, removidas: remover };
}

async function nomeEmUso(connection, nome, grupoId = null) {
  const binds = { nome };
  if (grupoId) binds.grupoId = grupoId;
  const result = await connection.execute(
    `select count(*) as total from sgn_esc_grupo_loja
      where upper(nome) = upper(:nome)${grupoId ? ' and grupo_id <> :grupoId' : ''}`,
    binds, OUT
  );
  return Number(pick(result.rows?.[0], 'TOTAL', 'total') || 0) > 0;
}

async function criarRegional({ nome, lojas }) {
  return withConnection(async (connection) => {
    exigir(await accessService.hasRegionais(connection), 'regionais');
    await validarLojas(connection, lojas);
    if (await nomeEmUso(connection, nome)) throw httpError(409, 'Ja existe uma regional com esse nome.');
    try {
      const result = await connection.execute(
        `insert into sgn_esc_grupo_loja (grupo_id, nome, status, dt_hr_incl)
         values (sgn_esc_grupo_loja_seq.nextval, :nome, 'A', sysdate)
         returning grupo_id into :grupoId`,
        { nome, grupoId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT } }, { autoCommit: false }
      );
      const grupoId = Number(result.outBinds.grupoId[0]);
      await setLojasRegionalInConnection(connection, grupoId, lojas);
      await connection.commit();
      return (await listarRegionaisInConnection(connection)).find((grupo) => grupo.GRUPO_ID === grupoId);
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

async function atualizarRegional(grupoId, { nome, status, lojas }) {
  return withConnection(async (connection) => {
    exigir(await accessService.hasRegionais(connection), 'regionais');
    const existe = (await listarRegionaisInConnection(connection)).find((grupo) => grupo.GRUPO_ID === grupoId);
    if (!existe) throw httpError(404, 'Regional nao encontrada.');
    if (nome !== undefined && await nomeEmUso(connection, nome, grupoId)) throw httpError(409, 'Ja existe uma regional com esse nome.');
    if (lojas !== undefined) await validarLojas(connection, lojas);
    try {
      const fields = [];
      const binds = { grupoId };
      if (nome !== undefined) { fields.push('nome = :nome'); binds.nome = nome; }
      if (status !== undefined) { fields.push('status = :status'); binds.status = status; }
      if (fields.length) {
        await connection.execute(`update sgn_esc_grupo_loja set ${fields.join(', ')} where grupo_id = :grupoId`, binds, { autoCommit: false });
      }
      const mudancas = lojas !== undefined ? await setLojasRegionalInConnection(connection, grupoId, lojas) : { incluidas: [], removidas: [] };
      await connection.commit();
      const regional = (await listarRegionaisInConnection(connection)).find((grupo) => grupo.GRUPO_ID === grupoId);
      return { regional, antes: existe, ...mudancas };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

// ---------- Painel do usuario ----------

async function carregarUsuario(connection, usuarioId, rec) {
  const result = await connection.execute(
    `select usuario_id, login, nome, upper(perfil) as perfil, nvl(status, 'A') as status
            ${rec.perfilManual ? ', perfil_manual' : ', 0 as perfil_manual'}
       from sgn_esc_usuario where usuario_id = :usuarioId`,
    { usuarioId }, OUT
  );
  const row = result.rows?.[0];
  if (!row) return null;
  return {
    USUARIO_ID: Number(pick(row, 'USUARIO_ID', 'usuario_id')),
    LOGIN: pick(row, 'LOGIN', 'login'),
    NOME: pick(row, 'NOME', 'nome'),
    PERFIL: pick(row, 'PERFIL', 'perfil'),
    STATUS: pick(row, 'STATUS', 'status'),
    PERFIL_MANUAL: Number(pick(row, 'PERFIL_MANUAL', 'perfil_manual') || 0)
  };
}

function assertPodeVer(requestUser, lojasEfetivas) {
  if (accessService.isAdminUser(requestUser)) return;
  const permitidas = new Set((requestUser?.lojas || []).map(Number));
  if (!lojasEfetivas.some((loja) => permitidas.has(loja))) throw httpError(404, 'Usuario nao encontrado.');
}

async function getPainelUsuario(requestUser, usuarioId) {
  return withConnection(async (connection) => {
    const rec = await recursos(connection);
    const usuario = await carregarUsuario(connection, usuarioId, rec);
    if (!usuario) throw httpError(404, 'Usuario nao encontrado.');

    const lojasDiretas = await connection.execute(
      `select loja${rec.origem ? ', origem' : ", 'LEGADO' as origem"}
         from sgn_esc_usuario_loja where usuario_id = :usuarioId order by loja`,
      { usuarioId }, OUT
    );
    const diretas = (lojasDiretas.rows || []).map((row) => ({
      LOJA: Number(pick(row, 'LOJA', 'loja')), ORIGEM: pick(row, 'ORIGEM', 'origem') || 'LEGADO'
    }));

    let regionais = [];
    if (rec.regionais) {
      const todas = await listarRegionaisInConnection(connection);
      const doUsuario = await connection.execute(
        'select grupo_id from sgn_esc_usuario_grupo where usuario_id = :usuarioId', { usuarioId }, OUT
      );
      const ids = new Set((doUsuario.rows || []).map((row) => Number(pick(row, 'GRUPO_ID', 'grupo_id'))));
      regionais = todas.filter((grupo) => ids.has(grupo.GRUPO_ID));
    }
    const lojasEfetivas = [...new Set([
      ...diretas.map((item) => item.LOJA),
      ...regionais.filter((grupo) => grupo.STATUS === 'A').flatMap((grupo) => grupo.LOJAS)
    ])].sort((a, b) => a - b);
    assertPodeVer(requestUser, lojasEfetivas.length ? lojasEfetivas : [-1]);

    let regras = [];
    if (rec.regras) {
      const result = await connection.execute(
        `select r.cod_secao_base,
                (select max(trim(s.descr)) from sgn_esc_secao s
                  where trim(s.cod_secao) like ('%.' || r.cod_secao_base) or trim(s.cod_secao) = r.cod_secao_base) as descr
           from sgn_esc_usuario_secao_regra r
          where r.usuario_id = :usuarioId
          order by r.cod_secao_base`,
        { usuarioId }, OUT
      );
      regras = (result.rows || []).map((row) => ({
        COD_SECAO_BASE: pick(row, 'COD_SECAO_BASE', 'cod_secao_base'), DESCR: pick(row, 'DESCR', 'descr') || ''
      }));
    }

    const secaoColumns = await accessService.getTableColumns(connection, 'SGN_ESC_USUARIO_SECAO', { fresh: true });
    const explicitas = secaoColumns.size ? await connection.execute(
      `select s.codfilial as loja, s.escsecao_id, s.cod_secao, trim(s.descr) as descr
              ${secaoColumns.has('ORIGEM') ? ', us.origem' : ", 'LEGADO' as origem"}
         from sgn_esc_usuario_secao us
         join sgn_esc_secao s on s.escsecao_id = us.escsecao_id
        where us.usuario_id = :usuarioId
          ${secaoColumns.has('STATUS') ? "and nvl(us.status, 'A') = 'A'" : ''}
        order by s.codfilial, s.cod_secao`,
      { usuarioId }, OUT
    ) : { rows: [] };

    const permissoes = (await accessService.getPermissoesPerfil(usuario.PERFIL)).map((permissao) => ({
      ...permissao,
      LABEL: accessService.PERFIL_PAGES.find((pagina) => pagina.key === permissao.PAGINA)?.label || permissao.PAGINA
    }));

    return {
      recursos: rec,
      usuario,
      lojasDiretas: diretas,
      regionais,
      lojasEfetivas,
      regrasSecao: regras,
      secoesExplicitas: (explicitas.rows || []).map((row) => ({
        LOJA: Number(pick(row, 'LOJA', 'loja')),
        ESCSECAO_ID: Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')),
        COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao'),
        DESCR: pick(row, 'DESCR', 'descr'),
        ORIGEM: pick(row, 'ORIGEM', 'origem') || 'LEGADO'
      })),
      // Secoes valem so para Lider; demais perfis veem todas as secoes das lojas que acessam.
      secoesAplicaveis: usuario.PERFIL === 'LIDER',
      permissoes,
      acessoGlobal: accessService.isGlobalStoreAccessUser({ perfil: usuario.PERFIL })
    };
  });
}

// Codigos de secao (sem prefixo de loja) existentes no cadastro, para montar as regras.
async function listarCodigosSecao() {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select base, max(descr) as descr, count(distinct codfilial) as lojas
         from (select regexp_substr(trim(cod_secao), '[0-9]{2}[.][0-9]{3}$') as base, trim(descr) as descr, codfilial
                 from sgn_esc_secao)
        where base is not null
        group by base
        order by base`, {}, OUT
    );
    return (result.rows || []).map((row) => ({
      COD_SECAO_BASE: pick(row, 'BASE', 'base'),
      DESCR: pick(row, 'DESCR', 'descr') || '',
      LOJAS: Number(pick(row, 'LOJAS', 'lojas') || 0)
    }));
  });
}

async function setRegionaisUsuarioInConnection(connection, usuarioId, grupoIds) {
  const atuais = await connection.execute('select grupo_id from sgn_esc_usuario_grupo where usuario_id = :usuarioId', { usuarioId }, OUT);
  const atuaisSet = new Set((atuais.rows || []).map((row) => Number(pick(row, 'GRUPO_ID', 'grupo_id'))));
  const desejados = [...new Set(grupoIds.map(Number))];
  const desejadosSet = new Set(desejados);
  const remover = [...atuaisSet].filter((id) => !desejadosSet.has(id));
  const incluir = desejados.filter((id) => !atuaisSet.has(id));
  if (remover.length) {
    await connection.executeMany('delete from sgn_esc_usuario_grupo where usuario_id = :usuarioId and grupo_id = :grupoId',
      remover.map((grupoId) => ({ usuarioId, grupoId })), { autoCommit: false });
  }
  if (incluir.length) {
    await connection.executeMany('insert into sgn_esc_usuario_grupo (usuario_id, grupo_id) values (:usuarioId, :grupoId)',
      incluir.map((grupoId) => ({ usuarioId, grupoId })), { autoCommit: false });
  }
  return { incluidas: incluir, removidas: remover };
}

async function setRegrasUsuarioInConnection(connection, usuarioId, codigos) {
  const atuais = await connection.execute('select cod_secao_base from sgn_esc_usuario_secao_regra where usuario_id = :usuarioId', { usuarioId }, OUT);
  const atuaisSet = new Set((atuais.rows || []).map((row) => String(pick(row, 'COD_SECAO_BASE', 'cod_secao_base'))));
  const desejados = [...new Set(codigos)];
  const desejadosSet = new Set(desejados);
  const remover = [...atuaisSet].filter((codigo) => !desejadosSet.has(codigo));
  const incluir = desejados.filter((codigo) => !atuaisSet.has(codigo));
  if (remover.length) {
    await connection.executeMany('delete from sgn_esc_usuario_secao_regra where usuario_id = :usuarioId and cod_secao_base = :codigo',
      remover.map((codigo) => ({ usuarioId, codigo })), { autoCommit: false });
  }
  if (incluir.length) {
    await connection.executeMany('insert into sgn_esc_usuario_secao_regra (usuario_id, cod_secao_base) values (:usuarioId, :codigo)',
      incluir.map((codigo) => ({ usuarioId, codigo })), { autoCommit: false });
  }
  return { incluidas: incluir, removidas: remover };
}

async function validarRegionais(connection, grupoIds) {
  if (!grupoIds.length) return;
  const binds = {};
  const result = await connection.execute(
    `select grupo_id from sgn_esc_grupo_loja where grupo_id in (${inList(grupoIds, binds, 'g')})`, binds, OUT
  );
  const existentes = new Set((result.rows || []).map((row) => Number(pick(row, 'GRUPO_ID', 'grupo_id'))));
  const invalidos = grupoIds.filter((id) => !existentes.has(Number(id)));
  if (invalidos.length) throw httpError(422, `Regional(is) inexistente(s): ${invalidos.join(', ')}.`);
}

function validarCodigos(codigos) {
  const invalidos = codigos.filter((codigo) => !COD_BASE.test(codigo));
  if (invalidos.length) throw httpError(422, `Codigo(s) de secao invalido(s): ${invalidos.join(', ')}. Use o formato 02.002.`);
}

async function salvarUsuario(usuarioId, { regionais, regrasSecao }) {
  return withConnection(async (connection) => {
    const rec = await recursos(connection);
    if (regionais !== undefined) exigir(rec.regionais, 'regionais');
    if (regrasSecao !== undefined) exigir(rec.regras, 'regras de secao');
    if (!await carregarUsuario(connection, usuarioId, rec)) throw httpError(404, 'Usuario nao encontrado.');
    if (regionais !== undefined) await validarRegionais(connection, regionais);
    if (regrasSecao !== undefined) validarCodigos(regrasSecao);
    try {
      const resultado = {};
      if (regionais !== undefined) resultado.regionais = await setRegionaisUsuarioInConnection(connection, usuarioId, regionais);
      if (regrasSecao !== undefined) resultado.regrasSecao = await setRegrasUsuarioInConnection(connection, usuarioId, regrasSecao);
      await connection.commit();
      return resultado;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

// ---------- Acoes em lote ----------

async function carregarAlvosLote(connection, usuarioIds, rec) {
  const binds = {};
  const ids = inList(usuarioIds.map(Number), binds, 'u');
  const result = await connection.execute(
    `select usuario_id, login, upper(perfil) as perfil, nvl(status, 'A') as status
       from sgn_esc_usuario where usuario_id in (${ids})`, binds, OUT
  );
  const usuarios = (result.rows || []).map((row) => ({
    USUARIO_ID: Number(pick(row, 'USUARIO_ID', 'usuario_id')),
    LOGIN: pick(row, 'LOGIN', 'login'),
    PERFIL: pick(row, 'PERFIL', 'perfil'),
    STATUS: pick(row, 'STATUS', 'status')
  }));
  const lojas = await connection.execute(
    `select usuario_id, loja from sgn_esc_usuario_loja where usuario_id in (${ids})`, binds, OUT
  );
  const porUsuario = new Map(usuarios.map((usuario) => [usuario.USUARIO_ID, { ...usuario, LOJAS: new Set(), REGIONAIS: new Set(), REGRAS: new Set() }]));
  for (const row of lojas.rows || []) porUsuario.get(Number(pick(row, 'USUARIO_ID', 'usuario_id')))?.LOJAS.add(Number(pick(row, 'LOJA', 'loja')));
  if (rec.regionais) {
    const grupos = await connection.execute(
      `select usuario_id, grupo_id from sgn_esc_usuario_grupo where usuario_id in (${ids})`, binds, OUT
    );
    for (const row of grupos.rows || []) porUsuario.get(Number(pick(row, 'USUARIO_ID', 'usuario_id')))?.REGIONAIS.add(Number(pick(row, 'GRUPO_ID', 'grupo_id')));
  }
  if (rec.regras) {
    const regras = await connection.execute(
      `select usuario_id, cod_secao_base from sgn_esc_usuario_secao_regra where usuario_id in (${ids})`, binds, OUT
    );
    for (const row of regras.rows || []) porUsuario.get(Number(pick(row, 'USUARIO_ID', 'usuario_id')))?.REGRAS.add(String(pick(row, 'COD_SECAO_BASE', 'cod_secao_base')));
  }
  return porUsuario;
}

// Calcula, por usuario, o que mudaria. Usuario que ja esta no estado pedido fica "sem alteracao".
function planejarLote(alvos, { tipo, valores = [], perfil, status }, requestUser) {
  const proprio = String(requestUser?.sub || '');
  return [...alvos.values()].map((alvo) => {
    let mudancas = [];
    let ignorado = null;
    if (tipo === 'ADICIONAR_LOJAS') mudancas = valores.filter((loja) => !alvo.LOJAS.has(loja)).map((loja) => `+ loja ${loja}`);
    if (tipo === 'REMOVER_LOJAS') mudancas = valores.filter((loja) => alvo.LOJAS.has(loja)).map((loja) => `- loja ${loja}`);
    if (tipo === 'ADICIONAR_REGIONAL') mudancas = valores.filter((id) => !alvo.REGIONAIS.has(id)).map((id) => `+ regional ${id}`);
    if (tipo === 'REMOVER_REGIONAL') mudancas = valores.filter((id) => alvo.REGIONAIS.has(id)).map((id) => `- regional ${id}`);
    if (tipo === 'ADICIONAR_REGRA_SECAO') mudancas = valores.filter((codigo) => !alvo.REGRAS.has(codigo)).map((codigo) => `+ seção ${codigo}`);
    if (tipo === 'REMOVER_REGRA_SECAO') mudancas = valores.filter((codigo) => alvo.REGRAS.has(codigo)).map((codigo) => `- seção ${codigo}`);
    if (tipo === 'DEFINIR_PERFIL' || tipo === 'DEFINIR_STATUS') {
      if (String(alvo.USUARIO_ID) === proprio) ignorado = 'Não altera o próprio perfil ou status.';
      else if (tipo === 'DEFINIR_PERFIL' && alvo.PERFIL !== perfil) mudancas = [`perfil ${alvo.PERFIL} → ${perfil}`];
      else if (tipo === 'DEFINIR_STATUS' && alvo.STATUS !== status) mudancas = [`status ${alvo.STATUS} → ${status}`];
    }
    return { USUARIO_ID: alvo.USUARIO_ID, LOGIN: alvo.LOGIN, PERFIL: alvo.PERFIL, mudancas: ignorado ? [] : mudancas, ignorado };
  });
}

async function executarLote(requestUser, acao, { aplicar = false } = {}) {
  const { tipo, usuarios: usuarioIds } = acao;
  if (!TIPOS_LOTE.includes(tipo)) throw httpError(400, 'Acao em lote invalida.');
  return withConnection(async (connection) => {
    const rec = await recursos(connection);
    if (tipo.includes('REGIONAL')) exigir(rec.regionais, 'regionais');
    if (tipo.includes('REGRA_SECAO')) exigir(rec.regras, 'regras de secao');
    const valores = tipo.includes('LOJAS') ? (acao.valores || []).map(Number)
      : tipo.includes('REGIONAL') ? (acao.valores || []).map(Number)
        : (acao.valores || []).map(String);
    if (tipo.includes('LOJAS') && tipo.startsWith('ADICIONAR')) await validarLojas(connection, valores);
    if (tipo.includes('REGIONAL')) await validarRegionais(connection, valores);
    if (tipo.includes('REGRA_SECAO')) validarCodigos(valores);
    if (tipo === 'DEFINIR_PERFIL') {
      const { perfis } = await accessService.listPerfisAcesso();
      if (!perfis.some((perfil) => perfil.NOME === acao.perfil && perfil.STATUS === 'A')) throw httpError(422, 'Perfil inexistente ou inativo.');
    }

    const alvos = await carregarAlvosLote(connection, usuarioIds, rec);
    const naoEncontrados = usuarioIds.filter((id) => !alvos.has(Number(id)));
    const plano = planejarLote(alvos, { ...acao, valores }, requestUser);
    const resumo = {
      usuarios: plano.length,
      comAlteracao: plano.filter((item) => item.mudancas.length).length,
      alteracoes: plano.reduce((total, item) => total + item.mudancas.length, 0),
      ignorados: plano.filter((item) => item.ignorado).length,
      naoEncontrados
    };
    if (!aplicar) return { aplicado: false, resumo, plano };
    if (naoEncontrados.length) throw httpError(422, `Usuario(s) nao encontrado(s): ${naoEncontrados.join(', ')}.`);

    try {
      for (const item of plano.filter((entry) => entry.mudancas.length)) {
        const alvo = alvos.get(item.USUARIO_ID);
        const usuarioId = item.USUARIO_ID;
        if (tipo === 'ADICIONAR_LOJAS') await accessService.setLojasDiretasInConnection(connection, usuarioId, [...alvo.LOJAS, ...valores]);
        if (tipo === 'REMOVER_LOJAS') await accessService.setLojasDiretasInConnection(connection, usuarioId, [...alvo.LOJAS].filter((loja) => !valores.includes(loja)));
        if (tipo === 'ADICIONAR_REGIONAL') await setRegionaisUsuarioInConnection(connection, usuarioId, [...alvo.REGIONAIS, ...valores]);
        if (tipo === 'REMOVER_REGIONAL') await setRegionaisUsuarioInConnection(connection, usuarioId, [...alvo.REGIONAIS].filter((id) => !valores.includes(id)));
        if (tipo === 'ADICIONAR_REGRA_SECAO') await setRegrasUsuarioInConnection(connection, usuarioId, [...alvo.REGRAS, ...valores]);
        if (tipo === 'REMOVER_REGRA_SECAO') await setRegrasUsuarioInConnection(connection, usuarioId, [...alvo.REGRAS].filter((codigo) => !valores.includes(codigo)));
        if (tipo === 'DEFINIR_PERFIL') {
          await connection.execute(
            `update sgn_esc_usuario set perfil = :perfil${rec.perfilManual ? ', perfil_manual = 1' : ''} where usuario_id = :usuarioId`,
            { perfil: acao.perfil, usuarioId }, { autoCommit: false }
          );
        }
        if (tipo === 'DEFINIR_STATUS') {
          await connection.execute('update sgn_esc_usuario set status = :status where usuario_id = :usuarioId',
            { status: acao.status, usuarioId }, { autoCommit: false });
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    return { aplicado: true, resumo, plano };
  });
}

module.exports = {
  TIPOS_LOTE,
  listarRegionais,
  criarRegional,
  atualizarRegional,
  getPainelUsuario,
  listarCodigosSecao,
  salvarUsuario,
  executarLote,
  _private: { planejarLote, inList }
};
