const { withConnection, oracledb } = require('../db/oracle');
const escalaEventService = require('./escalaEventService');
const { permiteEscala, statusPermiteEscalaSql } = require('../domain/employeeStatus');
const { activeSectionSql, eligibleManagementEmployeeSql } = require('../domain/sectionRollout');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');

function pick(row, ...keys) {
  for (const key of keys) {
    if (row?.[key] !== undefined) return row[key];
  }
  return undefined;
}

function normalizeLoja(row) {
  return {
    ESCLOJA_ID: pick(row, 'ESCLOJA_ID', 'escloja_id'),
    LOJA: pick(row, 'LOJA', 'loja'),
    QTDE_BRIGADISTA_EXIGIDO: pick(row, 'QTDE_BRIGADISTA_EXIGIDO', 'qtde_brigadista_exigido'),
    QTDE_BRIGADISTA_EXIGIDO_DIA: pick(row, 'QTDE_BRIGADISTA_EXIGIDO_DIA', 'qtde_brigadista_exigido_dia'),
    CODCOLIGADA: pick(row, 'CODCOLIGADA', 'codcoligada'),
    OFICIALIZACAO_HABILITADA: Number(pick(row, 'OFICIALIZACAO_HABILITADA', 'oficializacao_habilitada') || 0),
    TODAS_SECOES_HABILITADAS: Number(pick(row, 'TODAS_SECOES_HABILITADAS', 'todas_secoes_habilitadas') || 0),
    DOMINGO_6H_HABILITADO: Number(pick(row, 'DOMINGO_6H_HABILITADO', 'domingo_6h_habilitado') || 0),
    DOMINGO_1X1_HABILITADO: Number(pick(row, 'DOMINGO_1X1_HABILITADO', 'domingo_1x1_habilitado') ?? 1)
  };
}

function normalizeFuncionario(row) {
  return {
    ESCFUNC_ID: pick(row, 'ESCFUNC_ID', 'escfunc_id'),
    CODCOLIGADA: pick(row, 'CODCOLIGADA', 'codcoligada'),
    LOJA: pick(row, 'LOJA', 'loja'),
    CHAPA: pick(row, 'CHAPA', 'chapa'),
    NOME: pick(row, 'NOME', 'nome'),
    CPF: pick(row, 'CPF', 'cpf', 'CPF_FUNCIONARIO', 'cpf_funcionario'),
    DT_NASC: pick(row, 'DT_NASC', 'dt_nasc', 'DT_NASCIMENTO', 'dt_nascimento', 'DATA_NASCIMENTO', 'data_nascimento'),
    DT_ADMISS: pick(row, 'DT_ADMISS', 'dt_admiss'),
    BRIGADISTA: pick(row, 'BRIGADISTA', 'brigadista'),
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao'),
    SECAO_DESCR: pick(row, 'SECAO_DESCR', 'secao_descr'),
    SECAO_STATUS: pick(row, 'SECAO_STATUS', 'secao_status'),
    ESCSUBSECAO_ID: pick(row, 'ESCSUBSECAO_ID', 'escsubsecao_id'),
    SUBSECAO_DESCR: pick(row, 'SUBSECAO_DESCR', 'subsecao_descr'),
    ESCFUNCAO_ID: pick(row, 'ESCFUNCAO_ID', 'escfuncao_id'),
    FUNCAO_DESCR: pick(row, 'FUNCAO_DESCR', 'funcao_descr'),
    HR_ENT1: pick(row, 'HR_ENT1', 'hr_ent1'),
    HR_SAI1: pick(row, 'HR_SAI1', 'hr_sai1'),
    HR_ENT2: pick(row, 'HR_ENT2', 'hr_ent2'),
    HR_SAI2: pick(row, 'HR_SAI2', 'hr_sai2'),
    DT_HR_INCL: pick(row, 'DT_HR_INCL', 'dt_hr_incl'),
    DT_DEMISS: pick(row, 'DT_DEMISS', 'dt_demiss'),
    STATUS: pick(row, 'STATUS', 'status') || 'A',
    REGIME_ESCALA: pick(row, 'REGIME_ESCALA', 'regime_escala') || '5X2',
    DT_ANCORA_12X36: pick(row, 'DT_ANCORA_12X36', 'dt_ancora_12x36') || null,
    REGIME_MES_INICIO: pick(row, 'REGIME_MES_INICIO', 'regime_mes_inicio') || null,
    ATIVO: pick(row, 'DT_DEMISS', 'dt_demiss') || !permiteEscala(pick(row, 'STATUS', 'status')) ? 'N' : 'S'
  };
}

async function listTransferDatesByLojaMes(lojaId, mesRef, connection = null) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const run = async (db) => {
    const result = await db.execute(
      `select escfunc_id, to_char(max(dt), 'YYYY-MM-DD') as dt_transferencia
         from (
           select t.escfunc_id, trunc(t.dt_vigencia) as dt
             from sgn_esc_transfer_sub t
            where t.loja = :lojaId and t.status = 'C'
              and t.dt_vigencia >= to_date(:inicio, 'YYYY-MM-DD')
              and t.dt_vigencia < to_date(:fim, 'YYYY-MM-DD') + 1
           union all
           select e.escfunc_id, trunc(e.dt_hr_incl) as dt
             from sgn_esc_evento e
            where e.loja = :lojaId and e.acao = 'TRANSFERIR_SUBSECAO'
              and e.dt_hr_incl >= to_date(:inicio, 'YYYY-MM-DD')
              and e.dt_hr_incl < to_date(:fim, 'YYYY-MM-DD') + 1
         ) group by escfunc_id`,
      { lojaId, inicio, fim }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return new Map((result.rows || []).map((row) => [Number(row.ESCFUNC_ID), row.DT_TRANSFERENCIA]));
  };
  return connection ? run(connection) : withConnection(run);
}

function normalizeSecao(row, turnos = []) {
  const codfilial = pick(row, 'CODFILIAL', 'codfilial');
  return {
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    CODFILIAL: codfilial,
    CODCOLIGADA: pick(row, 'CODCOLIGADA', 'codcoligada'),
    LOJA: pick(row, 'LOJA', 'loja') ?? codfilial,
    COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao'),
    DESCR: pick(row, 'DESCR', 'descr'),
    STATUS: pick(row, 'STATUS', 'status') || 'A',
    DT_HR_INCL: pick(row, 'DT_HR_INCL', 'dt_hr_incl'),
    TURNOS: turnos,
    SUBSECOES: []
  };
}

function normalizeSubsecao(row) {
  return {
    ESCSUBSECAO_ID: pick(row, 'ESCSUBSECAO_ID', 'escsubsecao_id'),
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    DESCR: pick(row, 'DESCR', 'descr'),
    STATUS: pick(row, 'STATUS', 'status') || 'A',
    DT_HR_INCL: pick(row, 'DT_HR_INCL', 'dt_hr_incl')
  };
}

function normalizeSecaoTurno(row) {
  return {
    ESCSECAOTURNO_ID: pick(row, 'ESCSECAOTURNO_ID', 'escsecaoturno_id'),
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    COD_SECAO: pick(row, 'COD_SECAO', 'cod_secao'),
    DESCR: pick(row, 'DESCR', 'descr'),
    LOJA: pick(row, 'LOJA', 'loja'),
    HR_ENT1: pick(row, 'HR_ENT1', 'hr_ent1'),
    HR_SAI1: pick(row, 'HR_SAI1', 'hr_sai1'),
    HR_ENT2: pick(row, 'HR_ENT2', 'hr_ent2'),
    HR_SAI2: pick(row, 'HR_SAI2', 'hr_sai2'),
    QTDE_COLABORADORES: pick(row, 'QTDE_COLABORADORES', 'qtde_colaboradores')
  };
}

function normalizeTipoDescanso(row) {
  return {
    ESCTIPODESC_ID: pick(row, 'ESCTIPODESC_ID', 'esctipodesc_id'),
    DESCR: pick(row, 'DESCR', 'descr'),
    SIGLA: pick(row, 'SIGLA', 'sigla'),
    CLASSIFICACAO: pick(row, 'CLASSIFICACAO', 'classificacao') || 'OUTROS',
    STATUS: pick(row, 'STATUS', 'status'),
    DT_HR_INCL: pick(row, 'DT_HR_INCL', 'dt_hr_incl')
  };
}

function normalizeHorarioPadrao(row) {
  return {
    ESCHORPAD_ID: pick(row, 'ESCHORPAD_ID', 'eschorpad_id'),
    DESCR: pick(row, 'DESCR', 'descr'),
    HR_ENT1: pick(row, 'HR_ENT1', 'hr_ent1'),
    HR_SAI1: pick(row, 'HR_SAI1', 'hr_sai1'),
    HR_ENT2: pick(row, 'HR_ENT2', 'hr_ent2'),
    HR_SAI2: pick(row, 'HR_SAI2', 'hr_sai2'),
    JORNADA_MINUTOS: pick(row, 'JORNADA_MINUTOS', 'jornada_minutos'),
    INTERVALO_MINUTOS: pick(row, 'INTERVALO_MINUTOS', 'intervalo_minutos'),
    LIBERAR_HORARIO_APRENDIZ: Number(pick(row, 'LIBERAR_HORARIO_APRENDIZ', 'liberar_horario_aprendiz') || 0) === 1,
    STATUS: pick(row, 'STATUS', 'status'),
    DT_HR_INCL: pick(row, 'DT_HR_INCL', 'dt_hr_incl')
  };
}

function isMissingObjectError(error) {
  return error?.errorNum === 942 || error?.code === 'ORA-00942';
}

function isInvalidIdentifierError(error) {
  return error?.errorNum === 904 || error?.code === 'ORA-00904';
}

function normalizarTextoComparacao(texto = '') {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function isSecaoFrenteCaixa(secao = {}) {
  return normalizarTextoComparacao(secao.DESCR || secao.SECAO_DESCR || secao.descr).includes('frente de caixa');
}

const tableColumnsCache = new Map();

async function loadTableColumns(connection, tableName) {
  const normalizedTable = String(tableName).toUpperCase();
  const result = await connection.execute(
    `select column_name
     from user_tab_columns
     where table_name = :tableName
     union
     select column_name
     from all_tab_columns
     where table_name = :tableName
       and owner in (user, sys_context('USERENV', 'CURRENT_SCHEMA'))
     union
     select c.column_name
     from all_synonyms s
     join all_tab_columns c
       on c.owner = s.table_owner
      and c.table_name = s.table_name
     where s.synonym_name = :tableName
       and s.owner in (user, 'PUBLIC')`,
    { tableName: normalizedTable },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const columns = new Set(result.rows.map((row) => pick(row, 'COLUMN_NAME', 'column_name')));
  tableColumnsCache.set(normalizedTable, columns);
  return columns;
}

async function getTableColumns(connection, tableName, options = {}) {
  const normalizedTable = String(tableName).toUpperCase();
  if (!options.refresh && tableColumnsCache.has(normalizedTable)) return tableColumnsCache.get(normalizedTable);
  return loadTableColumns(connection, normalizedTable);
}

async function requireTableColumns(connection, tableName, requiredColumns = []) {
  let columns = await getTableColumns(connection, tableName);
  const missing = requiredColumns.filter((column) => !columns.has(String(column).toUpperCase()));
  if (missing.length) {
    columns = await getTableColumns(connection, tableName, { refresh: true });
  }
  return columns;
}

async function secaoHasLojaColumn(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  return columns.has('LOJA');
}

async function getSecaoLojaColumn(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  if (columns.has('CODFILIAL')) return 'CODFILIAL';
  if (columns.has('LOJA')) return 'LOJA';
  return null;
}

async function secaoTurnoSupportsSchedule(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO_TURNO');
  return [
    'ESCSECAO_ID',
    'HR_ENT1',
    'HR_SAI1',
    'HR_ENT2',
    'HR_SAI2',
    'QTDE_COLABORADORES'
  ].every((column) => columns.has(column));
}

async function buildSecaoSelectList(connection, lojaCodigo) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  const lojaColumn = await getSecaoLojaColumn(connection);
  return [
    'escsecao_id',
    lojaColumn ? `${lojaColumn.toLowerCase()} as loja` : `${Number(lojaCodigo)} as loja`,
    columns.has('CODFILIAL') ? 'codfilial' : `${Number(lojaCodigo)} as codfilial`,
    columns.has('CODCOLIGADA') ? 'codcoligada' : 'cast(null as number) as codcoligada',
    'cod_secao',
    'descr',
    columns.has('STATUS') ? 'status' : "'A' as status",
    columns.has('DT_HR_INCL') ? 'dt_hr_incl' : 'cast(null as date) as dt_hr_incl'
  ].join(', ');
}

async function getLojaCodcoligada(connection, lojaCodigo) {
  const lojaColumns = await getTableColumns(connection, 'SGN_ESC_LOJA');
  if (!lojaColumns.has('CODCOLIGADA')) return null;

  const lojaResult = await connection.execute(
    `select codcoligada
     from sgn_esc_loja
     where loja = :lojaId`,
    { lojaId: lojaCodigo },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const codcoligada = pick(lojaResult.rows[0], 'CODCOLIGADA', 'codcoligada');
  return codcoligada === null || codcoligada === undefined ? null : Number(codcoligada);
}

async function resolveCodcoligada(connection, lojaCodigo) {
  const lojaCodcoligada = await getLojaCodcoligada(connection, lojaCodigo);
  if (lojaCodcoligada !== null) return lojaCodcoligada;

  const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  if (secaoColumns.has('CODCOLIGADA')) {
    const lojaColumn = await getSecaoLojaColumn(connection);
    const whereSql = lojaColumn ? `where ${lojaColumn.toLowerCase()} = :lojaId` : '';
    const result = await connection.execute(
      `select max(codcoligada) as codcoligada
       from sgn_esc_secao
       ${whereSql}`,
      lojaColumn ? { lojaId: lojaCodigo } : {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const codcoligada = pick(result.rows[0], 'CODCOLIGADA', 'codcoligada');
    if (codcoligada !== null && codcoligada !== undefined) return Number(codcoligada);
  }

  const funcionarioResult = await connection.execute(
    `select max(codcoligada) as codcoligada
     from sgn_esc_funcionario
     where loja = :lojaId`,
    { lojaId: lojaCodigo },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const funcionarioCodcoligada = pick(funcionarioResult.rows[0], 'CODCOLIGADA', 'codcoligada');
  if (funcionarioCodcoligada !== null && funcionarioCodcoligada !== undefined) {
    return Number(funcionarioCodcoligada);
  }

  return Number(process.env.ORACLE_CODCOLIGADA || process.env.DEFAULT_CODCOLIGADA || 1);
}

function addSecoesPermitidasFilter(conditions, binds, fieldSql, secoesPermitidas) {
  if (!Array.isArray(secoesPermitidas)) return;
  const normalized = [...new Set(secoesPermitidas.map(Number).filter(Boolean))];
  if (normalized.length === 0) {
    conditions.push('1 = 0');
    return;
  }
  const placeholders = normalized.map((secaoId, index) => {
    const key = `secaoPermitida${index}`;
    binds[key] = secaoId;
    return `:${key}`;
  });
  conditions.push(`${fieldSql} in (${placeholders.join(', ')})`);
}

async function listLojas() {
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_LOJA');
    const codcoligadaSelect = columns.has('CODCOLIGADA') ? 'codcoligada' : 'cast(null as number) as codcoligada';
    const oficializacaoSelect = columns.has('OFICIALIZACAO_HABILITADA') ? 'oficializacao_habilitada' : 'cast(0 as number) as oficializacao_habilitada';
    const todasSecoesSelect = columns.has('TODAS_SECOES_HABILITADAS') ? 'todas_secoes_habilitadas' : 'cast(0 as number) as todas_secoes_habilitadas';
    const domingo6hSelect = columns.has('DOMINGO_6H_HABILITADO') ? 'domingo_6h_habilitado' : 'cast(0 as number) as domingo_6h_habilitado';
    const domingo1x1Select = columns.has('DOMINGO_1X1_HABILITADO') ? 'domingo_1x1_habilitado' : 'cast(1 as number) as domingo_1x1_habilitado';
    const result = await connection.execute(
      `select escloja_id, loja, qtde_brigadista_exigido, qtde_brigadista_exigido_dia, ${codcoligadaSelect}, ${oficializacaoSelect}, ${todasSecoesSelect}, ${domingo6hSelect}, ${domingo1x1Select}
       from sgn_esc_loja
       order by loja`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows.map(normalizeLoja);
  });
}

async function resolveLojaCodigo(lojaId) {
  const lojas = await listLojas();
  const loja = lojas.find((item) => Number(item.LOJA) === Number(lojaId))
    || lojas.find((item) => Number(item.ESCLOJA_ID) === Number(lojaId));
  return loja ? Number(loja.LOJA) : Number(lojaId);
}

async function getLatestRevision(connection, { lojaId, mesRef }) {
  const progColumns = await getTableColumns(connection, 'SGN_ESC_PROG');
  const ativaSql = progColumns.has('ATIVA') ? 'and nvl(ativa, 1) = 1' : '';
  const result = await connection.execute(
    `select max(revisao) as revisao
     from sgn_esc_prog
     where loja = :lojaId
       and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       ${ativaSql}`,
    { lojaId, mesRef },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const value = pick(result.rows[0], 'REVISAO', 'revisao');
  return value === null || value === undefined ? null : Number(value);
}

async function listFuncionariosByLoja(lojaId, options = {}) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const secaoLojaColumn = await getSecaoLojaColumn(connection);
    const funcionarioColumns = await requireTableColumns(connection, 'SGN_ESC_FUNCIONARIO', ['ESCSUBSECAO_ID']);
    const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
    const funcaoColumns = await getTableColumns(connection, 'SGN_ESC_FUNCAO');
    const subsecaoColumns = await getTableColumns(connection, 'SGN_ESC_SUBSECAO');
    const lojaCodcoligada = await getLojaCodcoligada(connection, lojaCodigo);
    const secaoJoinLoja = secaoLojaColumn ? `and s.${secaoLojaColumn.toLowerCase()} = f.loja` : '';
    const secaoJoinColigada = secaoColumns.has('CODCOLIGADA') ? 'and s.codcoligada = f.codcoligada' : '';
    const funcaoJoinColigada = funcaoColumns.has('CODCOLIGADA') ? 'and fu.codcoligada = f.codcoligada' : '';
    const funcionarioColigadaWhere = lojaCodcoligada !== null ? 'and f.codcoligada = :codcoligada' : '';
    const progColumns = options.mesRef ? await getTableColumns(connection, 'SGN_ESC_PROG') : new Set();
    const horarioBaseColumns = options.mesRef ? await getTableColumns(connection, 'SGN_ESC_HORARIO_BASE_MES') : new Set();
    const hasHorarioBaseMes = horarioBaseColumns.has('MES_REF') && horarioBaseColumns.has('ESCFUNC_ID');
    const horarioSelect = (field) => options.mesRef
      ? hasHorarioBaseMes
        ? `case when hb.mes_ref is not null then hb.${field} else coalesce(e.${field}, f.${field}) end`
        : `coalesce(e.${field}, f.${field})`
      : `f.${field}`;
    const escalaAtivaSql = progColumns.has('ATIVA') ? 'and nvl(p.ativa, 1) = 1' : '';
    const escalaAtivaInnerSql = progColumns.has('ATIVA') ? 'and nvl(px.ativa, 1) = 1' : '';
    const secaoAtivaWhere = options.includeInactiveSecoes || !secaoColumns.has('STATUS') ? ''
      : `and ${activeSectionSql('s', ':lojaId')}`;
    const gerenciaAprendizWhere = options.includeInactiveSecoes ? ''
      : `and ${eligibleManagementEmployeeSql('s', 'fu', ':lojaId')}`;
    const cpfSelect = funcionarioColumns.has('CPF')
      ? 'f.cpf'
      : funcionarioColumns.has('CPF_FUNCIONARIO')
        ? 'f.cpf_funcionario as cpf'
        : 'cast(null as varchar2(20)) as cpf';
    const hasFuncionarioSubsecao = funcionarioColumns.has('ESCSUBSECAO_ID');
    const hasSubsecaoTable = subsecaoColumns.has('ESCSUBSECAO_ID') && subsecaoColumns.has('ESCSECAO_ID');
    const subsecaoSelect = hasFuncionarioSubsecao ? 'f.escsubsecao_id' : 'cast(null as number) as escsubsecao_id';
    const subsecaoDescrSelect = hasFuncionarioSubsecao && hasSubsecaoTable ? 'sub.descr as subsecao_descr' : 'cast(null as varchar2(100)) as subsecao_descr';
    const dtDemissSelect = funcionarioColumns.has('DT_DEMISS') ? 'f.dt_demiss' : 'cast(null as date) as dt_demiss';
    const dtNascSelect = funcionarioColumns.has('DT_NASC')
      ? 'f.dt_nasc'
      : funcionarioColumns.has('DT_NASCIMENTO')
        ? 'f.dt_nascimento as dt_nasc'
        : funcionarioColumns.has('DATA_NASCIMENTO')
          ? 'f.data_nascimento as dt_nasc'
          : 'cast(null as date) as dt_nasc';
    const ativoWhere = options.includeInactive ? '' : [
      funcionarioColumns.has('DT_DEMISS') ? 'and f.dt_demiss is null' : '',
      funcionarioColumns.has('STATUS') ? `and ${statusPermiteEscalaSql('f.status')}` : ''
    ].filter(Boolean).join(' ');
    const statusSelect = funcionarioColumns.has('STATUS') ? 'f.status' : "'A' as status";
    const subsecaoJoinSql = hasFuncionarioSubsecao && hasSubsecaoTable
      ? 'left join sgn_esc_subsecao sub on sub.escsubsecao_id = f.escsubsecao_id and sub.escsecao_id = f.escsecao_id'
      : '';
    const binds = { lojaId: lojaCodigo };
    const funcionarioFilters = [];
    if (lojaCodcoligada !== null) binds.codcoligada = lojaCodcoligada;
    addSecoesPermitidasFilter(funcionarioFilters, binds, 'f.escsecao_id', options.secoesPermitidas);
    const funcionarioSecaoWhere = funcionarioFilters.length ? `and ${funcionarioFilters.join(' and ')}` : '';
    const baseSql = `select
          f.escfunc_id,
          f.codcoligada,
          f.loja,
          f.chapa,
          f.nome,
          ${cpfSelect},
          ${dtNascSelect},
          f.dt_admiss,
          f.brigadista,
          f.escsecao_id,
          s.cod_secao,
          s.descr as secao_descr,
          ${secaoColumns.has('STATUS') ? 's.status' : "cast(null as varchar2(1))"} as secao_status,
          ${subsecaoSelect},
          ${subsecaoDescrSelect},
          f.escfuncao_id,
          fu.descr as funcao_descr,
          ${horarioSelect('hr_ent1')} as hr_ent1,
          ${horarioSelect('hr_sai1')} as hr_sai1,
          ${horarioSelect('hr_ent2')} as hr_ent2,
          ${horarioSelect('hr_sai2')} as hr_sai2,
          ${options.mesRef ? 'e.programacao as escala_programacao, e.revisao as escala_revisao, e.oficializada as escala_oficializada' : "cast(null as varchar2(3)) as escala_programacao, cast(null as number) as escala_revisao, cast(null as number) as escala_oficializada"},
          f.dt_hr_incl,
          ${statusSelect},
          ${dtDemissSelect}
       from sgn_esc_funcionario f
       left join sgn_esc_secao s on s.escsecao_id = f.escsecao_id ${secaoJoinLoja} ${secaoJoinColigada}
       left join sgn_esc_funcao fu on fu.escfuncao_id = f.escfuncao_id ${funcaoJoinColigada}
       ${subsecaoJoinSql}
       ${hasHorarioBaseMes ? `left join sgn_esc_horario_base_mes hb
         on hb.escfunc_id = f.escfunc_id and hb.mes_ref = (
           select max(hbm.mes_ref) from sgn_esc_horario_base_mes hbm
            where hbm.escfunc_id = f.escfunc_id
              and hbm.mes_ref <= to_date(:mesRef, 'YYYY-MM-DD'))` : ''}
       ${options.mesRef ? `left join (
          select p.escfunc_id,
                 p.revisao,
                 p.oficializada,
                 max(d.hr_ent1) keep (dense_rank first order by case when nvl(d.programacao, 'TRB') = 'TRB' then 0 else 1 end, d.dt) as hr_ent1,
                 max(d.hr_sai1) keep (dense_rank first order by case when nvl(d.programacao, 'TRB') = 'TRB' then 0 else 1 end, d.dt) as hr_sai1,
                 max(d.hr_ent2) keep (dense_rank first order by case when nvl(d.programacao, 'TRB') = 'TRB' then 0 else 1 end, d.dt) as hr_ent2,
                 max(d.hr_sai2) keep (dense_rank first order by case when nvl(d.programacao, 'TRB') = 'TRB' then 0 else 1 end, d.dt) as hr_sai2,
                 max(d.programacao) keep (dense_rank first order by case when nvl(d.programacao, 'TRB') = 'TRB' then 0 else 1 end, d.dt) as programacao
          from sgn_esc_prog p
          join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
          where p.loja = :lojaId
            and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            ${escalaAtivaSql}
            and p.revisao = (
              select max(px.revisao)
              from sgn_esc_prog px
              where px.loja = p.loja
                and px.mes_ref = p.mes_ref
                and px.escfunc_id = p.escfunc_id
                ${escalaAtivaInnerSql}
            )
          group by p.escfunc_id, p.revisao, p.oficializada
       ) e on e.escfunc_id = f.escfunc_id` : ''}
       where f.loja = :lojaId
         ${funcionarioColigadaWhere}
         ${funcionarioSecaoWhere}
         ${ativoWhere}
         ${secaoAtivaWhere}
         ${gerenciaAprendizWhere}
       order by f.nome`;

    if (options.mesRef) {
      binds.mesRef = options.mesRef;
    }

    const result = await connection.execute(
      baseSql,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    // Regime por funcionario (v2, etapa 2b): so na loja com regime misto habilitado e so configuracoes da v2.
    const hoje = new Date();
    const regimeMes = options.mesRef || `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-01`;
    const regimes = await require('./workRegimeService').listEffective(connection, { lojaId: lojaCodigo, mesRef: regimeMes });
    return result.rows.map((row) => {
      const funcionario = normalizeFuncionario(row);
      const regime = regimes.get(Number(funcionario.ESCFUNC_ID));
      return {
        ...funcionario,
        SECAO_STATUS: options.includeInactiveSecoes ? funcionario.SECAO_STATUS : 'A',
        REGIME_ESCALA: regime?.REGIME || '5X2',
        DT_ANCORA_12X36: regime?.DT_ANCORA || null,
        REGIME_MES_INICIO: regime?.MES_INICIO || null,
        // No 12x36 o horario do plantao vem da configuracao do regime.
        ...(regime?.REGIME === '12X36' ? { HR_ENT1: regime.HR_ENT1, HR_SAI1: regime.HR_SAI1,
          HR_ENT2: regime.HR_ENT2, HR_SAI2: regime.HR_SAI2 } : {}),
        ESCALA_PROGRAMACAO: pick(row, 'ESCALA_PROGRAMACAO', 'escala_programacao'),
        ESCALA_REVISAO: pick(row, 'ESCALA_REVISAO', 'escala_revisao'),
        ESCALA_OFICIALIZADA: pick(row, 'ESCALA_OFICIALIZADA', 'escala_oficializada')
      };
    });
  });
}

async function listFuncionariosByLojas(lojas, options = {}) {
  const result = [];
  for (const loja of [...new Set((lojas || []).map(Number).filter(Boolean))]) {
    const funcionarios = await listFuncionariosByLoja(loja, options);
    result.push(...funcionarios);
  }
  return result;
}

async function listSecoesByLoja(lojaId, options = {}) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const lojaColumn = await getSecaoLojaColumn(connection);
    const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
    const lojaCodcoligada = await getLojaCodcoligada(connection, lojaCodigo);
    const secaoSelectList = await buildSecaoSelectList(connection, lojaCodigo);
    const conditions = [];
    const binds = { lojaId: lojaCodigo };

    if (lojaColumn) {
      conditions.push(`${lojaColumn.toLowerCase()} = :lojaId`);
      binds.lojaId = lojaCodigo;
    }
    if (secaoColumns.has('CODCOLIGADA') && lojaCodcoligada !== null) {
      conditions.push('codcoligada = :codcoligada');
      binds.codcoligada = lojaCodcoligada;
    }
    if (!options.includeInactive && secaoColumns.has('STATUS')) {
      conditions.push(activeSectionSql('sgn_esc_secao', ':lojaId'));
    }
    addSecoesPermitidasFilter(conditions, binds, 'escsecao_id', options.secoesPermitidas);

    const whereSql = conditions.length ? `where ${conditions.join(' and ')}` : '';
    const secoesResult = await connection.execute(
      `select ${secaoSelectList}
       from sgn_esc_secao
       ${whereSql}
       order by descr`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const secoes = secoesResult.rows.map((row) => ({
      ...normalizeSecao(row, []),
      STATUS: options.includeInactive ? pick(row, 'STATUS', 'status') || 'A' : 'A'
    }));
    const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, secoes.map((secao) => secao.ESCSECAO_ID));
    return secoes.map((secao) => ({
      ...secao,
      SUBSECOES: subsecoesMap.get(String(secao.ESCSECAO_ID)) || []
    }));
  });
}

async function listSecoesByLojas(lojas, options = {}) {
  const result = [];
  const seen = new Set();
  for (const loja of [...new Set((lojas || []).map(Number).filter(Boolean))]) {
    const secoes = await listSecoesByLoja(loja, options);
    secoes.forEach((secao) => {
      const key = `${secao.ESCSECAO_ID}|${secao.CODFILIAL || secao.LOJA || loja}`;
      if (seen.has(key)) return;
      seen.add(key);
      result.push({ ...secao, CODFILIAL: secao.CODFILIAL || loja, LOJA: secao.LOJA || loja });
    });
  }
  return result;
}

async function listTurnosByLoja(lojaId, options = {}) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const canUseTurnos = await secaoTurnoSupportsSchedule(connection);
    if (!canUseTurnos) return [];

    const lojaColumn = await getSecaoLojaColumn(connection);
    const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
    const lojaCodcoligada = await getLojaCodcoligada(connection, lojaCodigo);
    const turnosColumns = await getTableColumns(connection, 'SGN_ESC_SECAO_TURNO');
    const turnoIdSelect = turnosColumns.has('ESCSECAOTURNO_ID')
      ? 't.escsecaoturno_id'
      : 'cast(null as number) as escsecaoturno_id';
    const conditions = [];
    const binds = { lojaId: lojaCodigo };

    if (lojaColumn) conditions.push(`s.${lojaColumn.toLowerCase()} = :lojaId`);
    if (secaoColumns.has('CODCOLIGADA') && lojaCodcoligada !== null) {
      conditions.push('s.codcoligada = :codcoligada');
      binds.codcoligada = lojaCodcoligada;
    }
    if (!options.includeInactive && secaoColumns.has('STATUS')) {
      conditions.push(activeSectionSql('s', ':lojaId'));
    }
    addSecoesPermitidasFilter(conditions, binds, 's.escsecao_id', options.secoesPermitidas);

    const whereSql = conditions.length ? `where ${conditions.join(' and ')}` : '';
    const result = await connection.execute(
      `select
          ${turnoIdSelect},
          t.escsecao_id,
          s.cod_secao,
          s.descr,
          ${lojaColumn ? `s.${lojaColumn.toLowerCase()}` : ':lojaId'} as loja,
          t.hr_ent1,
          t.hr_sai1,
          t.hr_ent2,
          t.hr_sai2,
          t.qtde_colaboradores
       from sgn_esc_secao_turno t
       join sgn_esc_secao s on s.escsecao_id = t.escsecao_id
       ${whereSql}
       order by s.descr, t.hr_ent1, t.hr_sai1`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows.map(normalizeSecaoTurno);
  });
}

async function listTurnosByLojas(lojas, options = {}) {
  const result = [];
  const seen = new Set();
  for (const loja of [...new Set((lojas || []).map(Number).filter(Boolean))]) {
    const turnos = await listTurnosByLoja(loja, options);
    turnos.forEach((turno) => {
      const key = `${turno.ESCSECAOTURNO_ID || `${turno.ESCSECAO_ID}|${turno.HR_ENT1}|${turno.HR_SAI1}|${turno.HR_ENT2}|${turno.HR_SAI2}`}|${turno.LOJA || loja}`;
      if (seen.has(key)) return;
      seen.add(key);
      result.push({ ...turno, LOJA: turno.LOJA || loja });
    });
  }
  return result;
}

async function findSecaoById(connection, { lojaId, escsecaoId }) {
  const lojaColumn = await getSecaoLojaColumn(connection);
  const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  const lojaCodcoligada = await getLojaCodcoligada(connection, lojaId);
  const secaoSelectList = await buildSecaoSelectList(connection, lojaId);
  const conditions = ['escsecao_id = :escsecaoId'];
  const binds = { escsecaoId };

  if (lojaColumn) {
    conditions.push(`${lojaColumn.toLowerCase()} = :lojaId`);
    binds.lojaId = lojaId;
  }
  if (secaoColumns.has('CODCOLIGADA') && lojaCodcoligada !== null) {
    conditions.push('codcoligada = :codcoligada');
    binds.codcoligada = lojaCodcoligada;
  }

  const result = await connection.execute(
    `select ${secaoSelectList}
     from sgn_esc_secao
     where ${conditions.join(' and ')}`,
    binds,
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  return result.rows[0] || null;
}

async function listSubsecoesBySecaoIdsInConnection(connection, escsecaoIds = [], { includeInactive = false } = {}) {
  const ids = [...new Set((escsecaoIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  const columns = await getTableColumns(connection, 'SGN_ESC_SUBSECAO');
  if (!columns.has('ESCSUBSECAO_ID') || !columns.has('ESCSECAO_ID')) return new Map();

  const binds = {};
  const placeholders = ids.map((id, index) => {
    const key = `subsecaoSecao${index}`;
    binds[key] = id;
    return `:${key}`;
  });
  const statusSql = includeInactive || !columns.has('STATUS') ? '' : "and nvl(status, 'A') = 'A'";
  const statusSelect = columns.has('STATUS') ? 'status' : "'A' as status";
  const dtHrInclSelect = columns.has('DT_HR_INCL') ? 'dt_hr_incl' : 'cast(null as date) as dt_hr_incl';
  const result = await connection.execute(
    `select escsubsecao_id, escsecao_id, descr, ${statusSelect}, ${dtHrInclSelect}
     from sgn_esc_subsecao
     where escsecao_id in (${placeholders.join(', ')})
       ${statusSql}
     order by escsecao_id, descr`,
    binds,
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const map = new Map();
  result.rows.map(normalizeSubsecao).forEach((subsecao) => {
    const key = String(subsecao.ESCSECAO_ID);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(subsecao);
  });
  return map;
}

async function listSubsecoesBySecao({ lojaId, escsecaoId, includeInactive = false }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const secao = await findSecaoById(connection, { lojaId: lojaCodigo, escsecaoId });
    if (!secao) return null;
    const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [escsecaoId], { includeInactive });
    return subsecoesMap.get(String(escsecaoId)) || [];
  });
}

async function assertSubsecaoFrenteCaixa(connection, lojaCodigo, escsecaoId) {
  const secao = await findSecaoById(connection, { lojaId: lojaCodigo, escsecaoId });
  return secao;
}

async function translateSubsecaoNameConflict(connection, escsecaoId, descr, error) {
  if (error.errorNum !== 1 || !/SGN_ESC_SUBSECAO_1_UK\b/i.test(error.message || '')) throw error;
  const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [escsecaoId], { includeInactive: true });
  const existing = subsecoesMap.get(String(escsecaoId)) || [];
  const duplicate = existing.find((item) => item.DESCR === descr);
  const reason = duplicate?.STATUS === 'I'
    ? `A subsecao "${duplicate.DESCR}" ja existe nesta secao (ID ${duplicate.ESCSUBSECAO_ID}) e esta inativa. Reative-a na lista de subsecoes.`
    : duplicate
      ? `A subsecao "${duplicate.DESCR}" ja existe nesta secao (ID ${duplicate.ESCSUBSECAO_ID}). Use o cadastro existente.`
      : 'Ja existe uma subsecao com esse nome nesta secao. Consulte a lista, inclusive os registros inativos.';
  const conflict = new Error(reason);
  conflict.statusCode = 422;
  throw conflict;
}

async function createSubsecao({ lojaId, escsecaoId, data }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_SUBSECAO');
    if (!columns.has('ESCSUBSECAO_ID') || !columns.has('ESCSECAO_ID')) {
      const error = new Error('Tabela SGN_ESC_SUBSECAO nao encontrada. Rode a migracao de subsecoes.');
      error.statusCode = 500;
      throw error;
    }
    const secao = await assertSubsecaoFrenteCaixa(connection, lojaCodigo, escsecaoId);
    if (!secao) return null;

    let result;
    try {
      result = await connection.execute(
        `insert into sgn_esc_subsecao (
           escsubsecao_id, escsecao_id, descr, status, dt_hr_incl
         ) values (
           sgn_esc_subsecao_seq.nextval, :escsecaoId, :descr, 'A', sysdate
         )
         returning escsubsecao_id into :id`,
        {
          escsecaoId,
          descr: data.DESCR,
          id: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
        },
        { autoCommit: false }
      );
    } catch (error) {
      await translateSubsecaoNameConflict(connection, escsecaoId, data.DESCR, error);
    }
    await connection.commit();
    const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [escsecaoId], { includeInactive: true });
    return (subsecoesMap.get(String(escsecaoId)) || []).find((item) => Number(item.ESCSUBSECAO_ID) === Number(result.outBinds.id[0])) || null;
  });
}

async function updateSubsecao({ lojaId, escsecaoId, escsubsecaoId, data }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    await assertSubsecaoFrenteCaixa(connection, lojaCodigo, escsecaoId);
    const fields = [];
    const binds = { escsecaoId, escsubsecaoId };
    if (data.DESCR !== undefined) {
      fields.push('descr = :descr');
      binds.descr = data.DESCR;
    }
    if (data.STATUS !== undefined) {
      fields.push('status = :status');
      binds.status = data.STATUS;
    }
    if (!fields.length) return null;

    let result;
    try {
      result = await connection.execute(
        `update sgn_esc_subsecao
         set ${fields.join(', ')}
         where escsubsecao_id = :escsubsecaoId
           and escsecao_id = :escsecaoId`,
        binds,
        { autoCommit: true }
      );
    } catch (error) {
      await translateSubsecaoNameConflict(connection, escsecaoId, data.DESCR, error);
    }
    if (!result.rowsAffected) return null;
    const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [escsecaoId], { includeInactive: true });
    return (subsecoesMap.get(String(escsecaoId)) || []).find((item) => Number(item.ESCSUBSECAO_ID) === Number(escsubsecaoId)) || null;
  });
}

async function deleteSubsecao({ lojaId, escsecaoId, escsubsecaoId }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    await assertSubsecaoFrenteCaixa(connection, lojaCodigo, escsecaoId);
    const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [escsecaoId], { includeInactive: true });
    const subsecao = (subsecoesMap.get(String(escsecaoId)) || []).find((item) => Number(item.ESCSUBSECAO_ID) === Number(escsubsecaoId));
    if (!subsecao) return null;

    const funcionarioColumns = await requireTableColumns(connection, 'SGN_ESC_FUNCIONARIO', ['ESCSUBSECAO_ID']);
    if (funcionarioColumns.has('ESCSUBSECAO_ID')) {
      await connection.execute(
        `update sgn_esc_funcionario
         set escsubsecao_id = null
         where loja = :lojaId
           and escsecao_id = :escsecaoId
           and escsubsecao_id = :escsubsecaoId`,
        { lojaId: lojaCodigo, escsecaoId, escsubsecaoId },
        { autoCommit: false }
      );
    }

    const result = await connection.execute(
      `delete from sgn_esc_subsecao
       where escsubsecao_id = :escsubsecaoId
         and escsecao_id = :escsecaoId`,
      { escsubsecaoId, escsecaoId },
      { autoCommit: false }
    );
    if (!result.rowsAffected) {
      await connection.rollback();
      return null;
    }
    await connection.commit();
    return subsecao;
  });
}

async function createSecao({ lojaId, data }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const lojaColumn = await getSecaoLojaColumn(connection);
    const secaoColumns = await getTableColumns(connection, 'SGN_ESC_SECAO');
    const insertColumns = ['escsecao_id'];
    const insertValues = ['sgn_esc_secao_seq.nextval'];
    if (lojaColumn) {
      insertColumns.push(lojaColumn.toLowerCase());
      insertValues.push(':lojaId');
    }
    if (secaoColumns.has('CODCOLIGADA')) {
      insertColumns.push('codcoligada');
      insertValues.push(':codcoligada');
    }
    insertColumns.push('cod_secao', 'descr');
    insertValues.push(':codSecao', ':descr');
    if (secaoColumns.has('DT_HR_INCL')) {
      insertColumns.push('dt_hr_incl');
      insertValues.push('sysdate');
    }

    const insertSql = `insert into sgn_esc_secao (
           ${insertColumns.join(', ')}
         ) values (
           ${insertValues.join(', ')}
         )
         returning escsecao_id into :escsecaoId`;

    const insertBinds = {
        codSecao: data.COD_SECAO,
        descr: data.DESCR,
        escsecaoId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
    };
    if (lojaColumn) insertBinds.lojaId = lojaCodigo;
    if (secaoColumns.has('CODCOLIGADA')) {
      insertBinds.codcoligada = await resolveCodcoligada(connection, lojaCodigo);
    }

    const result = await connection.execute(
      insertSql,
      insertBinds,
      { autoCommit: false }
    );

    const escsecaoId = result.outBinds.escsecaoId[0];
    await connection.commit();

    const secoes = await listSecoesByLoja(lojaCodigo);
    return secoes.find((secao) => Number(secao.ESCSECAO_ID) === Number(escsecaoId)) || null;
  });
}

async function updateSecao({ lojaId, escsecaoId, data }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const secao = await findSecaoById(connection, { lojaId: lojaCodigo, escsecaoId });
    if (!secao) return null;

    const lojaColumn = await getSecaoLojaColumn(connection);
    const updateSql = lojaColumn
      ? `update sgn_esc_secao
         set cod_secao = :codSecao,
             descr = :descr
         where escsecao_id = :escsecaoId
           and ${lojaColumn.toLowerCase()} = :lojaId`
      : `update sgn_esc_secao
         set cod_secao = :codSecao,
             descr = :descr
         where escsecao_id = :escsecaoId`;

    const updateBinds = {
        escsecaoId,
        codSecao: data.COD_SECAO,
        descr: data.DESCR
    };
    if (lojaColumn) updateBinds.lojaId = lojaCodigo;

    await connection.execute(
      updateSql,
      updateBinds,
      { autoCommit: false }
    );

    await connection.commit();

    const secoes = await listSecoesByLoja(lojaCodigo);
    return secoes.find((item) => Number(item.ESCSECAO_ID) === Number(escsecaoId)) || null;
  });
}

async function upsertSecaoTurnoInConnection(connection, { escsecaoTurnoId, escsecaoId, data }) {
  const canUseTurnos = await secaoTurnoSupportsSchedule(connection);
  if (!canUseTurnos) return;
  const turnosColumns = await getTableColumns(connection, 'SGN_ESC_SECAO_TURNO');
  const hasDtHrIncl = turnosColumns.has('DT_HR_INCL');
  const hasId = turnosColumns.has('ESCSECAOTURNO_ID');

  if (escsecaoTurnoId && hasId) {
    await connection.execute(
      `update sgn_esc_secao_turno
       set escsecao_id = :escsecaoId,
           hr_ent1 = :hrEnt1,
           hr_sai1 = :hrSai1,
           hr_ent2 = :hrEnt2,
           hr_sai2 = :hrSai2,
           qtde_colaboradores = :qtdeColaboradores
       where escsecaoturno_id = :escsecaoTurnoId`,
      {
        escsecaoTurnoId,
        escsecaoId,
        hrEnt1: data.HR_ENT1,
        hrSai1: data.HR_SAI1,
        hrEnt2: data.HR_ENT2,
        hrSai2: data.HR_SAI2,
        qtdeColaboradores: data.QTDE_COLABORADORES
      },
      { autoCommit: false }
    );
    return;
  }

  await connection.execute(
    `insert into sgn_esc_secao_turno (
       escsecaoturno_id, escsecao_id, hr_ent1, hr_sai1, hr_ent2, hr_sai2, qtde_colaboradores${hasDtHrIncl ? ', dt_hr_incl' : ''}
     ) values (
       sgn_esc_secao_turno_seq.nextval, :escsecaoId, :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :qtdeColaboradores${hasDtHrIncl ? ', sysdate' : ''}
     )`,
    {
      escsecaoId,
      hrEnt1: data.HR_ENT1,
      hrSai1: data.HR_SAI1,
      hrEnt2: data.HR_ENT2,
      hrSai2: data.HR_SAI2,
      qtdeColaboradores: data.QTDE_COLABORADORES
    },
    { autoCommit: false }
  );
}

async function saveSecaoTurno({ lojaId, escsecaoTurnoId, escsecaoId, data }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const secao = await findSecaoById(connection, { lojaId: lojaCodigo, escsecaoId });
    if (!secao) return null;

    await upsertSecaoTurnoInConnection(connection, { escsecaoTurnoId, escsecaoId, data });
    await connection.commit();
    const turnos = await listTurnosByLoja(lojaCodigo);
    if (escsecaoTurnoId) {
      return turnos.find((turno) => Number(turno.ESCSECAOTURNO_ID) === Number(escsecaoTurnoId)) || null;
    }
    return turnos.findLast
      ? turnos.findLast((turno) => Number(turno.ESCSECAO_ID) === Number(escsecaoId)) || null
      : turnos.reverse().find((turno) => Number(turno.ESCSECAO_ID) === Number(escsecaoId)) || null;
  });
}

async function listAusenciasByLojaMes(lojaId, inicio, fim, { secoesPermitidas = null } = {}) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  return withConnection(async (connection) => {
    const binds = { lojaId: lojaCodigo, inicio, fim };
    const filters = [];
    addSecoesPermitidasFilter(filters, binds, 'f.escsecao_id', secoesPermitidas);
    const result = await connection.execute(
      `select distinct
          a.escausen_id,
          a.escfunc_id,
          a.chapa,
          a.dt_inic,
          a.dt_fim,
          a.motivo,
          a.dt_hr_incl
       from sgn_esc_ausencia a
       join sgn_esc_funcionario f
         on (f.escfunc_id = a.escfunc_id or f.chapa = a.chapa)
       where f.loja = :lojaId
         and a.dt_inic < to_date(:fim, 'YYYY-MM-DD') + 1
         and nvl(a.dt_fim, a.dt_inic) >= to_date(:inicio, 'YYYY-MM-DD')
         ${filters.length ? `and ${filters.join(' and ')}` : ''}
       order by a.dt_inic, a.chapa`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows;
  });
}

async function listTiposDescanso({ includeInactive = false } = {}) {
  return withConnection(async (connection) => {
    try {
      const columns = await getTableColumns(connection, 'SGN_ESC_TIPO_DESCANSO');
      const classificacaoSelect = columns.has('CLASSIFICACAO') ? 'classificacao' : "'OUTROS' as classificacao";
      const whereSql = includeInactive ? "" : "where status = 'A'";
      const result = await connection.execute(
        `select esctipodesc_id, descr, sigla, ${classificacaoSelect}, status, dt_hr_incl
         from sgn_esc_tipo_descanso
         ${whereSql}
         order by descr`,
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      return result.rows.map(normalizeTipoDescanso);
    } catch (error) {
      if (isMissingObjectError(error)) return [];
      throw error;
    }
  });
}

async function listHorariosPadrao({ includeInactive = false, lojaId = null } = {}) {
  return withConnection(async (connection) => {
    try {
      const whereSql = includeInactive ? '' : "where status = 'A'";
      const result = await connection.execute(
        `select eschorpad_id, descr, hr_ent1, hr_sai1, hr_ent2, hr_sai2, jornada_minutos, intervalo_minutos, liberar_horario_aprendiz, status, dt_hr_incl
         from sgn_esc_horario_padrao
         ${whereSql}
         order by status, descr`,
        {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const assignments = await connection.execute(
        'select eschorpad_id, loja from sgn_esc_horpad_loja', {},
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const lojasPorHorario = new Map();
      for (const row of assignments.rows || []) {
        const id = Number(pick(row, 'ESCHORPAD_ID', 'eschorpad_id'));
        if (!lojasPorHorario.has(id)) lojasPorHorario.set(id, []);
        lojasPorHorario.get(id).push(Number(pick(row, 'LOJA', 'loja')));
      }
      return result.rows.map((row) => ({ ...normalizeHorarioPadrao(row),
        LOJAS: lojasPorHorario.get(Number(pick(row, 'ESCHORPAD_ID', 'eschorpad_id'))) || [] }))
        .filter((horario) => lojaId === null || horario.LOJAS.includes(Number(lojaId)));
    } catch (error) {
      if (isMissingObjectError(error)) return [];
      throw error;
    }
  });
}

async function getAllowedProfileKeys(lojaId, connection = null, { apprentice = false, includeInactive = false } = {}) {
  const run = async (db) => {
    try {
      const result = await db.execute(
        `select distinct h.jornada_minutos, h.intervalo_minutos
           from sgn_esc_horario_padrao h
           join sgn_esc_horpad_loja hl on hl.eschorpad_id = h.eschorpad_id
          where hl.loja = :lojaId and h.status ${includeInactive ? "in ('A', 'I')" : "= 'A'"}
            ${apprentice ? 'and h.liberar_horario_aprendiz = 1' : ''}`,
        { lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      return new Set((result.rows || []).map((row) =>
        `${pick(row, 'JORNADA_MINUTOS', 'jornada_minutos')}:${pick(row, 'INTERVALO_MINUTOS', 'intervalo_minutos')}`));
    } catch (error) {
      if (apprentice && isInvalidIdentifierError(error)
        && /LIBERAR_HORARIO_APRENDIZ/i.test(String(error.message || ''))) return new Set();
      throw error;
    }
  };
  return connection ? run(connection) : withConnection(run);
}

async function replaceHorarioLojas(connection, id, lojas) {
  await connection.execute('delete from sgn_esc_horpad_loja where eschorpad_id = :id', { id }, { autoCommit: false });
  for (const loja of lojas) {
    await connection.execute(
      'insert into sgn_esc_horpad_loja (eschorpad_id, loja) values (:id, :loja)',
      { id, loja }, { autoCommit: false }
    );
  }
}

async function createHorarioPadrao(data) {
  return withConnection(async (connection) => {
    try {
      const result = await connection.execute(
      `insert into sgn_esc_horario_padrao (
         eschorpad_id, descr, jornada_minutos, intervalo_minutos, liberar_horario_aprendiz, status, dt_hr_incl
       ) values (
         sgn_esc_horario_padrao_seq.nextval, :descr, :jornadaMinutos, :intervaloMinutos, :apprentice, :status, sysdate
       )
       returning eschorpad_id into :id`,
      {
        descr: data.DESCR,
        jornadaMinutos: data.JORNADA_MINUTOS,
        intervaloMinutos: data.INTERVALO_MINUTOS,
        apprentice: data.LIBERAR_HORARIO_APRENDIZ ? 1 : 0,
        status: data.STATUS || 'A',
        id: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
      },
      { autoCommit: false }
    );
      const id = result.outBinds.id[0];
      await replaceHorarioLojas(connection, id, data.LOJAS || []);
      await connection.commit();
      return { ESCHORPAD_ID: id, ...data, STATUS: data.STATUS || 'A' };
    } catch (error) { await connection.rollback(); throw error; }
  });
}

async function updateHorarioPadrao(id, data) {
  return withConnection(async (connection) => {
    const allowed = ['DESCR', 'JORNADA_MINUTOS', 'INTERVALO_MINUTOS', 'STATUS', 'LIBERAR_HORARIO_APRENDIZ'];
    const updates = Object.fromEntries(Object.entries(data || {}).filter(([field]) => allowed.includes(field)));
    if (!Object.keys(updates).length && !Array.isArray(data.LOJAS)) return null;
    try {
      const found = await connection.execute(
        'select eschorpad_id from sgn_esc_horario_padrao where eschorpad_id = :id for update wait 5',
        { id }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!found.rows.length) { await connection.rollback(); return null; }
      if (Object.keys(updates).length) {
        const assignments = Object.keys(updates).map((field) => `${field.toLowerCase()} = :${field}`).join(', ');
        await connection.execute(
          `update sgn_esc_horario_padrao set ${assignments} where eschorpad_id = :id`,
          { ...updates, ...(Object.hasOwn(updates, 'LIBERAR_HORARIO_APRENDIZ')
            ? { LIBERAR_HORARIO_APRENDIZ: updates.LIBERAR_HORARIO_APRENDIZ ? 1 : 0 } : {}), id }, { autoCommit: false }
        );
      }
      if (Array.isArray(data.LOJAS)) await replaceHorarioLojas(connection, id, data.LOJAS);
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    const horarios = await listHorariosPadrao({ includeInactive: true });
    return horarios.find((horario) => Number(horario.ESCHORPAD_ID) === Number(id)) || null;
  });
}

async function createTipoDescanso(data) {
  return withConnection(async (connection) => {
    const columns = await getTableColumns(connection, 'SGN_ESC_TIPO_DESCANSO');
    const insertColumns = ['esctipodesc_id', 'descr', 'sigla', 'status', 'dt_hr_incl'];
    const insertValues = ['sgn_esc_tipo_descanso_seq.nextval', ':descr', ':sigla', ':status', 'sysdate'];
    const binds = {
      descr: data.DESCR,
      sigla: String(data.SIGLA || '').toUpperCase(),
      status: data.STATUS || 'A',
      id: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
    };
    if (columns.has('CLASSIFICACAO')) {
      insertColumns.splice(3, 0, 'classificacao');
      insertValues.splice(3, 0, ':classificacao');
      binds.classificacao = data.CLASSIFICACAO || 'OUTROS';
    }
    const result = await connection.execute(
      `insert into sgn_esc_tipo_descanso (${insertColumns.join(', ')})
       values (${insertValues.join(', ')})
       returning esctipodesc_id into :id`,
      binds,
      { autoCommit: true }
    );
    return { ESCTIPODESC_ID: result.outBinds.id[0], DESCR: data.DESCR, SIGLA: String(data.SIGLA || '').toUpperCase(), CLASSIFICACAO: data.CLASSIFICACAO || 'OUTROS', STATUS: data.STATUS || 'A' };
  });
}

async function updateTipoDescanso(id, data) {
  return withConnection(async (connection) => {
    const fields = [];
    const binds = { id };
    if (data.DESCR !== undefined) { fields.push("descr = :descr"); binds.descr = data.DESCR; }
    const columns = await getTableColumns(connection, 'SGN_ESC_TIPO_DESCANSO');
    if (data.SIGLA !== undefined) { fields.push("sigla = :sigla"); binds.sigla = String(data.SIGLA || "").toUpperCase(); }
    if (data.CLASSIFICACAO !== undefined && columns.has('CLASSIFICACAO')) { fields.push("classificacao = :classificacao"); binds.classificacao = data.CLASSIFICACAO || 'OUTROS'; }
    if (data.STATUS !== undefined) { fields.push("status = :status"); binds.status = data.STATUS; }
    if (!fields.length) return null;

    const result = await connection.execute(
      `update sgn_esc_tipo_descanso set ${fields.join(", ")} where esctipodesc_id = :id`,
      binds,
      { autoCommit: true }
    );
    if (!result.rowsAffected) return null;
    const tipos = await listTiposDescanso({ includeInactive: true });
    return tipos.find((tipo) => Number(tipo.ESCTIPODESC_ID) === Number(id)) || null;
  });
}

async function updateFuncionarioEscala({ lojaId, escfuncId, data, actor, mesRef, vigencia }) {
  const lojaCodigo = await resolveLojaCodigo(lojaId);
  const allowedFields = ['BRIGADISTA', 'ESCSECAO_ID', 'ESCSUBSECAO_ID', 'HR_ENT1', 'HR_SAI1', 'HR_ENT2', 'HR_SAI2', 'DT_DEMISS'];
  const updates = Object.fromEntries(
    Object.entries(data || {}).filter(([field]) => allowedFields.includes(field))
  );

  if (Object.keys(updates).length === 0) {
    throw new Error('Nenhum campo permitido informado para atualizacao.');
  }

  return withConnection(async (connection) => {
    try {
    const funcionarioColumns = await requireTableColumns(connection, 'SGN_ESC_FUNCIONARIO', ['ESCSUBSECAO_ID']);
    if (updates.DT_DEMISS !== undefined && !funcionarioColumns.has('DT_DEMISS')) {
      delete updates.DT_DEMISS;
    }
    if (Object.keys(updates).length === 0) {
      throw new Error('Nenhum campo permitido informado para atualizacao.');
    }
    const anteriorResult = await connection.execute(
      `select escfunc_id, escsecao_id, escsubsecao_id, chapa, brigadista
         from sgn_esc_funcionario
        where escfunc_id = :escfuncId and loja = :lojaId
        for update wait 5`,
      { escfuncId, lojaId: lojaCodigo }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const anterior = anteriorResult.rows[0];
    if (!anterior) return null;
    let secaoAtualId = anterior.ESCSECAO_ID;
    if (updates.ESCSUBSECAO_ID !== undefined) {
      if (!funcionarioColumns.has('ESCSUBSECAO_ID')) {
        const error = new Error('Vinculo de funcionario com subsecao nao encontrado. Rode a migracao de subsecoes de funcionarios.');
        error.statusCode = 422;
        throw error;
      }

      if (!secaoAtualId) return null;
    }

    if (updates.ESCSECAO_ID !== undefined) {
      const secao = await findSecaoById(connection, { lojaId: lojaCodigo, escsecaoId: Number(updates.ESCSECAO_ID) });
      if (!secao) {
        const error = new Error('Secao informada nao encontrada para a loja.');
        error.statusCode = 422;
        throw error;
      }
      updates.ESCSECAO_ID = Number(updates.ESCSECAO_ID);
      if (funcionarioColumns.has('ESCSUBSECAO_ID') && updates.ESCSUBSECAO_ID === undefined) {
        updates.ESCSUBSECAO_ID = null;
      }
    }

    if (updates.ESCSUBSECAO_ID !== undefined && updates.ESCSUBSECAO_ID !== null) {
      const secaoDestinoId = Number(updates.ESCSECAO_ID || secaoAtualId);
      const subsecoesMap = await listSubsecoesBySecaoIdsInConnection(connection, [secaoDestinoId], { includeInactive: true });
      const subsecao = (subsecoesMap.get(String(secaoDestinoId)) || []).find((item) => Number(item.ESCSUBSECAO_ID) === Number(updates.ESCSUBSECAO_ID));
      if (!subsecao) {
        const error = new Error('Subsecao informada nao encontrada para a secao do funcionario.');
        error.statusCode = 422;
        throw error;
      }
      updates.ESCSUBSECAO_ID = Number(updates.ESCSUBSECAO_ID);
    }
    const assignments = Object.keys(updates).map((field) => {
      if (field === 'DT_DEMISS') return `${field.toLowerCase()} = ${updates[field] ? `to_date(:${field}, 'YYYY-MM-DD')` : 'null'}`;
      return `${field.toLowerCase()} = :${field}`;
    }).join(', ');
    const updateBinds = { ...updates, escfuncId, lojaId: lojaCodigo };
    if (updates.DT_DEMISS === null) delete updateBinds.DT_DEMISS;
    const result = await connection.execute(
      `update sgn_esc_funcionario
       set ${assignments}
       where escfunc_id = :escfuncId
         and loja = :lojaId`,
      updateBinds,
      { autoCommit: false }
    );

    if (result.rowsAffected === 0) return null;

    const dataEvento = mesRef || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
    await escalaEventService.appendEvent(connection, {
      operacaoId: escalaEventService.createOperationId(), lojaId: lojaCodigo,
      mesRef: dataEvento, escfuncId,
      escsecaoId: Number(updates.ESCSECAO_ID || anterior.ESCSECAO_ID),
      actor, acao: updates.ESCSUBSECAO_ID !== undefined ? 'TRANSFERIR_SUBSECAO' : 'ATUALIZAR_FUNCIONARIO',
      origem: actor ? 'USUARIO' : 'SISTEMA', situacao: 'CADASTRO',
      detalhe: {
        chapa: anterior.CHAPA, vigencia: vigencia || null,
        anterior: { escsecaoId: anterior.ESCSECAO_ID, escsubsecaoId: anterior.ESCSUBSECAO_ID, brigadista: anterior.BRIGADISTA },
        novo: updates
      }
    });
    await connection.commit();

    const funcionarios = await listFuncionariosByLoja(lojaCodigo, { includeInactive: true });
    return funcionarios.find((funcionario) => Number(funcionario.ESCFUNC_ID) === Number(escfuncId)) || null;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

module.exports = {
  listLojas,
  listFuncionariosByLoja,
  listTransferDatesByLojaMes,
  listFuncionariosByLojas,
  listSecoesByLoja,
  listSecoesByLojas,
  listTurnosByLoja,
  listTurnosByLojas,
  createSecao,
  updateSecao,
  listSubsecoesBySecao,
  createSubsecao,
  updateSubsecao,
  deleteSubsecao,
  listAusenciasByLojaMes,
  listTiposDescanso,
  listHorariosPadrao,
  getAllowedProfileKeys,
  createTipoDescanso,
  createHorarioPadrao,
  updateTipoDescanso,
  updateHorarioPadrao,
  updateFuncionarioEscala,
  saveSecaoTurno,
  resolveLojaCodigo
};
