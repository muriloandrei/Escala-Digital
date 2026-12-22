const { withConnection, oracledb } = require('../db/oracle');
const catalogService = require('./catalogService');
const escalaEventService = require('./escalaEventService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { isPortariaSection } = require('../domain/portariaSection');
const { permiteEscala, statusPermiteEscalaSql } = require('../domain/employeeStatus');
const { activeSectionSql, isApprenticeManagementSection } = require('../domain/sectionRollout');
const { buildDiaAlteracoes } = require('../utils/scheduleDiff');
const { validateApprenticeShift } = require('../domain/shiftValidation');
const { validarCriticasEscopo } = require('../rules/escalaRules');
const { isIgnoredOfficializationDate, isRequiredOfficializationDate } = require('../domain/officializationDates');
const { previousMonth, projectFixedDays } = require('../domain/fixedCarry');

// O planejamento de novembro encerrou antecipadamente setembro e outubro de 2026.
const PRIMEIRO_MES_ABERTO = '2026-11-01';
const MES_FINALIZADO_SQL = `p.mes_ref < greatest(trunc(sysdate, 'MM'), date '${PRIMEIRO_MES_ABERTO}')`;

function pick(row, ...keys) {
  for (const key of keys) {
    if (row?.[key] !== undefined) return row[key];
  }
  return undefined;
}

function formatDateValue(value) {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return year + '-' + month + '-' + day;
  }
  return String(value || '').slice(0, 10);
}

function getMonthEndIso(mesRef) {
  return getOperationalPeriodIso(mesRef).fim;
}

function getOperationalPeriod(mesRef) {
  return getOperationalPeriodIso(mesRef);
}

function getHojeIso() {
  return formatDateValue(new Date());
}

function isDiaBloqueadoParaEdicao(value, hojeIso = getHojeIso()) {
  const dataIso = formatDateValue(value);
  return Boolean(dataIso) && dataIso < hojeIso;
}

function normalizeDiaComparavel(dia) {
  const programacao = String(dia?.programacao ?? dia?.PROGRAMACAO ?? 'TRB').trim().toUpperCase() || 'TRB';
  const descanso = programacao !== 'TRB';
  return {
    data: formatDateValue(dia?.data ?? dia?.DT),
    hrEnt1: descanso ? null : (dia?.hrEnt1 ?? dia?.HR_ENT1 ?? null),
    hrSai1: descanso ? null : (dia?.hrSai1 ?? dia?.HR_SAI1 ?? null),
    hrEnt2: descanso ? null : (dia?.hrEnt2 ?? dia?.HR_ENT2 ?? null),
    hrSai2: descanso ? null : (dia?.hrSai2 ?? dia?.HR_SAI2 ?? null),
    jornadaMinutos: descanso ? null : (dia?.jornadaMinutos ?? dia?.JORNADA_MINUTOS ?? null),
    intervaloMinutos: descanso ? null : (dia?.intervaloMinutos ?? dia?.INTERVALO_MINUTOS ?? null),
    programacao
  };
}

function diasSaoIguais(a, b) {
  const left = normalizeDiaComparavel(a);
  const right = normalizeDiaComparavel(b);
  return left.hrEnt1 === right.hrEnt1
    && left.hrSai1 === right.hrSai1
    && left.hrEnt2 === right.hrEnt2
    && left.hrSai2 === right.hrSai2
    && Number(left.jornadaMinutos || 0) === Number(right.jornadaMinutos || 0)
    && Number(left.intervaloMinutos || 0) === Number(right.intervaloMinutos || 0)
    && left.programacao === right.programacao;
}

// Dia passado em que so o horario de trabalho muda (continua TRB): ajuste de horario
// liberado no mes vigente; folga/trabalho e remocao seguem restritos a RH/ADMIN.
function isAjusteSomenteHorarioTrabalho(diaAtual, diaNovo) {
  if (!diaAtual || !diaNovo) return false;
  return normalizeDiaComparavel(diaAtual).programacao === 'TRB' && normalizeDiaComparavel(diaNovo).programacao === 'TRB';
}

function getAlteracoesDiasBloqueados(diasAtuais = [], diasNovos = [], hojeIso = getHojeIso(), { permitirSomenteHorario = false } = {}) {
  const novosPorData = new Map((diasNovos || []).map((dia) => [normalizeDiaComparavel(dia).data, dia]));
  const alteracoes = [];

  for (const diaAtual of diasAtuais || []) {
    const data = formatDateValue(pick(diaAtual, 'DT', 'dt') || diaAtual.data);
    if (!isDiaBloqueadoParaEdicao(data, hojeIso)) continue;
    const diaNovo = novosPorData.get(data);
    if (diaNovo && diasSaoIguais(diaAtual, diaNovo)) continue;
    if (permitirSomenteHorario && isAjusteSomenteHorarioTrabalho(diaAtual, diaNovo)) continue;
    alteracoes.push(data);
  }

  return alteracoes;
}

function assertSemAlteracaoEmDiasBloqueados(diasAtuais = [], diasNovos = [], hojeIso = getHojeIso(), opcoes = {}) {
  const alteracoes = getAlteracoesDiasBloqueados(diasAtuais, diasNovos, hojeIso, opcoes);
  if (!alteracoes.length) return;
  const error = new Error(`Dias ja passados nao podem ser alterados manualmente: ${alteracoes.join(', ')}.`);
  error.statusCode = 422;
  error.details = alteracoes;
  throw error;
}

function assertSemNovaProgramacaoAposDemissao(diasNovos = [], diasAtuais = [], demissao) {
  const dataDemissao = formatDateValue(demissao);
  if (!dataDemissao) return;
  const atuaisPorData = new Map(diasAtuais.map((dia) => [normalizeDiaComparavel(dia).data, dia]));
  const alterados = diasNovos.filter((dia) => {
    const data = normalizeDiaComparavel(dia).data;
    const anterior = atuaisPorData.get(data);
    return data > dataDemissao && (!anterior || !diasSaoIguais(dia, anterior));
  });
  if (!alterados.length) return;
  const error = new Error(`Nao e permitido programar dias apos a demissao registrada no RM (${dataDemissao}).`);
  error.statusCode = 422;
  error.details = alterados.map((dia) => normalizeDiaComparavel(dia).data);
  throw error;
}

// Dias antes da admissao registrada no RM nao entram na distribuicao: nao se cria nem
// se altera programacao nesse intervalo (dias ja gravados e inalterados sao preservados).
function assertSemNovaProgramacaoAntesAdmissao(diasNovos = [], diasAtuais = [], admissao) {
  const dataAdmissao = formatDateValue(admissao);
  if (!dataAdmissao) return;
  const atuaisPorData = new Map(diasAtuais.map((dia) => [normalizeDiaComparavel(dia).data, dia]));
  const alterados = diasNovos.filter((dia) => {
    const data = normalizeDiaComparavel(dia).data;
    const anterior = atuaisPorData.get(data);
    return data && data < dataAdmissao && (!anterior || !diasSaoIguais(dia, anterior));
  });
  if (!alterados.length) return;
  const error = new Error(`Nao e permitido programar dias antes da admissao registrada no RM (${dataAdmissao}).`);
  error.statusCode = 422;
  error.details = alterados.map((dia) => normalizeDiaComparavel(dia).data);
  throw error;
}

function assertSemDiasFuturosParaInativo(dias = [], status, hojeIso = getHojeIso()) {
  if (permiteEscala(status)) return;
  const futuros = dias.map((dia) => normalizeDiaComparavel(dia).data).filter((data) => data >= hojeIso);
  if (!futuros.length) return;
  const error = new Error('Funcionario inativo no RM nao pode receber programacao de hoje em diante.');
  error.statusCode = 422;
  error.details = futuros;
  throw error;
}

function assertPreservaDatasEscala(diasAtuais = [], diasNovos = [], datasAdicionaisPermitidas = [], datasRemovidasPermitidas = []) {
  const datasNovas = (diasNovos || []).map((dia) => normalizeDiaComparavel(dia).data);
  if (datasNovas.some((data) => !/^\d{4}-\d{2}-\d{2}$/.test(data)) || new Set(datasNovas).size !== datasNovas.length) {
    const error = new Error('O rascunho contem datas invalidas ou repetidas. Recarregue a escala antes de salvar.');
    error.statusCode = 422;
    throw error;
  }
  if (!diasAtuais?.length) return;
  const datasAtuais = diasAtuais.map((dia) => normalizeDiaComparavel(dia).data);
  if (new Set(datasAtuais).size !== datasAtuais.length) {
    const error = new Error('A escala gravada contem datas repetidas. Corrija o cadastro antes de salvar uma nova revisao.');
    error.statusCode = 422;
    throw error;
  }
  const atuais = new Set(datasAtuais);
  const novas = new Set(datasNovas);
  const removiveis = new Set(datasRemovidasPermitidas);
  const faltantes = [...atuais].filter((data) => !novas.has(data) && !removiveis.has(data));
  const permitidas = new Set(datasAdicionaisPermitidas);
  const extras = [...novas].filter((data) => !atuais.has(data) && !permitidas.has(data));
  if (!faltantes.length && !extras.length) return;
  const error = new Error('O rascunho nao contem os mesmos dias da escala gravada. Recarregue antes de salvar para nao perder programacoes.');
  error.statusCode = 422;
  error.details = { faltantes, extras };
  throw error;
}

function assertSemDiasBloqueadosEmNovaEscala(dias = [], hojeIso = getHojeIso()) {
  const bloqueados = [...new Set((dias || [])
    .map((dia) => normalizeDiaComparavel(dia).data)
    .filter((data) => isDiaBloqueadoParaEdicao(data, hojeIso)))];
  if (!bloqueados.length) return;
  const error = new Error(`Nova escala do mes vigente nao pode alterar dias anteriores. Dias bloqueados recebidos: ${bloqueados.join(', ')}.`);
  error.statusCode = 422;
  error.details = bloqueados;
  throw error;
}

async function getTableColumns(connection, tableName) {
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
    { tableName },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return new Set(result.rows.map((row) => pick(row, 'COLUMN_NAME', 'column_name')));
}

async function getTableColumnDetails(connection, tableName) {
  const result = await connection.execute(
    `select column_name, data_type, data_precision, data_scale, nullable
     from user_tab_columns
     where table_name = :tableName
     union
     select column_name, data_type, data_precision, data_scale, nullable
     from all_tab_columns
     where table_name = :tableName
       and owner in (user, sys_context('USERENV', 'CURRENT_SCHEMA'))
     union
     select c.column_name, c.data_type, c.data_precision, c.data_scale, c.nullable
     from all_synonyms s
     join all_tab_columns c
       on c.owner = s.table_owner
      and c.table_name = s.table_name
     where s.synonym_name = :tableName
       and s.owner in (user, 'PUBLIC')`,
    { tableName },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const details = new Map();
  for (const row of result.rows || []) {
    const column = pick(row, 'COLUMN_NAME', 'column_name');
    if (!column || details.has(column)) continue;
    details.set(column, {
      dataType: pick(row, 'DATA_TYPE', 'data_type'),
      dataPrecision: pick(row, 'DATA_PRECISION', 'data_precision'),
      dataScale: pick(row, 'DATA_SCALE', 'data_scale'),
      nullable: pick(row, 'NULLABLE', 'nullable')
    });
  }
  return details;
}

function normalizeNumberForColumn(columnDetails, tableName, columnName, value) {
  if (value === null || value === undefined || value === '') return null;
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) {
    const error = new Error(`Valor invalido para ${tableName}.${columnName}: ${value}.`);
    error.statusCode = 422;
    throw error;
  }
  const details = columnDetails.get(columnName);
  const precision = Number(details?.dataPrecision || 0);
  const scale = Number(details?.dataScale || 0);
  if (String(details?.dataType || '').toUpperCase() === 'NUMBER' && precision > 0) {
    const integerDigits = String(Math.trunc(Math.abs(numberValue))).length;
    const maxIntegerDigits = Math.max(1, precision - Math.max(scale, 0));
    if (integerDigits > maxIntegerDigits) {
      const error = new Error(`Valor ${numberValue} excede a precisao da coluna ${tableName}.${columnName}. Rode a migration 20260917_widen_prog_numeric_columns.sql no Oracle.`);
      error.statusCode = 422;
      error.details = [{ table: tableName, column: columnName, value: numberValue, precision, scale }];
      throw error;
    }
  }
  return numberValue;
}

async function getAuditJoinSql(connection, programAlias = 'p') {
  const columns = await getTableColumns(connection, 'SGN_ESC_AUDITORIA');
  const referenceColumn = ['REFERENCIA_ID', 'ESCPROG_ID', 'ENTIDADE_ID'].find((column) => columns.has(column));
  if (!referenceColumn || !columns.has('DT_HR_INCL')) {
    return {
      selectSql: `'Sistema' as modificado_por,`,
      joinSql: ''
    };
  }

  const auditUserExpr = columns.has('NOME_USUARIO')
    ? 'a.nome_usuario'
    : columns.has('LOGIN')
      ? 'a.login'
      : columns.has('USUARIO')
        ? 'a.usuario'
        : columns.has('USUARIO_LOGIN')
          ? 'a.usuario_login'
          : 'cast(null as varchar2(100))';

  const auditUserSelect = columns.has('USUARIO_ID') ? 'a.usuario_id,' : 'cast(null as number) as usuario_id,';
  const entityFilter = columns.has('ENTIDADE') ? "where upper(a.entidade) = 'ESCALA'" : '';

  return {
    selectSql: `nvl(max(coalesce(au.modificador, u.nome, u.login)) keep (dense_rank last order by au.dt_hr_incl nulls first), 'Sistema') as modificado_por,`,
    joinSql: `
       left join (
         select
            a.${referenceColumn.toLowerCase()} as escprog_id,
            ${auditUserSelect}
            ${auditUserExpr} as modificador,
            a.dt_hr_incl,
            row_number() over (partition by a.${referenceColumn.toLowerCase()} order by a.dt_hr_incl desc) as rn
         from sgn_esc_auditoria a
         ${entityFilter}
       ) au on au.escprog_id = ${programAlias}.escprog_id and au.rn = 1
       left join sgn_esc_usuario u on u.usuario_id = au.usuario_id`
  };
}

function getFirstAuditColumn(columns, names = []) {
  return names.find((name) => columns.has(name)) || null;
}

function getAuditSelectExpr(columns, names = [], alias, fallback = 'cast(null as varchar2(100))') {
  const column = getFirstAuditColumn(columns, names);
  return `${column ? `a.${column.toLowerCase()}` : fallback} as ${alias}`;
}

function getAuditTextSelectExpr(columns, columnDetails, names = [], alias, fallback = 'cast(null as varchar2(100))') {
  const column = getFirstAuditColumn(columns, names);
  if (!column) return `${fallback} as ${alias}`;
  const columnSql = `a.${column.toLowerCase()}`;
  const dataType = getAuditColumnDataType(columnDetails, column);
  if (dataType.includes('CLOB')) return `dbms_lob.substr(${columnSql}, 1000, 1) as ${alias}`;
  return `${columnSql} as ${alias}`;
}

function getAuditColumnDataType(columnDetails, column) {
  return String(columnDetails?.get?.(column)?.dataType || '').toUpperCase();
}

function isAuditDateColumn(columnDetails, column) {
  const dataType = getAuditColumnDataType(columnDetails, column);
  return dataType.includes('DATE') || dataType.includes('TIMESTAMP');
}

function isAuditNumberColumn(columnDetails, column) {
  return getAuditColumnDataType(columnDetails, column).includes('NUMBER');
}

function addHistoricoLojaFilter({ filters, binds, columnDetails, lojaColumn, lojaId, lojasPermitidas }) {
  if (!lojaColumn) return;
  const columnSql = `a.${lojaColumn.toLowerCase()}`;
  const numericColumn = isAuditNumberColumn(columnDetails, lojaColumn);

  if (lojaId) {
    if (numericColumn) {
      binds.lojaId = Number(lojaId);
      filters.push(`${columnSql} = :lojaId`);
    } else {
      binds.lojaIdText = String(lojaId);
      filters.push(`to_char(${columnSql}) = :lojaIdText`);
    }
    return;
  }

  if (!Array.isArray(lojasPermitidas)) return;
  const lojasUnicas = [...new Set(lojasPermitidas.map(Number).filter(Boolean))];
  if (lojasUnicas.length === 0) {
    filters.push('1 = 0');
    return;
  }

  lojasUnicas.forEach((loja, index) => {
    binds['loja' + index] = numericColumn ? loja : String(loja);
  });
  const bindList = lojasUnicas.map((_, index) => ':loja' + index).join(', ');
  filters.push(`${numericColumn ? columnSql : `to_char(${columnSql})`} in (${bindList})`);
}

function addHistoricoMesRefFilter({ filters, binds, columnDetails, mesRefColumn, mesRef }) {
  if (!mesRef || !mesRefColumn) return;
  const columnSql = `a.${mesRefColumn.toLowerCase()}`;
  binds.mesRef = mesRef;
  if (isAuditDateColumn(columnDetails, mesRefColumn)) {
    filters.push(`trunc(${columnSql}) = to_date(:mesRef, 'YYYY-MM-DD')`);
  } else {
    filters.push(`substr(to_char(${columnSql}), 1, 10) = :mesRef`);
  }
}

function isRecoverableHistoricoError(error) {
  const errorNum = Number(error?.errorNum);
  const recoverableErrorNums = new Set([904, 932, 942, 1008, 1722, 1843, 1858, 1861, 22835]);
  const recoverableCodes = new Set(['ORA-00904', 'ORA-00932', 'ORA-00942', 'ORA-01008', 'ORA-01722', 'ORA-01843', 'ORA-01858', 'ORA-01861', 'ORA-22835']);
  return recoverableErrorNums.has(errorNum) || recoverableCodes.has(error?.code);
}

function normalizeHistoricoValue(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'object') return String(value);
  return value;
}

function normalizeHistoricoRows(rows = []) {
  return rows.map((row) => Object.fromEntries(
    Object.entries(row || {}).map(([key, value]) => [key, normalizeHistoricoValue(value)])
  ));
}

function buildHistoricoAuditoriaQuery(columns, { lojaId = null, mesRef = null, lojasPermitidas = [] } = {}, columnDetails = new Map()) {
  const binds = {};
  const filters = [];
  const auditoriaIdColumn = getFirstAuditColumn(columns, ['AUDITORIA_ID', 'ESCAUDITORIA_ID', 'ID']);
  const lojaColumn = getFirstAuditColumn(columns, ['LOJA']);
  const mesRefColumn = getFirstAuditColumn(columns, ['MES_REF']);
  const dtColumn = getFirstAuditColumn(columns, ['DT_HR_INCL', 'CRIADO_EM', 'DATA_HORA']);

  addHistoricoLojaFilter({ filters, binds, columnDetails, lojaColumn, lojaId, lojasPermitidas });
  addHistoricoMesRefFilter({ filters, binds, columnDetails, mesRefColumn, mesRef });

  const whereSql = filters.length ? `where ${filters.join(' and ')}` : '';
  const orderSql = [
    dtColumn ? `a.${dtColumn.toLowerCase()} asc` : null,
    auditoriaIdColumn ? `a.${auditoriaIdColumn.toLowerCase()} asc` : null
  ].filter(Boolean).join(', ') || '1';

  return {
    binds,
    sql: `select
            ${getAuditSelectExpr(columns, ['AUDITORIA_ID', 'ESCAUDITORIA_ID', 'ID'], 'auditoria_id', 'cast(null as number)')},
            ${getAuditSelectExpr(columns, ['USUARIO_ID'], 'usuario_id', 'cast(null as number)')},
            ${getAuditSelectExpr(columns, ['LOGIN', 'USUARIO', 'USUARIO_LOGIN'], 'login')},
            ${getAuditSelectExpr(columns, ['NOME_USUARIO', 'LOGIN', 'USUARIO', 'USUARIO_LOGIN'], 'nome_usuario')},
            ${getAuditSelectExpr(columns, ['PERFIL'], 'perfil')},
            ${getAuditSelectExpr(columns, ['ACAO', 'TIPO_ACAO'], 'acao')},
            ${getAuditSelectExpr(columns, ['ENTIDADE', 'OBJETO'], 'entidade')},
            ${getAuditSelectExpr(columns, ['ENTIDADE_ID', 'REFERENCIA_ID', 'ESCPROG_ID'], 'entidade_id', 'cast(null as number)')},
            ${getAuditSelectExpr(columns, ['LOJA'], 'loja', 'cast(null as number)')},
            ${getAuditSelectExpr(columns, ['MES_REF'], 'mes_ref', 'cast(null as date)')},
            ${getAuditSelectExpr(columns, ['REVISAO'], 'revisao', 'cast(null as number)')},
            ${getAuditTextSelectExpr(columns, columnDetails, ['DETALHE', 'DESCRICAO', 'OBSERVACAO'], 'detalhe', "cast(null as varchar2(1000))")},
            ${getAuditSelectExpr(columns, ['DT_HR_INCL', 'CRIADO_EM', 'DATA_HORA'], 'dt_hr_incl', 'cast(null as date)')}
          from sgn_esc_auditoria a
          ${whereSql}
          order by ${orderSql}`
  };
}

async function getFuncionarioEscala(connection, escfuncId) {
  const result = await connection.execute(
    `select escfunc_id, loja, chapa, escsecao_id, escfuncao_id, status
     from sgn_esc_funcionario
     where escfunc_id = :escfuncId`,
    { escfuncId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    ESCFUNC_ID: pick(row, 'ESCFUNC_ID', 'escfunc_id'),
    LOJA: pick(row, 'LOJA', 'loja'),
    CHAPA: pick(row, 'CHAPA', 'chapa'),
    ESCSECAO_ID: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
    ESCFUNCAO_ID: pick(row, 'ESCFUNCAO_ID', 'escfuncao_id'),
    STATUS: pick(row, 'STATUS', 'status') || 'A'
  };
}

function normalizeHorario(value, fallback) {
  const text = String(value || '').trim();
  return text || fallback;
}

function normalizeDiaBind(escprogId, dia) {
  const programacao = String(dia.programacao || '').trim().toUpperCase() || 'TRB';
  const descanso = programacao !== 'TRB';
  const fallback = descanso ? programacao : '00:00';

  return {
    escprogId,
    dt: dia.data,
    hrEnt1: normalizeHorario(dia.hrEnt1, fallback),
    hrSai1: normalizeHorario(dia.hrSai1, fallback),
    hrEnt2: normalizeHorario(dia.hrEnt2, fallback),
    hrSai2: normalizeHorario(dia.hrSai2, fallback),
    jornadaMinutos: dia.jornadaMinutos == null ? null : Number(dia.jornadaMinutos),
    intervaloMinutos: dia.intervaloMinutos == null ? null : Number(dia.intervaloMinutos),
    programacao
  };
}

function getMesStatus(mesRef, revisao = 1, hoje = new Date()) {
  const ref = new Date(`${formatDateValue(mesRef)}T00:00:00`);
  const inicioMesAtual = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  if (formatDateValue(mesRef) < PRIMEIRO_MES_ABERTO) return 'FINALIZADA';
  // Competencia cujo periodo operacional passa da virada do mes (dezembro vai ate
  // 03/01) continua em andamento ate o fim do periodo, e nao finalizada.
  const hojeIso = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
  if (ref < inicioMesAtual && getOperationalPeriodIso(formatDateValue(mesRef)).fim < hojeIso) return 'FINALIZADA';
  if (ref > inicioMesAtual) return 'AGENDADA';
  return Number(revisao) > 0 ? 'MODIFICADA' : 'ATIVA';
}

function normalizarAusenciaSigla(motivo) {
  const text = String(motivo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (text === 'fer' || text.includes('ferias')) return 'FER';
  if (text === 'afa' || text.includes('afast')) return 'AFA';
  return 'F';
}

function ausenciaCobreDia(ausencia, dataIso) {
  const inicio = formatDateValue(pick(ausencia, 'DT_INIC', 'dt_inic'));
  const fim = formatDateValue(pick(ausencia, 'DT_FIM', 'dt_fim') || inicio);
  return Boolean(inicio && fim && inicio <= dataIso && fim >= dataIso);
}

function criarIndiceAusencias(ausencias = []) {
  const map = new Map();
  (ausencias || []).forEach((ausencia) => {
    [
      pick(ausencia, 'ESCFUNC_ID', 'escfunc_id'),
      pick(ausencia, 'CHAPA', 'chapa')
    ].map((value) => String(value || '').trim()).filter(Boolean).forEach((key) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(ausencia);
    });
  });
  return map;
}

function encontrarAusenciaFuncionario(indiceAusencias, row, dataIso) {
  const keys = [
    pick(row, 'ESCFUNC_ID', 'escfunc_id'),
    pick(row, 'CHAPA', 'chapa')
  ].map((value) => String(value || '').trim()).filter(Boolean);
  for (const key of keys) {
    const ausencia = (indiceAusencias.get(key) || []).find((item) => ausenciaCobreDia(item, dataIso));
    if (ausencia) return ausencia;
  }
  return null;
}

function projetarDiasAusentes(rows, funcionarios, ausencias, inicio, fim) {
  const indice = criarIndiceAusencias(ausencias);
  const existentes = new Set(rows
    .filter((row) => pick(row, 'DT', 'dt'))
    .map((row) => `${pick(row, 'ESCFUNC_ID', 'escfunc_id')}|${formatDateValue(pick(row, 'DT', 'dt'))}`));
  const projetados = [];
  const datas = [];
  const atual = new Date(`${inicio}T00:00:00Z`);
  const ultima = new Date(`${fim}T00:00:00Z`);
  while (atual <= ultima && datas.length < 42) {
    datas.push(atual.toISOString().slice(0, 10));
    atual.setUTCDate(atual.getUTCDate() + 1);
  }
  for (const funcionario of funcionarios) {
    if (!permiteEscala(pick(funcionario, 'STATUS', 'status'))) continue;
    const escfuncId = pick(funcionario, 'ESCFUNC_ID', 'escfunc_id');
    const admissao = formatDateValue(pick(funcionario, 'DT_ADMISS', 'dt_admiss'));
    const demissao = formatDateValue(pick(funcionario, 'DT_DEMISS', 'dt_demiss'));
    for (const data of datas) {
      if ((admissao && data < admissao) || (demissao && data > demissao)
        || existentes.has(`${escfuncId}|${data}`)) continue;
      const ausencia = encontrarAusenciaFuncionario(indice, funcionario, data);
      if (!ausencia) continue;
      const motivo = pick(ausencia, 'MOTIVO', 'motivo') || 'Ausencia';
      const sigla = normalizarAusenciaSigla(motivo);
      projetados.push({
        ESCFUNC_ID: escfuncId,
        CHAPA: pick(funcionario, 'CHAPA', 'chapa'),
        NOME: pick(funcionario, 'NOME', 'nome'),
        ESCSECAO_ID: pick(funcionario, 'ESCSECAO_ID', 'escsecao_id'),
        COD_SECAO: pick(funcionario, 'COD_SECAO', 'cod_secao'),
        SECAO_DESCR: pick(funcionario, 'SECAO_DESCR', 'secao_descr'),
        ESCSUBSECAO_ID: pick(funcionario, 'ESCSUBSECAO_ID', 'escsubsecao_id'),
        SUBSECAO_DESCR: pick(funcionario, 'SUBSECAO_DESCR', 'subsecao_descr'),
        ESCFUNCAO_ID: pick(funcionario, 'ESCFUNCAO_ID', 'escfuncao_id'),
        FUNCAO_DESCR: pick(funcionario, 'FUNCAO_DESCR', 'funcao_descr'),
        FUNCIONARIO_STATUS: pick(funcionario, 'STATUS', 'status'),
        DT_DEMISS: pick(funcionario, 'DT_DEMISS', 'dt_demiss'),
        DT: data,
        PROGRAMACAO: sigla,
        HR_ENT1: sigla,
        HR_SAI1: sigla,
        HR_ENT2: sigla,
        HR_SAI2: sigla,
        AUSENCIA_OBRIGATORIA: 1,
        AUSENCIA_PROJETADA: 1,
        MOTIVO_AUSENCIA: motivo
      });
      existentes.add(`${escfuncId}|${data}`);
    }
  }
  return projetados;
}

async function listAusenciasEscalaMensalComConnection(connection, { lojaId, inicio, fim }) {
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
      order by a.dt_inic, a.chapa`,
    { lojaId: Number(lojaId), inicio, fim },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return result.rows || [];
}

function isMesFinalizado(mesRef) {
  return getMesStatus(mesRef, 1) === 'FINALIZADA';
}

function podeEditarRetroativamente(actor) {
  return actor?.perfil === 'ADMIN';
}

function podeRetificarRetroativamente(actor, acao) {
  return podeEditarRetroativamente(actor) || (actor?.perfil === 'RH' && [
    'EDITAR_ESCALA_FUNCIONARIO', 'EDITAR_DIA_ESCALA', 'EDITAR_DIA_FIXO', 'REMOVER_DIA_FIXO',
    'LIMPAR_HORARIOS_FIXOS_SECAO', 'EDITAR_ESCALA_V2'
  ].includes(acao));
}

// Status da nova pendencia RM de um funcionario na oficializacao (escopo v2, 4.3):
// - INCERTO aberto do funcionario na competencia: AGUARD_RECONCILIACAO (nao envia ate a consulta ao RM);
// - ultimo envio ja aplicado (ENVIADO ou SEM_IMPACTO_RM) e nenhum dia mudou de tipo: SEM_IMPACTO_RM
//   (so horario mudou; o RM recebe apenas folgas, nada a enviar);
// - nos demais casos: PENDENTE.
const STATUS_AGUARD_RECONCILIACAO = 'AGUARD_RECONCILIACAO';
// Envios ao RM confirmados antes desta data gravaram folgas com CONSEXTRAINTER = 1 (ou mantiveram
// as que ja tinham 1). Reoficializar quem so tem esses envios volta a enviar, para o RM corrigir
// as folgas para 0, mesmo que nenhum dia tenha mudado de tipo.
const RM_CONSEXTRAINTER_ZERO_DESDE = '2026-12-19 00:00:00';
async function statusNovaPendenciaRm(connection, { lojaId, mesRef, escfuncId, revisao }) {
  const historico = await connection.execute(
    `select envio_id, revisao, status, to_char(dt_hr_alter, 'YYYY-MM-DD HH24:MI:SS') as dt_hr_alter from sgn_esc_rm_envio
      where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escfunc_id = :escfuncId
        and revisao < :revisao
      order by envio_id desc`,
    { lojaId, mesRef, escfuncId, revisao }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const envios = historico.rows || [];
  if (envios.some((envio) => pick(envio, 'STATUS', 'status') === 'INCERTO')) return STATUS_AGUARD_RECONCILIACAO;
  const ultimo = envios[0];
  if (!ultimo || !['ENVIADO', 'SEM_IMPACTO_RM'].includes(pick(ultimo, 'STATUS', 'status'))) return 'PENDENTE';
  const ultimoEnviado = envios.find((envio) => pick(envio, 'STATUS', 'status') === 'ENVIADO');
  if (!ultimoEnviado || String(pick(ultimoEnviado, 'DT_HR_ALTER', 'dt_hr_alter') || '') < RM_CONSEXTRAINTER_ZERO_DESDE) {
    return 'PENDENTE';
  }
  const revisaoEnviada = Number(pick(ultimo, 'REVISAO', 'revisao'));
  const dias = await connection.execute(
    `select p.revisao, to_char(d.dt, 'YYYY-MM-DD') as dt, d.programacao
       from sgn_esc_prog p join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
      where p.loja = :lojaId and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and p.escfunc_id = :escfuncId
        and p.revisao in (:revisaoEnviada, :revisao)`,
    { lojaId, mesRef, escfuncId, revisaoEnviada, revisao }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const tipos = new Map([[revisaoEnviada, new Map()], [revisao, new Map()]]);
  for (const row of dias.rows || []) {
    tipos.get(Number(pick(row, 'REVISAO', 'revisao')))?.set(String(pick(row, 'DT', 'dt')),
      String(pick(row, 'PROGRAMACAO', 'programacao') || '').trim().toUpperCase());
  }
  const enviada = tipos.get(revisaoEnviada);
  const nova = tipos.get(revisao);
  if (!enviada.size || enviada.size !== nova.size) return 'PENDENTE';
  for (const [data, tipo] of nova) if (enviada.get(data) !== tipo) return 'PENDENTE';
  return 'SEM_IMPACTO_RM';
}

function isUniqueConstraintError(error) {
  return error?.errorNum === 1 || error?.code === 'ORA-00001';
}

function isPrecisionConstraintError(error) {
  return error?.errorNum === 1438 || error?.code === 'ORA-01438';
}

function normalizeOracleSaveError(error) {
  if (isUniqueConstraintError(error)) {
    const normalized = new Error('Ja existe programacao gravada para um funcionario nesta loja, mes e revisao. Recarregue as escalas e tente salvar novamente.');
    normalized.statusCode = 409;
    normalized.cause = error;
    return normalized;
  }
  if (isPrecisionConstraintError(error)) {
    const normalized = new Error('Uma coluna numerica da escala excedeu a precisao permitida no Oracle. Rode a migration 20260917_widen_prog_numeric_columns.sql e tente gerar novamente.');
    normalized.statusCode = 422;
    normalized.cause = error;
    return normalized;
  }
  return error;
}

function isMissingObjectError(error) {
  return error?.errorNum === 942 || error?.code === 'ORA-00942' || error?.errorNum === 2289 || error?.code === 'ORA-02289';
}

function assertUniqueFuncionarios(funcionarios = []) {
  const seen = new Set();
  const duplicates = new Set();
  for (const funcionario of funcionarios) {
    const escfuncId = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID || 0);
    if (!escfuncId) continue;
    if (seen.has(escfuncId)) duplicates.add(escfuncId);
    seen.add(escfuncId);
  }
  if (duplicates.size > 0) {
    const error = new Error('A escala possui funcionario duplicado no mesmo lote. Revise a distribuicao antes de salvar.');
    error.statusCode = 422;
    error.details = [...duplicates].map((escfuncId) => `ESCFUNC_ID ${escfuncId}`);
    throw error;
  }
}

function assertRevisaoBase(funcionario, revisaoAtual) {
  if (funcionario.revisaoBase === undefined) {
    const error = new Error(`Revisao base do funcionario ${funcionario.chapa || funcionario.escfuncId} nao informada. Recarregue a escala antes de salvar.`);
    error.statusCode = 409;
    throw error;
  }
  if (Number(funcionario.revisaoBase) === revisaoAtual) return;
  const error = new Error(`A escala do funcionario ${funcionario.chapa || funcionario.escfuncId} mudou em outra sessao. Recarregue antes de salvar.`);
  error.statusCode = 409;
  throw error;
}

function buildEscalaSnapshots(rows = []) {
  const snapshots = {};
  for (const row of rows) {
    const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
    if (!snapshots[id]) snapshots[id] = { revisao: Number(pick(row, 'REVISAO', 'revisao')), dias: [] };
    if (pick(row, 'DT', 'dt')) snapshots[id].dias.push(normalizeDiaComparavel(row));
  }
  return snapshots;
}

function buildFixoSnapshots(rows = []) {
  const snapshots = {};
  for (const row of rows) {
    const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
    if (!snapshots[id]) snapshots[id] = [];
    snapshots[id].push({
      data: formatDateValue(pick(row, 'DT', 'dt')),
      programacao: pick(row, 'PROGRAMACAO', 'programacao'),
      hrEnt1: pick(row, 'HR_ENT1', 'hr_ent1'),
      hrSai1: pick(row, 'HR_SAI1', 'hr_sai1'),
      hrEnt2: pick(row, 'HR_ENT2', 'hr_ent2'),
      hrSai2: pick(row, 'HR_SAI2', 'hr_sai2'),
      jornadaMinutos: pick(row, 'JORNADA_MINUTOS', 'jornada_minutos') || null,
      intervaloMinutos: pick(row, 'INTERVALO_MINUTOS', 'intervalo_minutos') || null,
      justificativa: pick(row, 'JUSTIFICATIVA', 'justificativa') || null
    });
  }
  return snapshots;
}

function assertFixoSnapshot(esperado, atual, funcionario) {
  if (JSON.stringify(esperado || []) === JSON.stringify(atual || [])) return;
  const id = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
  const error = new Error(`Folgas ou horarios fixos do funcionario ${funcionario.chapa || id} mudaram durante a geracao. Recarregue e tente novamente.`);
  error.statusCode = 409;
  throw error;
}

function situacaoDaAlteracao(atual, oficializadaNova = 0) {
  if (Number(oficializadaNova) === 1) return 'OFICIALIZADA';
  if (!atual) return 'CRIACAO';
  return Number(pick(atual.header, 'OFICIALIZADA', 'oficializada') || 0) === 1
    ? 'POS_OFICIALIZACAO' : 'RASCUNHO';
}

async function lockFuncionariosEscala(connection, lojaId, funcionarios, situacoes = null) {
  const ids = [...new Set(funcionarios.map((funcionario) => Number(funcionario.escfuncId || funcionario.ESCFUNC_ID)).filter(Boolean))].sort((a, b) => a - b);
  const demissoes = new Map();
  // Admissoes acompanham o mapa de demissoes para as mesmas validacoes de vinculo.
  demissoes.admissoes = new Map();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const lote = ids.slice(offset, offset + 500);
    const binds = { lojaId };
    const placeholders = lote.map((id, index) => {
      binds[`id${index}`] = id;
      return `:id${index}`;
    });
    const result = await connection.execute(
      `select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario
        where loja = :lojaId and escfunc_id in (${placeholders.join(', ')})
        order by escfunc_id for update wait 5`,
      binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    if (result.rows.length !== lote.length) {
      const error = new Error('Um ou mais funcionarios nao foram encontrados para a loja. Recarregue a escala.');
      error.statusCode = 409;
      throw error;
    }
    result.rows.forEach((row) => {
      const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
      demissoes.set(id, pick(row, 'DT_DEMISS', 'dt_demiss'));
      demissoes.admissoes.set(id, pick(row, 'DT_ADMISS', 'dt_admiss'));
      if (situacoes) situacoes.set(id, pick(row, 'STATUS', 'status') || 'A');
    });
  }
  return demissoes;
}

function assertEscalaSnapshot(snapshot, atual, funcionario) {
  if (snapshot === undefined) return;
  const atualComparavel = atual ? {
    revisao: Number(atual.revisao),
    dias: atual.dias.map(normalizeDiaComparavel)
  } : null;
  const esperado = snapshot || null;
  if (JSON.stringify(esperado) === JSON.stringify(atualComparavel)) return;
  const error = new Error(`A escala do funcionario ${funcionario.chapa || funcionario.escfuncId} mudou durante a geracao. Recarregue e tente novamente.`);
  error.statusCode = 409;
  throw error;
}

// Funcionario cuja escala ja foi oficializada na competencia: alguma revisao ativa
// oficializada ou com envio ao RM. Continua valendo enquanto a escala aguarda
// reoficializacao, para que a folga nao fique livre depois de uma edicao.
async function funcionarioJaOficializadoNaCompetencia(connection, { lojaId, mesRef, escfuncId }) {
  if (!escfuncId) return false;
  const ativaSql = await getAtivaSql(connection, 'px');
  const result = await connection.execute(
    `select case
              when exists (
                select 1 from sgn_esc_prog px
                 where px.loja = :lojaId and px.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
                   and px.escfunc_id = :escfuncId and ${ativaSql} and nvl(px.oficializada, 0) = 1)
                or exists (
                select 1 from sgn_esc_rm_envio e
                  join sgn_esc_prog px on px.loja = e.loja and px.mes_ref = e.mes_ref
                   and px.escfunc_id = e.escfunc_id and px.revisao = e.revisao and ${ativaSql}
                 where e.loja = :lojaId and e.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
                   and e.escfunc_id = :escfuncId)
              then 1 else 0 end as ja_oficializada
       from dual`,
    { lojaId: Number(lojaId), mesRef: formatDateValue(mesRef), escfuncId: Number(escfuncId) },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return Number(pick(result.rows?.[0], 'JA_OFICIALIZADA', 'ja_oficializada') || 0) === 1;
}

// Sem RH/ADMIN, escala ja oficializada de mes passado ou vigente aceita apenas troca
// de horario: nenhum dia muda de tipo (TRB, F, FDO, FDX...) nem e removido.
function apenasHorarioDeTrabalho(anteriores = [], novos = [], alteracoes = []) {
  const tipo = (dia) => String(dia?.programacao ?? dia?.PROGRAMACAO ?? '').trim().toUpperCase();
  const datasNovas = new Set(novos.map((dia) => formatDateValue(dia?.data ?? dia?.DT)).filter(Boolean));
  const removido = anteriores.some((dia) => {
    const data = formatDateValue(dia?.data ?? dia?.DT);
    return data && !datasNovas.has(data);
  });
  return !removido && alteracoes.length > 0
    && alteracoes.every((item) => item.anterior && tipo(item.anterior) === tipo(item.novo));
}

async function assertAlteracaoPermitidaAposOficializacao(connection, {
  lojaId, mesRef, funcionario, anteriores, novos, alteracoes, actor, origem, situacao
}) {
  if (origem !== 'USUARIO' || escalaEventService.podeAlterarEscalaOficializada(actor, formatDateValue(mesRef))) return false;
  const jaOficializada = situacao === 'POS_OFICIALIZACAO' || await funcionarioJaOficializadoNaCompetencia(connection, {
    lojaId, mesRef, escfuncId: Number(funcionario?.escfuncId || funcionario?.ESCFUNC_ID)
  });
  if (!jaOficializada) return false;
  if (!apenasHorarioDeTrabalho(anteriores, novos, alteracoes)) {
    escalaEventService.assertPodeAlterarEscalaOficializada(actor, formatDateValue(mesRef));
  }
  return true;
}

async function appendMudancaEscala(connection, {
  lojaId, mesRef, funcionario, anteriores = [], novos = [], revisaoAnterior = null,
  revisaoNova, actor, operacaoId, acao, origem = 'MANUAL', situacao = 'RASCUNHO'
}) {
  const datasNovas = new Set(novos.map((dia) => formatDateValue(dia?.data ?? dia?.DT)).filter(Boolean));
  const alteracoes = [
    ...buildDiaAlteracoes(anteriores, novos),
    // Dia retirado da escala tambem e alteracao (auditoria e trava pos-oficializacao).
    ...buildDiaAlteracoes([], anteriores.filter((dia) => {
      const data = formatDateValue(dia?.data ?? dia?.DT);
      return data && !datasNovas.has(data);
    })).map(({ data, novo, justificativa }) => ({ data, anterior: novo, novo: null, justificativa }))
  ];
  if (!alteracoes.length) return;
  const somenteHorarioValidado = await assertAlteracaoPermitidaAposOficializacao(connection, {
    lojaId, mesRef, funcionario, anteriores, novos, alteracoes, actor, origem, situacao
  });
  if (situacao === 'POS_OFICIALIZACAO' && revisaoAnterior !== null) {
    await connection.execute(
      `update sgn_esc_rm_envio
          set status = 'SUPERADO', erro = 'Escala editada apos oficializacao; nova aprovacao necessaria.',
              dt_hr_alter = sysdate
        where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
          and escfunc_id = :escfuncId and revisao <= :revisaoAnterior and status = 'PENDENTE'`,
      { lojaId, mesRef, escfuncId: Number(funcionario.escfuncId || funcionario.ESCFUNC_ID), revisaoAnterior },
      { autoCommit: false }
    );
  }
  await escalaEventService.appendEvent(connection, {
    operacaoId, lojaId, mesRef,
    escsecaoId: Number(funcionario.escsecaoId || funcionario.ESCSECAO_ID) || null,
    escfuncId: Number(funcionario.escfuncId || funcionario.ESCFUNC_ID) || null,
    actor, acao, origem, situacao, revisaoAnterior, revisaoNova, somenteHorarioValidado,
    detalhe: { chapa: funcionario.chapa || funcionario.CHAPA, alteracoes,
      ...(somenteHorarioValidado ? { somenteHorario: true } : {}) }
  });
}

async function hasProgAtivaColumn(connection) {
  const columns = await getTableColumns(connection, 'SGN_ESC_PROG');
  return columns.has('ATIVA');
}

async function getAtivaSql(connection, alias = 'p') {
  return (await hasProgAtivaColumn(connection)) ? `nvl(${alias}.ativa, 1) = 1` : '1 = 1';
}

async function getSecaoAtivaProgSql(connection, alias = 'p', mesRef = null) {
  const columns = await getTableColumns(connection, 'SGN_ESC_SECAO');
  if (!columns.has('STATUS')) return '1 = 1';
  return `exists (
    select 1
    from sgn_esc_secao s_status
    where s_status.escsecao_id = ${mesRef ? secaoEscopoSql(mesRef, alias) : `${alias}.escsecao_id`}
      and ${activeSectionSql('s_status', `${alias}.loja`)}
      and (not regexp_like(trim(nvl(s_status.cod_secao, ' ')), '(^|[.])01[.]001$')
        or exists (select 1 from sgn_esc_funcionario f_aprendiz
                    join sgn_esc_funcao fu_aprendiz
                      on fu_aprendiz.escfuncao_id = f_aprendiz.escfuncao_id
                   where f_aprendiz.escfunc_id = ${alias}.escfunc_id
                     and regexp_like(upper(fu_aprendiz.descr), 'APRENDIZ')))
  )`;
}

function addSecoesPermitidasFilter(filters, binds, fieldSql, secoesPermitidas) {
  if (!Array.isArray(secoesPermitidas)) return;
  const normalized = [...new Set(secoesPermitidas.map(Number).filter(Boolean))];
  if (normalized.length === 0) {
    filters.push('1 = 0');
    return;
  }
  const placeholders = normalized.map((secaoId, index) => {
    const key = `secaoPermitida${index}`;
    binds[key] = secaoId;
    return `:${key}`;
  });
  filters.push(`${fieldSql} in (${placeholders.join(', ')})`);
}

function secaoEscopoSql(mesRef, alias = 'p') {
  return isMesFinalizado(mesRef) ? `${alias}.escsecao_id`
    : `nvl((select f.escsecao_id from sgn_esc_funcionario f where f.escfunc_id = ${alias}.escfunc_id), ${alias}.escsecao_id)`;
}

async function getLatestRevision(connection, { lojaId, mesRef, includeInactive = false, secoesPermitidas = null }) {
  const ativaSql = includeInactive ? '1 = 1' : await getAtivaSql(connection, 'p');
  const secaoAtivaSql = includeInactive ? '1 = 1' : await getSecaoAtivaProgSql(connection, 'p', mesRef);
  const binds = { lojaId, mesRef };
  const secaoFilters = [];
  addSecoesPermitidasFilter(secaoFilters, binds, secaoEscopoSql(mesRef), secoesPermitidas);
  const secaoSql = secaoFilters.length ? `and ${secaoFilters.join(' and ')}` : '';
  const result = await connection.execute(
    `select max(p.revisao) as revisao
     from sgn_esc_prog p
     where p.loja = :lojaId
       and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       ${secaoSql}
       and ${ativaSql}
       and ${secaoAtivaSql}`,
    binds,
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const value = pick(result.rows[0], 'REVISAO', 'revisao');
  return value === null || value === undefined ? null : Number(value);
}

async function getRevisaoLiberadaParaEscopo(connection, { lojaId, mesRef, secoesPermitidas }) {
  const revisaoEscopo = await getLatestRevision(connection, { lojaId, mesRef, secoesPermitidas });
  if (revisaoEscopo !== null || !Array.isArray(secoesPermitidas) || !secoesPermitidas.length) return revisaoEscopo;
  return getLatestRevision(connection, { lojaId, mesRef });
}

function aplicarHistoricoSubsecoes(rows = [], transfers = []) {
  const byEmployee = new Map();
  for (const transfer of transfers) {
    const id = String(pick(transfer, 'ESCFUNC_ID', 'escfunc_id'));
    if (!byEmployee.has(id)) byEmployee.set(id, []);
    byEmployee.get(id).push(transfer);
  }
  for (const row of rows) {
    const history = byEmployee.get(String(pick(row, 'ESCFUNC_ID', 'escfunc_id')));
    if (!history?.length) continue;
    const date = formatDateValue(pick(row, 'DT', 'dt'));
    const latest = history.filter((item) => pick(item, 'VIGENCIA', 'vigencia') <= date).at(-1);
    const source = latest || history[0];
    row.ESCSUBSECAO_ID = latest
      ? pick(source, 'DESTINO_ID', 'destino_id')
      : pick(source, 'ORIGEM_ID', 'origem_id');
    row.SUBSECAO_DESCR = latest
      ? pick(source, 'DESTINO_NOME', 'destino_nome')
      : pick(source, 'ORIGEM_NOME', 'origem_nome');
  }
  return rows;
}

function corrigirPorteiroFuncaoDivergente(rows = [], catalogo = [], mesRef) {
  if (isMesFinalizado(mesRef)) return rows;
  const divergentes = new Set();
  for (const funcionario of catalogo) {
    if (!/FRENTE.*CAIXA/i.test(String(pick(funcionario, 'SECAO_DESCR', 'secao_descr') || ''))
      || /^PORTEIRO$/i.test(String(pick(funcionario, 'FUNCAO_DESCR', 'funcao_descr') || '').trim())) continue;
    divergentes.add(String(pick(funcionario, 'ESCFUNC_ID', 'escfunc_id')));
    if (/^PORTEIRO$/i.test(String(pick(funcionario, 'SUBSECAO_DESCR', 'subsecao_descr') || '').trim())) {
      funcionario.ESCSUBSECAO_ID = null;
      funcionario.SUBSECAO_DESCR = null;
    }
  }
  for (const row of rows) {
    if (!divergentes.has(String(pick(row, 'ESCFUNC_ID', 'escfunc_id')))
      || !/^PORTEIRO$/i.test(String(pick(row, 'SUBSECAO_DESCR', 'subsecao_descr') || '').trim())) continue;
    row.ESCSUBSECAO_ID = null;
    row.SUBSECAO_DESCR = null;
  }
  return rows;
}

function projetarPortariaNaFrente(rows = [], catalogo = [], mesRef) {
  if (isMesFinalizado(mesRef)) return rows;
  const atuais = new Map(catalogo.map((funcionario) => [
    String(pick(funcionario, 'ESCFUNC_ID', 'escfunc_id')), funcionario
  ]));
  for (const row of rows) {
    const atual = atuais.get(String(pick(row, 'ESCFUNC_ID', 'escfunc_id')));
    if (!atual || !/PORTEIRO/i.test(String(pick(atual, 'SUBSECAO_DESCR', 'subsecao_descr') || ''))
      || !/FRENTE.*CAIXA/i.test(String(pick(atual, 'SECAO_DESCR', 'secao_descr') || ''))) continue;
    const secaoAntiga = isPortariaSection(row);
    const subsecaoAntiga = Number(pick(row, 'ESCSUBSECAO_ID', 'escsubsecao_id'))
      !== Number(pick(atual, 'ESCSUBSECAO_ID', 'escsubsecao_id'));
    if (!secaoAntiga && !subsecaoAntiga) continue;
    if (secaoAntiga) {
      row.ESCSECAO_ID = pick(atual, 'ESCSECAO_ID', 'escsecao_id');
      row.COD_SECAO = pick(atual, 'COD_SECAO', 'cod_secao');
      row.SECAO_DESCR = pick(atual, 'SECAO_DESCR', 'secao_descr');
    }
    row.ESCSUBSECAO_ID = pick(atual, 'ESCSUBSECAO_ID', 'escsubsecao_id');
    row.SUBSECAO_DESCR = pick(atual, 'SUBSECAO_DESCR', 'subsecao_descr');
  }
  return rows;
}

function filtrarLinhasForaDoEscopoAtual(rows = [], mesRef, lojaId, todasSecoesHabilitadas = false) {
  if (isMesFinalizado(mesRef)) return rows;
  return rows.filter((row) => {
    const cadastro = {
      COD_SECAO: pick(row, 'CADASTRO_COD_SECAO', 'cadastro_cod_secao'),
      DESCR: pick(row, 'CADASTRO_SECAO_DESCR', 'cadastro_secao_descr')
    };
    if (/(^|\.)01\.001$/.test(String(cadastro.COD_SECAO || '').trim())) {
      return isApprenticeManagementSection(cadastro, lojaId)
        && /APRENDIZ/i.test(String(pick(row, 'CADASTRO_FUNCAO_DESCR', 'cadastro_funcao_descr',
          'FUNCAO_DESCR', 'funcao_descr') || ''));
    }
    if (todasSecoesHabilitadas) return true;
    if (!cadastro.COD_SECAO && !cadastro.DESCR) return true;
    if (isPortariaSection(cadastro)) return true;
    const descricao = String(cadastro.DESCR || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (/FRENTE.*CAIXA|SERVIC.*CLIENT|TRANSPORT/.test(descricao)) return true;
    return Number(lojaId) === 999 && String(cadastro.COD_SECAO || '').trim() === '999.03.008';
  });
}

function filtrarFuncionariosCatalogoPorSecoesEscala(funcionariosCatalogo = [], rows = []) {
  const secoesDaEscala = new Set((rows || [])
    .map((row) => Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')))
    .filter(Boolean));
  const funcionariosDaEscala = new Set((rows || [])
    .map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')))
    .filter(Boolean));
  const migradosDaPortaria = new Set((rows || [])
    .filter(isPortariaSection)
    .map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'))));
  if (!secoesDaEscala.size) return funcionariosCatalogo || [];
  return (funcionariosCatalogo || [])
    .filter((funcionario) => secoesDaEscala.has(Number(pick(funcionario, 'ESCSECAO_ID', 'escsecao_id')))
      || funcionariosDaEscala.has(Number(pick(funcionario, 'ESCFUNC_ID', 'escfunc_id')))
      || isApprenticeManagementSection(funcionario, pick(funcionario, 'LOJA', 'loja'))
      || isPortariaSection(funcionario)
      || migradosDaPortaria.has(Number(pick(funcionario, 'ESCFUNC_ID', 'escfunc_id'))));
}

function projetarDemissoesNaEscala(rows = [], hojeIso = getHojeIso()) {
  const ocultos = [];
  const visiveis = rows.filter((row) => {
    const demissao = formatDateValue(pick(row, 'DT_DEMISS', 'dt_demiss'));
    if (!demissao) return true;
    const data = formatDateValue(pick(row, 'DT', 'dt'));
    if (!data) return demissao >= hojeIso;
    if (data <= demissao) return true;
    ocultos.push(row);
    return false;
  });
  return {
    rows: visiveis,
    pendencias: {
      dias: ocultos.length,
      funcionarios: new Set(ocultos.map((row) => String(pick(row, 'ESCFUNC_ID', 'escfunc_id')))).size,
      futuros: ocultos.filter((row) => formatDateValue(pick(row, 'DT', 'dt')) >= hojeIso).length,
      passados: ocultos.filter((row) => formatDateValue(pick(row, 'DT', 'dt')) < hojeIso).length
    }
  };
}

function listarDiasAposDemissao(rows = []) {
  return rows.filter((row) => {
    const demissao = formatDateValue(pick(row, 'DT_DEMISS', 'dt_demiss'));
    const data = formatDateValue(pick(row, 'DT', 'dt'));
    return demissao && data && data > demissao;
  });
}

async function getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId, includeInactive = false }) {
  const ativaSql = includeInactive ? '1 = 1' : await getAtivaSql(connection, 'p');
  const result = await connection.execute(
    `select max(p.revisao) as revisao
     from sgn_esc_prog p
     where p.loja = :lojaId
       and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       and p.escfunc_id = :escfuncId
       and ${ativaSql}`,
    { lojaId, mesRef, escfuncId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const value = pick(result.rows[0], 'REVISAO', 'revisao');
  return value === null || value === undefined ? null : Number(value);
}

function escolherRevisaoParaUpsertSemNovaRevisao(latestActiveRevision, latestAnyRevision) {
  if (latestActiveRevision !== null && latestActiveRevision !== undefined) return Number(latestActiveRevision);
  if (latestAnyRevision !== null && latestAnyRevision !== undefined) return Number(latestAnyRevision) + 1;
  return 0;
}

// A chave ESCPROG_1_UK (MES_REF, ESCFUNC_ID, REVISAO) inclui cabecalhos inativos e nao inclui a loja.
// Quem so tem historico inativo (ex.: demissao desfeita no RM) precisa ficar acima dele.
async function getRevisaoLivreParaNovaEscala(connection, { mesRef, escfuncId, revisaoBase }) {
  const result = await connection.execute(
    `select max(p.revisao) as revisao
     from sgn_esc_prog p
     where p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       and p.escfunc_id = :escfuncId`,
    { mesRef, escfuncId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const maior = pick(result.rows?.[0], 'REVISAO', 'revisao');
  return maior === null || maior === undefined ? revisaoBase : Math.max(revisaoBase, Number(maior) + 1);
}

async function listEscalas({ lojaId, mesRef, secoesPermitidas = null }) {
  return withConnection(async (connection) => {
    const latestRevision = await getLatestRevision(connection, { lojaId, mesRef, secoesPermitidas });
    if (latestRevision === null) return [];
    const ativaSql = await getAtivaSql(connection, 'p');
    const ativaSubSql = await getAtivaSql(connection, 'px');
    const secaoAtivaSql = await getSecaoAtivaProgSql(connection, 'p', mesRef);
    const binds = { lojaId, mesRef };
    const secaoFilters = [];
    addSecoesPermitidasFilter(secaoFilters, binds, secaoEscopoSql(mesRef), secoesPermitidas);
    const secaoSql = secaoFilters.length ? `and ${secaoFilters.join(' and ')}` : '';

    const result = await connection.execute(
      `select
          p.escprog_id,
          p.mes_ref,
          p.revisao,
          p.oficializada,
          case
            when ${MES_FINALIZADO_SQL} then 'FINALIZADA'
            when trunc(p.mes_ref, 'MM') > trunc(sysdate, 'MM') then 'AGENDADA'
            when p.revisao > 0 then 'MODIFICADA'
            else 'ATIVA'
          end as status,
          f.escfunc_id,
          f.codcoligada,
          f.loja,
          f.chapa,
          f.nome,
          f.dt_admiss,
          f.brigadista,
          f.escsecao_id,
          f.escfuncao_id,
          f.hr_ent1,
          f.hr_sai1,
          f.hr_ent2,
          f.hr_sai2,
          f.dt_hr_incl
       from sgn_esc_prog p
       left join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id
         where p.loja = :lojaId
         and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         ${secaoSql}
         and ${secaoAtivaSql}
         and p.revisao = (
           select max(px.revisao)
           from sgn_esc_prog px
           where px.loja = p.loja
             and px.mes_ref = p.mes_ref
             and px.escfunc_id = p.escfunc_id
             and ${ativaSubSql}
         )
         and ${ativaSql}
       order by f.chapa`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows;
  });
}

async function listEscalasResumo({ lojaId, mesRef, lojasPermitidas = [], secoesPermitidas = null, escopoPorLoja = false }) {
  return withConnection(async (connection) => {
    const binds = {};
    const filters = [];
    let agregacaoSecaoSql = null;
    if (lojaId) {
      binds.lojaId = lojaId;
      filters.push('p.loja = :lojaId');
    } else if (Array.isArray(lojasPermitidas)) {
      const lojasUnicas = [...new Set(lojasPermitidas.map(Number).filter(Boolean))];
      if (lojasUnicas.length > 0) {
        lojasUnicas.forEach((loja, index) => { binds['loja' + index] = loja; });
        filters.push('p.loja in (' + lojasUnicas.map((_, index) => ':loja' + index).join(', ') + ')');
      } else {
        filters.push('1 = 0');
      }
    }
    if (mesRef) {
      binds.mesRef = mesRef;
      filters.push(`p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')`);
    }
    if (escopoPorLoja && Array.isArray(secoesPermitidas)) {
      const secaoFilters = [];
      addSecoesPermitidasFilter(secaoFilters, binds, 's_permitida.escsecao_id', secoesPermitidas);
      const agregacaoFilters = [];
      addSecoesPermitidasFilter(agregacaoFilters, binds, 'p.escsecao_id', secoesPermitidas);
      agregacaoSecaoSql = agregacaoFilters.join(' and ');
      filters.push(`exists (
        select 1 from sgn_esc_secao s_permitida
         where s_permitida.codfilial = p.loja
           and ${activeSectionSql('s_permitida', 'p.loja')}
           and ${secaoFilters.join(' and ')}
      )`);
    } else {
      addSecoesPermitidasFilter(filters, binds, 'p.escsecao_id', secoesPermitidas);
    }

    const ativaSql = await getAtivaSql(connection, 'p');
    const ativaSubSql = await getAtivaSql(connection, 'px');
    filters.push(ativaSql);
    filters.push(await getSecaoAtivaProgSql(connection, 'p'));
    filters.push(`p.revisao = (
      select max(px.revisao)
      from sgn_esc_prog px
      where px.loja = p.loja
        and px.mes_ref = p.mes_ref
        and px.escfunc_id = p.escfunc_id
        and ${ativaSubSql}
    )`);
    const whereSql = filters.length ? `where ${filters.join(' and ')}` : '';
    const oficializadaSql = agregacaoSecaoSql
      ? `nvl(min(case when ${agregacaoSecaoSql} then nvl(p.oficializada, 0) end), 0)`
      : 'min(nvl(p.oficializada, 0))';
    const oficializadaAlgumaSql = agregacaoSecaoSql
      ? `nvl(max(case when ${agregacaoSecaoSql} then nvl(p.oficializada, 0) end), 0)`
      : 'max(nvl(p.oficializada, 0))';
    const secoesSql = agregacaoSecaoSql
      ? `count(distinct case when ${agregacaoSecaoSql} then p.escsecao_id end)`
      : 'count(distinct p.escsecao_id)';
    const funcionariosSql = agregacaoSecaoSql
      ? `count(distinct case when ${agregacaoSecaoSql} then p.escfunc_id end)`
      : 'count(distinct p.escfunc_id)';
    const dataInicioSql = agregacaoSecaoSql
      ? `min(case when ${agregacaoSecaoSql} then p.dt_hr_incl end)` : 'min(p.dt_hr_incl)';
    const modificadaEmSql = agregacaoSecaoSql
      ? `max(case when ${agregacaoSecaoSql} then p.dt_hr_incl end)` : 'max(p.dt_hr_incl)';
    const revisaoSql = agregacaoSecaoSql
      ? `max(case when ${agregacaoSecaoSql} then p.revisao end)` : 'max(p.revisao)';
    const result = await connection.execute(
      `select
          p.mes_ref,
          p.loja,
          ${dataInicioSql} as data_inicio,
          ${modificadaEmSql} as modificada_em,
          ${revisaoSql} as revisao,
          ${oficializadaSql} as oficializada,
          ${oficializadaAlgumaSql} as oficializada_alguma,
          ${secoesSql} as secoes,
          ${funcionariosSql} as funcionarios,
          case
            when ${MES_FINALIZADO_SQL} then 'FINALIZADA'
            when trunc(p.mes_ref, 'MM') > trunc(sysdate, 'MM') then 'AGENDADA'
            when ${revisaoSql} > 0 then 'MODIFICADA'
            else 'ATIVA'
          end as status
       from sgn_esc_prog p
       ${whereSql}
       group by p.mes_ref, p.loja
       order by p.mes_ref desc, p.loja`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows;
  });
}

async function listEscalaRevisoes({ lojaId, mesRef, secoesPermitidas = null }) {
  return withConnection(async (connection) => {
    const auditJoin = await getAuditJoinSql(connection, 'p');
    const ativaSql = await getAtivaSql(connection, 'p');
    const secaoAtivaSql = await getSecaoAtivaProgSql(connection, 'p');
    const binds = { lojaId, mesRef };
    const secaoFilters = [];
    addSecoesPermitidasFilter(secaoFilters, binds, 'p.escsecao_id', secoesPermitidas);
    const secaoSql = secaoFilters.length ? `and ${secaoFilters.join(' and ')}` : '';
    const result = await connection.execute(
      `select
          p.revisao,
          min(p.dt_hr_incl) as criada_em,
          max(p.dt_hr_incl) as modificada_em,
          max(p.oficializada) as oficializada,
          count(distinct p.escsecao_id) as secoes,
          count(distinct p.escfunc_id) as funcionarios,
          ${auditJoin.selectSql}
          case
            when ${MES_FINALIZADO_SQL} then 'FINALIZADA'
            when trunc(p.mes_ref, 'MM') > trunc(sysdate, 'MM') then 'AGENDADA'
            when p.revisao > 0 then 'MODIFICADA'
            else 'ATIVA'
          end as status
          from sgn_esc_prog p
       ${auditJoin.joinSql}
         where p.loja = :lojaId
         and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         ${secaoSql}
         and ${ativaSql}
         and ${secaoAtivaSql}
       group by p.mes_ref, p.revisao
       order by p.revisao desc`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows;
  });
}
async function listHistoricoEscala({ lojaId, mesRef, lojasPermitidas = [] }) {
  return withConnection(async (connection) => {
    try {
      const columns = await getTableColumns(connection, 'SGN_ESC_AUDITORIA');
      if (!columns.size) throw new Error('Tabela de auditoria indisponivel.');
      const columnDetails = await getTableColumnDetails(connection, 'SGN_ESC_AUDITORIA');
      const query = buildHistoricoAuditoriaQuery(columns, { lojaId, mesRef, lojasPermitidas }, columnDetails);
      const result = await connection.execute(query.sql, query.binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      return normalizeHistoricoRows(result.rows || []);
    } catch (error) {
      if (isRecoverableHistoricoError(error)) {
        console.warn('Historico de auditoria indisponivel para este schema:', error?.message || error);
        throw new Error('Historico de auditoria indisponivel para este schema.', { cause: error });
      }
      throw error;
    }
  });
}

async function listFixosEscalaComConnection(connection, { lojaId, mesRef, escsecaoId = null }) {
  try {
    const binds = { lojaId, mesRef };
    const filters = [
      'loja = :lojaId',
      "mes_ref = to_date(:mesRef, 'YYYY-MM-DD')",
      "nvl(status, 'A') = 'A'"
    ];
    if (escsecaoId) {
      binds.escsecaoId = Number(escsecaoId);
      filters.push('escsecao_id = :escsecaoId');
    }
    const result = await connection.execute(
      `select escfixo_id, loja, mes_ref, escfunc_id, escsecao_id, dt, programacao,
              hr_ent1, hr_sai1, hr_ent2, hr_sai2, jornada_minutos, intervalo_minutos,
              justificativa, status, dt_hr_incl
         from sgn_esc_fixo_escala
        where ${filters.join(' and ')}
        order by escsecao_id, escfunc_id, dt`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return result.rows || [];
  } catch (error) {
    if (isMissingObjectError(error)) return [];
    throw error;
  }
}

async function listFixosEscala({ lojaId, mesRef, escsecaoId = null }) {
  return withConnection((connection) => listFixosEscalaComConnection(connection, { lojaId, mesRef, escsecaoId }));
}

async function materializarFixosProximoMes({ lojaId, mesRef, todayIso = getHojeIso() }) {
  return withConnection(async (connection) => {
    try {
      const source = await listFixosEscalaComConnection(connection, { lojaId, mesRef: previousMonth(mesRef) });
      const existing = await listFixosEscalaComConnection(connection, { lojaId, mesRef });
      const normalized = (rows) => rows.map((row) => ({
        escfuncId: Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')),
        escsecaoId: Number(pick(row, 'ESCSECAO_ID', 'escsecao_id')),
        date: formatDateValue(pick(row, 'DT', 'dt')),
        programacao: pick(row, 'PROGRAMACAO', 'programacao'),
        hrEnt1: pick(row, 'HR_ENT1', 'hr_ent1'), hrSai1: pick(row, 'HR_SAI1', 'hr_sai1'),
        hrEnt2: pick(row, 'HR_ENT2', 'hr_ent2'), hrSai2: pick(row, 'HR_SAI2', 'hr_sai2')
      }));
      const regimes = await require('./workRegimeService').listEffective(connection, { lojaId, mesRef });
      const projected = projectFixedDays({ mesRef, previousRows: normalized(source),
        existingRows: normalized(existing), todayIso })
        .filter((row) => regimes.get(row.escfuncId)?.REGIME !== '12X36');
      let inserted = 0;
      for (const row of projected) {
        const result = await connection.execute(
          `merge into sgn_esc_fixo_escala t
           using (select :lojaId loja, to_date(:mesRef, 'YYYY-MM-DD') mes_ref,
                         :escfuncId escfunc_id, to_date(:dt, 'YYYY-MM-DD') dt
                    from sgn_esc_funcionario f
                   where f.loja = :lojaId and f.escfunc_id = :escfuncId
                     and f.escsecao_id = :escsecaoId
                     and (f.dt_demiss is null or trunc(f.dt_demiss) >= to_date(:dt, 'YYYY-MM-DD'))) s
              on (t.loja = s.loja and t.mes_ref = s.mes_ref and t.escfunc_id = s.escfunc_id and t.dt = s.dt)
           when not matched then insert
             (escfixo_id, loja, mes_ref, escfunc_id, escsecao_id, dt, programacao,
              hr_ent1, hr_sai1, hr_ent2, hr_sai2, justificativa, status, dt_hr_incl)
             values (sgn_esc_fixo_escala_seq.nextval, :lojaId, to_date(:mesRef, 'YYYY-MM-DD'),
               :escfuncId, :escsecaoId, to_date(:dt, 'YYYY-MM-DD'), :programacao,
               :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :justificativa, 'A', sysdate)`,
          { lojaId, mesRef, escfuncId: row.escfuncId, escsecaoId: row.escsecaoId, dt: row.date,
            programacao: row.programacao, hrEnt1: row.hrEnt1, hrSai1: row.hrSai1,
            hrEnt2: row.hrEnt2, hrSai2: row.hrSai2,
            justificativa: `Padrao semanal copiado de ${row.sourceDate}` },
          { autoCommit: false }
        );
        inserted += result.rowsAffected || 0;
      }
      await connection.commit();
      return inserted;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
}

function diasComFixoAtualizado(diasAtuais, data, fixo) {
  const dias = diasAtuais.map(normalizeDiaComparavel);
  let dia = dias.find((item) => item.data === data);
  if (!dia && !dias.length) return null;
  if (!dia) {
    dia = { data };
    dias.push(dia);
  }
  if (['FER', 'AFA'].includes(dia.programacao)) {
    const error = new Error('Dia de ferias ou afastamento nao pode receber horario fixo.');
    error.statusCode = 422;
    throw error;
  }
  const anterior = { ...dia };
  Object.assign(dia, {
    programacao: fixo.programacao,
    hrEnt1: fixo.hrEnt1,
    hrSai1: fixo.hrSai1,
    hrEnt2: fixo.hrEnt2,
    hrSai2: fixo.hrSai2,
    jornadaMinutos: fixo.jornadaMinutos,
    intervaloMinutos: fixo.intervaloMinutos
  });
  if (diasSaoIguais(anterior, dia)) return null;
  return dias.sort((left, right) => left.data.localeCompare(right.data));
}

function diasSemFixo(diasAtuais, data, fixo) {
  const dias = diasAtuais.map(normalizeDiaComparavel);
  const dia = dias.find((item) => item.data === data);
  if (!dia || !fixo) return null;
  const programacao = String(fixo.PROGRAMACAO || '').toUpperCase();
  if (programacao === 'TRB' && dia.programacao === 'TRB') return null;
  if (programacao !== 'TRB' && dia.programacao !== 'FXF') return null;
  dia.programacao = programacao === 'TRB' ? 'TRB' : 'F';
  return dias;
}

async function saveFixoEscala({ lojaId, mesRef, escfuncId, escsecaoId, data, actor,
  expectedRevision = null, expectedFixo = null }) {
  return withConnection(async (connection) => {
    try {
      if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, 'EDITAR_DIA_FIXO')) {
        const error = new Error('Escala finalizada nao pode ser editada.');
        error.statusCode = 422;
        throw error;
      }
      if (isDiaBloqueadoParaEdicao(data.DT || data.dt) && !podeRetificarRetroativamente(actor, 'EDITAR_DIA_FIXO')) {
        const error = new Error('Dias ja passados nao podem receber fixos de escala.');
        error.statusCode = 422;
        throw error;
      }
      const demissoes = await lockFuncionariosEscala(connection, lojaId, [{ escfuncId }]);
      const funcionarioDb = await getFuncionarioEscala(connection, escfuncId);
      const escalaAntes = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
      if (expectedRevision !== null && Number(escalaAntes?.revisao) !== Number(expectedRevision)) {
        const error = new Error('A revisao ativa mudou desde a previa. Consulte novamente antes de materializar o fixo.');
        error.statusCode = 409;
        throw error;
      }
      if (!funcionarioDb || Number(funcionarioDb.LOJA) !== Number(lojaId)
        || Number(pick(escalaAntes?.header, 'ESCSECAO_ID', 'escsecao_id')
          || funcionarioDb.ESCSECAO_ID) !== Number(escsecaoId)) {
        const error = new Error('Funcionario nao encontrado na loja/secao informada.');
        error.statusCode = 404;
        throw error;
      }
      assertSemDiasFuturosParaInativo([{ data: data.DT || data.dt }], funcionarioDb.STATUS);
      assertSemNovaProgramacaoAposDemissao([{ data: data.DT || data.dt }], [], demissoes.get(Number(escfuncId)));
      assertSemNovaProgramacaoAntesAdmissao([{ data: data.DT || data.dt }], [], demissoes.admissoes.get(Number(escfuncId)));
      const programacaoInput = String(data.PROGRAMACAO || data.programacao || 'TRB').trim().toUpperCase();
      const programacao = programacaoInput === 'F' || programacaoInput === 'FOLGA' ? 'FXF' : programacaoInput;
      const descanso = programacao !== 'TRB';
      const binds = {
        lojaId: Number(lojaId),
        mesRef,
        escfuncId: Number(escfuncId),
        escsecaoId: Number(escsecaoId),
        dt: data.DT || data.dt,
        programacao,
        hrEnt1: descanso ? programacao : data.HR_ENT1,
        hrSai1: descanso ? programacao : data.HR_SAI1,
        hrEnt2: descanso ? programacao : data.HR_ENT2,
        hrSai2: descanso ? programacao : data.HR_SAI2,
        jornadaMinutos: descanso ? null : data.jornadaMinutos ?? null,
        intervaloMinutos: descanso ? null : data.intervaloMinutos ?? null,
        justificativa: data.JUSTIFICATIVA || data.justificativa || null
      };

      const anterior = await connection.execute(
        `select escfixo_id, programacao, hr_ent1, hr_sai1, hr_ent2, hr_sai2,
                jornada_minutos, intervalo_minutos, justificativa, status, dt_hr_incl
           from sgn_esc_fixo_escala
          where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and escfunc_id = :escfuncId and dt = to_date(:dt, 'YYYY-MM-DD')
          for update wait 5`,
        { lojaId: binds.lojaId, mesRef, escfuncId: binds.escfuncId, dt: binds.dt },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (expectedFixo) {
        const atual = anterior.rows[0];
        const mesmoRegistro = atual && Number(atual.ESCFIXO_ID) === Number(expectedFixo.ESCFIXO_ID)
          && new Date(atual.DT_HR_INCL).getTime() === new Date(expectedFixo.DT_HR_INCL).getTime()
          && String(atual.PROGRAMACAO) === String(expectedFixo.PROGRAMACAO)
          && String(atual.JUSTIFICATIVA || '') === String(expectedFixo.JUSTIFICATIVA || '');
        if (!mesmoRegistro || anterior.rows.length !== 1) {
          const error = new Error('A folga fixa mudou desde a previa. Consulte novamente antes de materializar.');
          error.statusCode = 409;
          throw error;
        }
      }

      await connection.execute(
        `merge into sgn_esc_fixo_escala t
         using (
           select :lojaId as loja,
                  to_date(:mesRef, 'YYYY-MM-DD') as mes_ref,
                  :escfuncId as escfunc_id,
                  to_date(:dt, 'YYYY-MM-DD') as dt
             from dual
         ) s
         on (t.loja = s.loja and t.mes_ref = s.mes_ref and t.escfunc_id = s.escfunc_id and t.dt = s.dt)
         when matched then update set
           t.escsecao_id = :escsecaoId,
           t.programacao = :programacao,
           t.hr_ent1 = :hrEnt1,
           t.hr_sai1 = :hrSai1,
           t.hr_ent2 = :hrEnt2,
           t.hr_sai2 = :hrSai2,
           t.jornada_minutos = :jornadaMinutos,
           t.intervalo_minutos = :intervaloMinutos,
           t.justificativa = :justificativa,
           t.status = 'A',
           t.dt_hr_incl = sysdate
         when not matched then insert (
           escfixo_id, loja, mes_ref, escfunc_id, escsecao_id, dt, programacao,
           hr_ent1, hr_sai1, hr_ent2, hr_sai2, jornada_minutos, intervalo_minutos, justificativa, status, dt_hr_incl
         ) values (
           sgn_esc_fixo_escala_seq.nextval, :lojaId, to_date(:mesRef, 'YYYY-MM-DD'), :escfuncId, :escsecaoId,
           to_date(:dt, 'YYYY-MM-DD'), :programacao, :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :jornadaMinutos, :intervaloMinutos, :justificativa, 'A', sysdate
         )`,
        binds,
        { autoCommit: false }
      );
      const diasAtualizados = diasComFixoAtualizado(escalaAntes?.dias || [], binds.dt, binds);
      if (diasAtualizados) {
        const { inicio, fim } = getOperationalPeriodIso(mesRef);
        if (binds.dt < inicio || binds.dt > fim) {
          const error = new Error('O dia fixo esta fora do periodo da escala e nao pode compor esta revisao.');
          error.statusCode = 422;
          throw error;
        }
        const diaJaGerado = (escalaAntes?.dias || []).some((dia) => formatDateValue(dia.DT) === binds.dt);
        await saveEscalasFuncionariosRevisionComConnection(connection, {
          lojaId, mesRef, actor, acao: 'EDITAR_DIA_FIXO',
          datasAdicionaisPermitidas: diaJaGerado ? [] : [binds.dt],
          funcionarios: [{ escfuncId: Number(escfuncId), revisaoBase: escalaAntes.revisao,
            escsecaoId: Number(escsecaoId), dias: diasAtualizados }]
        });
      }
      await escalaEventService.appendEvent(connection, {
        operacaoId: escalaEventService.createOperationId(), lojaId, mesRef, escsecaoId, escfuncId,
        actor, acao: 'SALVAR_FIXO_ESCALA', origem: 'USUARIO', situacao: situacaoDaAlteracao(escalaAntes),
        detalhe: { data: binds.dt, anterior: anterior.rows[0] || null,
          novo: { programacao, hrEnt1: binds.hrEnt1, hrSai1: binds.hrSai1,
            hrEnt2: binds.hrEnt2, hrSai2: binds.hrSai2, justificativa: binds.justificativa, status: 'A' } }
      });
      await connection.commit();
      const fixos = await listFixosEscalaComConnection(connection, { lojaId, mesRef, escsecaoId });
      return fixos.find((fixo) => Number(pick(fixo, 'ESCFUNC_ID', 'escfunc_id')) === Number(escfuncId)
        && formatDateValue(pick(fixo, 'DT', 'dt')) === formatDateValue(data.DT || data.dt)) || null;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function deleteFixoEscala({ lojaId, mesRef, escfuncId, escsecaoId, dt, actor }) {
  return withConnection(async (connection) => {
    try {
      if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, 'REMOVER_DIA_FIXO')) {
        const error = new Error('Escala finalizada nao pode ser editada.');
        error.statusCode = 422;
        throw error;
      }
      if (isDiaBloqueadoParaEdicao(dt) && !podeRetificarRetroativamente(actor, 'REMOVER_DIA_FIXO')) {
        const error = new Error('Dias ja passados nao podem ter fixos de escala removidos.');
        error.statusCode = 422;
        throw error;
      }
      await lockFuncionariosEscala(connection, lojaId, [{ escfuncId }]);
      const funcionarioDb = await getFuncionarioEscala(connection, escfuncId);
      const escalaAntes = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
      if (!funcionarioDb || Number(funcionarioDb.LOJA) !== Number(lojaId)
        || (Number(funcionarioDb.ESCSECAO_ID) !== Number(escsecaoId)
          && Number(pick(escalaAntes?.header, 'ESCSECAO_ID', 'escsecao_id')) !== Number(escsecaoId))) {
        const error = new Error('Funcionario nao encontrado na loja/secao informada.');
        error.statusCode = 404;
        throw error;
      }
      const anterior = await connection.execute(
        `select programacao, hr_ent1, hr_sai1, hr_ent2, hr_sai2, justificativa, status
           from sgn_esc_fixo_escala
          where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and escfunc_id = :escfuncId and escsecao_id = :escsecaoId
            and dt = to_date(:dt, 'YYYY-MM-DD') and nvl(status, 'A') = 'A'
          for update wait 5`,
        { lojaId, mesRef, escfuncId, escsecaoId, dt },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const result = await connection.execute(
        `update sgn_esc_fixo_escala
            set status = 'I',
                dt_hr_incl = sysdate
          where loja = :lojaId
            and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and escfunc_id = :escfuncId
            and escsecao_id = :escsecaoId
            and dt = to_date(:dt, 'YYYY-MM-DD')
            and nvl(status, 'A') = 'A'`,
        { lojaId: Number(lojaId), mesRef, escfuncId: Number(escfuncId), escsecaoId: Number(escsecaoId), dt },
        { autoCommit: false }
      );
      if (result.rowsAffected) {
        const diasAtualizados = diasSemFixo(escalaAntes?.dias || [], dt, anterior.rows[0]);
        if (diasAtualizados) {
          await saveEscalasFuncionariosRevisionComConnection(connection, {
            lojaId, mesRef, actor, acao: 'REMOVER_DIA_FIXO',
            funcionarios: [{ escfuncId: Number(escfuncId), revisaoBase: escalaAntes.revisao,
              escsecaoId: Number(pick(escalaAntes.header, 'ESCSECAO_ID', 'escsecao_id')), dias: diasAtualizados }]
          });
        }
        await escalaEventService.appendEvent(connection, {
          operacaoId: escalaEventService.createOperationId(), lojaId, mesRef, escsecaoId, escfuncId,
          actor, acao: 'REMOVER_FIXO_ESCALA', origem: 'USUARIO', situacao: situacaoDaAlteracao(escalaAntes),
          detalhe: { data: dt, anterior: anterior.rows[0] || null, novo: null }
        });
      }
      await connection.commit();
      return { removed: (result.rowsAffected || 0) > 0, rowsAffected: result.rowsAffected || 0 };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

function prepararDiasSemHorariosFixos(diasAtuais, fixosFuncionario, mesRef) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const dias = (diasAtuais || []).map((item) => ({ ...normalizeDiaComparavel(item),
    justificativa: pick(item, 'JUSTIFICATIVA', 'justificativa') || null }));
  for (const fixo of fixosFuncionario) {
    const data = formatDateValue(fixo.DT);
    if (data < inicio || data > fim) continue;
    const dia = dias.find((item) => item.data === data);
    const horarioFixo = normalizeDiaComparavel(fixo);
    if (dia?.programacao === 'FXF' && horarioFixo.programacao === 'FXF') dia.programacao = 'F';
    if (!dia) dias.push({ ...horarioFixo,
      programacao: horarioFixo.programacao === 'FXF' ? 'F' : horarioFixo.programacao,
      justificativa: pick(fixo, 'JUSTIFICATIVA', 'justificativa') || null });
  }
  return dias.sort((left, right) => left.data.localeCompare(right.data));
}

async function limparHorariosFixosSecao({ lojaId, mesRef, escsecaoId, actor }) {
  return withConnection(async (connection) => {
    try {
      if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, 'REMOVER_DIA_FIXO')) {
        const error = new Error('Escala finalizada nao pode ter horarios fixos limpos.');
        error.statusCode = 422;
        throw error;
      }
      const fixosSql = `select escfixo_id, escfunc_id, dt, programacao, hr_ent1, hr_sai1, hr_ent2, hr_sai2,
                jornada_minutos, intervalo_minutos, justificativa
           from sgn_esc_fixo_escala
          where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and escsecao_id = :escsecaoId and programacao in ('TRB', 'FXF') and nvl(status, 'A') = 'A'
          order by escfunc_id, dt`;
      const binds = { lojaId, mesRef, escsecaoId };
      const previstos = await connection.execute(fixosSql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if (!previstos.rows?.length) return { fixos: 0, revisoes: 0, semEscala: 0 };
      if (previstos.rows.some((fixo) => isDiaBloqueadoParaEdicao(fixo.DT))
        && !podeRetificarRetroativamente(actor, 'LIMPAR_HORARIOS_FIXOS_SECAO')) {
        const error = new Error('Dias ja passados nao podem ter horarios fixos limpos.');
        error.statusCode = 422;
        throw error;
      }
      await lockFuncionariosEscala(connection, lojaId,
        previstos.rows.map((fixo) => ({ escfuncId: fixo.ESCFUNC_ID })));
      const result = await connection.execute(`${fixosSql} for update wait 5`,
        binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const fixos = result.rows || [];
      if (fixos.length !== previstos.rows.length
        || fixos.some((fixo, index) => Number(fixo.ESCFIXO_ID) !== Number(previstos.rows[index].ESCFIXO_ID))) {
        const error = new Error('Horarios fixos mudaram durante a limpeza. Atualize a escala.');
        error.statusCode = 409;
        throw error;
      }
      const porFuncionario = new Map();
      for (const fixo of fixos) {
        const id = Number(fixo.ESCFUNC_ID);
        if (!porFuncionario.has(id)) porFuncionario.set(id, []);
        porFuncionario.get(id).push(fixo);
      }
      const operacaoId = escalaEventService.createOperationId();
      let revisoes = 0;
      let semEscala = 0;
      for (const [escfuncId, fixosFuncionario] of porFuncionario) {
        const atual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
        if (!atual?.header || Number(pick(atual.header, 'ESCSECAO_ID', 'escsecao_id')) !== Number(escsecaoId)) {
          semEscala += fixosFuncionario.length;
          continue;
        }
        const dias = prepararDiasSemHorariosFixos(atual.dias, fixosFuncionario, mesRef);
        if (!buildDiaAlteracoes(atual.dias, dias).length) continue;
        await saveEscalasFuncionariosRevisionComConnection(connection, {
          lojaId, mesRef, actor, operacaoId, acao: 'LIMPAR_HORARIOS_FIXOS_SECAO',
          datasAdicionaisPermitidas: fixosFuncionario.map((fixo) => formatDateValue(fixo.DT)),
          funcionarios: [{ escfuncId, escsecaoId, escfuncaoId: pick(atual.header, 'ESCFUNCAO_ID', 'escfuncao_id'),
            chapa: pick(atual.header, 'CHAPA', 'chapa'), revisaoBase: atual.revisao, dias }]
        });
        revisoes += 1;
      }
      for (const fixo of fixos) {
        const updated = await connection.execute(
          `update sgn_esc_fixo_escala set status = 'I'
            where escfixo_id = :escfixoId and nvl(status, 'A') = 'A'`,
          { escfixoId: fixo.ESCFIXO_ID }, { autoCommit: false }
        );
        if (updated.rowsAffected !== 1) {
          const error = new Error('Um horario fixo mudou durante a limpeza. Atualize a escala.');
          error.statusCode = 409;
          throw error;
        }
      }
      await escalaEventService.appendEvent(connection, {
        operacaoId, lojaId, mesRef, escsecaoId, actor, acao: 'LIMPAR_HORARIOS_FIXOS_SECAO',
        origem: 'USUARIO', situacao: 'RASCUNHO',
        detalhe: { fixos: fixos.length, revisoes, semEscala }
      });
      await connection.commit();
      return { fixos: fixos.length, revisoes, semEscala };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function isEscalaSecaoOficializada({ lojaId, mesRef, escsecaoId, escfuncIds = null }) {
  return withConnection(async (connection) => {
    const ativaSql = await getAtivaSql(connection, 'p');
    const ativaSubSql = await getAtivaSql(connection, 'px');
    const ids = Array.isArray(escfuncIds) ? [...new Set(escfuncIds.map(Number).filter(Boolean))] : null;
    const binds = { lojaId: Number(lojaId), mesRef, escsecaoId: Number(escsecaoId) };
    if (ids && !ids.length) return false;
    const filtroIds = ids ? `and p.escfunc_id in (${ids.map((id, index) => {
      binds[`escfuncId${index}`] = id;
      return `:escfuncId${index}`;
    }).join(', ')})` : '';
    const result = await connection.execute(
      `select count(*) as total
         from sgn_esc_prog p
        where p.loja = :lojaId
          and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
          and ${secaoEscopoSql(mesRef)} = :escsecaoId
          ${filtroIds}
          and nvl(p.oficializada, 0) = 1
          and p.revisao = (
            select max(px.revisao)
              from sgn_esc_prog px
             where px.loja = p.loja
               and px.mes_ref = p.mes_ref
               and px.escfunc_id = p.escfunc_id
               and ${ativaSubSql}
          )
          and ${ativaSql}`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return Number(pick(result.rows[0], 'TOTAL', 'total') || 0) > 0;
  });
}

async function listDiasSecaoAtual({ lojaId, mesRef, escsecaoId }) {
  return withConnection(async (connection) => {
    const ativaSql = await getAtivaSql(connection, 'p');
    const ativaSubSql = await getAtivaSql(connection, 'px');
    const result = await connection.execute(
      `select
          p.escprog_id,
          p.mes_ref,
          p.revisao,
          p.oficializada,
          p.loja,
          p.chapa,
          p.escfunc_id,
          ${secaoEscopoSql(mesRef)} as escsecao_id,
          p.escfuncao_id,
          d.escprogdia_id,
          d.dt,
          d.hr_ent1,
          d.hr_sai1,
          d.hr_ent2,
          d.hr_sai2,
          d.programacao, d.jornada_minutos, d.intervalo_minutos
       from sgn_esc_prog p
       left join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
       where p.loja = :lojaId
         and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         and ${secaoEscopoSql(mesRef)} = :escsecaoId
         and p.revisao = (
           select max(px.revisao)
             from sgn_esc_prog px
            where px.loja = p.loja
              and px.mes_ref = p.mes_ref
              and px.escfunc_id = p.escfunc_id
              and ${ativaSubSql}
         )
         and ${ativaSql}
       order by p.escfunc_id, d.dt`,
      { lojaId: Number(lojaId), mesRef, escsecaoId: Number(escsecaoId) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return result.rows || [];
  });
}

function filtrarCabecalhosInativosSemDias(rows) {
  return rows.filter((row) => {
    if (pick(row, 'ESCPROGDIA_ID', 'escprogdia_id')) return true;
    if (Object.hasOwn(row, 'CADASTRO_ESCFUNC_ID') || Object.hasOwn(row, 'cadastro_escfunc_id')) {
      if (!pick(row, 'CADASTRO_ESCFUNC_ID', 'cadastro_escfunc_id')) return false;
    }
    if (!permiteEscala(pick(row, 'FUNCIONARIO_STATUS', 'funcionario_status'))) return false;
    const secaoCadastro = pick(row, 'CADASTRO_SECAO_ID', 'cadastro_secao_id');
    return !secaoCadastro || Number(secaoCadastro) === Number(pick(row, 'ESCSECAO_ID', 'escsecao_id'));
  });
}

const SEM_AJUSTES_DESLIGAMENTO = Object.freeze({ funcionarios: 0, dias: 0, oficializadas: 0, inativos: 0 });

// reconciliar = false deixa a leitura sem escrita; o recorte de desligados fica com o job
// (dismissalReconciliationJob). Enquanto o job nao estiver ligado, as rotas mantem true.
async function getEscalaMensal({ lojaId, mesRef, secoesPermitidas = null, reconciliar = true }) {
  return withConnection(async (connection) => {
    // A primeira leitura apos a sincronizacao do RM aplica o recorte pendente antes de montar a escala.
    const ajustesDesligamento = reconciliar
      ? await reconciliarDesligamentosComConnection(connection, { lojaId, mesRef, secoesPermitidas })
      : { ...SEM_AJUSTES_DESLIGAMENTO };
    const revisaoLoja = await getRevisaoLiberadaParaEscopo(connection, { lojaId, mesRef, secoesPermitidas });
    if (revisaoLoja === null) return { revisao: null, status: null, dias: [], funcionarios: [], secoes: [], ajustesDesligamento };
    const funcionarioColumns = await getTableColumns(connection, 'SGN_ESC_FUNCIONARIO');
    const hasFuncionarioSubsecao = funcionarioColumns.has('ESCSUBSECAO_ID');
    const dtDemissSelect = funcionarioColumns.has('DT_DEMISS') ? 'f.dt_demiss' : 'cast(null as date) as dt_demiss';
    const subsecaoSelect = hasFuncionarioSubsecao ? 'f.escsubsecao_id' : 'cast(null as number) as escsubsecao_id';
    const subsecaoDescrSelect = hasFuncionarioSubsecao ? 'ss.descr as subsecao_descr' : 'cast(null as varchar2(100)) as subsecao_descr';
    const subsecaoJoinSql = hasFuncionarioSubsecao ? 'left join sgn_esc_subsecao ss on ss.escsubsecao_id = f.escsubsecao_id and ss.escsecao_id = p.escsecao_id' : '';
    const ativaSql = await getAtivaSql(connection, 'p');
    const ativaSubSql = await getAtivaSql(connection, 'px');
    const secaoAtivaSql = await getSecaoAtivaProgSql(connection, 'p', mesRef);
    const binds = { lojaId, mesRef };
    const secaoFilters = [];
    addSecoesPermitidasFilter(secaoFilters, binds,
      isMesFinalizado(mesRef) ? 'p.escsecao_id' : 'nvl(f.escsecao_id, p.escsecao_id)', secoesPermitidas);
    const secaoSql = secaoFilters.length ? `and ${secaoFilters.join(' and ')}` : '';

    const result = await connection.execute(
      `select
          p.escprog_id,
          p.mes_ref,
          p.revisao,
          p.oficializada,
          case when exists (
                 select 1 from sgn_esc_prog px
                  where px.loja = p.loja and px.mes_ref = p.mes_ref and px.escfunc_id = p.escfunc_id
                    and ${ativaSubSql} and nvl(px.oficializada, 0) = 1)
               or exists (
                 select 1 from sgn_esc_rm_envio e
                   join sgn_esc_prog px on px.loja = e.loja and px.mes_ref = e.mes_ref
                    and px.escfunc_id = e.escfunc_id and px.revisao = e.revisao and ${ativaSubSql}
                  where e.loja = p.loja and e.mes_ref = p.mes_ref and e.escfunc_id = p.escfunc_id)
               then 1 else 0 end as ja_oficializada,
          p.loja,
          p.chapa,
          p.escfunc_id,
          f.escfunc_id as cadastro_escfunc_id,
          (select nvl(l.todas_secoes_habilitadas, 0) from sgn_esc_loja l where l.loja = p.loja) as loja_todas_secoes_habilitadas,
          p.escsecao_id,
          f.escsecao_id as cadastro_secao_id,
          cs.cod_secao as cadastro_cod_secao,
          cs.descr as cadastro_secao_descr,
          p.escfuncao_id,
          f.nome,
          ${dtDemissSelect},
          f.status as funcionario_status,
          fn_atual.descr as cadastro_funcao_descr,
          ${subsecaoSelect},
          ${subsecaoDescrSelect},
          s.cod_secao,
          s.descr as secao_descr,
          fn.descr as funcao_descr,
          d.escprogdia_id,
          d.dt,
          d.hr_ent1,
          d.hr_sai1,
          d.hr_ent2,
          d.hr_sai2,
          d.programacao, d.jornada_minutos, d.intervalo_minutos,
          case
            when ${MES_FINALIZADO_SQL} then 'FINALIZADA'
            when trunc(p.mes_ref, 'MM') > trunc(sysdate, 'MM') then 'AGENDADA'
            when p.revisao > 0 then 'MODIFICADA'
            else 'ATIVA'
          end as status
       from sgn_esc_prog p
       left join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id
       left join sgn_esc_secao cs on cs.escsecao_id = f.escsecao_id
       ${subsecaoJoinSql}
       left join sgn_esc_secao s on s.escsecao_id = p.escsecao_id
       left join sgn_esc_funcao fn on fn.escfuncao_id = p.escfuncao_id
       left join sgn_esc_funcao fn_atual on fn_atual.escfuncao_id = f.escfuncao_id
       left join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
       where p.loja = :lojaId
         and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         ${secaoSql}
         and ${secaoAtivaSql}
         and p.revisao = (
           select max(px.revisao)
           from sgn_esc_prog px
           where px.loja = p.loja
             and px.mes_ref = p.mes_ref
             and px.escfunc_id = p.escfunc_id
             and ${ativaSubSql}
         )
         and ${ativaSql}
       order by s.descr, f.nome, p.chapa, d.dt`,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const { rows: rowsProjetadas, pendencias: pendenciasDesligamento } = projetarDemissoesNaEscala(result.rows || []);
    let todasSecoesHabilitadas = result.rows.some((row) => Number(row.LOJA_TODAS_SECOES_HABILITADAS) === 1);
    if (!result.rows.length) {
      const lojaResult = await connection.execute(
        'select nvl(todas_secoes_habilitadas, 0) as habilitada from sgn_esc_loja where loja = :lojaId',
        { lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      todasSecoesHabilitadas = Number(lojaResult.rows[0]?.HABILITADA || 0) === 1;
    }
    const rows = filtrarLinhasForaDoEscopoAtual(filtrarCabecalhosInativosSemDias(rowsProjetadas), mesRef, lojaId, todasSecoesHabilitadas);
    rows.forEach((row) => { row.ESCSECAO_ID_ESCALA = row.ESCSECAO_ID; });
    const funcionariosCatalogoCompleto = await catalogService.listFuncionariosByLoja(lojaId, { mesRef, secoesPermitidas });
    const funcionariosCatalogo = todasSecoesHabilitadas ? funcionariosCatalogoCompleto
      : filtrarFuncionariosCatalogoPorSecoesEscala(funcionariosCatalogoCompleto, rows);
    const catalogoPorFuncionario = new Map((funcionariosCatalogo || [])
      .map((funcionario) => [String(pick(funcionario, 'ESCFUNC_ID', 'escfunc_id')), funcionario]));
    rows.forEach((row) => {
      const atual = catalogoPorFuncionario.get(String(pick(row, 'ESCFUNC_ID', 'escfunc_id')));
      if (!atual) return;
      row.CHAPA = pick(atual, 'CHAPA', 'chapa') || pick(row, 'CHAPA', 'chapa');
      row.NOME = pick(atual, 'NOME', 'nome') || pick(row, 'NOME', 'nome');
      if (!isMesFinalizado(mesRef)) {
        row.ESCSECAO_ID = pick(atual, 'ESCSECAO_ID', 'escsecao_id');
        row.COD_SECAO = pick(atual, 'COD_SECAO', 'cod_secao');
        row.SECAO_DESCR = pick(atual, 'SECAO_DESCR', 'secao_descr');
      }
      if (!isMesFinalizado(mesRef)) {
        row.ESCSUBSECAO_ID = pick(atual, 'ESCSUBSECAO_ID', 'escsubsecao_id');
        row.SUBSECAO_DESCR = pick(atual, 'SUBSECAO_DESCR', 'subsecao_descr');
        row.ESCFUNCAO_ID = pick(atual, 'ESCFUNCAO_ID', 'escfuncao_id') || pick(row, 'ESCFUNCAO_ID', 'escfuncao_id');
        row.FUNCAO_DESCR = pick(atual, 'FUNCAO_DESCR', 'funcao_descr') || pick(row, 'FUNCAO_DESCR', 'funcao_descr');
      }
    });
    const transferHistory = await connection.execute(
      `select t.escfunc_id, to_char(t.dt_vigencia, 'YYYY-MM-DD') as vigencia,
              t.origem_id, t.destino_id,
              origem.descr as origem_nome, destino.descr as destino_nome
         from sgn_esc_transfer_sub t
         left join sgn_esc_funcionario f_transfer on f_transfer.escfunc_id = t.escfunc_id
         left join sgn_esc_subsecao origem on origem.escsubsecao_id = t.origem_id
         left join sgn_esc_subsecao destino on destino.escsubsecao_id = t.destino_id
        where t.loja = :lojaId
          and (t.status = 'C' or (t.status in ('P', 'E', 'F') and f_transfer.escsubsecao_id = t.destino_id))
        order by t.escfunc_id, t.dt_vigencia, t.transf_id`,
      { lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const transferDates = await catalogService.listTransferDatesByLojaMes(lojaId, mesRef, connection);
    aplicarHistoricoSubsecoes(rows, transferHistory.rows || []);
    if (!isMesFinalizado(mesRef)) {
      rows.forEach((row) => {
        if (Number(row.ESCSECAO_ID_ESCALA) === Number(row.ESCSECAO_ID)) return;
        const atual = catalogoPorFuncionario.get(String(row.ESCFUNC_ID));
        row.ESCSUBSECAO_ID = pick(atual, 'ESCSUBSECAO_ID', 'escsubsecao_id') || null;
        row.SUBSECAO_DESCR = pick(atual, 'SUBSECAO_DESCR', 'subsecao_descr') || null;
      });
    }
    projetarPortariaNaFrente(rows, funcionariosCatalogo, mesRef);
    const inicio = getOperationalPeriod(mesRef).inicio;
    const fim = getMonthEndIso(mesRef);
    let ausencias = await listAusenciasEscalaMensalComConnection(connection, { lojaId, inicio, fim });
    if (Array.isArray(secoesPermitidas)) {
      const funcionariosPermitidos = new Set();
      const chapasPermitidas = new Set();
      funcionariosCatalogo.forEach((funcionario) => {
        const escfuncId = pick(funcionario, 'ESCFUNC_ID', 'escfunc_id');
        const chapa = pick(funcionario, 'CHAPA', 'chapa');
        if (escfuncId) funcionariosPermitidos.add(String(escfuncId));
        if (chapa) chapasPermitidas.add(String(chapa));
      });
      ausencias = ausencias.filter((ausencia) => {
        const escfuncId = pick(ausencia, 'ESCFUNC_ID', 'escfunc_id');
        const chapa = pick(ausencia, 'CHAPA', 'chapa');
        return funcionariosPermitidos.has(String(escfuncId)) || chapasPermitidas.has(String(chapa));
      });
    }
    let fixos = await listFixosEscalaComConnection(connection, { lojaId, mesRef });
    const demissoesPorFuncionario = new Map((result.rows || [])
      .filter((row) => pick(row, 'DT_DEMISS', 'dt_demiss'))
      .map((row) => [String(pick(row, 'ESCFUNC_ID', 'escfunc_id')), formatDateValue(pick(row, 'DT_DEMISS', 'dt_demiss'))]));
    const inativosPorFuncionario = new Set((result.rows || [])
      .filter((row) => !permiteEscala(pick(row, 'FUNCIONARIO_STATUS', 'funcionario_status')))
      .map((row) => String(pick(row, 'ESCFUNC_ID', 'escfunc_id'))));
    fixos = fixos.filter((fixo) => {
      const id = String(pick(fixo, 'ESCFUNC_ID', 'escfunc_id'));
      const data = formatDateValue(pick(fixo, 'DT', 'dt'));
      const demissao = demissoesPorFuncionario.get(id);
      return (!demissao || data <= demissao) && (!inativosPorFuncionario.has(id) || data < getHojeIso());
    });
    if (Array.isArray(secoesPermitidas)) {
      const permitidasSet = new Set(secoesPermitidas.map(Number).filter(Boolean));
      fixos = fixos.filter((fixo) => {
        const secaoCadastro = catalogoPorFuncionario.get(String(pick(fixo, 'ESCFUNC_ID', 'escfunc_id')));
        const secaoId = !isMesFinalizado(mesRef) && secaoCadastro
          ? pick(secaoCadastro, 'ESCSECAO_ID', 'escsecao_id')
          : pick(fixo, 'ESCSECAO_ID', 'escsecao_id');
        return permitidasSet.has(Number(secaoId));
      });
    }
    const fixosMap = new Map(fixos.map((fixo) => [
      `${pick(fixo, 'ESCFUNC_ID', 'escfunc_id')}|${formatDateValue(pick(fixo, 'DT', 'dt'))}`,
      fixo
    ]));
    rows.forEach((row) => {
      const fixo = fixosMap.get(`${pick(row, 'ESCFUNC_ID', 'escfunc_id')}|${formatDateValue(pick(row, 'DT', 'dt'))}`);
      if (!fixo) return;
      row.FIXO_ESCALA = 1;
      row.JUSTIFICATIVA_ALTERACAO = pick(fixo, 'JUSTIFICATIVA', 'justificativa');
    });
    const ausenciasIndice = criarIndiceAusencias(ausencias);
    rows.forEach((row) => {
      const data = formatDateValue(pick(row, 'DT', 'dt'));
      if (!data) return;
      const ausencia = encontrarAusenciaFuncionario(ausenciasIndice, row, data);
      if (!ausencia) return;
      const motivo = pick(ausencia, 'MOTIVO', 'motivo') || 'Ausencia';
      const sigla = normalizarAusenciaSigla(motivo);
      row.PROGRAMACAO = sigla;
      row.HR_ENT1 = sigla;
      row.HR_SAI1 = sigla;
      row.HR_ENT2 = sigla;
      row.HR_SAI2 = sigla;
      row.AUSENCIA_OBRIGATORIA = 1;
      row.MOTIVO_AUSENCIA = motivo;
    });
    const diasAusentes = projetarDiasAusentes(rows, funcionariosCatalogo, ausencias, inicio, fim);
    aplicarHistoricoSubsecoes(diasAusentes, transferHistory.rows || []);
    rows.push(...diasAusentes);
    corrigirPorteiroFuncaoDivergente(rows, funcionariosCatalogo, mesRef);
    const funcionariosMap = new Map();
    const secoesMap = new Map();
    const ensureSecaoMap = (secao) => {
      const escsecaoId = pick(secao, 'ESCSECAO_ID', 'escsecao_id');
      if (!escsecaoId) return null;
      const secaoKey = String(escsecaoId);
      if (!secoesMap.has(secaoKey)) {
        secoesMap.set(secaoKey, {
          ESCSECAO_ID: escsecaoId,
          COD_SECAO: pick(secao, 'COD_SECAO', 'cod_secao'),
          DESCR: pick(secao, 'SECAO_DESCR', 'secao_descr', 'DESCR', 'descr'),
          FUNCIONARIOS: new Set(),
          GERADOS: new Set(),
          OFICIALIZADA: 0
        });
      }
      if (Number(pick(secao, 'OFICIALIZADA', 'oficializada') || 0) === 1) {
        secoesMap.get(secaoKey).OFICIALIZADA = 1;
      }
      return secoesMap.get(secaoKey);
    };
    const ensureFuncionarioMap = (funcionario, gerada = 0, preservarAlocacao = false) => {
      const escfuncId = pick(funcionario, 'ESCFUNC_ID', 'escfunc_id');
      if (!escfuncId) return;
      const key = String(escfuncId);
      const atual = funcionariosMap.get(key) || {};
      funcionariosMap.set(key, {
        ...atual,
        ESCFUNC_ID: escfuncId,
        CHAPA: pick(funcionario, 'CHAPA', 'chapa') || atual.CHAPA,
        NOME: pick(funcionario, 'NOME', 'nome') || atual.NOME,
        ESCSECAO_ID: preservarAlocacao && atual.ESCSECAO_ID ? atual.ESCSECAO_ID : pick(funcionario, 'ESCSECAO_ID', 'escsecao_id') || atual.ESCSECAO_ID,
        ESCSECAO_ID_ESCALA: pick(funcionario, 'ESCSECAO_ID_ESCALA', 'escsecao_id_escala') || atual.ESCSECAO_ID_ESCALA || null,
        ESCSUBSECAO_ID: preservarAlocacao && atual.ESCSECAO_ID ? atual.ESCSUBSECAO_ID : pick(funcionario, 'ESCSUBSECAO_ID', 'escsubsecao_id'),
        SUBSECAO_DESCR: preservarAlocacao && atual.ESCSECAO_ID ? atual.SUBSECAO_DESCR : pick(funcionario, 'SUBSECAO_DESCR', 'subsecao_descr'),
        ESCFUNCAO_ID: preservarAlocacao && atual.ESCFUNCAO_ID ? atual.ESCFUNCAO_ID
          : pick(funcionario, 'ESCFUNCAO_ID', 'escfuncao_id') || atual.ESCFUNCAO_ID,
        COD_SECAO: preservarAlocacao && atual.ESCSECAO_ID ? atual.COD_SECAO : pick(funcionario, 'COD_SECAO', 'cod_secao') || atual.COD_SECAO,
        SECAO_DESCR: preservarAlocacao && atual.ESCSECAO_ID ? atual.SECAO_DESCR : pick(funcionario, 'SECAO_DESCR', 'secao_descr') || atual.SECAO_DESCR,
        FUNCAO_DESCR: preservarAlocacao && atual.FUNCAO_DESCR ? atual.FUNCAO_DESCR
          : pick(funcionario, 'FUNCAO_DESCR', 'funcao_descr') || atual.FUNCAO_DESCR,
        REGIME_ESCALA: pick(funcionario, 'REGIME_ESCALA', 'regime_escala') || atual.REGIME_ESCALA || '5X2',
        DT_ANCORA_12X36: pick(funcionario, 'DT_ANCORA_12X36', 'dt_ancora_12x36') || atual.DT_ANCORA_12X36 || null,
        REGIME_MES_INICIO: pick(funcionario, 'REGIME_MES_INICIO', 'regime_mes_inicio') || atual.REGIME_MES_INICIO || null,
        DT_DEMISS: pick(funcionario, 'DT_DEMISS', 'dt_demiss') ?? atual.DT_DEMISS ?? null,
        STATUS: pick(funcionario, 'FUNCIONARIO_STATUS', 'funcionario_status')
          || (preservarAlocacao ? pick(funcionario, 'STATUS', 'status') : null)
          || atual.STATUS || 'A',
        HR_ENT1: pick(funcionario, 'HR_ENT1', 'hr_ent1') || atual.HR_ENT1,
        HR_SAI1: pick(funcionario, 'HR_SAI1', 'hr_sai1') || atual.HR_SAI1,
        HR_ENT2: pick(funcionario, 'HR_ENT2', 'hr_ent2') || atual.HR_ENT2,
        HR_SAI2: pick(funcionario, 'HR_SAI2', 'hr_sai2') || atual.HR_SAI2,
        GERADA: gerada || atual.GERADA || 0
      });
    };
    rows.forEach((row) => {
      const escfuncId = pick(row, 'ESCFUNC_ID', 'escfunc_id');
      const escsecaoId = pick(row, 'ESCSECAO_ID', 'escsecao_id');
      ensureFuncionarioMap(row, pick(row, 'ESCPROGDIA_ID', 'escprogdia_id') ? 1 : 0);
      if (escsecaoId) {
        const secao = ensureSecaoMap(row);
        secao.FUNCIONARIOS.add(String(escfuncId));
        if (pick(row, 'ESCPROGDIA_ID', 'escprogdia_id')) secao.GERADOS.add(String(escfuncId));
      }
    });
    funcionariosCatalogo.forEach((funcionario) => {
      const escfuncId = pick(funcionario, 'ESCFUNC_ID', 'escfunc_id');
      const atual = funcionariosMap.get(String(escfuncId));
      const portariaHistorica = atual && isPortariaSection({ COD_SECAO: atual.COD_SECAO, DESCR: atual.SECAO_DESCR })
        && Number(atual.ESCSECAO_ID) !== Number(pick(funcionario, 'ESCSECAO_ID', 'escsecao_id'));
      ensureFuncionarioMap(funcionario, atual?.GERADA || 0, isMesFinalizado(mesRef) && !portariaHistorica);
      const secao = ensureSecaoMap(funcionario);
      if (secao) secao.FUNCIONARIOS.add(String(escfuncId));
    });
    for (const funcionario of funcionariosMap.values()) {
      const cadastro = catalogoPorFuncionario.get(String(funcionario.ESCFUNC_ID));
      funcionario.DT_ADMISS = pick(cadastro, 'DT_ADMISS', 'dt_admiss') || null;
      funcionario.DT_HR_INCL = pick(cadastro, 'DT_HR_INCL', 'dt_hr_incl') || null;
      funcionario.DT_TRANSFERENCIA = transferDates.get(Number(funcionario.ESCFUNC_ID)) || null;
    }

    const funcionariosAtuaisPorSecao = new Map();
    for (const funcionario of funcionariosMap.values()) {
      const id = String(funcionario.ESCSECAO_ID || '');
      funcionariosAtuaisPorSecao.set(id, (funcionariosAtuaisPorSecao.get(id) || 0) + 1);
    }

    return {
      revisao: revisaoLoja,
      todasSecoesHabilitadas,
      status: getMesStatus(mesRef, revisaoLoja),
      oficializada: rows.some((row) => Number(pick(row, 'OFICIALIZADA', 'oficializada') || 0) === 1) ? 1 : 0,
      dias: rows.filter((row) => pick(row, 'ESCPROGDIA_ID', 'escprogdia_id') || row.AUSENCIA_PROJETADA),
      pendenciasDesligamento,
      ajustesDesligamento,
      funcionarios: [...funcionariosMap.values()],
      fixos,
      ausencias,
      secoes: [...secoesMap.values()].filter((secao) =>
        isMesFinalizado(mesRef) || !isPortariaSection(secao)
          || (funcionariosAtuaisPorSecao.get(String(secao.ESCSECAO_ID)) || 0) > 0).map((secao) => ({
        ESCSECAO_ID: secao.ESCSECAO_ID,
        COD_SECAO: secao.COD_SECAO,
        DESCR: secao.DESCR,
        FUNCIONARIOS: funcionariosAtuaisPorSecao.get(String(secao.ESCSECAO_ID)) || 0,
        GERADOS: secao.GERADOS.size,
        OFICIALIZADA: secao.OFICIALIZADA
      }))
    };
  });
}
async function getEscalaHeader(escprogId) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select escprog_id, mes_ref, escfunc_id, escsecao_id, escfuncao_id, loja, chapa, revisao, oficializada
       from sgn_esc_prog
       where escprog_id = :escprogId`,
      { escprogId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows[0] || null;
  });
}

async function getEscalaDias(escprogId) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
       from sgn_esc_prog_dia
       where escprog_id = :escprogId
       order by dt`,
      { escprogId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    return result.rows;
  });
}

async function getEscalaFuncionarioAtual({ lojaId, mesRef, escfuncId }) {
  return withConnection(async (connection) => {
    const latestFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId });
    if (latestFuncionarioRevision === null) return null;
    const ativaSql = await getAtivaSql(connection, 'p');
    const result = await connection.execute(
      `select
          p.escprog_id,
          p.mes_ref,
          p.revisao,
          p.oficializada,
          p.loja,
          p.chapa,
          p.escfunc_id,
          p.escsecao_id,
          p.escfuncao_id,
          d.escprogdia_id,
          d.dt,
          d.hr_ent1,
          d.hr_sai1,
          d.hr_ent2,
          d.hr_sai2,
          d.programacao, d.jornada_minutos, d.intervalo_minutos
       from sgn_esc_prog p
       left join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
       where p.loja = :lojaId
         and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         and p.escfunc_id = :escfuncId
         and p.revisao = :latestFuncionarioRevision
         and ${ativaSql}
       order by d.dt`,
      { lojaId, mesRef, escfuncId, latestFuncionarioRevision },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const rows = result.rows || [];
    if (!rows.length) return null;
    return {
      header: rows[0],
      revisao: latestFuncionarioRevision,
      dias: rows.filter((row) => pick(row, 'ESCPROGDIA_ID', 'escprogdia_id'))
    };
  });
}

async function getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId }) {
  const latestFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId });
  if (latestFuncionarioRevision === null) return null;
  const ativaSql = await getAtivaSql(connection, 'p');
  const result = await connection.execute(
    `select
        p.escprog_id,
        p.mes_ref,
        p.revisao,
        p.oficializada,
        p.loja,
        p.chapa,
        p.escfunc_id,
        p.escsecao_id,
        p.escfuncao_id,
        d.escprogdia_id,
        d.dt,
        d.hr_ent1,
        d.hr_sai1,
        d.hr_ent2,
        d.hr_sai2,
        d.programacao, d.jornada_minutos, d.intervalo_minutos
     from sgn_esc_prog p
     left join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
     where p.loja = :lojaId
       and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       and p.escfunc_id = :escfuncId
       and p.revisao = :latestFuncionarioRevision
       and ${ativaSql}
     order by d.dt`,
    { lojaId, mesRef, escfuncId, latestFuncionarioRevision },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  const rows = result.rows || [];
  if (!rows.length) return null;
  return {
    header: rows[0],
    revisao: latestFuncionarioRevision,
    dias: rows.filter((row) => pick(row, 'ESCPROGDIA_ID', 'escprogdia_id'))
  };
}

async function updateEscalaDia({ escprogId, escprogdiaId, data, actor }) {
  return withConnection(async (connection) => {
    try {
      const headerResult = await connection.execute(
        `select escprog_id, mes_ref, escfunc_id, escsecao_id, escfuncao_id, loja, chapa, revisao, oficializada
         from sgn_esc_prog
         where escprog_id = :escprogId`,
        { escprogId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const header = headerResult.rows[0];
      if (!header) return null;

      const mesRef = pick(header, 'MES_REF', 'mes_ref');
      const mesRefKey = formatDateValue(mesRef);
      const loja = Number(pick(header, 'LOJA', 'loja'));
      const revisaoAtual = Number(pick(header, 'REVISAO', 'revisao'));
      const escfuncId = Number(pick(header, 'ESCFUNC_ID', 'escfunc_id'));
      if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, 'EDITAR_DIA_ESCALA')) {
        const error = new Error('Escala finalizada nao pode ser editada.');
        error.statusCode = 422;
        throw error;
      }

      const locked = await connection.execute(
        `select escfunc_id, escsecao_id, escfuncao_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario
         where escfunc_id = :escfuncId and loja = :loja for update wait 5`,
        { escfuncId, loja }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!locked.rows.length) {
        const error = new Error('Funcionario nao encontrado para a loja.');
        error.statusCode = 404;
        throw error;
      }

      const latestFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId: loja, mesRef: mesRefKey, escfuncId });
      if (latestFuncionarioRevision === null || revisaoAtual !== latestFuncionarioRevision) {
        const error = new Error('Apenas a revisao mais recente do funcionario pode ser editada.');
        error.statusCode = 409;
        throw error;
      }

      const targetDayResult = await connection.execute(
        `select dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
         from sgn_esc_prog_dia
         where escprogdia_id = :escprogdiaId
           and escprog_id = :escprogId`,
        { escprogId, escprogdiaId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const targetDay = targetDayResult.rows[0];
      if (!targetDay) return null;
      const targetDate = pick(targetDay, 'DT', 'dt');
      assertSemNovaProgramacaoAposDemissao([{ data: targetDate }], [], pick(locked.rows[0], 'DT_DEMISS', 'dt_demiss'));
      assertSemNovaProgramacaoAntesAdmissao([{ data: targetDate, programacao: data.PROGRAMACAO, hrEnt1: data.HR_ENT1, hrSai1: data.HR_SAI1, hrEnt2: data.HR_ENT2, hrSai2: data.HR_SAI2 }],
        [targetDay], pick(locked.rows[0], 'DT_ADMISS', 'dt_admiss'));
      assertSemDiasFuturosParaInativo([{ data: targetDate }], pick(locked.rows[0], 'STATUS', 'status'));
      if (isDiaBloqueadoParaEdicao(targetDate) && !podeRetificarRetroativamente(actor, 'EDITAR_DIA_ESCALA')
        && !(actor && isAjusteSomenteHorarioTrabalho(targetDay, { programacao: data.PROGRAMACAO }))) {
        const error = new Error('Dias ja passados nao podem ser alterados manualmente.');
        error.statusCode = 422;
        throw error;
      }
      const latestAnyFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId: loja, mesRef: mesRefKey, escfuncId, includeInactive: true });
      const nextRevision = latestAnyFuncionarioRevision === null ? latestFuncionarioRevision + 1 : latestAnyFuncionarioRevision + 1;

      const headerInsert = await connection.execute(
        `insert into sgn_esc_prog (
            escprog_id, mes_ref, escfunc_id, escsecao_id, escfuncao_id, loja, chapa, revisao, oficializada, dt_hr_incl
         ) values (
            sgn_esc_prog_seq.nextval, :mesRef, :escfuncId, :escsecaoId, :escfuncaoId, :loja, :chapa, :revisao, 0, sysdate
         )
         returning escprog_id into :escprogId`,
        {
          mesRef,
          escfuncId,
          escsecaoId: isMesFinalizado(mesRefKey) ? pick(header, 'ESCSECAO_ID', 'escsecao_id')
            : pick(locked.rows[0], 'ESCSECAO_ID', 'escsecao_id'),
          escfuncaoId: isMesFinalizado(mesRefKey) ? pick(header, 'ESCFUNCAO_ID', 'escfuncao_id')
            : pick(locked.rows[0], 'ESCFUNCAO_ID', 'escfuncao_id'),
          loja,
          chapa: pick(header, 'CHAPA', 'chapa'),
          revisao: nextRevision,
          escprogId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
        },
        { autoCommit: false }
      );

      const newTargetEscprogId = headerInsert.outBinds.escprogId[0];
      await connection.execute(
        `insert into sgn_esc_prog_dia (
            escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
         )
         select sgn_esc_prog_dia_seq.nextval,
                :newTargetEscprogId,
                dt,
                case when escprogdia_id = :escprogdiaId then :hrEnt1 else hr_ent1 end,
                case when escprogdia_id = :escprogdiaId then :hrSai1 else hr_sai1 end,
                case when escprogdia_id = :escprogdiaId then :hrEnt2 else hr_ent2 end,
                case when escprogdia_id = :escprogdiaId then :hrSai2 else hr_sai2 end,
                case when escprogdia_id = :escprogdiaId then :programacao else programacao end,
                jornada_minutos, intervalo_minutos
         from sgn_esc_prog_dia
         where escprog_id = :escprogId`,
        {
          newTargetEscprogId,
          escprogId,
          escprogdiaId,
          hrEnt1: data.HR_ENT1,
          hrSai1: data.HR_SAI1,
          hrEnt2: data.HR_ENT2,
          hrSai2: data.HR_SAI2,
          programacao: data.PROGRAMACAO
        },
        { autoCommit: false }
      );
      await appendMudancaEscala(connection, {
        lojaId: loja, mesRef: mesRefKey, funcionario: header,
        anteriores: [targetDay],
        novos: [{
          data: formatDateValue(targetDate),
          hrEnt1: data.HR_ENT1, hrSai1: data.HR_SAI1,
          hrEnt2: data.HR_ENT2, hrSai2: data.HR_SAI2,
          programacao: data.PROGRAMACAO
        }],
        revisaoAnterior: revisaoAtual, revisaoNova: nextRevision,
        actor, operacaoId: escalaEventService.createOperationId(),
        acao: 'EDITAR_DIA_ESCALA', origem: actor ? 'USUARIO' : 'SISTEMA',
        situacao: Number(pick(header, 'OFICIALIZADA', 'oficializada')) === 1 ? 'POS_OFICIALIZACAO' : 'RASCUNHO'
      });
      await connection.commit();

      const updated = await connection.execute(
        `select escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
         from sgn_esc_prog_dia
         where escprog_id = :newTargetEscprogId
           and dt = :targetDate`,
        { newTargetEscprogId, targetDate },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );

      const updatedRow = updated.rows[0] || null;
      if (updatedRow) {
        updatedRow.NEW_ESCPROG_ID = newTargetEscprogId;
        updatedRow.REVISAO = nextRevision;
      }
      return updatedRow;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}
async function saveEscala({ lojaId, mesRef, funcionario, dias, oficializada = 0 }) {
  const saved = await saveEscalasBatch({ lojaId, mesRef, funcionarios: [{ ...funcionario, dias }], oficializada });
  return saved[0] || null;
}

async function insertEscalaOracle(connection, { lojaId, mesRef, funcionario, dias, oficializada = 0, revisao }) {
  const escfuncId = funcionario.escfuncId || funcionario.ESCFUNC_ID;
  const funcionarioDb = await getFuncionarioEscala(connection, escfuncId);
  if (!funcionarioDb) {
    const error = new Error(`Funcionario ${escfuncId} nao encontrado em SGN_ESC_FUNCIONARIO.`);
    error.statusCode = 422;
    throw error;
  }

  const escsecaoId = isMesFinalizado(mesRef)
    ? funcionario.escsecaoId || funcionario.ESCSECAO_ID || funcionarioDb.ESCSECAO_ID
    : funcionarioDb.ESCSECAO_ID;
  const escfuncaoId = isMesFinalizado(mesRef)
    ? funcionario.escfuncaoId || funcionario.ESCFUNCAO_ID || funcionarioDb.ESCFUNCAO_ID
    : funcionarioDb.ESCFUNCAO_ID;
  const lojaFuncionario = Number(funcionarioDb.LOJA) || Number(lojaId);
  const chapa = funcionario.chapa || funcionario.CHAPA || funcionarioDb.CHAPA;
  const progColumnDetails = await getTableColumnDetails(connection, 'SGN_ESC_PROG');
  const progColumns = new Set(progColumnDetails.keys());
  const primeiroDiaTrabalho = (dias || []).find((dia) => String(dia.programacao || dia.PROGRAMACAO || 'TRB').toUpperCase() === 'TRB');
  const horarioOficial = funcionario.turnoOficial || {
    escsecaoTurnoId: funcionario.escsecaoTurnoId || funcionario.ESCSECAOTURNO_ID || null,
    hrEnt1: primeiroDiaTrabalho?.hrEnt1 || primeiroDiaTrabalho?.HR_ENT1 || null,
    hrSai1: primeiroDiaTrabalho?.hrSai1 || primeiroDiaTrabalho?.HR_SAI1 || null,
    hrEnt2: primeiroDiaTrabalho?.hrEnt2 || primeiroDiaTrabalho?.HR_ENT2 || null,
    hrSai2: primeiroDiaTrabalho?.hrSai2 || primeiroDiaTrabalho?.HR_SAI2 || null
  };

  const headerColumns = ['escprog_id', 'mes_ref', 'escfunc_id', 'escsecao_id', 'escfuncao_id', 'loja', 'chapa'];
  const headerValues = ['sgn_esc_prog_seq.nextval', "to_date(:mesRef, 'YYYY-MM-DD')", ':escfuncId', ':escsecaoId', ':escfuncaoId', ':lojaId', ':chapa'];
  const headerBinds = {
    mesRef,
    escfuncId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCFUNC_ID', escfuncId),
    escsecaoId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCSECAO_ID', escsecaoId),
    escfuncaoId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCFUNCAO_ID', escfuncaoId),
    lojaId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'LOJA', lojaFuncionario),
    chapa,
    revisao: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'REVISAO', revisao),
    oficializada: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'OFICIALIZADA', oficializada),
    escprogId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
  };

  const optionalHeaderFields = [
    ['ESCSECAOTURNO_ID', 'escsecaoTurnoId', horarioOficial.escsecaoTurnoId],
    ['HR_OFICIAL_ENT1', 'hrOficialEnt1', horarioOficial.hrEnt1],
    ['HR_OFICIAL_SAI1', 'hrOficialSai1', horarioOficial.hrSai1],
    ['HR_OFICIAL_ENT2', 'hrOficialEnt2', horarioOficial.hrEnt2],
    ['HR_OFICIAL_SAI2', 'hrOficialSai2', horarioOficial.hrSai2]
  ];
  optionalHeaderFields.forEach(([column, bind, value]) => {
    if (!progColumns.has(column)) return;
    headerColumns.push(column.toLowerCase());
    headerValues.push(`:${bind}`);
    headerBinds[bind] = column === 'ESCSECAOTURNO_ID'
      ? normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', column, value)
      : value;
  });
  headerColumns.push('revisao', 'oficializada', 'dt_hr_incl');
  headerValues.push(':revisao', ':oficializada', 'sysdate');

  const header = await connection.execute(
    `insert into sgn_esc_prog (
        ${headerColumns.join(', ')}
     ) values (
        ${headerValues.join(', ')}
     )
     returning escprog_id into :escprogId`,
    headerBinds,
    { autoCommit: false }
  );

  const escprogId = header.outBinds.escprogId[0];
  const binds = (dias || []).map((dia) => normalizeDiaBind(escprogId, dia));

  if (binds.length > 0) {
    await connection.executeMany(
      `insert into sgn_esc_prog_dia (
          escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
       ) values (
          sgn_esc_prog_dia_seq.nextval, :escprogId, to_date(:dt, 'YYYY-MM-DD'), :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :programacao, :jornadaMinutos, :intervaloMinutos
       )`,
      binds,
      { autoCommit: false }
    );
  }

  return { escprogId, revisao, escsecaoId };
}

// Escopo do job: toda loja e competencia com escala ativa a partir do mes anterior
// (demissoes lancadas com atraso no RM ainda alcancam a competencia anterior).
async function listarEscoposReconciliacao() {
  return withConnection(async (connection) => {
    const ativaSql = await getAtivaSql(connection, 'p');
    const result = await connection.execute(
      `select distinct p.loja, to_char(p.mes_ref, 'YYYY-MM-DD') as mes_ref
         from sgn_esc_prog p
        where p.mes_ref >= add_months(trunc(sysdate, 'MM'), -1) and ${ativaSql}
        order by 1, 2`,
      {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return (result.rows || []).map((row) => ({
      lojaId: Number(pick(row, 'LOJA', 'loja')), mesRef: String(pick(row, 'MES_REF', 'mes_ref'))
    }));
  });
}

async function reconciliarDesligamentos({ lojaId, mesRef }) {
  return withConnection((connection) => reconciliarDesligamentosComConnection(connection, { lojaId, mesRef }));
}

async function reconciliarDesligamentosComConnection(connection, { lojaId, mesRef, secoesPermitidas = null, hojeIso = formatDateValue(new Date()) }) {
  const resumo = { funcionarios: 0, dias: 0, oficializadas: 0, inativos: 0 };
  const ativaSql = await getAtivaSql(connection, 'p');
  const ativaSubSql = await getAtivaSql(connection, 'px');
  const binds = { lojaId, mesRef, hojeIso, periodoFim: getOperationalPeriodIso(mesRef).fim };
  const filters = [];
  addSecoesPermitidasFilter(filters, binds, secaoEscopoSql(mesRef), secoesPermitidas);
  const filtroSecoes = filters.length ? `and ${filters.join(' and ')}` : '';
  const candidatos = await connection.execute(
    `select distinct p.escfunc_id, nvl(f.status, 'A') as funcionario_status
       from sgn_esc_prog p
       join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id
      where p.loja = :lojaId and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
        and ${ativaSql}
        ${filtroSecoes}
        and p.revisao = (
          select max(px.revisao) from sgn_esc_prog px
           where px.loja = p.loja and px.mes_ref = p.mes_ref
             and px.escfunc_id = p.escfunc_id and ${ativaSubSql}
        )
        and (
          (f.dt_demiss is not null
            and trunc(f.dt_demiss) <= to_date(:hojeIso, 'YYYY-MM-DD')
            and trunc(f.dt_demiss) <= to_date(:periodoFim, 'YYYY-MM-DD'))
          or (${statusPermiteEscalaSql('f.status', { negate: true })}
            and exists (
              select 1 from sgn_esc_prog_dia d
               where d.escprog_id = p.escprog_id
                 and trunc(d.dt) >= to_date(:hojeIso, 'YYYY-MM-DD')
            ))
        )`,
    binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const ids = [...new Set((candidatos.rows || []).map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'))).filter(Boolean))];
  if (!ids.length) return resumo;
  const inativos = new Set((candidatos.rows || [])
    .filter((row) => !permiteEscala(pick(row, 'FUNCIONARIO_STATUS', 'funcionario_status')))
    .map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'))));
  const ontem = new Date(`${hojeIso}T12:00:00Z`);
  ontem.setUTCDate(ontem.getUTCDate() - 1);
  const limiteInativo = ontem.toISOString().slice(0, 10);

  try {
    const demissoes = await lockFuncionariosEscala(connection, lojaId, ids.map((escfuncId) => ({ escfuncId })));
    const operacaoId = escalaEventService.createOperationId();
    for (const escfuncId of ids) {
      const dataDemissao = formatDateValue(demissoes.get(escfuncId));
      const desligadoConfirmado = Boolean(dataDemissao && dataDemissao <= hojeIso && dataDemissao <= binds.periodoFim);
      const inativo = inativos.has(escfuncId) && (!dataDemissao || limiteInativo < dataDemissao);
      const dataLimite = inativo ? limiteInativo : dataDemissao;
      if (!dataLimite) continue;
      const atual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
      if (!atual) continue;
      const grupos = new Map();
      for (const dia of atual.dias) {
        const escprogId = Number(pick(dia, 'ESCPROG_ID', 'escprog_id'));
        if (!grupos.has(escprogId)) grupos.set(escprogId, { header: dia, dias: [] });
        grupos.get(escprogId).dias.push(dia);
      }
      if (desligadoConfirmado) {
        if (!(await hasProgAtivaColumn(connection))) {
          const error = new Error('Coluna ATIVA indisponivel para retirar funcionario desligado. Execute a migration 20260630_add_prog_ativa.sql.');
          error.statusCode = 503;
          throw error;
        }
        await connection.execute(
          `update sgn_esc_prog set ativa = 0
            where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
              and escfunc_id = :escfuncId and nvl(ativa, 1) = 1`,
          { lojaId, mesRef, escfuncId }, { autoCommit: false }
        );
        await connection.execute(
          `update sgn_esc_rm_envio
              set status = 'SUPERADO', erro = :motivoAjuste, dt_hr_alter = sysdate
            where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
              and escfunc_id = :escfuncId and status = 'PENDENTE'`,
          { lojaId, mesRef, escfuncId,
            motivoAjuste: 'Escala inativada apos demissao confirmada no RM; revisar folgas ja enviadas.' },
          { autoCommit: false }
        );
        const auditGroups = grupos.size ? [...grupos.values()] : [{ header: atual.header, dias: [] }];
        for (const { header, dias } of auditGroups) {
          await escalaEventService.appendEvent(connection, {
            operacaoId, lojaId, mesRef, revisaoAnterior: atual.revisao, revisaoNova: null,
            escfuncId, escsecaoId: Number(pick(header, 'ESCSECAO_ID', 'escsecao_id')),
            acao: 'INATIVAR_ESCALA_DEMISSAO_RM', origem: 'RM',
            situacao: Number(pick(header, 'OFICIALIZADA', 'oficializada') || 0) === 1
              ? 'POS_OFICIALIZACAO' : 'RASCUNHO',
            detalhe: {
              chapa: pick(header, 'CHAPA', 'chapa'), dataDemissao,
              alteracoes: dias.map((dia) => {
                const { data, ...anterior } = normalizeDiaComparavel(dia);
                return { data, anterior, novo: null };
              })
            }
          });
        }
        resumo.funcionarios += 1;
        resumo.dias += atual.dias.length;
        if (auditGroups.some(({ header }) => Number(pick(header, 'OFICIALIZADA', 'oficializada') || 0) === 1)) {
          resumo.oficializadas += 1;
        }
        continue;
      }
      const gruposComCorte = [...grupos.values()].filter(({ dias }) =>
        dias.some((dia) => formatDateValue(pick(dia, 'DT', 'dt')) > dataLimite));
      if (!gruposComCorte.length) continue;

      const diasMantidos = atual.dias.filter((dia) => formatDateValue(pick(dia, 'DT', 'dt')) <= dataLimite);
      const revisaoAnterior = atual.revisao;
      let revisaoNova = null;
      if (diasMantidos.length) {
        const maiorRevisao = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId, includeInactive: true });
        revisaoNova = Math.max(revisaoAnterior, maiorRevisao ?? revisaoAnterior) + 1;
        for (const { header, dias } of grupos.values()) {
          const mantidos = dias.filter((dia) => formatDateValue(pick(dia, 'DT', 'dt')) <= dataLimite);
          if (!mantidos.length) continue;
          await insertEscalaOracle(connection, {
            lojaId, mesRef, revisao: revisaoNova, oficializada: 0,
            funcionario: {
              escfuncId, chapa: pick(header, 'CHAPA', 'chapa'),
              escsecaoId: pick(header, 'ESCSECAO_ID', 'escsecao_id'),
              escfuncaoId: pick(header, 'ESCFUNCAO_ID', 'escfuncao_id')
            },
            dias: mantidos.map(normalizeDiaComparavel)
          });
        }
      } else {
        if (!(await hasProgAtivaColumn(connection))) {
          const error = new Error('Coluna ATIVA indisponivel para retirar funcionario desligado. Execute a migration 20260630_add_prog_ativa.sql.');
          error.statusCode = 503;
          throw error;
        }
        await connection.execute(
          `update sgn_esc_prog set ativa = 0, oficializada = 0
            where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
              and escfunc_id = :escfuncId and nvl(ativa, 1) = 1`,
          { lojaId, mesRef, escfuncId }, { autoCommit: false }
        );
      }

      await connection.execute(
        `update sgn_esc_rm_envio
            set status = 'SUPERADO', erro = :motivoAjuste,
                dt_hr_alter = sysdate
          where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and escfunc_id = :escfuncId and revisao <= :revisaoAnterior and status = 'PENDENTE'`,
        { lojaId, mesRef, escfuncId, revisaoAnterior,
          motivoAjuste: inativo ? 'Escala ajustada apos inativacao no RM; nova aprovacao necessaria.'
            : 'Escala ajustada apos demissao no RM; nova aprovacao necessaria.' }, { autoCommit: false }
      );
      for (const { header, dias } of gruposComCorte) {
        const removidos = dias.filter((dia) => formatDateValue(pick(dia, 'DT', 'dt')) > dataLimite);
        await escalaEventService.appendEvent(connection, {
          operacaoId, lojaId, mesRef, revisaoAnterior, revisaoNova,
          escfuncId, escsecaoId: Number(pick(header, 'ESCSECAO_ID', 'escsecao_id')),
          acao: inativo ? 'AJUSTAR_INATIVACAO_RM' : 'AJUSTAR_DEMISSAO_RM', origem: 'RM',
          situacao: Number(pick(header, 'OFICIALIZADA', 'oficializada') || 0) === 1
            ? 'POS_OFICIALIZACAO' : 'RASCUNHO',
          detalhe: {
            chapa: pick(header, 'CHAPA', 'chapa'), dataDemissao,
            ...(inativo ? { dataInativacao: hojeIso, dataLimite } : {}),
            alteracoes: removidos.map((dia) => {
              const { data, ...anterior } = normalizeDiaComparavel(dia);
              return { data, anterior, novo: null };
            })
          }
        });
      }
      resumo.funcionarios += 1;
      if (inativo) resumo.inativos += 1;
      resumo.dias += atual.dias.length - diasMantidos.length;
      if ([...grupos.values()].some(({ header }) => Number(pick(header, 'OFICIALIZADA', 'oficializada') || 0) === 1)) {
        resumo.oficializadas += 1;
      }
    }
    if (resumo.funcionarios) await connection.commit();
    return resumo;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function copyPreviousRevision(connection, { lojaId, mesRef, latestRevision, nextRevision, secoesAlteradas }) {
  if (latestRevision === null || latestRevision === undefined || secoesAlteradas.length === 0) return;
  const ativaSql = await getAtivaSql(connection, 'p');
  const progColumnDetails = await getTableColumnDetails(connection, 'SGN_ESC_PROG');

  const binds = {
    lojaId,
    mesRef,
    latestRevision,
    ...Object.fromEntries(secoesAlteradas.map((secaoId, index) => [`secao${index}`, secaoId]))
  };
  const secaoPlaceholders = secoesAlteradas.map((_, index) => `:secao${index}`).join(', ');
  const copyHeaders = await connection.execute(
    `select p.escprog_id, p.mes_ref, p.escfunc_id, p.escsecao_id, p.escfuncao_id, p.loja, p.chapa, p.oficializada
     from sgn_esc_prog p
     where p.loja = :lojaId
       and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
       and p.revisao = :latestRevision
       and ${ativaSql}
       and p.escsecao_id not in (${secaoPlaceholders})
     order by p.escprog_id`,
    binds,
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  for (const row of copyHeaders.rows) {
    const oldEscprogId = pick(row, 'ESCPROG_ID', 'escprog_id');
    const header = await connection.execute(
      `insert into sgn_esc_prog (
          escprog_id, mes_ref, escfunc_id, escsecao_id, escfuncao_id, loja, chapa, revisao, oficializada, dt_hr_incl
       ) values (
          sgn_esc_prog_seq.nextval, :mesRef, :escfuncId, :escsecaoId, :escfuncaoId, :loja, :chapa, :revisao, :oficializada, sysdate
       )
       returning escprog_id into :escprogId`,
      {
        mesRef: pick(row, 'MES_REF', 'mes_ref'),
        escfuncId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCFUNC_ID', pick(row, 'ESCFUNC_ID', 'escfunc_id')),
        escsecaoId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCSECAO_ID', pick(row, 'ESCSECAO_ID', 'escsecao_id')),
        escfuncaoId: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'ESCFUNCAO_ID', pick(row, 'ESCFUNCAO_ID', 'escfuncao_id')),
        loja: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'LOJA', pick(row, 'LOJA', 'loja')),
        chapa: pick(row, 'CHAPA', 'chapa'),
        revisao: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'REVISAO', nextRevision),
        oficializada: normalizeNumberForColumn(progColumnDetails, 'SGN_ESC_PROG', 'OFICIALIZADA', 0),
        escprogId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
      },
      { autoCommit: false }
    );

    const newEscprogId = header.outBinds.escprogId[0];
    await connection.execute(
      `insert into sgn_esc_prog_dia (
          escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
       )
       select sgn_esc_prog_dia_seq.nextval, :newEscprogId, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
       from sgn_esc_prog_dia
       where escprog_id = :oldEscprogId`,
      { newEscprogId, oldEscprogId },
      { autoCommit: false }
    );
  }
}

async function upsertEscalasNaRevisaoAtual(connection, { lojaId, mesRef, funcionarios, oficializada = 0, actor, acao, operacaoId, expectedSnapshots, expectedFixoSnapshots }) {
  const situacoes = new Map();
  const demissoes = await lockFuncionariosEscala(connection, lojaId, funcionarios, situacoes);
  if (expectedFixoSnapshots) {
    const escsecaoId = Number(funcionarios[0]?.escsecaoId || funcionarios[0]?.ESCSECAO_ID);
    const atuais = buildFixoSnapshots(await listFixosEscalaComConnection(connection, { lojaId, mesRef, escsecaoId }));
    for (const funcionario of funcionarios) {
      const id = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
      assertFixoSnapshot(expectedFixoSnapshots[id], atuais[id], funcionario);
    }
  }
  const latestActiveRevision = await getLatestRevision(connection, { lojaId, mesRef });
  const latestAnyRevision = latestActiveRevision === null
    ? await getLatestRevision(connection, { lojaId, mesRef, includeInactive: true })
    : latestActiveRevision;
  const revisaoAtual = escolherRevisaoParaUpsertSemNovaRevisao(latestActiveRevision, latestAnyRevision);
  const saved = [];

  for (const funcionario of funcionarios) {
    const escfuncId = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
    const escalaAtualFuncionario = escfuncId
      ? await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId })
      : null;
    assertSemNovaProgramacaoAposDemissao(funcionario.dias || [], escalaAtualFuncionario?.dias || [], demissoes.get(escfuncId));
    assertSemNovaProgramacaoAntesAdmissao(funcionario.dias || [], escalaAtualFuncionario?.dias || [], demissoes.admissoes.get(escfuncId));
    assertSemDiasFuturosParaInativo(funcionario.dias || [], situacoes.get(escfuncId));
    if (expectedSnapshots) {
      assertEscalaSnapshot(expectedSnapshots[escfuncId] ?? null, escalaAtualFuncionario, funcionario);
      if (Number(pick(escalaAtualFuncionario?.header, 'OFICIALIZADA', 'oficializada') || 0) === 1) {
        const error = new Error('Escala oficializada nao pode ser gerada ou resetada.');
        error.statusCode = 422;
        throw error;
      }
    }
    if (escalaAtualFuncionario) {
      assertSemAlteracaoEmDiasBloqueados(escalaAtualFuncionario.dias, funcionario.dias || []);
      const header = escalaAtualFuncionario.header;
      const escprogId = pick(header, 'ESCPROG_ID', 'escprog_id');
      await connection.execute(
        `update sgn_esc_prog
            set oficializada = :oficializada
          where escprog_id = :escprogId`,
        { escprogId, oficializada },
        { autoCommit: false }
      );
      await connection.execute(
        `delete from sgn_esc_prog_dia
          where escprog_id = :escprogId`,
        { escprogId },
        { autoCommit: false }
      );
      const binds = (funcionario.dias || []).map((dia) => normalizeDiaBind(escprogId, dia));
      if (binds.length > 0) {
        await connection.executeMany(
          `insert into sgn_esc_prog_dia (
              escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
           ) values (
              sgn_esc_prog_dia_seq.nextval, :escprogId, to_date(:dt, 'YYYY-MM-DD'), :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :programacao, :jornadaMinutos, :intervaloMinutos
           )`,
          binds,
          { autoCommit: false }
        );
      }
      saved.push({
        escprogId,
        revisao: Number(pick(header, 'REVISAO', 'revisao')),
        escsecaoId: pick(header, 'ESCSECAO_ID', 'escsecao_id')
      });
      await appendMudancaEscala(connection, {
        lojaId, mesRef, funcionario, anteriores: escalaAtualFuncionario.dias, novos: funcionario.dias || [],
        revisaoAnterior: escalaAtualFuncionario.revisao, revisaoNova: escalaAtualFuncionario.revisao,
        actor, operacaoId, acao: acao || 'ATUALIZAR_ESCALA', origem: actor ? 'USUARIO' : 'SISTEMA',
        situacao: situacaoDaAlteracao(escalaAtualFuncionario, oficializada)
      });
      continue;
    }

    assertSemDiasBloqueadosEmNovaEscala(funcionario.dias || []);
    const novo = await insertEscalaOracle(connection, {
      lojaId,
      mesRef,
      funcionario,
      dias: funcionario.dias || [],
      oficializada,
      revisao: await getRevisaoLivreParaNovaEscala(connection, { mesRef, escfuncId, revisaoBase: revisaoAtual })
    });
    saved.push(novo);
    await appendMudancaEscala(connection, {
      lojaId, mesRef, funcionario, novos: funcionario.dias || [], revisaoNova: novo.revisao,
      actor, operacaoId, acao: acao || 'CRIAR_ESCALA', origem: actor ? 'USUARIO' : 'SISTEMA',
      situacao: situacaoDaAlteracao(null, oficializada)
    });
  }

  return saved;
}

async function saveEscalasBatch({ lojaId, mesRef, funcionarios, oficializada = 0, criarRevisao = true, actor, acao, expectedSnapshots, expectedFixoSnapshots }) {
  return withConnection(async (connection) => {
    try {
      assertUniqueFuncionarios(funcionarios);
      const operacaoId = escalaEventService.createOperationId();

      if (isMesFinalizado(mesRef)) {
        const error = new Error('Escala finalizada nao pode ser editada.');
        error.statusCode = 422;
        throw error;
      }

      if (!criarRevisao) {
        const saved = await upsertEscalasNaRevisaoAtual(connection, { lojaId, mesRef, funcionarios, oficializada, actor, acao, operacaoId, expectedSnapshots, expectedFixoSnapshots });
        await connection.commit();
        return saved;
      }

      const situacoes = new Map();
      await lockFuncionariosEscala(connection, lojaId, funcionarios, situacoes);
      for (const funcionario of funcionarios) {
        const id = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
        assertSemDiasFuturosParaInativo(funcionario.dias || [], situacoes.get(id));
      }
      const latestActiveRevision = await getLatestRevision(connection, { lojaId, mesRef });
      const latestAnyRevision = await getLatestRevision(connection, { lojaId, mesRef, includeInactive: true });
      const nextRevision = latestAnyRevision === null ? 0 : latestAnyRevision + 1;
      const secoesAlteradas = [...new Set((funcionarios || [])
        .map((funcionario) => Number(funcionario.escsecaoId || funcionario.ESCSECAO_ID || 0))
        .filter(Boolean))];

      await copyPreviousRevision(connection, {
        lojaId,
        mesRef,
        latestRevision: latestActiveRevision,
        nextRevision,
        secoesAlteradas,
        oficializada: 0
      });

      const saved = [];
      for (const funcionario of funcionarios) {
        const escfuncId = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
        const escalaAtualFuncionario = escfuncId
          ? await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId })
          : null;
        if (escalaAtualFuncionario) {
          assertSemAlteracaoEmDiasBloqueados(escalaAtualFuncionario.dias, funcionario.dias || []);
        } else {
          assertSemDiasBloqueadosEmNovaEscala(funcionario.dias || []);
        }
        const novo = await insertEscalaOracle(connection, {
          lojaId,
          mesRef,
          funcionario,
          dias: funcionario.dias || [],
          oficializada,
          revisao: nextRevision
        });
        saved.push(novo);
        await appendMudancaEscala(connection, {
          lojaId, mesRef, funcionario, anteriores: escalaAtualFuncionario?.dias || [],
          novos: funcionario.dias || [], revisaoAnterior: escalaAtualFuncionario?.revisao ?? null,
          revisaoNova: novo.revisao, actor, operacaoId, acao: acao || 'SALVAR_ESCALA',
          origem: actor ? 'USUARIO' : 'SISTEMA', situacao: situacaoDaAlteracao(escalaAtualFuncionario, oficializada)
        });
      }

      await connection.commit();
      return saved;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function saveEscalasFuncionariosRevisionComConnection(connection, {
  lojaId, mesRef, funcionarios, oficializada = 0, actor,
  acao = 'EDITAR_ESCALA_FUNCIONARIO', operacaoId = escalaEventService.createOperationId(),
  datasAdicionaisPermitidas = [],
  // Somente scripts de correcao: permite retirar dias gravados antes da admissao do RM.
  removerDiasAntesAdmissao = false
}) {
  assertUniqueFuncionarios(funcionarios);
  if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, acao)) {
    const error = new Error('Escala finalizada nao pode ser editada.');
    error.statusCode = 422;
    throw error;
  }
  const ids = funcionarios.map((funcionario) => Number(funcionario.escfuncId || funcionario.ESCFUNC_ID));
  const lockBinds = Object.fromEntries(ids.map((id, index) => [`func${index}`, id]));
  const locked = await connection.execute(
    `select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario
     where loja = :lojaId and escfunc_id in (${ids.map((_, index) => `:func${index}`).join(', ')})
     order by escfunc_id
     for update wait 5`,
    { lojaId, ...lockBinds },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  if (locked.rows.length !== ids.length) {
    const error = new Error('Um ou mais funcionarios nao foram encontrados para a loja.');
    error.statusCode = 404;
    throw error;
  }
  const demissoes = new Map(locked.rows.map((row) => [Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')), pick(row, 'DT_DEMISS', 'dt_demiss')]));
  const admissoes = new Map(locked.rows.map((row) => [Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')), pick(row, 'DT_ADMISS', 'dt_admiss')]));
  const situacoes = new Map(locked.rows.map((row) => [Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')), pick(row, 'STATUS', 'status') || 'A']));
  const funcoesResult = await connection.execute(
    `select f.escfunc_id, fn.descr as funcao_descr
       from sgn_esc_funcionario f
       join sgn_esc_funcao fn on fn.escfuncao_id = f.escfuncao_id
      where f.loja = :lojaId and f.escfunc_id in (${ids.map((_, index) => `:func${index}`).join(', ')})`,
    { lojaId, ...lockBinds }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const funcoes = new Map((funcoesResult.rows || []).map((row) => [Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')), pick(row, 'FUNCAO_DESCR', 'funcao_descr')]));
  const apprenticeProfiles = await catalogService.getAllowedProfileKeys(lojaId, connection, { apprentice: true });
  const saved = [];
  for (const funcionario of funcionarios) {
    const escfuncId = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
    const revisaoAtual = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId });
    if (revisaoAtual === null) {
      const error = new Error('Escala do funcionario nao encontrada no mes informado.');
      error.statusCode = 404;
      throw error;
    }
    assertRevisaoBase(funcionario, revisaoAtual);
    const atual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
    if (/APRENDIZ/i.test(String(funcoes.get(escfuncId) || ''))) {
      for (const alteracao of buildDiaAlteracoes(atual?.dias || [], funcionario.dias || [])) {
        if (alteracao.novo.programacao !== 'TRB') continue;
        const errors = validateApprenticeShift({
          HR_ENT1: alteracao.novo.hrEnt1, HR_SAI1: alteracao.novo.hrSai1,
          HR_ENT2: alteracao.novo.hrEnt2, HR_SAI2: alteracao.novo.hrSai2
        }, apprenticeProfiles);
        if (errors.length) {
          const error = new Error(`${alteracao.data}: ${errors[0]}`);
          error.statusCode = 422;
          throw error;
        }
      }
    }
    assertSemNovaProgramacaoAposDemissao(funcionario.dias || [], atual?.dias || [], demissoes.get(escfuncId));
    assertSemNovaProgramacaoAntesAdmissao(funcionario.dias || [], atual?.dias || [], admissoes.get(escfuncId));
    assertSemDiasFuturosParaInativo(funcionario.dias || [], situacoes.get(escfuncId));
    const admissaoFuncionario = formatDateValue(admissoes.get(escfuncId));
    const datasRemovidasPermitidas = removerDiasAntesAdmissao && admissaoFuncionario
      ? (atual?.dias || []).map((dia) => normalizeDiaComparavel(dia).data).filter((data) => data < admissaoFuncionario)
      : [];
    assertPreservaDatasEscala(atual?.dias || [], funcionario.dias || [], datasAdicionaisPermitidas, datasRemovidasPermitidas);
    if (!podeRetificarRetroativamente(actor, acao)) {
      // Mes finalizado ja foi barrado acima; no mes vigente o horario de dia passado pode ser ajustado.
      assertSemAlteracaoEmDiasBloqueados(atual?.dias || [], funcionario.dias || [], getHojeIso(), { permitirSomenteHorario: Boolean(actor) });
    }
    const revisaoQualquer = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId, includeInactive: true });
    const novo = await insertEscalaOracle(connection, {
      lojaId, mesRef, funcionario, dias: funcionario.dias || [], oficializada,
      revisao: Math.max(revisaoAtual, revisaoQualquer ?? revisaoAtual) + 1
    });
    saved.push(novo);
    await appendMudancaEscala(connection, {
      lojaId, mesRef, funcionario, anteriores: atual?.dias || [], novos: funcionario.dias || [],
      revisaoAnterior: revisaoAtual, revisaoNova: novo.revisao,
      actor, operacaoId, acao, origem: actor ? 'USUARIO' : 'SISTEMA',
      situacao: situacaoDaAlteracao(atual, oficializada)
    });
  }
  return saved;
}

async function saveEscalasFuncionariosRevisionInterno(payload, datasAdicionaisPermitidas = []) {
  return withConnection(async (connection) => {
    try {
      const operacaoId = payload.operacaoId || escalaEventService.createOperationId();
      const saved = await saveEscalasFuncionariosRevisionComConnection(connection, {
        ...payload, operacaoId, datasAdicionaisPermitidas
      });
      await escalaEventService.appendEvent(connection, {
        operacaoId, lojaId: payload.lojaId, mesRef: payload.mesRef,
        actor: payload.actor, acao: 'CONFIRMAR_RASCUNHO', origem: 'USUARIO', situacao: 'RASCUNHO',
        detalhe: { revisoes: saved.map((item, index) => ({
          escfuncId: Number(payload.funcionarios[index].escfuncId || payload.funcionarios[index].ESCFUNC_ID),
          revisao: item.revisao
        })) }
      });
      await connection.commit();
      return saved;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function saveEscalasFuncionariosRevision(payload) {
  return saveEscalasFuncionariosRevisionInterno(payload);
}

async function transferirSubsecaoFuncionario({ lojaId, mesRef, escfuncId, escsecaoId, destinoId, actor }) {
  return withConnection(async (connection) => {
    try {
      const employee = await connection.execute(
        `select escfunc_id, escsecao_id, escsubsecao_id, escfuncao_id, chapa, status, dt_demiss
           from sgn_esc_funcionario
          where loja = :lojaId and escfunc_id = :escfuncId for update wait 5`,
        { lojaId, escfuncId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const current = employee.rows[0];
      if (!current || Number(current.ESCSECAO_ID) !== Number(escsecaoId)) {
        const error = new Error('Cadastro do funcionario mudou. Atualize a escala antes de transferir.');
        error.statusCode = 409;
        throw error;
      }
      if (destinoId === null) {
        if (current.ESCSUBSECAO_ID == null) {
          const error = new Error('Funcionario ja esta sem subsecao. Atualize a lista.');
          error.statusCode = 422;
          throw error;
        }
      } else {
        const destination = await connection.execute(
          `select escsubsecao_id from sgn_esc_subsecao
            where escsubsecao_id = :destinoId and escsecao_id = :escsecaoId and status = 'A'`,
          { destinoId, escsecaoId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        if (!destination.rows.length || Number(current.ESCSUBSECAO_ID) === Number(destinoId)) {
          const error = new Error('Subsecao de destino indisponivel para este funcionario.');
          error.statusCode = 422;
          throw error;
        }
      }
      if (!permiteEscala(current.STATUS) || (current.DT_DEMISS && formatDateValue(current.DT_DEMISS) <= getHojeIso())) {
        const error = new Error('Funcionario inativo ou desligado nao pode ser transferido.');
        error.statusCode = 422;
        throw error;
      }

      const pending = await connection.execute(
        `select transf_id, status, tentativas, meses_gerados
           from sgn_esc_transfer_sub
          where loja = :lojaId and escfunc_id = :escfuncId
            and status in ('P', 'E', 'F')
          for update wait 5`,
        { lojaId, escfuncId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { MESES_GERADOS: { type: oracledb.STRING } } }
      );
      const substituidos = [];
      for (const transfer of pending.rows || []) {
        const nuncaProcessada = transfer.STATUS === 'P' && Number(transfer.TENTATIVAS) === 0
          && ['', '[]'].includes(String(transfer.MESES_GERADOS || '').trim());
        if (!nuncaProcessada) {
          const error = new Error('Existe transferencia antiga em processamento ou com falha. Confira o historico antes de transferir novamente.');
          error.statusCode = 409;
          throw error;
        }
        substituidos.push(Number(transfer.TRANSF_ID));
      }

      const operacaoId = escalaEventService.createOperationId();
      if (mesRef && isMesFinalizado(mesRef) && !podeEditarRetroativamente(actor)) {
        const error = new Error(`Escala ${mesRef} finalizada nao pode ser transferida retroativamente.`);
        error.statusCode = 422;
        throw error;
      }
      const meses = [...new Set([
        ...(mesRef ? [mesRef] : []),
        ...await listarMesesComDiasFuturosFuncionario(connection, { lojaId, escfuncId })
      ])].filter((mes) => !isMesFinalizado(mes) || (mes === mesRef && podeEditarRetroativamente(actor)));
      const revisoesPendentes = [];
      for (const mes of meses) {
        const atualMes = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef: mes, escfuncId });
        if (Number(pick(atualMes?.header, 'OFICIALIZADA', 'oficializada') || 0) !== 1) continue;
        const dias = (atualMes.dias || []).map((dia) => ({
          data: formatDateValue(dia.DT), programacao: dia.PROGRAMACAO,
          hrEnt1: dia.HR_ENT1, hrSai1: dia.HR_SAI1,
          hrEnt2: dia.HR_ENT2, hrSai2: dia.HR_SAI2
        }));
        const [nova] = await saveEscalasFuncionariosRevisionComConnection(connection, {
          lojaId, mesRef: mes, actor, operacaoId, acao: 'TRANSFERIR_SUBSECAO',
          funcionarios: [{
            escfuncId, escsecaoId, escfuncaoId: current.ESCFUNCAO_ID,
            chapa: current.CHAPA, revisaoBase: atualMes.revisao, dias
          }]
        });
        revisoesPendentes.push({ mesRef: mes, revisao: nova.revisao });
      }

      for (const transfId of substituidos) {
        const canceled = await connection.execute(
          `update sgn_esc_transfer_sub
              set status = 'X', erro = 'Substituida por alteracao imediata de subsecao'
            where transf_id = :transfId and loja = :lojaId and escfunc_id = :escfuncId and status = 'P'`,
          { transfId, lojaId, escfuncId }, { autoCommit: false }
        );
        if (canceled.rowsAffected !== 1) {
          const error = new Error('Agendamento antigo mudou durante a transferencia. Atualize e tente novamente.');
          error.statusCode = 409;
          throw error;
        }
      }

      await connection.execute(
        `update sgn_esc_funcionario set escsubsecao_id = :destinoId
          where loja = :lojaId and escfunc_id = :escfuncId`,
        { destinoId, lojaId, escfuncId }, { autoCommit: false }
      );
      await escalaEventService.appendEvent(connection, {
        operacaoId, lojaId, mesRef: mesRef || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`,
        escfuncId, escsecaoId, actor, acao: 'TRANSFERIR_SUBSECAO',
        origem: 'USUARIO', situacao: revisoesPendentes.length ? 'RASCUNHO' : 'CADASTRO',
        detalhe: {
          chapa: current.CHAPA, vigencia: 'IMEDIATO', agendamentosSubstituidos: substituidos,
          anterior: { escsecaoId, escsubsecaoId: current.ESCSUBSECAO_ID },
          novo: { escsecaoId, escsubsecaoId: destinoId }
        }
      });
      await connection.commit();
      return { revisaoPendente: revisoesPendentes.some((item) => item.mesRef === mesRef), revisoesPendentes,
        agendamentosSubstituidos: substituidos };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function completarDomingoNovembro2026(payload) {
  if (payload.mesRef !== '2026-11-01' || payload.oficializada !== 0) {
    throw new Error('A correcao so aceita revisoes pendentes de novembro/2026.');
  }
  return saveEscalasFuncionariosRevisionInterno(payload, ['2026-11-01']);
}

async function getCommittedDraftOperation({ lojaId, mesRef, operacaoId, usuarioId }) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select detalhe from sgn_esc_evento
        where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
          and operacao_id = :operacaoId and usuario_id = :usuarioId
          and acao = 'CONFIRMAR_RASCUNHO'`,
      { lojaId, mesRef, operacaoId, usuarioId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchInfo: { DETALHE: { type: oracledb.STRING } } }
    );
    const detalhe = pick(result.rows?.[0], 'DETALHE', 'detalhe');
    return detalhe ? JSON.parse(detalhe) : null;
  });
}

function aplicarHorarioBaseNosDias(diasAtuais, horario, hojeIso, datasFixas = new Set()) {
  let diasAlterados = 0;
  const campos = [
    ['HR_ENT1', 'hrEnt1'], ['HR_SAI1', 'hrSai1'],
    ['HR_ENT2', 'hrEnt2'], ['HR_SAI2', 'hrSai2']
  ];
  const dias = diasAtuais.map((dia) => {
    const data = formatDateValue(pick(dia, 'DT', 'dt'));
    const programacao = String(pick(dia, 'PROGRAMACAO', 'programacao') || 'TRB').trim().toUpperCase();
    const editavel = data >= hojeIso && !datasFixas.has(data) && !isDescansoProgramacao(programacao);
    const alterado = editavel && (campos.some(([campo]) => pick(dia, campo, campo.toLowerCase()) !== horario[campo])
      || Number(pick(dia, 'JORNADA_MINUTOS', 'jornada_minutos') || 0) !== Number(horario.jornadaMinutos || 0)
      || Number(pick(dia, 'INTERVALO_MINUTOS', 'intervalo_minutos') || 0) !== Number(horario.intervaloMinutos || 0));
    if (alterado) diasAlterados += 1;
    return {
      data,
      programacao,
      jornadaMinutos: alterado ? horario.jornadaMinutos : pick(dia, 'JORNADA_MINUTOS', 'jornada_minutos'),
      intervaloMinutos: alterado ? horario.intervaloMinutos : pick(dia, 'INTERVALO_MINUTOS', 'intervalo_minutos'),
      ...Object.fromEntries(campos.map(([campo, destino]) => [
        destino, alterado ? horario[campo] : pick(dia, campo, campo.toLowerCase())
      ])),
      justificativa: alterado ? 'Atualizacao de horario do funcionario' : null
    };
  });
  return { dias, diasAlterados };
}

async function calcularAlteracaoHorarioEscalaComConnection(connection, { lojaId, mesRef, escfuncId, horario,
  inicioEdicaoIso = formatDateValue(new Date()) }) {
  const atual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
  if (!atual?.dias?.length) return { atual, dias: [], diasAlterados: 0, diasFixos: 0 };
  const fixos = await connection.execute(
    `select dt from sgn_esc_fixo_escala
      where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
        and escfunc_id = :escfuncId and nvl(status, 'A') = 'A'`,
    { lojaId, mesRef, escfuncId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const datasFixas = new Set((fixos.rows || []).map((row) => formatDateValue(pick(row, 'DT', 'dt'))));
  return {
    atual,
    ...aplicarHorarioBaseNosDias(atual.dias, horario, inicioEdicaoIso, datasFixas),
    diasFixos: atual.dias.filter((dia) => {
      const data = formatDateValue(pick(dia, 'DT', 'dt'));
      return data >= inicioEdicaoIso && datasFixas.has(data);
    }).length
  };
}

async function listarMesesComDiasFuturosFuncionario(connection, { lojaId, escfuncId }) {
  const ativaSql = await getAtivaSql(connection, 'p');
  const result = await connection.execute(
    `select distinct to_char(p.mes_ref, 'YYYY-MM-DD') as mes_ref
       from sgn_esc_prog p
      where p.loja = :lojaId and p.escfunc_id = :escfuncId
        and ${ativaSql}
        and exists (select 1 from sgn_esc_prog_dia d
                     where d.escprog_id = p.escprog_id and d.dt >= trunc(sysdate))
      order by mes_ref`,
    { lojaId, escfuncId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return (result.rows || []).map((row) => pick(row, 'MES_REF', 'mes_ref'));
}

async function calcularImpactoHorarioFuturo(connection, { lojaId, escfuncId, horario, mesRef, actor }) {
  const inicioEdicaoIso = podeEditarRetroativamente(actor) && isMesFinalizado(mesRef)
    ? getOperationalPeriodIso(mesRef).inicio : getHojeIso();
  const resultado = await calcularAlteracaoHorarioEscalaComConnection(connection, {
    lojaId, mesRef, escfuncId, horario, inicioEdicaoIso
  });
  return [{ mesRef, ...resultado }];
}

async function previewHorarioFuncionarioEscala({ lojaId, mesRef, escfuncId, horario, actor }) {
  return withConnection(async (connection) => {
    const alteracoes = await calcularImpactoHorarioFuturo(connection, { lojaId, escfuncId, horario, mesRef, actor });
    return {
      diasAlterados: alteracoes.reduce((total, item) => total + item.diasAlterados, 0),
      diasFixos: alteracoes.reduce((total, item) => total + item.diasFixos, 0),
      possuiEscala: alteracoes.some((item) => Boolean(item.atual)),
      mesesImpactados: alteracoes.filter((item) => item.diasAlterados).map((item) => item.mesRef),
      mesesParaReoficializar: alteracoes.filter((item) => item.diasAlterados && Number(pick(item.atual?.header, 'OFICIALIZADA', 'oficializada') || 0) === 1).map((item) => item.mesRef)
    };
  });
}

async function previewHorarioFuncionarioEscalaComConnection(connection, { lojaId, mesRef, escfuncId, horario, actor }) {
  const [alteracao] = await calcularImpactoHorarioFuturo(connection, { lojaId, escfuncId, horario, mesRef, actor });
  return {
    diasAlterados: alteracao.diasAlterados,
    diasFixos: alteracao.diasFixos,
    possuiEscala: Boolean(alteracao.atual),
    revisao: alteracao.atual?.revisao ?? null,
    oficializada: Number(pick(alteracao.atual?.header, 'OFICIALIZADA', 'oficializada') || 0) === 1
  };
}

async function updateHorarioFuncionarioEscala({ lojaId, mesRef, funcionario, horario, actor }) {
  return withConnection(async (connection) => {
    try {
      const resultado = await updateHorarioFuncionarioEscalaComConnection(connection, { lojaId, mesRef, funcionario, horario, actor });
      await connection.commit();
      return resultado;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

// Sem commit: quem chama decide a transacao (a v2 grava varios funcionarios de uma vez).
async function updateHorarioFuncionarioEscalaComConnection(connection, { lojaId, mesRef, funcionario, horario, actor,
  operacaoId = escalaEventService.createOperationId(), acaoEvento = 'EDITAR_HORARIO_BASE' }) {
  const escfuncId = Number(pick(funcionario, 'ESCFUNC_ID', 'escfuncId'));
  const locked = await connection.execute(
    `select escfunc_id, dt_demiss, dt_admiss, status from sgn_esc_funcionario
     where escfunc_id = :escfuncId and loja = :lojaId for update wait 5`,
    { escfuncId, lojaId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  if (!locked.rows.length) {
    const error = new Error('Funcionario nao encontrado para a loja.');
    error.statusCode = 404;
    throw error;
  }
  const demissao = formatDateValue(pick(locked.rows[0], 'DT_DEMISS', 'dt_demiss'));
  assertSemDiasFuturosParaInativo([{ data: getHojeIso() }], pick(locked.rows[0], 'STATUS', 'status'));
  if (demissao && demissao <= getHojeIso()) {
    const error = new Error('O horario-base de funcionario desligado nao pode ser alterado.');
    error.statusCode = 422;
    throw error;
  }

  let saved = null;
  let diasAlterados = 0;
  const mesesAtualizados = [];
  const mesesParaReoficializar = [];
  const alteracoes = await calcularImpactoHorarioFuturo(connection, { lojaId, escfuncId, horario, mesRef, actor });
  for (const alteracao of alteracoes) {
    const { atual } = alteracao;
    if (atual?.dias?.length && alteracao.diasAlterados) {
      const dias = alteracao.dias;
      diasAlterados += alteracao.diasAlterados;
      mesesAtualizados.push(alteracao.mesRef);
      if (Number(pick(atual.header, 'OFICIALIZADA', 'oficializada') || 0) === 1) mesesParaReoficializar.push(alteracao.mesRef);
        const [revisao] = await saveEscalasFuncionariosRevisionComConnection(connection, {
          lojaId, mesRef: alteracao.mesRef, actor, operacaoId, acao: 'EDITAR_HORARIO_ESCALA',
          oficializada: 0,
          funcionarios: [{
            escfuncId,
            chapa: pick(funcionario, 'CHAPA', 'chapa'),
            escsecaoId: pick(funcionario, 'ESCSECAO_ID', 'escsecaoId'),
            escfuncaoId: pick(funcionario, 'ESCFUNCAO_ID', 'escfuncaoId'),
            turnoOficial: {
              escsecaoTurnoId: null,
              hrEnt1: horario.HR_ENT1,
              hrSai1: horario.HR_SAI1,
              hrEnt2: horario.HR_ENT2,
              hrSai2: horario.HR_SAI2
            },
            revisaoBase: atual.revisao,
            dias
          }]
        });
        saved = revisao;
    }
  }

  await connection.execute(
    `merge into sgn_esc_horario_base_mes dest
     using (select :escfuncId as escfunc_id, :lojaId as loja,
                   to_date(:mesRef, 'YYYY-MM-DD') as mes_ref from dual) src
        on (dest.escfunc_id = src.escfunc_id and dest.mes_ref = src.mes_ref)
     when matched then update set
       dest.hr_ent1 = :HR_ENT1, dest.hr_sai1 = :HR_SAI1,
       dest.hr_ent2 = :HR_ENT2, dest.hr_sai2 = :HR_SAI2, dest.dt_hr_alter = sysdate
     when not matched then insert
       (escfunc_id, loja, mes_ref, hr_ent1, hr_sai1, hr_ent2, hr_sai2)
       values (src.escfunc_id, src.loja, src.mes_ref,
               :HR_ENT1, :HR_SAI1, :HR_ENT2, :HR_SAI2)`,
    { HR_ENT1: horario.HR_ENT1, HR_SAI1: horario.HR_SAI1,
      HR_ENT2: horario.HR_ENT2, HR_SAI2: horario.HR_SAI2, escfuncId, lojaId, mesRef },
    { autoCommit: false }
  );
  const mesRefEvento = mesRef || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
  await escalaEventService.appendEvent(connection, {
      operacaoId, lojaId, mesRef: mesRefEvento, escfuncId,
      escsecaoId: pick(funcionario, 'ESCSECAO_ID', 'escsecaoId'), actor,
      acao: acaoEvento, origem: 'USUARIO', situacao: 'RASCUNHO',
      revisaoAnterior: saved?.revisao ? saved.revisao - 1 : null,
      revisaoNova: saved?.revisao ?? null,
      detalhe: {
        chapa: pick(funcionario, 'CHAPA', 'chapa'),
        anterior: Object.fromEntries(['HR_ENT1', 'HR_SAI1', 'HR_ENT2', 'HR_SAI2'].map((field) => [field, pick(funcionario, field, field.toLowerCase())])),
        novo: horario, aplicarNaEscala: true, diasAlterados, mesesAtualizados, mesesParaReoficializar
      }
  });
  return { funcionario: { ...funcionario, ...horario }, saved, diasAlterados, mesesAtualizados, mesesParaReoficializar, operacaoId };
}

async function saveEscalaFuncionarioRevision({ lojaId, mesRef, funcionario, dias, oficializada = 0, actor }) {
  return withConnection(async (connection) => {
    try {
      if (isMesFinalizado(mesRef) && !podeRetificarRetroativamente(actor, 'EDITAR_ESCALA_FUNCIONARIO')) {
        const error = new Error('Escala finalizada nao pode ser editada.');
        error.statusCode = 422;
        throw error;
      }

      const escfuncId = Number(funcionario.escfuncId || funcionario.ESCFUNC_ID);
      const locked = await connection.execute(
        `select escfunc_id, dt_demiss, dt_admiss from sgn_esc_funcionario
         where escfunc_id = :escfuncId and loja = :lojaId for update wait 5`,
        { escfuncId, lojaId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!locked.rows.length) {
        const error = new Error('Funcionario nao encontrado para a loja.');
        error.statusCode = 404;
        throw error;
      }
      const latestRevision = await getLatestRevision(connection, { lojaId, mesRef });
      if (latestRevision === null) {
        const error = new Error('Escala mensal nao encontrada.');
        error.statusCode = 404;
        throw error;
      }
      const latestFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId });
      if (latestFuncionarioRevision === null) {
        const error = new Error('Escala do funcionario nao encontrada no mes informado.');
        error.statusCode = 404;
        throw error;
      }
      assertRevisaoBase(funcionario, latestFuncionarioRevision);
      const escalaAtualFuncionario = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
      assertSemNovaProgramacaoAposDemissao(dias || [], escalaAtualFuncionario?.dias || [], pick(locked.rows[0], 'DT_DEMISS', 'dt_demiss'));
      assertSemNovaProgramacaoAntesAdmissao(dias || [], escalaAtualFuncionario?.dias || [], pick(locked.rows[0], 'DT_ADMISS', 'dt_admiss'));
      if (!podeRetificarRetroativamente(actor, 'EDITAR_ESCALA_FUNCIONARIO')) {
        assertSemAlteracaoEmDiasBloqueados(escalaAtualFuncionario?.dias || [], dias || [], getHojeIso(),
          { permitirSomenteHorario: Boolean(actor) && !isMesFinalizado(mesRef) });
      }
      const latestAnyFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId, includeInactive: true });
      const nextRevision = latestAnyFuncionarioRevision === null ? latestFuncionarioRevision + 1 : latestAnyFuncionarioRevision + 1;
      const ativaSql = await getAtivaSql(connection, 'p');
      const headers = await connection.execute(
        `select p.escprog_id, p.mes_ref, p.escfunc_id, p.escsecao_id, p.escfuncao_id, p.loja, p.chapa, p.oficializada
         from sgn_esc_prog p
         where p.loja = :lojaId
           and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
           and p.revisao = :latestFuncionarioRevision
           and p.escfunc_id = :escfuncId
           and ${ativaSql}
         order by p.escprog_id`,
        { lojaId, mesRef, latestFuncionarioRevision, escfuncId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );

      for (const row of headers.rows) {
        if (Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')) === escfuncId) continue;
        const inserted = await insertEscalaOracle(connection, {
          lojaId,
          mesRef,
          funcionario: {
            escfuncId: pick(row, 'ESCFUNC_ID', 'escfunc_id'),
            escsecaoId: pick(row, 'ESCSECAO_ID', 'escsecao_id'),
            escfuncaoId: pick(row, 'ESCFUNCAO_ID', 'escfuncao_id'),
            chapa: pick(row, 'CHAPA', 'chapa')
          },
          dias: [],
          oficializada: 0,
          revisao: nextRevision
        });
        await connection.execute(
          `insert into sgn_esc_prog_dia (escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos)
           select sgn_esc_prog_dia_seq.nextval, :newEscprogId, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
           from sgn_esc_prog_dia
           where escprog_id = :oldEscprogId`,
          { newEscprogId: inserted.escprogId, oldEscprogId: pick(row, 'ESCPROG_ID', 'escprog_id') },
          { autoCommit: false }
        );
      }

      const saved = await insertEscalaOracle(connection, {
        lojaId, mesRef, funcionario, dias, oficializada, revisao: nextRevision
      });
      await appendMudancaEscala(connection, {
        lojaId, mesRef, funcionario, anteriores: escalaAtualFuncionario?.dias || [], novos: dias || [],
        revisaoAnterior: latestFuncionarioRevision, revisaoNova: saved.revisao,
        actor, operacaoId: escalaEventService.createOperationId(),
        acao: 'EDITAR_ESCALA_FUNCIONARIO', origem: actor ? 'USUARIO' : 'SISTEMA',
        situacao: situacaoDaAlteracao(escalaAtualFuncionario, oficializada)
      });
      await connection.commit();
      return saved;
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

function isDescansoProgramacao(value) {
  return String(value || 'TRB').trim().toUpperCase() !== 'TRB';
}

function montarDiasReconciliadosRm(diasAtuais = [], rmFolgaDatas = [], periodo = {}) {
  const dentroDoPeriodo = (data) => (!periodo.inicio || data >= periodo.inicio) && (!periodo.fim || data <= periodo.fim);
  const folgasRm = new Set((rmFolgaDatas || []).map(formatDateValue).filter((data) => data && dentroDoPeriodo(data)));
  const alteracoes = [];

  const dias = (diasAtuais || []).map((diaAtual) => {
    const data = formatDateValue(pick(diaAtual, 'DT', 'dt') || diaAtual.data);
    const programacaoAtual = String(pick(diaAtual, 'PROGRAMACAO', 'programacao') || 'TRB').trim().toUpperCase() || 'TRB';
    const descansoAtual = programacaoAtual !== 'TRB';
    const rmTemFolga = folgasRm.has(data);
    let novo;

    if (dentroDoPeriodo(data) && rmTemFolga && !descansoAtual) {
      novo = {
        data,
        hrEnt1: null,
        hrSai1: null,
        hrEnt2: null,
        hrSai2: null,
        programacao: 'F',
        justificativa: 'Sincronizacao RM'
      };
    } else {
      novo = {
        data,
        hrEnt1: descansoAtual ? null : pick(diaAtual, 'HR_ENT1', 'hrEnt1'),
        hrSai1: descansoAtual ? null : pick(diaAtual, 'HR_SAI1', 'hrSai1'),
        hrEnt2: descansoAtual ? null : pick(diaAtual, 'HR_ENT2', 'hrEnt2'),
        hrSai2: descansoAtual ? null : pick(diaAtual, 'HR_SAI2', 'hrSai2'),
        programacao: programacaoAtual,
        justificativa: null
      };
    }

    if (!diasSaoIguais(diaAtual, novo)) {
      alteracoes.push({
        data,
        anterior: normalizeDiaComparavel(diaAtual),
        novo: normalizeDiaComparavel(novo),
        origem: 'RM'
      });
    }

    return novo;
  });

  return { dias, alteracoes };
}

async function sincronizarEscalaFuncionarioComRm({ lojaId, mesRef, escfuncId, rmFolgaDatas = [], actor }) {
  return withConnection(async (connection) => {
    try {
      if (isMesFinalizado(mesRef)) {
        const error = new Error('Escala finalizada nao pode ser sincronizada.');
        error.statusCode = 422;
        throw error;
      }

      const locked = await connection.execute(
        `select escfunc_id, dt_demiss, dt_admiss from sgn_esc_funcionario
         where escfunc_id = :escfuncId and loja = :lojaId for update wait 5`,
        { escfuncId, lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!locked.rows.length) {
        const error = new Error('Funcionario nao encontrado para a loja.');
        error.statusCode = 404;
        throw error;
      }

      const escalaAtual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
      if (!escalaAtual) {
        const error = new Error('Escala do funcionario nao encontrada no mes informado.');
        error.statusCode = 404;
        throw error;
      }

      const { dias, alteracoes } = montarDiasReconciliadosRm(escalaAtual.dias, rmFolgaDatas, getOperationalPeriod(mesRef));
      assertSemNovaProgramacaoAposDemissao(dias, escalaAtual.dias, pick(locked.rows[0], 'DT_DEMISS', 'dt_demiss'));
      assertSemNovaProgramacaoAntesAdmissao(dias, escalaAtual.dias, pick(locked.rows[0], 'DT_ADMISS', 'dt_admiss'));
      if (!alteracoes.length) {
        return {
          alterado: false,
          revisao: escalaAtual.revisao,
          escprogId: pick(escalaAtual.header, 'ESCPROG_ID', 'escprog_id'),
          alteracoes: []
        };
      }

      const latestAnyFuncionarioRevision = await getLatestFuncionarioRevision(connection, { lojaId, mesRef, escfuncId, includeInactive: true });
      const nextRevision = latestAnyFuncionarioRevision === null ? escalaAtual.revisao + 1 : latestAnyFuncionarioRevision + 1;
      const saved = await insertEscalaOracle(connection, {
        lojaId,
        mesRef,
        funcionario: {
          escfuncId,
          escsecaoId: pick(escalaAtual.header, 'ESCSECAO_ID', 'escsecao_id'),
          escfuncaoId: pick(escalaAtual.header, 'ESCFUNCAO_ID', 'escfuncao_id'),
          chapa: pick(escalaAtual.header, 'CHAPA', 'chapa')
        },
        dias,
        oficializada: 0,
        revisao: nextRevision
      });

      await appendMudancaEscala(connection, {
        lojaId, mesRef,
        funcionario: escalaAtual.header,
        anteriores: escalaAtual.dias,
        novos: dias,
        revisaoAnterior: escalaAtual.revisao,
        revisaoNova: saved.revisao,
        actor,
        operacaoId: escalaEventService.createOperationId(),
        acao: 'SINCRONIZAR_FUNCIONARIO_RM',
        origem: 'RM'
      });

      await connection.commit();
      return {
        ...saved,
        alterado: true,
        revisaoAnterior: escalaAtual.revisao,
        revisao: nextRevision,
        alteracoes
      };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function resolverPendenciaAutoOficializacao({ lojaId, mesRef, escsecaoId, actor }) {
  try {
    await require('./autoOficializacaoService').marcarResolvida({ lojaId, mesRef, escsecaoId, actor });
  } catch (error) {
    console.warn(JSON.stringify({ event: 'auto_oficializacao_resolver_falhou', lojaId, mesRef, escsecaoId,
      message: error.message }));
  }
}

async function oficializarEscala(params) {
  const result = await oficializarEscalaComConnection(params);
  // Depois do commit e com a conexao ja devolvida: tira a secao do painel "Oficializacao pendente" do dia 1.
  if (result?.affectedRows) await resolverPendenciaAutoOficializacao(params);
  return result;
}

async function oficializarEscalaComConnection({ lojaId, mesRef, escsecaoId, escfuncIds = null, actor, justificativa = null,
  origemDetalhe = null, sessaoId = null, origem = 'USUARIO' }) {
  return withConnection(async (connection) => {
    try {
      const latestRevision = await getLatestRevision(connection, { lojaId, mesRef, secoesPermitidas: [escsecaoId] });
      if (latestRevision === null) return { affectedRows: 0, revisao: null };
      const ids = Array.isArray(escfuncIds) ? [...new Set(escfuncIds.map(Number).filter(Boolean))] : null;
      if (ids && !ids.length) return { affectedRows: 0, revisao: latestRevision };
      const binds = { lojaId, mesRef, escsecaoId };
      const filtroIds = ids ? `and p.escfunc_id in (${ids.map((id, index) => {
        binds[`escfuncId${index}`] = id;
        return `:escfuncId${index}`;
      }).join(', ')})` : '';
      const ativaSql = await getAtivaSql(connection, 'p');
      const ativaSubSql = await getAtivaSql(connection, 'px');
      const secaoAtivaSql = await getSecaoAtivaProgSql(connection, 'p', mesRef);
      const candidatos = await connection.execute(
        `select distinct p.escfunc_id from sgn_esc_prog p
          where p.loja = :lojaId
            and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and ${secaoEscopoSql(mesRef)} = :escsecaoId
            ${filtroIds}
            and ${ativaSql}`,
        binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      await lockFuncionariosEscala(connection, lojaId, candidatos.rows || []);
      const selecionadas = await connection.execute(
        `select p.escprog_id, p.escfunc_id, p.revisao, p.oficializada
           from sgn_esc_prog p
          where p.loja = :lojaId
            and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
            and ${secaoEscopoSql(mesRef)} = :escsecaoId
            ${filtroIds}
            and p.revisao = (
              select max(px.revisao) from sgn_esc_prog px
               where px.loja = p.loja and px.mes_ref = p.mes_ref
                 and px.escfunc_id = p.escfunc_id and ${ativaSubSql}
            )
            and ${ativaSql}
            and ${secaoAtivaSql}
            and exists (select 1 from sgn_esc_prog_dia d where d.escprog_id = p.escprog_id)
          for update of p.oficializada wait 5`,
        binds,
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const escopo = selecionadas.rows || [];
      if (ids) {
        const encontrados = new Set(escopo.map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'))));
        const ausentes = ids.filter((id) => !encontrados.has(id));
        if (ausentes.length) {
          const error = new Error('Ha funcionarios sem escala ativa neste escopo. Gere a escala antes de oficializar.');
          error.statusCode = 422;
          error.details = ausentes.map((id) => `Funcionario ${id}: escala sem dias gerados.`);
          throw error;
        }
      }
      const programacoes = escopo.filter((row) => Number(pick(row, 'OFICIALIZADA', 'oficializada') || 0) !== 1);
      if (!programacoes.length) {
        await connection.rollback();
        return { affectedRows: 0, revisao: latestRevision };
      }
      const progBinds = Object.fromEntries(escopo.map((row, index) =>
        [`prog${index}`, Number(pick(row, 'ESCPROG_ID', 'escprog_id'))]));
      const diasEscopo = await connection.execute(
        `select p.escfunc_id, p.chapa, f.nome, f.dt_admiss, f.dt_hr_incl, f.dt_demiss, fn.descr as funcao_descr,
                d.dt, d.hr_ent1, d.hr_sai1, d.hr_ent2, d.hr_sai2, d.programacao, d.jornada_minutos, d.intervalo_minutos
           from sgn_esc_prog p
           left join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id
           left join sgn_esc_funcao fn on fn.escfuncao_id = p.escfuncao_id
           left join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
          where p.escprog_id in (${Object.keys(progBinds).map((key) => `:${key}`).join(', ')})
          order by p.escfunc_id, d.dt`,
        progBinds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const periodoOficializacao = getOperationalPeriodIso(mesRef);
      const diasAposDemissao = listarDiasAposDemissao((diasEscopo.rows || [])
        .filter((row) => {
          const data = formatDateValue(pick(row, 'DT', 'dt'));
          return data >= periodoOficializacao.inicio && data <= periodoOficializacao.fim
            && !isIgnoredOfficializationDate(mesRef, data);
        }));
      if (diasAposDemissao.length) {
        const error = new Error('Ha dias programados apos a demissao registrada no RM. Reavalie a escala antes de oficializar.');
        error.statusCode = 422;
        error.details = [...new Set(diasAposDemissao.map((row) => String(pick(row, 'CHAPA', 'chapa'))))]
          .map((chapa) => `Funcionario ${chapa}: programacao apos a data de demissao.`);
        throw error;
      }
      let ausenciasEscopo = [];
      // Reconfere os dias exigidos sob bloqueio, inclusive quando a rota informou IDs.
      {
        const { inicio, fim } = getOperationalPeriodIso(mesRef);
        const periodDates = [];
        const current = new Date(`${inicio}T00:00:00Z`);
        const last = new Date(`${fim}T00:00:00Z`);
        while (current <= last && periodDates.length < 42) {
          const date = current.toISOString().slice(0, 10);
          if (!isIgnoredOfficializationDate(mesRef, date)) periodDates.push(date);
          current.setUTCDate(current.getUTCDate() + 1);
        }
        const suspensions = await connection.execute(
          `select escfunc_id, dt_inicio, dt_fim from sgn_esc_pendencia_func
            where loja = :lojaId and status = 'P'
              and dt_inicio <= to_date(:fim, 'YYYY-MM-DD')
              and (dt_fim is null or dt_fim >= to_date(:inicio, 'YYYY-MM-DD'))`,
          { lojaId, inicio, fim }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        const absences = await connection.execute(
          `select f.escfunc_id, a.chapa, a.dt_inic, a.dt_fim, a.motivo from sgn_esc_ausencia a
            join sgn_esc_funcionario f on (f.escfunc_id = a.escfunc_id or f.chapa = a.chapa)
            where f.loja = :lojaId
              and a.dt_inic < to_date(:fim, 'YYYY-MM-DD') + 1
              and nvl(a.dt_fim, a.dt_inic) >= to_date(:inicio, 'YYYY-MM-DD')`,
          { lojaId, inicio, fim }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        ausenciasEscopo = absences.rows || [];
        const suspendedByEmployee = new Map();
        for (const row of suspensions.rows || []) {
          const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
          if (!suspendedByEmployee.has(id)) suspendedByEmployee.set(id, []);
          suspendedByEmployee.get(id).push({
            inicio: formatDateValue(pick(row, 'DT_INICIO', 'dt_inicio')),
            fim: pick(row, 'DT_FIM', 'dt_fim') ? formatDateValue(pick(row, 'DT_FIM', 'dt_fim')) : '9999-12-31'
          });
        }
        const absencesByEmployee = new Map();
        for (const row of ausenciasEscopo) {
          const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
          if (!absencesByEmployee.has(id)) absencesByEmployee.set(id, []);
          absencesByEmployee.get(id).push({
            inicio: formatDateValue(pick(row, 'DT_INIC', 'dt_inic')),
            fim: formatDateValue(pick(row, 'DT_FIM', 'dt_fim') || pick(row, 'DT_INIC', 'dt_inic'))
          });
        }
        const incomplete = [];
        const hojeIso = getHojeIso();
        const rowsByEmployee = new Map();
        for (const row of diasEscopo.rows || []) {
          const id = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
          if (!rowsByEmployee.has(id)) rowsByEmployee.set(id, { dates: new Set(),
            admission: pick(row, 'DT_ADMISS', 'dt_admiss'), dismissal: pick(row, 'DT_DEMISS', 'dt_demiss') });
          if (pick(row, 'DT', 'dt')) rowsByEmployee.get(id).dates.add(formatDateValue(pick(row, 'DT', 'dt')));
        }
        for (const [id, item] of rowsByEmployee) {
          const admission = item.admission ? formatDateValue(item.admission) : null;
          const dismissal = item.dismissal ? formatDateValue(item.dismissal) : null;
          if (periodDates.some((date) => isRequiredOfficializationDate({
            mesRef, date, todayIso: hojeIso, hasPersistedDay: item.dates.has(date)
          }) && (!admission || date >= admission) && (!dismissal || date <= dismissal)
            && !(suspendedByEmployee.get(id) || []).some((period) => period.inicio <= date && period.fim >= date)
            && !(absencesByEmployee.get(id) || []).some((period) => period.inicio <= date && period.fim >= date)
            && !item.dates.has(date))) incomplete.push(id);
        }
        if (incomplete.length) {
          const error = new Error('A secao possui dias sem programacao. Conclua a escala antes de oficializar.');
          error.statusCode = 422;
          error.details = incomplete.map((id) => `Funcionario ${id}: programacao incompleta.`);
          throw error;
        }
      }
      const funcionarios = new Map();
      const transferDates = await catalogService.listTransferDatesByLojaMes(lojaId, mesRef, connection);
      const ausenciasIndice = criarIndiceAusencias(ausenciasEscopo);
      for (const row of diasEscopo.rows || []) {
        const escfuncId = Number(pick(row, 'ESCFUNC_ID', 'escfunc_id'));
        if (!funcionarios.has(escfuncId)) funcionarios.set(escfuncId, {
          escfuncId, chapa: pick(row, 'CHAPA', 'chapa'), nome: pick(row, 'NOME', 'nome'),
          funcao: pick(row, 'FUNCAO_DESCR', 'funcao_descr'),
          dtAdmiss: pick(row, 'DT_ADMISS', 'dt_admiss'), dtHrIncl: pick(row, 'DT_HR_INCL', 'dt_hr_incl'),
          dtTransferencia: transferDates.get(escfuncId) || null, dias: []
        });
        const data = formatDateValue(pick(row, 'DT', 'dt'));
        if (!data || isIgnoredOfficializationDate(mesRef, data)) continue;
        const ausencia = encontrarAusenciaFuncionario(ausenciasIndice, row, data);
        const sigla = ausencia ? normalizarAusenciaSigla(pick(ausencia, 'MOTIVO', 'motivo')) : null;
        funcionarios.get(escfuncId).dias.push({
          data,
          hrEnt1: sigla || pick(row, 'HR_ENT1', 'hr_ent1'),
          hrSai1: sigla || pick(row, 'HR_SAI1', 'hr_sai1'),
          hrEnt2: sigla || pick(row, 'HR_ENT2', 'hr_ent2'),
          hrSai2: sigla || pick(row, 'HR_SAI2', 'hr_sai2'),
          programacao: sigla || pick(row, 'PROGRAMACAO', 'programacao'),
          jornadaMinutos: pick(row, 'JORNADA_MINUTOS', 'jornada_minutos'),
          intervaloMinutos: pick(row, 'INTERVALO_MINUTOS', 'intervalo_minutos')
        });
      }
      const domingoConfig = await connection.execute(
        'select domingo_6h_habilitado, domingo_1x1_habilitado from sgn_esc_loja where loja = :lojaId',
        { lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const domingo6h = Number(domingoConfig.rows?.[0]?.DOMINGO_6H_HABILITADO) === 1;
      const domingo1x1 = Number(domingoConfig.rows?.[0]?.DOMINGO_1X1_HABILITADO) === 1;
      const allowedProfiles = await catalogService.getAllowedProfileKeys(lojaId, connection, { includeInactive: true });
      const apprenticeProfiles = await catalogService.getAllowedProfileKeys(lojaId, connection,
        { apprentice: true, includeInactive: true });
      const regimes = await require('./workRegimeService').listEffective(connection, { lojaId, mesRef });
      for (const funcionario of funcionarios.values()) {
        const config = regimes.get(funcionario.escfuncId);
        funcionario.regimeEscala = config?.REGIME || '5X2';
        funcionario.dtAncora12x36 = config?.DT_ANCORA || null;
      }
      let domingoAnteriorPorFuncionario = null;
      const previousSundayService = require('./previousSundayService');
      if (previousSundayService.priorSundayRef(mesRef)) {
        domingoAnteriorPorFuncionario = previousSundayService.priorSundayByEmployee(
          await previousSundayService.loadPriorSunday(connection,
            { lojaId, mesRef, employeeIds: [...funcionarios.keys()] }));
      }
      const criticas = validarCriticasEscopo({ lojaId, mesRef, funcionarios: [...funcionarios.values()],
        domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles, domingoAnteriorPorFuncionario,
        periodo: periodoOficializacao, apenasBloqueantes: true, hojeIso: getHojeIso() });
      if (criticas.length) {
        const error = new Error('Resolva as criticas da secao/subsecao antes de oficializar.');
        error.statusCode = 422;
        error.details = criticas.slice(0, 100);
        throw error;
      }
      const operacaoId = escalaEventService.createOperationId();
      const statusRm = {};
      for (const programacao of programacoes) {
        const escprogId = Number(pick(programacao, 'ESCPROG_ID', 'escprog_id'));
        const escfuncId = Number(pick(programacao, 'ESCFUNC_ID', 'escfunc_id'));
        const revisao = Number(pick(programacao, 'REVISAO', 'revisao'));
        const updated = await connection.execute(
          `update sgn_esc_prog set oficializada = 1
            where escprog_id = :escprogId and nvl(oficializada, 0) = 0`,
          { escprogId }, { autoCommit: false }
        );
        if (updated.rowsAffected !== 1) {
          const error = new Error('A programacao mudou durante a oficializacao. Recarregue a escala.');
          error.statusCode = 409;
          throw error;
        }
        const status = await statusNovaPendenciaRm(connection, { lojaId, mesRef, escfuncId, revisao });
        // Agrupamento: pendencia ainda nao enviada de revisao anterior nao vai mais ao RM.
        await connection.execute(
          `update sgn_esc_rm_envio
              set status = 'SUPERADO', erro = 'Agrupado: revisao mais recente oficializada.', dt_hr_alter = sysdate
            where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escfunc_id = :escfuncId
              and revisao < :revisao and status in ('PENDENTE', '${STATUS_AGUARD_RECONCILIACAO}')`,
          { lojaId, mesRef, escfuncId, revisao }, { autoCommit: false }
        );
        await connection.execute(
          `insert into sgn_esc_rm_envio
            (envio_id, operacao_id, loja, mes_ref, escsecao_id, escfunc_id, revisao,
             status, tentativas, dt_hr_incl, dt_hr_alter)
           values (sgn_esc_rm_envio_seq.nextval, :operacaoId, :lojaId,
             to_date(:mesRef, 'YYYY-MM-DD'), :escsecaoId, :escfuncId, :revisao,
             :status, 0, sysdate, sysdate)`,
          { operacaoId, lojaId, mesRef, escsecaoId, escfuncId, revisao, status },
          { autoCommit: false }
        );
        statusRm[status] = (statusRm[status] || 0) + 1;
      }
      const idsOficializados = programacoes.map((row) => Number(pick(row, 'ESCFUNC_ID', 'escfunc_id')));
      const revisaoOficializada = Math.max(...programacoes.map((row) => Number(pick(row, 'REVISAO', 'revisao'))));
      await escalaEventService.appendEvent(connection, {
        operacaoId, lojaId, mesRef, escsecaoId, actor,
        acao: 'OFICIALIZAR_ESCALA', origem: origem === 'SISTEMA' ? 'SISTEMA' : 'USUARIO', situacao: 'OFICIALIZADA',
        revisaoAnterior: latestRevision, revisaoNova: revisaoOficializada,
        detalhe: { totalProgramacoes: programacoes.length, escfuncIds: idsOficializados, statusRm,
          ...(justificativa ? { justificativa: String(justificativa).slice(0, 500) } : {}),
          ...(origemDetalhe ? { origem: origemDetalhe } : {}), ...(sessaoId ? { sessaoId } : {}) }
      });
      await connection.commit();
      return { affectedRows: programacoes.length, revisao: revisaoOficializada, operacaoId, escfuncIds: idsOficializados, statusRm };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

async function inativarEscala({ lojaId, mesRef, actor }) {
  return withConnection(async (connection) => {
    try {
      const latestRevision = await getLatestRevision(connection, { lojaId, mesRef });
      if (latestRevision === null) return { affectedRows: 0, revisao: null };
      if (!(await hasProgAtivaColumn(connection))) {
        const error = new Error('Coluna ATIVA nao encontrada em SGN_ESC_PROG. Execute a migration 20260630_add_prog_ativa.sql antes de inativar escalas.');
        error.statusCode = 500;
        throw error;
      }
      if (!escalaEventService.podeAlterarEscalaOficializada(actor, mesRef)) {
        const oficializadas = await connection.execute(
          `select count(*) as total from sgn_esc_prog p
            where p.loja = :lojaId and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
              and nvl(p.ativa, 1) = 1
              and (nvl(p.oficializada, 0) = 1 or exists (
                select 1 from sgn_esc_rm_envio e
                 where e.loja = p.loja and e.mes_ref = p.mes_ref
                   and e.escfunc_id = p.escfunc_id and e.revisao = p.revisao))`,
          { lojaId, mesRef }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        if (Number(oficializadas.rows?.[0]?.TOTAL || 0) > 0) {
          escalaEventService.assertPodeAlterarEscalaOficializada(actor, mesRef);
        }
      }
      const result = await connection.execute(
      `update sgn_esc_prog
       set ativa = 0, oficializada = 0
       where loja = :lojaId
         and mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
         and nvl(ativa, 1) = 1`,
      { lojaId, mesRef },
        { autoCommit: false }
      );
      if (result.rowsAffected) {
        await escalaEventService.appendEvent(connection, {
          operacaoId: escalaEventService.createOperationId(), lojaId, mesRef, actor,
          acao: 'INATIVAR_ESCALA', origem: 'USUARIO', situacao: 'RASCUNHO',
          revisaoAnterior: latestRevision, revisaoNova: latestRevision,
          detalhe: { totalProgramacoes: result.rowsAffected }
        });
      }
      await connection.commit();
      return { affectedRows: result.rowsAffected || 0, revisao: latestRevision };
    } catch (error) {
      await connection.rollback();
      throw normalizeOracleSaveError(error);
    }
  });
}

function diasTrabalhoAlterados(funcionarios, anteriores = null) {
  return funcionarios.flatMap((funcionario, index) => {
    const anterioresDoFuncionario = anteriores?.[index]?.dias || [];
    const datasAlteradas = anteriores ? new Set(buildDiaAlteracoes(anterioresDoFuncionario, funcionario.dias || [])
      .map((item) => item.data)) : null;
    return (funcionario.dias || [])
      .filter((dia) => String(dia.programacao || dia.PROGRAMACAO || 'TRB').toUpperCase() === 'TRB'
        && (!datasAlteradas || datasAlteradas.has(formatDateValue(dia.data || dia.DT))))
      .map((dia) => ({ funcionario, data: formatDateValue(dia.data || dia.DT) }));
  });
}

async function validateAusencias({ funcionarios, anteriores = null }) {
  return withConnection(async (connection) => {
    const trabalho = diasTrabalhoAlterados(funcionarios, anteriores);
    if (!trabalho.length) return [];

    const ids = [...new Set(trabalho.map(({ funcionario }) => Number(funcionario.escfuncId || funcionario.ESCFUNC_ID)).filter(Boolean))];
    if (!ids.length) return [];
    const datas = trabalho.map(({ data }) => data).sort();
    const inicio = datas[0];
    const fim = datas.at(-1);
    const ausencias = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const lote = ids.slice(offset, offset + 500);
      const binds = { inicio, fim };
      const placeholders = lote.map((id, index) => {
        binds[`func${index}`] = id;
        return `:func${index}`;
      });
      const result = await connection.execute(
        `select escfunc_id, dt_inic, dt_fim, motivo
         from sgn_esc_ausencia
         where escfunc_id in (${placeholders.join(', ')})
           and dt_inic <= to_date(:fim, 'YYYY-MM-DD')
           and nvl(dt_fim, dt_inic) >= to_date(:inicio, 'YYYY-MM-DD')`,
        binds,
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      ausencias.push(...(result.rows || []));
    }
    return encontrarErrosAusencias(trabalho, ausencias);
  });
}

function encontrarErrosAusencias(trabalho, ausencias) {
  const indice = criarIndiceAusencias(ausencias);
  return trabalho.flatMap(({ funcionario, data }) => {
    const ausencia = encontrarAusenciaFuncionario(indice, {
      ESCFUNC_ID: funcionario.escfuncId || funcionario.ESCFUNC_ID,
      CHAPA: funcionario.chapa || funcionario.CHAPA
    }, data);
    return ausencia
      ? [`Funcionario ${funcionario.chapa || funcionario.CHAPA} possui ausencia em ${data}: ${pick(ausencia, 'MOTIVO', 'motivo') || 'ausencia'}.`]
      : [];
  });
}

// Escala v2, auto-save (escopo v2, secao 2.4). Aplica as pinturas de um funcionario dentro da transacao do
// chamador. Cada operacao e julgada sozinha (APLICADA, BLOQUEADA com motivo); a revisao-base divergente
// devolve CONFLITO para todas. A primeira gravacao da sessao cria revisao nova pelo caminho da v1; as
// seguintes atualizam essa mesma revisao enquanto ela nao for oficializada nem tiver envio ao RM.
async function aplicarOperacoesV2ComConnection(connection, {
  lojaId, mesRef, escfuncId, escsecaoId, revisaoBase, operacoes, revisaoSessao = null, actor, operacaoId,
  acao = 'EDITAR_ESCALA_V2', hojeIso = getHojeIso()
}) {
  const resultado = (status, motivo = null) => operacoes.map((op) => ({ clientOpId: op.clientOpId, data: op.data, status, motivo }));
  const locked = await connection.execute(
    `select f.escfunc_id, f.chapa, f.escsecao_id, f.dt_demiss, f.dt_admiss, f.status, fn.descr as funcao_descr
       from sgn_esc_funcionario f
       left join sgn_esc_funcao fn on fn.escfuncao_id = f.escfuncao_id
      where f.loja = :lojaId and f.escfunc_id = :escfuncId
      for update of f.escfunc_id wait 5`,
    { lojaId: Number(lojaId), escfuncId: Number(escfuncId) }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const cadastro = locked.rows?.[0];
  if (!cadastro) return { resultados: resultado('BLOQUEADA', 'Funcionario nao encontrado na loja.') };
  if (escsecaoId && Number(cadastro.ESCSECAO_ID) !== Number(escsecaoId) && !isMesFinalizado(mesRef)) {
    return { resultados: resultado('BLOQUEADA', 'Funcionario nao pertence mais a esta secao. Recarregue a escala.') };
  }
  // Competencia encerrada: so ADMIN retifica pela v2, porque so ele reoficializa meses anteriores.
  if (isMesFinalizado(mesRef) && !podeEditarRetroativamente(actor)) {
    return { resultados: resultado('BLOQUEADA', 'Competencia encerrada: somente ADMIN retifica.') };
  }
  const atual = await getEscalaFuncionarioAtualComConnection(connection, { lojaId, mesRef, escfuncId });
  if (!atual) return { resultados: resultado('BLOQUEADA', 'Escala do funcionario ainda nao gerada.') };
  if (Number(revisaoBase) !== Number(atual.revisao)) {
    return { conflito: true, revisao: atual.revisao, dias: atual.dias.map(normalizeDiaComparavel),
      resultados: resultado('CONFLITO', 'A linha mudou fora desta sessao.') };
  }
  // Retificacao: com escala ja oficializada na competencia, RH/ADMIN (ou competencia futura) mudam qualquer
  // dia; os demais so trocam horario, como na v1. A trava final continua em appendMudancaEscala.
  const jaOficializada = Number(pick(atual.header, 'OFICIALIZADA', 'oficializada') || 0) === 1
    || await funcionarioJaOficializadoNaCompetencia(connection, { lojaId, mesRef, escfuncId });
  const somenteHorario = jaOficializada && !escalaEventService.podeAlterarEscalaOficializada(actor, mesRef, hojeIso);
  const retroativo = podeRetificarRetroativamente(actor, 'EDITAR_DIA_ESCALA');

  const diasAtuais = atual.dias.map(normalizeDiaComparavel);
  const porData = new Map(diasAtuais.map((dia) => [dia.data, dia]));
  const datas = operacoes.map((op) => op.data).sort();
  const ausenciasResult = datas.length ? await connection.execute(
    `select escfunc_id, dt_inic, dt_fim, motivo from sgn_esc_ausencia
      where escfunc_id = :escfuncId and dt_inic <= to_date(:fim, 'YYYY-MM-DD')
        and nvl(dt_fim, dt_inic) >= to_date(:inicio, 'YYYY-MM-DD')`,
    { escfuncId: Number(escfuncId), inicio: datas[0], fim: datas.at(-1) }, { outFormat: oracledb.OUT_FORMAT_OBJECT }) : { rows: [] };
  const indiceAusencias = criarIndiceAusencias(ausenciasResult.rows || []);
  const fixos = new Set((await listFixosEscalaComConnection(connection, { lojaId, mesRef }))
    .filter((fixo) => Number(pick(fixo, 'ESCFUNC_ID', 'escfunc_id')) === Number(escfuncId))
    .map((fixo) => formatDateValue(pick(fixo, 'DT', 'dt'))));
  const admissao = formatDateValue(cadastro.DT_ADMISS);
  const demissao = formatDateValue(cadastro.DT_DEMISS);
  const aprendiz = /APRENDIZ/i.test(String(cadastro.FUNCAO_DESCR || ''));
  const apprenticeProfiles = aprendiz ? await catalogService.getAllowedProfileKeys(lojaId, connection, { apprentice: true }) : null;

  const resultados = [];
  const novos = new Map(porData);
  for (const op of operacoes) {
    const programacao = String(op.programacao || '').toUpperCase();
    const horario = op.horario || {};
    const novo = programacao === 'TRB'
      ? normalizeDiaComparavel({ data: op.data, programacao, hrEnt1: horario.hrEnt1, hrSai1: horario.hrSai1, hrEnt2: horario.hrEnt2,
        hrSai2: horario.hrSai2, jornadaMinutos: horario.jornadaMinutos ?? null, intervaloMinutos: horario.intervaloMinutos ?? null })
      : normalizeDiaComparavel({ data: op.data, programacao });
    let motivo = null;
    if (!porData.has(op.data)) motivo = 'Dia fora da escala desta competencia.';
    else if (isDiaBloqueadoParaEdicao(op.data, hojeIso) && !retroativo) motivo = 'Dia ja passado nao pode ser alterado.';
    else if (somenteHorario && String(porData.get(op.data).programacao || '').toUpperCase() !== programacao) {
      motivo = 'Escala oficializada: somente troca de horario. Para folgas, procure o RH da sua loja.';
    }
    else if (admissao && op.data < admissao) motivo = `Antes da admissao (${admissao}).`;
    else if (demissao && op.data > demissao) motivo = `Depois da demissao (${demissao}).`;
    else if (!permiteEscala(cadastro.STATUS)) motivo = 'Funcionario inativo no RM.';
    else if (fixos.has(op.data)) motivo = 'Dia com fixo: altere pelo editor de fixos.';
    else {
      const ausencia = encontrarAusenciaFuncionario(indiceAusencias, { ESCFUNC_ID: escfuncId, CHAPA: cadastro.CHAPA }, op.data);
      if (ausencia) motivo = `Coberto por ausencia do RM: ${pick(ausencia, 'MOTIVO', 'motivo') || 'ausencia'}.`;
    }
    if (!motivo && programacao === 'TRB' && (!novo.hrEnt1 || !novo.hrSai1)) motivo = 'Horario de trabalho incompleto.';
    if (!motivo && programacao === 'TRB' && aprendiz) {
      const erros = validateApprenticeShift({ HR_ENT1: novo.hrEnt1, HR_SAI1: novo.hrSai1, HR_ENT2: novo.hrEnt2, HR_SAI2: novo.hrSai2 }, apprenticeProfiles);
      if (erros.length) motivo = erros[0];
    }
    if (motivo) { resultados.push({ clientOpId: op.clientOpId, data: op.data, status: 'BLOQUEADA', motivo }); continue; }
    novos.set(op.data, novo);
    resultados.push({ clientOpId: op.clientOpId, data: op.data, status: 'APLICADA', motivo: null });
  }
  const diasNovos = [...novos.values()].sort((a, b) => a.data.localeCompare(b.data));
  if (!resultados.some((item) => item.status === 'APLICADA') || diasNovos.every((dia) => diasSaoIguais(dia, porData.get(dia.data)))) {
    return { resultados, revisao: atual.revisao, dias: diasAtuais };
  }

  const funcionario = { escfuncId: Number(escfuncId), chapa: cadastro.CHAPA, escsecaoId: Number(cadastro.ESCSECAO_ID),
    revisaoBase: atual.revisao, dias: diasNovos };
  const escprogId = Number(pick(atual.header, 'ESCPROG_ID', 'escprog_id'));
  let emLugar = Boolean(revisaoSessao) && Number(revisaoSessao.revisao) === Number(atual.revisao)
    && Number(revisaoSessao.escprogId) === escprogId;
  if (emLugar) {
    const envios = await connection.execute(
      `select count(*) as total from sgn_esc_rm_envio
        where loja = :lojaId and mes_ref = to_date(:mesRef, 'YYYY-MM-DD') and escfunc_id = :escfuncId and revisao = :revisao`,
      { lojaId: Number(lojaId), mesRef, escfuncId: Number(escfuncId), revisao: Number(atual.revisao) }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    emLugar = Number(envios.rows?.[0]?.TOTAL || 0) === 0;
  }
  if (!emLugar) {
    const [salvo] = await saveEscalasFuncionariosRevisionComConnection(connection, {
      lojaId, mesRef, funcionarios: [funcionario], oficializada: 0, actor, acao, operacaoId });
    return { resultados, revisao: salvo.revisao, escprogId: salvo.escprogId, criada: true, dias: diasNovos };
  }
  // Mesma sessao: as travas da v1 continuam valendo antes de reescrever os dias desta revisao.
  assertSemNovaProgramacaoAposDemissao(diasNovos, atual.dias, cadastro.DT_DEMISS);
  assertSemNovaProgramacaoAntesAdmissao(diasNovos, atual.dias, cadastro.DT_ADMISS);
  assertPreservaDatasEscala(atual.dias, diasNovos);
  if (!retroativo) assertSemAlteracaoEmDiasBloqueados(atual.dias, diasNovos, hojeIso, { permitirSomenteHorario: true });
  await connection.execute('delete from sgn_esc_prog_dia where escprog_id = :escprogId', { escprogId }, { autoCommit: false });
  await connection.executeMany(
    `insert into sgn_esc_prog_dia (
        escprogdia_id, escprog_id, dt, hr_ent1, hr_sai1, hr_ent2, hr_sai2, programacao, jornada_minutos, intervalo_minutos
     ) values (
        sgn_esc_prog_dia_seq.nextval, :escprogId, to_date(:dt, 'YYYY-MM-DD'), :hrEnt1, :hrSai1, :hrEnt2, :hrSai2, :programacao, :jornadaMinutos, :intervaloMinutos
     )`,
    diasNovos.map((dia) => normalizeDiaBind(escprogId, dia)), { autoCommit: false });
  await appendMudancaEscala(connection, {
    lojaId, mesRef, funcionario, anteriores: atual.dias, novos: diasNovos, revisaoAnterior: atual.revisao,
    revisaoNova: atual.revisao, actor, operacaoId, acao, origem: 'USUARIO',
    situacao: jaOficializada ? 'POS_OFICIALIZACAO' : 'RASCUNHO'
  });
  return { resultados, revisao: atual.revisao, escprogId, criada: false, dias: diasNovos };
}

module.exports = {
  aplicarOperacoesV2ComConnection,
  statusNovaPendenciaRm,
  podeRetificarRetroativamente,
  STATUS_AGUARD_RECONCILIACAO,
  previewHorarioFuncionarioEscalaComConnection,
  updateHorarioFuncionarioEscalaComConnection,
  getMesStatus,
  listEscalas,
  apenasHorarioDeTrabalho,
  listEscalasResumo,
  listEscalaRevisoes,
  listHistoricoEscala,
  listFixosEscala,
  materializarFixosProximoMes,
  saveFixoEscala,
  deleteFixoEscala,
  limparHorariosFixosSecao,
  isEscalaSecaoOficializada,
  listDiasSecaoAtual,
  buildEscalaSnapshots,
  buildFixoSnapshots,
  getEscalaMensal,
  listarEscoposReconciliacao,
  reconciliarDesligamentos,
  getEscalaHeader,
  getEscalaDias,
  getEscalaFuncionarioAtual,
  updateEscalaDia,
  saveEscala,
  saveEscalasBatch,
  saveEscalasFuncionariosRevision,
  transferirSubsecaoFuncionario,
  completarDomingoNovembro2026,
  getCommittedDraftOperation,
  previewHorarioFuncionarioEscala,
  updateHorarioFuncionarioEscala,
  saveEscalaFuncionarioRevision,
  sincronizarEscalaFuncionarioComRm,
  oficializarEscala,
  inativarEscala,
  validateAusencias,
  _private: {
    podeEditarRetroativamente,
    podeRetificarRetroativamente,
    getAlteracoesDiasBloqueados,
    assertSemNovaProgramacaoAposDemissao,
    assertSemDiasFuturosParaInativo,
    assertPreservaDatasEscala,
    isDiaBloqueadoParaEdicao,
    escolherRevisaoParaUpsertSemNovaRevisao,
    getRevisaoLiberadaParaEscopo,
    buildHistoricoAuditoriaQuery,
    filtrarFuncionariosCatalogoPorSecoesEscala,
    filtrarCabecalhosInativosSemDias,
    projetarDemissoesNaEscala,
    listarDiasAposDemissao,
    reconciliarDesligamentosComConnection,
    montarDiasReconciliadosRm,
    assertRevisaoBase,
    assertEscalaSnapshot,
    assertFixoSnapshot,
    appendMudancaEscala,
    situacaoDaAlteracao,
    encontrarErrosAusencias,
    diasTrabalhoAlterados,
    projetarDiasAusentes,
    aplicarHistoricoSubsecoes,
    corrigirPorteiroFuncaoDivergente,
    projetarPortariaNaFrente,
    filtrarLinhasForaDoEscopoAtual,
    aplicarHorarioBaseNosDias,
    diasComFixoAtualizado,
    diasSemFixo,
    prepararDiasSemHorariosFixos
  }
};
