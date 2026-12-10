const { withConnection, oracledb } = require('../db/oracle');
const catalogService = require('./catalogService');
const { activeSectionSql, isApprenticeManagementSection } = require('../domain/sectionRollout');
const { isPostStore } = require('./workRegimeService');
const { statusPermiteEscalaSql } = require('../domain/employeeStatus');
const parametros = require('../domain/parametros');

// Painel de configuracao de uma loja: reune o que hoje fica espalhado entre telas,
// scripts e regras fixas. Somente leitura, exceto os horarios padrao da loja.

const STATUS_FUNCIONARIO_ATIVO = statusPermiteEscalaSql('f.status');
const PERFIS_GLOBAIS = ['ADMIN', 'CONTROLADORIA'];

function pick(row, ...keys) {
  for (const key of keys) if (row?.[key] !== undefined) return row[key];
  return undefined;
}

function isGerencia(codigo) { return /(^|\.)01\.001$/.test(String(codigo || '').trim()); }
function isPortaria(codigo) { return /(^|\.)02\.012$/.test(String(codigo || '').trim()); }

// Explica por que a secao esta ou nao ativa na escala. A decisao vem do SQL
// (activeSectionSql, mesma regra usada no restante do sistema); aqui so o motivo.
function motivoSecao(secao, { loja, todasSecoes }) {
  const statusRm = String(secao.STATUS || 'A').toUpperCase();
  const ativaEfetiva = Number(secao.ATIVA_EFETIVA) === 1;
  const funcionarios = Number(secao.FUNCIONARIOS_ATIVOS || 0);
  if (isGerencia(secao.COD_SECAO)) {
    if (ativaEfetiva) return 'Gerência liberada para aprendizes nesta loja.';
    if (!isApprenticeManagementSection({ COD_SECAO: '01.001' }, loja)) {
      return `Gerência (01.001) só entra na escala nas lojas ${parametros.descreverFaixas('GERENCIA_APRENDIZ_LOJAS')}.`;
    }
    if (statusRm !== 'A') return 'Inativa no cadastro do RM.';
    return 'Gerência só entra na escala quando há aprendiz ativo na seção.';
  }
  if (ativaEfetiva) {
    return statusRm === 'A' ? 'Ativa no cadastro do RM.' : 'Liberada pela opção "Todas as seções".';
  }
  if (!todasSecoes) return 'Inativa no cadastro do RM. Ligue "Todas as seções" para liberar.';
  if (isPortaria(secao.COD_SECAO)) return 'Portaria (02.012) não entra pela opção "Todas as seções".';
  if (!funcionarios) return 'Sem funcionários ativos na seção.';
  return 'Fora da escala.';
}

function montarProntidao({ catalogada, funcionariosAtivos, secoesAtivas, horariosHabilitados, usuarios, oficializacaoHabilitada }) {
  const naoGlobais = usuarios.filter((usuario) => usuario.STATUS === 'A');
  const lideresSemSecao = naoGlobais.filter((usuario) => usuario.PERFIL === 'LIDER' && !usuario.SECOES.length);
  return [
    { chave: 'catalogo', ok: catalogada, texto: catalogada
      ? 'Loja cadastrada na escala.' : 'Loja ausente do catálogo da escala: não aparece nos filtros.' },
    { chave: 'funcionarios', ok: funcionariosAtivos > 0, texto: funcionariosAtivos > 0
      ? `${funcionariosAtivos} funcionário(s) ativo(s) carregado(s) do RM.`
      : 'Nenhum funcionário ativo: confira a carga do RM.' },
    { chave: 'secoes', ok: secoesAtivas > 0, texto: secoesAtivas > 0
      ? `${secoesAtivas} seção(ões) ativa(s) na escala.` : 'Nenhuma seção ativa na escala.' },
    { chave: 'horarios', ok: horariosHabilitados > 0, texto: horariosHabilitados > 0
      ? `${horariosHabilitados} horário(s) padrão habilitado(s).`
      : 'Nenhum horário padrão habilitado: os horários não poderão ser escolhidos na escala.' },
    { chave: 'usuarios', ok: naoGlobais.length > 0, texto: naoGlobais.length > 0
      ? `${naoGlobais.length} usuário(s) ativo(s) com acesso à loja.`
      : 'Nenhum usuário da loja com acesso (só perfis globais).' },
    { chave: 'lideres', ok: !lideresSemSecao.length, alerta: true, texto: lideresSemSecao.length
      ? `Líder(es) sem seção liberada: ${lideresSemSecao.map((usuario) => usuario.LOGIN).join(', ')}.`
      : 'Todos os líderes têm seção liberada.' },
    { chave: 'oficializacao', ok: oficializacaoHabilitada, alerta: true, texto: oficializacaoHabilitada
      ? 'Oficialização habilitada.' : 'Oficialização desabilitada nesta loja.' }
  ];
}

async function getColumns(connection, table) {
  const result = await connection.execute(
    'select column_name from user_tab_columns where table_name = :tabela', { tabela: table },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return new Set((result.rows || []).map((row) => String(pick(row, 'COLUMN_NAME', 'column_name')).toUpperCase()));
}

async function listarSecoes(connection, loja, todasSecoes) {
  const columns = await getColumns(connection, 'SGN_ESC_SECAO');
  const lojaColumn = columns.has('CODFILIAL') ? 'codfilial' : 'loja';
  const statusSelect = columns.has('STATUS') ? "nvl(s.status, 'A')" : "'A'";
  const ativaSql = columns.has('STATUS') ? activeSectionSql('s', ':loja') : '1 = 1';
  const result = await connection.execute(
    `select s.escsecao_id, s.cod_secao, trim(s.descr) as descr, ${statusSelect} as status,
            case when ${ativaSql} then 1 else 0 end as ativa_efetiva,
            (select count(*) from sgn_esc_funcionario f
              where f.escsecao_id = s.escsecao_id and f.loja = :loja
                and f.dt_demiss is null and ${STATUS_FUNCIONARIO_ATIVO}) as funcionarios_ativos
       from sgn_esc_secao s
      where s.${lojaColumn} = :loja
      order by s.cod_secao, s.descr`,
    { loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return (result.rows || []).map((row) => {
    const secao = {
      ESCSECAO_ID: Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')),
      COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao') || '',
      DESCR: pick(row, 'DESCR', 'descr') || '',
      STATUS: String(pick(row, 'STATUS', 'status') || 'A').toUpperCase(),
      ATIVA_EFETIVA: Number(pick(row, 'ATIVA_EFETIVA', 'ativa_efetiva') || 0),
      FUNCIONARIOS_ATIVOS: Number(pick(row, 'FUNCIONARIOS_ATIVOS', 'funcionarios_ativos') || 0)
    };
    return { ...secao, MOTIVO: motivoSecao(secao, { loja, todasSecoes }) };
  });
}

async function listarUsuarios(connection, loja) {
  // Com a migration de regionais, quem esta numa regional que contem a loja tambem a ve.
  const regionais = (await getColumns(connection, 'SGN_ESC_USUARIO_GRUPO')).has('GRUPO_ID');
  const viaRegionalSql = regionais
    ? `union
     select u.usuario_id, u.login, u.nome, upper(u.perfil) as perfil, nvl(u.status, 'A') as status,
            min(g.nome) as regional
       from sgn_esc_usuario u
       join sgn_esc_usuario_grupo ug on ug.usuario_id = u.usuario_id
       join sgn_esc_grupo_loja g on g.grupo_id = ug.grupo_id and g.status = 'A'
       join sgn_esc_grupo_loja_item gi on gi.grupo_id = ug.grupo_id
      where gi.loja = :loja
        and not exists (select 1 from sgn_esc_usuario_loja ul2 where ul2.usuario_id = u.usuario_id and ul2.loja = :loja)
      group by u.usuario_id, u.login, u.nome, u.perfil, u.status`
    : '';
  const result = await connection.execute(
    `select * from (
     select u.usuario_id, u.login, u.nome, upper(u.perfil) as perfil, nvl(u.status, 'A') as status,
            cast(null as varchar2(60)) as regional
       from sgn_esc_usuario u
       join sgn_esc_usuario_loja ul on ul.usuario_id = u.usuario_id
      where ul.loja = :loja
     ${viaRegionalSql}
     ) order by perfil, login`,
    { loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const usuarios = (result.rows || []).map((row) => ({
    USUARIO_ID: Number(pick(row, 'USUARIO_ID', 'usuario_id')),
    LOGIN: pick(row, 'LOGIN', 'login'),
    NOME: pick(row, 'NOME', 'nome'),
    PERFIL: pick(row, 'PERFIL', 'perfil'),
    STATUS: pick(row, 'STATUS', 'status'),
    REGIONAL: pick(row, 'REGIONAL', 'regional') || null,
    SECOES: []
  })).filter((usuario) => !PERFIS_GLOBAIS.includes(usuario.PERFIL));

  const secaoColumns = await getColumns(connection, 'SGN_ESC_USUARIO_SECAO');
  if (secaoColumns.size && usuarios.some((usuario) => usuario.PERFIL === 'LIDER')) {
    const lojaColumn = (await getColumns(connection, 'SGN_ESC_SECAO')).has('CODFILIAL') ? 'codfilial' : 'loja';
    const statusSql = secaoColumns.has('STATUS') ? "and nvl(us.status, 'A') = 'A'" : '';
    const regras = (await getColumns(connection, 'SGN_ESC_USUARIO_SECAO_REGRA')).has('COD_SECAO_BASE');
    const regraSql = regras
      ? `union
       select r.usuario_id, s.cod_secao, trim(s.descr) as descr
         from sgn_esc_usuario_secao_regra r
         join sgn_esc_secao s on (trim(s.cod_secao) = r.cod_secao_base
                                  or trim(s.cod_secao) like ('%.' || r.cod_secao_base))
        where s.${lojaColumn} = :loja`
      : '';
    const secoes = await connection.execute(
      `select * from (
       select us.usuario_id, s.cod_secao, trim(s.descr) as descr
         from sgn_esc_usuario_secao us
         join sgn_esc_secao s on s.escsecao_id = us.escsecao_id
        where s.${lojaColumn} = :loja ${statusSql}
       ${regraSql}
       ) order by cod_secao`,
      { loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const porUsuario = new Map(usuarios.map((usuario) => [usuario.USUARIO_ID, usuario]));
    for (const row of secoes.rows || []) {
      porUsuario.get(Number(pick(row, 'USUARIO_ID', 'usuario_id')))?.SECOES
        .push(`${pick(row, 'COD_SECAO', 'cod_secao')} · ${pick(row, 'DESCR', 'descr')}`);
    }
  }

  const globais = await connection.execute(
    `select count(*) as total from sgn_esc_usuario
      where upper(perfil) in ('ADMIN', 'CONTROLADORIA') and nvl(status, 'A') = 'A'`,
    {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return { usuarios, globais: Number(pick(globais.rows?.[0], 'TOTAL', 'total') || 0) };
}

async function listarHorarios(connection, loja) {
  const result = await connection.execute(
    `select h.eschorpad_id, h.descr, h.jornada_minutos, h.intervalo_minutos, h.liberar_horario_aprendiz, h.status,
            (select count(*) from sgn_esc_horpad_loja hl where hl.eschorpad_id = h.eschorpad_id) as total_lojas,
            case when exists (select 1 from sgn_esc_horpad_loja hl
                               where hl.eschorpad_id = h.eschorpad_id and hl.loja = :loja) then 1 else 0 end as habilitado
       from sgn_esc_horario_padrao h
      order by h.status, h.jornada_minutos desc, h.descr`,
    { loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return (result.rows || []).map((row) => ({
    ESCHORPAD_ID: Number(pick(row, 'ESCHORPAD_ID', 'eschorpad_id')),
    DESCR: pick(row, 'DESCR', 'descr'),
    JORNADA_MINUTOS: Number(pick(row, 'JORNADA_MINUTOS', 'jornada_minutos') || 0),
    INTERVALO_MINUTOS: Number(pick(row, 'INTERVALO_MINUTOS', 'intervalo_minutos') || 0),
    LIBERAR_HORARIO_APRENDIZ: Number(pick(row, 'LIBERAR_HORARIO_APRENDIZ', 'liberar_horario_aprendiz') || 0) === 1,
    STATUS: pick(row, 'STATUS', 'status'),
    TOTAL_LOJAS: Number(pick(row, 'TOTAL_LOJAS', 'total_lojas') || 0),
    HABILITADO: Number(pick(row, 'HABILITADO', 'habilitado') || 0) === 1
  }));
}

async function contarFuncionariosAtivos(connection, loja) {
  const result = await connection.execute(
    `select count(*) as total from sgn_esc_funcionario f
      where f.loja = :loja and f.dt_demiss is null and ${STATUS_FUNCIONARIO_ATIVO}`,
    { loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return Number(pick(result.rows?.[0], 'TOTAL', 'total') || 0);
}

async function getPainelLoja(lojaId) {
  const lojas = await catalogService.listLojas();
  const loja = lojas.find((item) => Number(item.LOJA) === Number(lojaId))
    || lojas.find((item) => Number(item.ESCLOJA_ID) === Number(lojaId));
  if (!loja) {
    const error = new Error('Loja nao encontrada no catalogo da escala.');
    error.statusCode = 404;
    throw error;
  }
  const codigo = Number(loja.LOJA);
  const todasSecoes = Number(loja.TODAS_SECOES_HABILITADAS) === 1;
  return withConnection(async (connection) => {
    const secoes = await listarSecoes(connection, codigo, todasSecoes);
    const { usuarios, globais } = await listarUsuarios(connection, codigo);
    const horarios = await listarHorarios(connection, codigo);
    const funcionariosAtivos = await contarFuncionariosAtivos(connection, codigo);
    return {
      loja: {
        ...loja,
        LOJA: codigo,
        // Regras ainda fixas no codigo por faixa de loja; exibidas para conferencia.
        REGIME_12X36: isPostStore(codigo),
        APRENDIZ_GERENCIA: isApprenticeManagementSection({ COD_SECAO: '01.001' }, codigo)
      },
      secoes,
      horarios,
      usuarios,
      usuariosGlobais: globais,
      funcionariosAtivos,
      prontidao: montarProntidao({
        catalogada: true,
        funcionariosAtivos,
        secoesAtivas: secoes.filter((secao) => secao.ATIVA_EFETIVA === 1).length,
        horariosHabilitados: horarios.filter((horario) => horario.HABILITADO && horario.STATUS === 'A').length,
        usuarios,
        oficializacaoHabilitada: Number(loja.OFICIALIZACAO_HABILITADA) === 1
      })
    };
  });
}

// Define quais horarios padrao ficam disponiveis na loja, sem tocar nas outras lojas.
async function setHorariosLoja(lojaId, horarioIds) {
  const ids = [...new Set((horarioIds || []).map(Number))];
  return withConnection(async (connection) => {
    const existentes = await connection.execute(
      'select eschorpad_id from sgn_esc_horario_padrao', {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const validos = new Set((existentes.rows || []).map((row) => Number(pick(row, 'ESCHORPAD_ID', 'eschorpad_id'))));
    const invalidos = ids.filter((id) => !validos.has(id));
    if (invalidos.length) {
      const error = new Error(`Horario padrao inexistente: ${invalidos.join(', ')}.`);
      error.statusCode = 422;
      throw error;
    }
    const atuais = await connection.execute(
      'select eschorpad_id from sgn_esc_horpad_loja where loja = :loja', { loja: lojaId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const antes = new Set((atuais.rows || []).map((row) => Number(pick(row, 'ESCHORPAD_ID', 'eschorpad_id'))));
    const incluir = ids.filter((id) => !antes.has(id));
    const remover = [...antes].filter((id) => !ids.includes(id));
    try {
      for (const id of remover) {
        await connection.execute(
          'delete from sgn_esc_horpad_loja where loja = :loja and eschorpad_id = :id',
          { loja: lojaId, id }, { autoCommit: false }
        );
      }
      for (const id of incluir) {
        await connection.execute(
          'insert into sgn_esc_horpad_loja (eschorpad_id, loja) values (:id, :loja)',
          { loja: lojaId, id }, { autoCommit: false }
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    return { incluidos: incluir, removidos: remover, horarios: await listarHorarios(connection, lojaId) };
  });
}

module.exports = { getPainelLoja, setHorariosLoja, _private: { motivoSecao, montarProntidao } };
