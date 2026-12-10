const { withConnection, oracledb } = require('../db/oracle');
const catalogService = require('./catalogService');
const escalaService = require('./escalaService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { validarCriticasEscopo } = require('../rules/escalaRules');
const { permiteEscala } = require('../domain/employeeStatus');
const { isSecaoEscopoOperacional, isSecaoFiscalRemoto } = require('./monthlyReleaseService');
const { isPortariaSection } = require('../domain/portariaSection');
const sectionRolloutService = require('./sectionRolloutService');
const sundayShiftService = require('./sundayShiftService');
const sundayAlternationService = require('./sundayAlternationService');
const previousSundayService = require('./previousSundayService');
const { isIgnoredOfficializationDate, isRequiredOfficializationDate } = require('../domain/officializationDates');

function datesInPeriod({ inicio, fim }) {
  const dates = [];
  const date = new Date(`${inicio}T00:00:00Z`);
  const end = new Date(`${fim}T00:00:00Z`);
  while (date <= end && dates.length < 42) {
    dates.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return dates;
}

function dateKey(value) {
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  return String(value || '').slice(0, 10);
}

function buildProgress({ escala, secoes, pessoas = escala.funcionarios || [], suspensoes = [], periodo, lojaId, mesRef,
  includeEmpty = false, includeCritiques = true, domingo6h = false, domingo1x1 = true,
  allowedProfiles = null, apprenticeProfiles = null, domingoAnteriorPorFuncionario = null,
  todayIso = dateKey(new Date()) }) {
  const dates = datesInPeriod(periodo).filter((date) => !isIgnoredOfficializationDate(mesRef, date));
  const suspensionByEmployee = new Map();
  for (const suspension of suspensoes) {
    const id = Number(suspension.ESCFUNC_ID);
    if (!suspensionByEmployee.has(id)) suspensionByEmployee.set(id, []);
    suspensionByEmployee.get(id).push({ start: dateKey(suspension.DT_INICIO), end: suspension.DT_FIM ? dateKey(suspension.DT_FIM) : '9999-12-31' });
  }
  const isSuspended = (person, date) => (suspensionByEmployee.get(Number(person.ESCFUNC_ID)) || [])
    .some((suspension) => suspension.start <= date && suspension.end >= date);
  const absencesByEmployee = new Map();
  for (const absence of escala.ausencias || []) {
    const period = { start: dateKey(absence.DT_INIC), end: dateKey(absence.DT_FIM || absence.DT_INIC) };
    const keys = [absence.ESCFUNC_ID ? `id:${Number(absence.ESCFUNC_ID)}` : null,
      absence.CHAPA ? `chapa:${String(absence.CHAPA).trim()}` : null].filter(Boolean);
    for (const key of keys) {
      if (!absencesByEmployee.has(key)) absencesByEmployee.set(key, []);
      absencesByEmployee.get(key).push(period);
    }
  }
  const hasAbsence = (person, date) => [person.ESCFUNC_ID ? `id:${Number(person.ESCFUNC_ID)}` : null,
    person.CHAPA ? `chapa:${String(person.CHAPA).trim()}` : null].filter(Boolean)
    .some((key) => (absencesByEmployee.get(key) || [])
      .some((absence) => absence.start <= date && absence.end >= date));
  const fixosPorFuncionarioDia = new Set((escala.fixos || [])
    .map((fixo) => `${Number(fixo.ESCFUNC_ID)}|${dateKey(fixo.DT)}`));
  const funcionariosEscala = new Map((escala.funcionarios || []).map((person) => [Number(person.ESCFUNC_ID), person]));
  const diasPorFuncionario = new Map();
  const secaoPorId = new Map(secoes.map((secao) => [Number(secao.ESCSECAO_ID), secao]));
  const secaoDaEscala = new Map();
  const secaoDia = (dia) => {
    const anterior = Number(dia.ESCSECAO_ID_ESCALA);
    const atual = Number(dia.ESCSECAO_ID);
    const migracaoPortaria = anterior && isPortariaSection(secaoPorId.get(anterior))
      && /[.]02[.]002$/.test(String(secaoPorId.get(atual)?.COD_SECAO || ''));
    return escala.status === 'FINALIZADA' || migracaoPortaria ? anterior || atual : atual || anterior;
  };
  for (const dia of escala.dias || []) {
    const id = Number(dia.ESCFUNC_ID);
    if (!diasPorFuncionario.has(id)) diasPorFuncionario.set(id, new Map());
    const secaoId = secaoDia(dia);
    diasPorFuncionario.get(id).set(`${secaoId}|${dateKey(dia.DT)}`, dia);
    if (!dia.AUSENCIA_PROJETADA && secaoPorId.has(secaoId)) secaoDaEscala.set(id, secaoId);
  }
  const secaoDaPessoa = (person) => {
    const cadastroId = Number(person.ESCSECAO_ID);
    const escalaId = secaoDaEscala.get(Number(person.ESCFUNC_ID));
    const cadastro = secaoPorId.get(cadastroId);
    const programada = secaoPorId.get(escalaId);
    const codCadastro = String(cadastro?.COD_SECAO || '');
    const codProgramada = String(programada?.COD_SECAO || '');
    const mesmaLoja = codCadastro.split('.').slice(0, 2).join('.') === codProgramada.split('.').slice(0, 2).join('.');
    const parPortariaFrente = mesmaLoja && [codCadastro, codProgramada].some((code) => /[.]02[.]002$/.test(code))
      && [cadastro, programada].some((secao) => isPortariaSection(secao));
    return parPortariaFrente ? escalaId : cadastroId;
  };
  const results = secoes.map((secao) => {
    const escsecaoId = Number(secao.ESCSECAO_ID);
    const people = pessoas.filter((person) =>
      secaoDaPessoa(person) === escsecaoId && permiteEscala(person.STATUS)
      && !(person.DT_ADMISS && dateKey(person.DT_ADMISS) > periodo.fim)
      && !(person.DT_DEMISS && dateKey(person.DT_DEMISS) <= todayIso
        && dateKey(person.DT_DEMISS) <= periodo.fim)
      && !dates.every((date) => isSuspended(person, date) || hasAbsence(person, date)));
    let expected = 0;
    let filled = 0;
    let official = 0;
    const diasPendentes = [];
    for (const person of people) {
      const days = diasPorFuncionario.get(Number(person.ESCFUNC_ID)) || new Map();
      for (const date of dates) {
        if ((person.DT_ADMISS && date < dateKey(person.DT_ADMISS))
          || (person.DT_DEMISS && date > dateKey(person.DT_DEMISS)) || isSuspended(person, date)) continue;
        const day = days.get(`${escsecaoId}|${date}`);
        const persisted = Boolean(day && !day.AUSENCIA_PROJETADA);
        if (!isRequiredOfficializationDate({ mesRef, date, todayIso, hasPersistedDay: persisted })) continue;
        if (!persisted && hasAbsence(person, date)) continue;
        expected += 1;
        if (persisted) filled += 1;
        else diasPendentes.push({ escfuncId: Number(person.ESCFUNC_ID), chapa: person.CHAPA,
          nome: person.NOME, data: date, motivo: day?.AUSENCIA_PROJETADA ? 'AUSENCIA_NAO_GRAVADA'
            : fixosPorFuncionarioDia.has(`${Number(person.ESCFUNC_ID)}|${date}`) ? 'FIXO_NAO_MATERIALIZADO' : 'SEM_PROGRAMACAO' });
        if (Number(day?.OFICIALIZADA) === 1) official += 1;
      }
    }
    const funcionarios = people.map((person) => ({
      escfuncId: Number(person.ESCFUNC_ID), nome: person.NOME, chapa: person.CHAPA,
      funcao: person.FUNCAO_DESCR,
      dtAdmiss: person.DT_ADMISS, dtHrIncl: person.DT_HR_INCL,
      dtTransferencia: funcionariosEscala.get(Number(person.ESCFUNC_ID))?.DT_TRANSFERENCIA,
      regimeEscala: person.REGIME_ESCALA, dtAncora12x36: person.DT_ANCORA_12X36,
      dias: [...(diasPorFuncionario.get(Number(person.ESCFUNC_ID))?.values() || [])]
        .filter((day) => secaoDia(day) === escsecaoId
          && !isIgnoredOfficializationDate(mesRef, dateKey(day.DT)))
    }));
    const criticas = includeCritiques && people.length ? validarCriticasEscopo({ lojaId, mesRef, funcionarios,
      domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles, domingoAnteriorPorFuncionario, periodo }) : [];
    const criticasBloqueantes = includeCritiques && people.length ? validarCriticasEscopo({ lojaId, mesRef, funcionarios,
      domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles, domingoAnteriorPorFuncionario, periodo, apenasBloqueantes: true, hojeIso: todayIso }) : [];
    const completa = expected > 0 && filled === expected;
    return {
      escsecaoId, secao: secao.DESCR, codigo: secao.COD_SECAO,
      escfuncIds: funcionarios.filter((person) => person.dias.some((day) => !day.AUSENCIA_PROJETADA))
        .map((person) => person.escfuncId),
      funcionarios: people.length, previstos: expected, preenchidos: filled,
      diasPendentes,
      percentual: expected ? Math.round(filled / expected * 100) : 0,
      criticas: criticas.length, criticasBloqueantes: criticasBloqueantes.length, completa,
      oficializada: completa && official === expected,
      podeOficializar: completa && criticasBloqueantes.length === 0 && official !== expected
    };
  }).filter((section) => includeEmpty || section.funcionarios > 0);
  return { secoes: results, oficializada: results.length > 0 && results.every((section) => section.oficializada) };
}

function groupProgressSections(secoes, { lojaId, finalized = false } = {}) {
  if (Number(lojaId) === 999 || finalized) return secoes.map((secao) => ({ ...secao, partes: [secao] }));
  const byCode = new Map(secoes.map((secao) => [String(secao.codigo || '').trim(), secao]));
  const childIds = new Set(secoes.flatMap((secao) => {
    const match = String(secao.codigo || '').trim().match(/^(.*)[.]02[.]002$/);
    return match ? [byCode.get(`${match[1]}.02.012`)?.escsecaoId].filter(Boolean) : [];
  }));
  return secoes.reduce((groups, secao) => {
    if (childIds.has(secao.escsecaoId)) return groups;
    const match = String(secao.codigo || '').trim().match(/^(.*)[.]02[.]002$/);
    const parts = match
      ? [secao, byCode.get(`${match[1]}.02.012`)].filter(Boolean)
      : [secao];
    const previstos = parts.reduce((sum, part) => sum + part.previstos, 0);
    const preenchidos = parts.reduce((sum, part) => sum + part.preenchidos, 0);
    groups.push({
      ...secao,
      funcionarios: parts.reduce((sum, part) => sum + part.funcionarios, 0),
      previstos,
      preenchidos,
      diasPendentes: parts.flatMap((part) => part.diasPendentes || []),
      percentual: previstos ? Math.round(preenchidos / previstos * 100) : 0,
      criticas: parts.reduce((sum, part) => sum + part.criticas, 0),
      criticasBloqueantes: parts.reduce((sum, part) => sum + (part.criticasBloqueantes || 0), 0),
      completa: parts.some((part) => part.funcionarios > 0) && parts.every((part) => !part.funcionarios || part.completa),
      oficializada: parts.some((part) => part.funcionarios > 0) && parts.every((part) => !part.funcionarios || part.oficializada),
      partes: parts.map((part) => ({ ...part,
        secao: /[.]02[.]012$/.test(String(part.codigo || '')) ? 'Porteiro' : part.secao }))
    });
    return groups;
  }, []);
}

function isLinkedOfficializationSection(secao, lojaId) {
  const code = String(secao.codigo || '').trim();
  const name = String(secao.secao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  return /FRENTE.*CAIXA|TRANSPORT|SERVIC.*CLIENT/.test(name)
    || (Number(lojaId) !== 999 && /(?:^|[.])02[.]012$/.test(code));
}

function readyLinkedSections(secoes, selectedId, lojaId) {
  const selected = secoes.find((secao) => Number(secao.escsecaoId) === Number(selectedId));
  if (!selected || !isLinkedOfficializationSection(selected, lojaId)) return [];
  return secoes.filter((secao) => Number(secao.escsecaoId) !== Number(selectedId)
    && isLinkedOfficializationSection(secao, lojaId) && secao.podeOficializar)
    .map((secao) => ({ ...secao, secao: /(?:^|[.])02[.]012$/.test(String(secao.codigo || ''))
      ? 'Porteiro' : secao.secao }));
}

function selectProgressSections(secoes, lojaId, todasSecoesEnabled) {
  return secoes.filter((secao) => todasSecoesEnabled || isSecaoEscopoOperacional(secao)
    || (Number(lojaId) === 999 && isSecaoFiscalRemoto(secao)));
}

async function getStoreEnabled(lojaId) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      'select oficializacao_habilitada from sgn_esc_loja where loja = :lojaId',
      { lojaId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    if (!result.rows?.length) return null;
    return Number(result.rows[0].OFICIALIZACAO_HABILITADA) === 1;
  });
}

async function getSuspensions(lojaId, periodo) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      `select escfunc_id, dt_inicio, dt_fim from sgn_esc_pendencia_func
        where loja = :lojaId and status = 'P'
          and dt_inicio <= to_date(:fim, 'YYYY-MM-DD')
          and (dt_fim is null or dt_fim >= to_date(:inicio, 'YYYY-MM-DD'))`,
      { lojaId, inicio: periodo.inicio, fim: periodo.fim },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return result.rows || [];
  });
}

async function setStoreEnabled(lojaId, enabled) {
  return withConnection(async (connection) => {
    const result = await connection.execute(
      'update sgn_esc_loja set oficializacao_habilitada = :enabled where loja = :lojaId',
      { lojaId, enabled: enabled ? 1 : 0 }, { autoCommit: false }
    );
    if (!result.rowsAffected) { await connection.rollback(); return false; }
    await connection.commit();
    return true;
  });
}

async function getProgress({ lojaId, mesRef, secoesPermitidas = null, escala = null,
  includeEmpty = false, includeCritiques = true, reconciliar = true }) {
  const periodo = getOperationalPeriodIso(mesRef);
  const [schedule, secoes, pessoas, suspensoes, enabled, todasSecoesEnabled, domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles] = await Promise.all([
    escala || escalaService.getEscalaMensal({ lojaId, mesRef, secoesPermitidas, reconciliar }),
    catalogService.listSecoesByLoja(lojaId, { secoesPermitidas }),
    catalogService.listFuncionariosByLoja(lojaId, { mesRef, secoesPermitidas }),
    getSuspensions(lojaId, periodo),
    getStoreEnabled(lojaId),
    sectionRolloutService.getStoreEnabled(lojaId),
    sundayShiftService.getStoreEnabled(lojaId),
    sundayAlternationService.getStoreEnabled(lojaId),
    catalogService.getAllowedProfileKeys(lojaId, null, { includeInactive: true }),
    catalogService.getAllowedProfileKeys(lojaId, null, { apprentice: true, includeInactive: true })
  ]);
  const operacionais = selectProgressSections(secoes, lojaId, todasSecoesEnabled);
  const domingoAnterior = includeCritiques
    ? await previousSundayService.getPriorSunday({ lojaId, mesRef,
      employeeIds: pessoas.map((person) => Number(person.ESCFUNC_ID)).filter(Number.isSafeInteger) }) : null;
  const progress = buildProgress({ escala: schedule, secoes: operacionais, pessoas, suspensoes, periodo, lojaId, mesRef,
    includeEmpty, includeCritiques, domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles,
    domingoAnteriorPorFuncionario: previousSundayService.priorSundayByEmployee(domingoAnterior) });
  return { ...progress, grupos: groupProgressSections(progress.secoes, { lojaId,
    finalized: schedule.status === 'FINALIZADA' }), habilitada: enabled === true };
}

module.exports = { buildProgress, groupProgressSections, readyLinkedSections, selectProgressSections,
  getProgress, getStoreEnabled, setStoreEnabled };
