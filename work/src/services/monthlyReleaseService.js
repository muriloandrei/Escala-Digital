const catalogService = require('./catalogService');
const escalaService = require('./escalaService');
const pendenciaFuncionarioService = require('./pendenciaFuncionarioService');
const { validateEscalaPayload, getCriticasCoberturaMinima } = require('../rules/escalaRules');
const { isFolgaEspecial } = require('../domain/shiftValidation');
const sundayAlternationService = require('./sundayAlternationService');
const { getOperationalPeriodIso } = require('../domain/operationalPeriod');
const { isPortariaSection } = require('../domain/portariaSection');
const { permiteEscala } = require('../domain/employeeStatus');
const { effectiveRegime, isDutyDay, TWELVE_THIRTY_SIX } = require('../domain/workRegime');
const { validateApprenticeShift, isAbsentSecondPeriod } = require('../domain/shiftValidation');
const { isApprenticeManagementSection } = require('../domain/sectionRollout');
const parametros = require('../domain/parametros');

function formatDateValue(value) {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value || '').slice(0, 10);
}

function pick(row, ...keys) {
  for (const key of keys) {
    if (row?.[key] !== undefined) return row[key];
  }
  return undefined;
}

function normalizarTextoComparacao(texto = '') {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function isSecaoEscopoOperacional(secao = {}) {
  const descricao = pick(secao, 'DESCR', 'descr', 'SECAO_DESCR', 'secao_descr') || '';
  const texto = normalizarTextoComparacao(descricao);
  return /frente.*caixa/.test(texto)
    || /servic.*client/.test(texto)
    || /transport/.test(texto)
    || isPortariaSection(secao);
}

function isSecaoFiscalRemoto(secao = {}) {
  const descricao = pick(secao, 'DESCR', 'descr', 'SECAO_DESCR', 'secao_descr') || '';
  const codSecao = pick(secao, 'COD_SECAO', 'cod_secao', 'CODSECAO', 'codsecao') || '';
  const texto = normalizarTextoComparacao(`${descricao} ${codSecao}`);
  return /fiscal.*remoto/.test(texto) || String(codSecao).trim() === '999.03.008';
}

function getMonthStart(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function getOperationalPeriod(mesRef) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  return { inicio: new Date(`${inicio}T00:00:00`), fim: new Date(`${fim}T00:00:00`) };
}

function getMonthDays(mesRef) {
  const { inicio, fim } = getOperationalPeriod(mesRef);
  const days = [];
  const cursor = new Date(inicio);
  while (cursor <= fim) {
    days.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function getMonthStartIso(mesRef) {
  return formatDateValue(getOperationalPeriod(mesRef).inicio);
}

function getMonthEndIso(mesRef) {
  return formatDateValue(getOperationalPeriod(mesRef).fim);
}

function dataSuspensa(intervalo, data) {
  return Boolean(intervalo && data >= intervalo.inicio && (!intervalo.fim || data <= intervalo.fim));
}

function dataIndisponivel(intervalo, funcionario, indiceAusencias, data) {
  const demissao = formatDateValue(pick(funcionario, 'DT_DEMISS', 'dt_demiss'));
  if (demissao && data > demissao) return true;
  // Antes da admissao registrada no RM o funcionario nao entra na distribuicao.
  const admissao = formatDateValue(pick(funcionario, 'DT_ADMISS', 'dt_admiss'));
  if (admissao && data < admissao) return true;
  return dataSuspensa(intervalo, data) && !encontrarAusencia(indiceAusencias, funcionario, data);
}

function temAfastamentoIntegral(funcionario, mesRef, indiceAusencias) {
  const dias = getMonthDays(mesRef);
  return dias.length > 0 && dias.every((dia) => {
    const ausencia = encontrarAusencia(indiceAusencias, funcionario, formatDateValue(dia));
    return ausencia && normalizarAusenciaSigla(getAusenciaMotivo(ausencia)) === 'AFA';
  });
}

function temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes = new Map(), indiceAusencias = new Map()) {
  if (!permiteEscala(funcionario.STATUS)) return false;
  if (temAfastamentoIntegral(funcionario, mesRef, indiceAusencias)) return false;
  const intervalo = suspensoes.get(Number(funcionario.ESCFUNC_ID));
  return getMonthDays(mesRef).some((dia) => {
    const data = formatDateValue(dia);
    return data >= hojeIso && !dataIndisponivel(intervalo, funcionario, indiceAusencias, data);
  });
}

function motivoGeracaoFuncionario(funcionario, escsecaoId, mesRef, hojeIso, suspensoes, indiceAusencias) {
  if (!funcionario) return 'Funcionario nao encontrado no cadastro desta loja.';
  const secaoAtual = [funcionario.COD_SECAO, funcionario.SECAO_DESCR].filter(Boolean).join(' - ')
    || `ID ${funcionario.ESCSECAO_ID}`;
  const secaoInativa = String(funcionario.SECAO_STATUS || 'A').trim().toUpperCase() !== 'A';
  if (Number(funcionario.ESCSECAO_ID) !== Number(escsecaoId)) {
    const funcao = funcionario.FUNCAO_DESCR ? ` Funcao atual: ${funcionario.FUNCAO_DESCR}.` : '';
    return `Cadastro atual vinculado a ${secaoAtual}${secaoInativa ? ' (secao inativa)' : ''}, fora da secao desta escala.${funcao}`;
  }
  if (secaoInativa) return `A secao ${secaoAtual} esta inativa para geracao.`;
  if (!permiteEscala(funcionario.STATUS)) return `Status do funcionario (${funcionario.STATUS}) nao permite gerar escala.`;
  if (temAfastamentoIntegral(funcionario, mesRef, indiceAusencias)) {
    return 'Afastamento cobre todos os dias do periodo operacional.';
  }
  if (hojeIso > getMonthEndIso(mesRef)) return 'O periodo operacional ja terminou; nao ha dias editaveis.';
  const demissao = formatDateValue(funcionario.DT_DEMISS);
  if (demissao && demissao < hojeIso) return `Desligamento em ${demissao}: nao ha dias futuros para gerar.`;
  const diasFuturos = getMonthDays(mesRef).map(formatDateValue).filter((data) => data >= hojeIso);
  const intervalo = suspensoes.get(Number(funcionario.ESCFUNC_ID));
  if (intervalo && diasFuturos.every((data) => dataIndisponivel(intervalo, funcionario, indiceAusencias, data))) {
    return 'Suspensao local cobre todos os dias futuros editaveis.';
  }
  return 'Nao ha dias editaveis para gerar nesta escala; confira o cadastro e o periodo.';
}

function normalizeTime(value, fallback) {
  const text = String(value || '').trim();
  return /^\d{2}:\d{2}$/.test(text) ? text : fallback;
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

function getAusenciaMotivo(ausencia = {}) {
  return pick(ausencia, 'MOTIVO', 'motivo', 'SIGLA', 'sigla', 'TIPO', 'tipo', 'DESCR', 'descr', 'CLASSIFICACAO', 'classificacao') || '';
}

function isAusenciaFerias(ausencia = {}) {
  return normalizarAusenciaSigla(getAusenciaMotivo(ausencia)) === 'FER';
}

function ausenciaCobreDia(ausencia, dataIso) {
  const inicio = formatDateValue(ausencia?.DT_INIC || ausencia?.dt_inic);
  const fim = formatDateValue(ausencia?.DT_FIM || ausencia?.dt_fim || inicio);
  return inicio && fim && inicio <= dataIso && fim >= dataIso;
}

function criarIndiceAusencias(ausencias = []) {
  const porFuncionario = new Map();
  (ausencias || []).forEach((ausencia) => {
    const keys = [
      ausencia?.ESCFUNC_ID,
      ausencia?.escfunc_id,
      ausencia?.CHAPA,
      ausencia?.chapa
    ].map((value) => String(value || '').trim()).filter(Boolean);
    keys.forEach((key) => {
      if (!porFuncionario.has(key)) porFuncionario.set(key, []);
      porFuncionario.get(key).push(ausencia);
    });
  });
  return porFuncionario;
}

function criarIndiceFixos(fixos = []) {
  const map = new Map();
  (fixos || []).forEach((fixo) => {
    const escfuncId = fixo?.ESCFUNC_ID || fixo?.escfunc_id || fixo?.escfuncId;
    const data = formatDateValue(fixo?.DT || fixo?.dt || fixo?.data);
    if (!escfuncId || !data) return;
    map.set(`${escfuncId}|${data}`, fixo);
  });
  return map;
}

function encontrarAusencia(indiceAusencias, funcionario, dataIso) {
  const keys = [
    funcionario?.ESCFUNC_ID,
    funcionario?.escfuncId,
    funcionario?.CHAPA,
    funcionario?.chapa
  ].map((value) => String(value || '').trim()).filter(Boolean);
  for (const key of keys) {
    const ausencia = (indiceAusencias?.get(key) || []).find((item) => ausenciaCobreDia(item, dataIso));
    if (ausencia) return ausencia;
  }
  return null;
}

function findTurnoParaFuncionario(funcionario, turnos) {
  const turnosSecao = (turnos || []).filter((turno) => Number(turno.ESCSECAO_ID) === Number(funcionario.ESCSECAO_ID));
  const horarioFuncionario = getHorarioSignature(funcionario);
  return turnosSecao.find((turno) => getHorarioSignature(turno) === horarioFuncionario) || turnosSecao[0] || null;
}

function getCycleIndex(date, seed = 0) {
  const anchorMonday = Date.UTC(2026, 0, 5);
  const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.floor((current - anchorMonday) / 86400000);
  return ((days + seed) % 14 + 14) % 14;
}

function getHorarioSignature(source) {
  return [source?.HR_ENT1, source?.HR_SAI1, source?.HR_ENT2, source?.HR_SAI2]
    .map((value) => String(value || '').trim())
    .join('|');
}

function minutesToTime(totalMinutes) {
  const total = Math.max(0, Number(totalMinutes) || 0);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function timeToMinutes(value) {
  const text = String(value || '');
  if (!/^\d{2}:\d{2}$/.test(text)) return null;
  const [hours, minutes] = text.split(':').map(Number);
  return (hours * 60) + minutes;
}

function isFuncionarioAprendiz(funcionario = {}) {
  const funcao = pick(funcionario, 'FUNCAO_DESCR', 'funcao_descr', 'FUNCAO', 'funcao') || '';
  return /aprendiz/i.test(normalizarTextoComparacao(funcao));
}

function hasMaxConsecutiveWorkCircular(folgas, maxDias = 5) {
  let consecutivos = 0;
  for (let index = 0; index < 28; index += 1) {
    const diaCiclo = index % 14;
    if (folgas.has(diaCiclo)) {
      consecutivos = 0;
      continue;
    }
    consecutivos += 1;
    if (consecutivos > maxDias) return false;
  }
  return true;
}

function hasNoConsecutiveRestsCircular(folgas) {
  for (let index = 0; index < 14; index += 1) {
    if (folgas.has(index) && folgas.has((index + 1) % 14)) return false;
  }
  return true;
}

function hasMaxWeeklyRestsCircular(folgas, maxFolgasSemana = 2) {
  const semana1 = [0, 1, 2, 3, 4, 5, 6].filter((index) => folgas.has(index)).length;
  const semana2 = [7, 8, 9, 10, 11, 12, 13].filter((index) => folgas.has(index)).length;
  return semana1 <= maxFolgasSemana && semana2 <= maxFolgasSemana;
}

const padroesFolgaCache = new Map();
function getPadroesFolgaValidos(domingo1x1 = true) {
  if (padroesFolgaCache.has(domingo1x1)) return padroesFolgaCache.get(domingo1x1);
  const padroes = [];
  for (let a = 0; a < 11; a += 1) {
    for (let b = a + 1; b < 12; b += 1) {
      for (let c = b + 1; c < 13; c += 1) {
        for (let d = c + 1; d < 14; d += 1) {
          const folgas = new Set([a, b, c, d]);
          const domingosFolga = (folgas.has(6) ? 1 : 0) + (folgas.has(13) ? 1 : 0);
          if (domingo1x1 && domingosFolga !== 1) continue;
          if (!hasMaxWeeklyRestsCircular(folgas, 2)) continue;
          if (!hasNoConsecutiveRestsCircular(folgas)) continue;
          if (!hasMaxConsecutiveWorkCircular(folgas, 5)) continue;
          padroes.push([a, b, c, d]);
        }
      }
    }
  }
  const ordenados = padroes.sort((left, right) => {
    const leftWeekend = left.filter((day) => [5, 6, 12, 13].includes(day)).length;
    const rightWeekend = right.filter((day) => [5, 6, 12, 13].includes(day)).length;
    return rightWeekend - leftWeekend || left.join('-').localeCompare(right.join('-'));
  });
  padroesFolgaCache.set(domingo1x1, ordenados);
  return ordenados;
}

function getPadraoFolgaPorIndice(index = 0, domingo1x1 = true) {
  const padroes = getPadroesFolgaValidos(domingo1x1);
  return padroes[Number(index || 0) % padroes.length] || [0, 3, 6, 10];
}

function isFolgaAutomatica(date, funcionarioIndex = 0) {
  const pattern = getPadraoFolgaPorIndice(funcionarioIndex);
  return pattern.includes(getCycleIndex(date));
}

function jornadaMinutosHorario(horario) {
  const inicio1 = timeToMinutes(horario.hrEnt1);
  const fim1 = timeToMinutes(horario.hrSai1);
  const inicio2 = timeToMinutes(horario.hrEnt2);
  const fim2 = timeToMinutes(horario.hrSai2);
  if (inicio1 !== null && fim1 !== null && inicio2 === null && fim2 === null) {
    return (fim1 - inicio1 + 1440) % 1440;
  }
  if ([inicio1, fim1, inicio2, fim2].some((value) => value === null)) return null;
  return (fim1 - inicio1 + 1440) % 1440 + (fim2 - inicio2 + 1440) % 1440;
}

function intervaloMinutosHorario(horario) {
  if (!horario.hrEnt2 && !horario.hrSai2) return 0;
  const saida = timeToMinutes(horario.hrSai1);
  const retorno = timeToMinutes(horario.hrEnt2);
  return saida === null || retorno === null ? null : (retorno - saida + 1440) % 1440;
}

// Horario cadastrado com a jornada cheia antiga (528 min = 8h48) se ajusta a JORNADA_PADRAO_MINUTOS
// da competencia: intervalo de 1h10 e segundo periodo encurtado (ou alongado) pela diferenca.
const JORNADA_CHEIA_CADASTRADA = 528;

function converterJornada824(horario, mesRef) {
  if (!/^\d{4}-\d{2}/.test(String(mesRef || ''))) return horario;
  const alvo = parametros.valor('JORNADA_PADRAO_MINUTOS', { mesRef });
  if (!alvo || alvo === JORNADA_CHEIA_CADASTRADA || jornadaMinutosHorario(horario) !== JORNADA_CHEIA_CADASTRADA) return horario;
  const segundoPeriodo = (timeToMinutes(horario.hrSai2) - timeToMinutes(horario.hrEnt2) + 1440) % 1440;
  const retorno = (timeToMinutes(horario.hrSai1) + 70) % 1440;
  return { ...horario, hrEnt2: minutesToTime(retorno),
    hrSai2: minutesToTime((retorno + segundoPeriodo - (JORNADA_CHEIA_CADASTRADA - alvo) + 1440) % 1440) };
}

function getHorarioBaseFuncionario(funcionario, turno, apprenticeProfiles = null, mesRef = null) {
  if (isFuncionarioAprendiz(funcionario)) {
    const hrEnt1 = normalizeTime(funcionario.HR_ENT1 || turno?.HR_ENT1, '08:00');
    const inicio = timeToMinutes(hrEnt1) ?? 480;
    const semSegundoPeriodo = isAbsentSecondPeriod(funcionario.HR_ENT2, funcionario.HR_SAI2);
    const candidate = {
      HR_ENT1: hrEnt1,
      HR_SAI1: funcionario.HR_SAI1 || null,
      HR_ENT2: semSegundoPeriodo ? null : funcionario.HR_ENT2 || null,
      HR_SAI2: semSegundoPeriodo ? null : funcionario.HR_SAI2 || null
    };
    if (!validateApprenticeShift(candidate, apprenticeProfiles).length) {
      return { hrEnt1, hrSai1: candidate.HR_SAI1, hrEnt2: candidate.HR_ENT2, hrSai2: candidate.HR_SAI2 };
    }
    const atual = timeToMinutes(candidate.HR_SAI1) == null ? 0
      : (timeToMinutes(candidate.HR_SAI1) - inicio + 1440) % 1440;
    const preferred = apprenticeProfiles?.has('300:15') ? '300:15' : null;
    const [work, interval] = String(preferred || [...(apprenticeProfiles || [])]
      .sort((left, right) => Math.abs(Number(left.split(':')[0]) - atual)
        - Math.abs(Number(right.split(':')[0]) - atual) || Number(left.split(':')[0]) - Number(right.split(':')[0]))[0] || '').split(':').map(Number);
    if (!work || !Number.isFinite(interval)) return { hrEnt1, hrSai1: null, hrEnt2: null, hrSai2: null };
    const implicitBreak = work === 300 && interval === 15;
    const first = interval && !implicitBreak ? Math.min(360, Math.max(work - 360, Math.floor(work / 2))) : work + interval;
    return { hrEnt1, hrSai1: minutesToTime((inicio + first) % 1440),
      hrEnt2: interval && !implicitBreak ? minutesToTime((inicio + first + interval) % 1440) : null,
      hrSai2: interval && !implicitBreak ? minutesToTime((inicio + work + interval) % 1440) : null };
  }
  const hrEnt1 = normalizeTime(funcionario.HR_ENT1 || turno?.HR_ENT1, '08:00');
  const hrSai1 = normalizeTime(funcionario.HR_SAI1 || turno?.HR_SAI1, '12:00');
  const semSegundoPeriodo = funcionario.HR_ENT1 && funcionario.HR_SAI1
    && isAbsentSecondPeriod(funcionario.HR_ENT2, funcionario.HR_SAI2);
  const hrEnt2 = semSegundoPeriodo ? null : normalizeTime(funcionario.HR_ENT2 || turno?.HR_ENT2, '13:10');
  const hrSai2 = semSegundoPeriodo ? null : normalizeTime(funcionario.HR_SAI2 || turno?.HR_SAI2, '17:58');
  return converterJornada824({ hrEnt1, hrSai1, hrEnt2, hrSai2 }, mesRef);
}

function montarFuncionarioRascunho(funcionario, turno, dias, horario) {
  const { hrEnt1, hrSai1, hrEnt2, hrSai2 } = horario;
  return {
    escfuncId: Number(funcionario.ESCFUNC_ID),
    chapa: String(funcionario.CHAPA || ''),
    nome: funcionario.NOME,
    escsecaoId: Number(funcionario.ESCSECAO_ID),
    escfuncaoId: Number(funcionario.ESCFUNCAO_ID),
    aprendiz: isFuncionarioAprendiz(funcionario),
    dtAdmiss: funcionario.DT_ADMISS,
    dtHrIncl: funcionario.DT_HR_INCL,
    dtTransferencia: funcionario.DT_TRANSFERENCIA,
    regimeEscala: effectiveRegime(funcionario),
    dtAncora12x36: funcionario.DT_ANCORA_12X36 || null,
    escsecaoTurnoId: turno?.ESCSECAOTURNO_ID ? Number(turno.ESCSECAOTURNO_ID) : null,
    turnoOficial: {
      escsecaoTurnoId: turno?.ESCSECAOTURNO_ID ? Number(turno.ESCSECAOTURNO_ID) : null,
      hrEnt1,
      hrSai1,
      hrEnt2,
      hrSai2
    },
    dias
  };
}

function buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso = formatDateValue(new Date()), folgasDatas = [], opcoes = {}) {
  const horario = getHorarioBaseFuncionario(funcionario, turno, opcoes.apprenticeProfiles, mesRef);
  const aprendiz = isFuncionarioAprendiz(funcionario);
  const elapsed = (start, end) => (timeToMinutes(end) - timeToMinutes(start) + 1440) % 1440;
  const intervaloAprendiz = aprendiz && horario.hrEnt2 && horario.hrSai2
    ? elapsed(horario.hrSai1, horario.hrEnt2)
    : aprendiz && horario.hrSai1 && elapsed(horario.hrEnt1, horario.hrSai1) === 315
      && opcoes.apprenticeProfiles?.has('300:15') ? 15 : 0;
  const jornadaAprendiz = aprendiz && horario.hrSai1
    ? elapsed(horario.hrEnt1, horario.hrSai1)
      + (horario.hrEnt2 && horario.hrSai2 ? elapsed(horario.hrEnt2, horario.hrSai2) : 0)
      - (!horario.hrEnt2 ? intervaloAprendiz : 0) : null;
  const folgas = new Set((folgasDatas || []).map(formatDateValue).filter(Boolean));
  const indiceAusencias = opcoes.indiceAusencias || criarIndiceAusencias(opcoes.ausencias || []);
  if (temAfastamentoIntegral(funcionario, mesRef, indiceAusencias)) {
    return montarFuncionarioRascunho(funcionario, turno, [], horario);
  }
  const diasFixos = opcoes.diasFixos || criarIndiceFixos(opcoes.fixos || []);
  const intervaloSuspensao = opcoes.intervaloSuspensao;

  const dias = getMonthDays(mesRef)
    .filter((date) => formatDateValue(date) >= hojeIso
      && !dataIndisponivel(intervaloSuspensao, funcionario, indiceAusencias, formatDateValue(date)))
    .map((date) => {
      const data = formatDateValue(date);
      const ausencia = encontrarAusencia(indiceAusencias, funcionario, data);
      if (ausencia) {
        const motivo = getAusenciaMotivo(ausencia);
        const sigla = normalizarAusenciaSigla(motivo);
        return {
          data,
          hrEnt1: sigla,
          hrSai1: sigla,
          hrEnt2: sigla,
          hrSai2: sigla,
          programacao: sigla,
          justificativa: motivo || 'Ausencia'
        };
      }
      const fixo = diasFixos.get(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${data}`);
      if (fixo) {
        const programacaoFixa = String(fixo.programacao || fixo.PROGRAMACAO || 'TRB').toUpperCase();
        const descansoFixo = programacaoFixa !== 'TRB';
        const horarioFixoOriginal = !aprendiz && !descansoFixo ? {
          hrEnt1: normalizeTime(fixo.hrEnt1 || fixo.HR_ENT1, horario.hrEnt1),
          hrSai1: normalizeTime(fixo.hrSai1 || fixo.HR_SAI1, horario.hrSai1),
          hrEnt2: normalizeTime(fixo.hrEnt2 || fixo.HR_ENT2, horario.hrEnt2),
          hrSai2: normalizeTime(fixo.hrSai2 || fixo.HR_SAI2, horario.hrSai2)
        } : null;
        const horarioFixo = horarioFixoOriginal ? converterJornada824(horarioFixoOriginal, mesRef) : null;
        const fixoConvertido = horarioFixo !== horarioFixoOriginal;
        return {
          data,
          hrEnt1: descansoFixo ? programacaoFixa : horarioFixo?.hrEnt1 || normalizeTime(fixo.hrEnt1 || fixo.HR_ENT1, horario.hrEnt1),
          hrSai1: descansoFixo ? programacaoFixa : horarioFixo?.hrSai1 || normalizeTime(fixo.hrSai1 || fixo.HR_SAI1, horario.hrSai1),
          hrEnt2: descansoFixo ? programacaoFixa : horarioFixo?.hrEnt2 || normalizeTime(fixo.hrEnt2 || fixo.HR_ENT2, horario.hrEnt2),
          hrSai2: descansoFixo ? programacaoFixa : horarioFixo?.hrSai2 || normalizeTime(fixo.hrSai2 || fixo.HR_SAI2, horario.hrSai2),
          jornadaMinutos: descansoFixo ? null : aprendiz ? jornadaAprendiz
            : jornadaMinutosHorario(horarioFixo || horarioFixoOriginal) ?? fixo.jornadaMinutos ?? fixo.JORNADA_MINUTOS,
          intervaloMinutos: descansoFixo ? null : aprendiz ? intervaloAprendiz
            : fixoConvertido ? 70 : intervaloMinutosHorario(horarioFixoOriginal) ?? fixo.intervaloMinutos ?? fixo.INTERVALO_MINUTOS,
          programacao: programacaoFixa,
          justificativa: fixo.justificativa || fixo.JUSTIFICATIVA || 'Horario/folga fixa'
        };
      }
      const plantao12x36 = effectiveRegime(funcionario) === TWELVE_THIRTY_SIX;
      const folga = plantao12x36
        ? !isDutyDay(funcionario.DT_ANCORA_12X36, data) : folgas.has(data);
      const horarioDia = horario;
      return {
        data,
        hrEnt1: folga ? 'F' : horarioDia.hrEnt1,
        hrSai1: folga ? 'F' : horarioDia.hrSai1,
        hrEnt2: folga ? 'F' : horarioDia.hrEnt2,
        hrSai2: folga ? 'F' : horarioDia.hrSai2,
        jornadaMinutos: folga ? null : (aprendiz ? jornadaAprendiz
          : plantao12x36 ? null : jornadaMinutosHorario(horarioDia)),
        intervaloMinutos: folga ? null : (aprendiz ? intervaloAprendiz
          : plantao12x36 ? null : intervaloMinutosHorario(horarioDia)),
        programacao: folga ? 'F' : 'TRB',
        justificativa: folga ? (plantao12x36 ? 'Descanso 12x36 automatico' : 'Folga 5x2 automatica')
          : 'Liberacao automatica mensal'
      };
    });

  const rascunho = montarFuncionarioRascunho(funcionario, turno, dias, horario);
  return rascunho;
}

function buildFuncionarioRascunho(funcionario, turno, mesRef, hojeIso = formatDateValue(new Date()), funcionarioIndex = 0, padraoFolga = null, opcoes = {}) {
  if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) {
    return buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso, [], opcoes);
  }
  const folgasCiclo = new Set(padraoFolga || getPadraoFolgaPorIndice(funcionarioIndex, opcoes.domingo1x1 !== false));
  const datasGeradas = getMonthDays(mesRef)
    .filter((date) => formatDateValue(date) >= hojeIso)
    .map(formatDateValue);
  const folgasDatas = datasGeradas
    .map((data) => new Date(`${data}T00:00:00`))
    .filter((date) => folgasCiclo.has(getCycleIndex(date)))
    .map(formatDateValue);

  return buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso, completarFolgasMinimasSemanais(datasGeradas, folgasDatas), opcoes);
}

function getSecaoKey(funcionario) {
  return `${Number(funcionario.ESCSECAO_ID || 0)}:${Number(funcionario.ESCSUBSECAO_ID || 0)}`;
}

function getTurnoKey(funcionario, turno) {
  return turno?.ESCSECAOTURNO_ID ? `turno:${turno.ESCSECAOTURNO_ID}` : getHorarioSignature(turno || funcionario);
}

function getWeekKeyFromIso(dataIso) {
  const date = new Date(`${formatDateValue(dataIso)}T00:00:00`);
  const day = date.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diffToMonday);
  return formatDateValue(date);
}

function getCounterValues(counter) {
  return [...counter.values(), 0];
}

function isDomingoIso(dataIso) {
  return new Date(`${formatDateValue(dataIso)}T00:00:00`).getDay() === 0;
}

function calcularExcessoFolgasPorDia(counter, secaoSize = 1, options = {}) {
  const limiteFolgas60 = Math.max(1, Math.floor(Number(secaoSize || 1) * 0.4));
  return [...counter.entries()].reduce((acc, [data, total]) => {
    if (options.ignorarDomingos && isDomingoIso(data)) return acc;
    const limite = limiteFolgas60;
    const excesso = Math.max(0, Number(total || 0) - limite);
    return acc + (excesso * excesso);
  }, 0);
}

function hasNoConsecutiveAutomaticRests(dias = []) {
  const ordenados = [...dias].sort((left, right) => String(left.data || left.DT).localeCompare(String(right.data || right.DT)));
  for (let index = 1; index < ordenados.length; index += 1) {
    if (ordenados[index - 1].programacao === 'F' && ordenados[index].programacao === 'F') return false;
  }
  return true;
}

function getDatasGeradas(diasMes, hojeIso) {
  return (diasMes || [])
    .map(formatDateValue)
    .filter((data) => data >= hojeIso);
}

function contarBloqueiosPorData(secao, diasMes, indiceAusencias, diasFixos, suspensoes = new Map()) {
  const contagemSecao = new Map(diasMes.map((date) => [formatDateValue(date), 0]));
  const contagensTurno = new Map();
  secao.forEach(({ funcionario, turnoKey }) => {
    if (!contagensTurno.has(turnoKey)) {
      contagensTurno.set(turnoKey, new Map(diasMes.map((date) => [formatDateValue(date), 0])));
    }
    diasMes.forEach((date) => {
      const data = formatDateValue(date);
      const fixo = diasFixos.get(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${data}`);
      const folgaFixa = fixo && String(fixo.PROGRAMACAO || fixo.programacao || '').toUpperCase() !== 'TRB';
      const suspenso = dataSuspensa(suspensoes.get(Number(funcionario.ESCFUNC_ID)), data);
      if (!encontrarAusencia(indiceAusencias, funcionario, data) && !folgaFixa && !suspenso) return;
      contagemSecao.set(data, (contagemSecao.get(data) || 0) + 1);
      const turnoCounter = contagensTurno.get(turnoKey);
      turnoCounter.set(data, (turnoCounter.get(data) || 0) + 1);
    });
  });
  return { contagemSecao, contagensTurno };
}

const PADRAO_VARIACOES_MENSAIS = [0, 7, 13, 29, 43, 61];

function getPlanosFolgaCandidatos(diasMes, hojeIso, domingo1x1 = true) {
  const padroes = getPadroesFolgaValidos(domingo1x1);
  const datasGeradas = getDatasGeradas(diasMes, hojeIso);
  const planos = new Map();

  padroes.forEach((padrao, padraoIndex) => {
    PADRAO_VARIACOES_MENSAIS.forEach((variacao) => {
      const folgas = datasGeradas.filter((data, indexGerado) => {
        const date = new Date(`${data}T00:00:00`);
        const bloco = Math.floor(indexGerado / 14);
        const padraoBloco = padroes[(padraoIndex + (variacao * bloco)) % padroes.length] || padrao;
        return padraoBloco.includes(getCycleIndex(date));
      });
      const key = folgas.join('|');
      if (!planos.has(key)) planos.set(key, { padrao, folgas, repeticaoExata: variacao === 0 });
    });
  });

  return [...planos.values()];
}

function addPlanoUnico(planos, folgas, meta = {}) {
  const normalizadas = [...new Set((folgas || []).map(formatDateValue).filter(Boolean))].sort();
  const key = normalizadas.join('|');
  if (!planos.has(key)) planos.set(key, { padrao: meta.padrao || [], folgas: normalizadas, repeticaoExata: Boolean(meta.repeticaoExata) });
}

function isFolgaVizinha(folgas, dataIso) {
  const date = new Date(`${formatDateValue(dataIso)}T00:00:00`);
  const anterior = new Date(date);
  anterior.setDate(anterior.getDate() - 1);
  const proximo = new Date(date);
  proximo.setDate(proximo.getDate() + 1);
  return folgas.has(formatDateValue(anterior)) || folgas.has(formatDateValue(proximo));
}

function getWeekGroups(datasGeradas) {
  const weeks = new Map();
  (datasGeradas || []).forEach((data) => {
    const key = getWeekKeyFromIso(data);
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(data);
  });
  return [...weeks.values()];
}

function completarFolgasMinimasSemanais(datasGeradas = [], folgasDatas = [], opcoes = {}) {
  const folgas = new Set((folgasDatas || []).map(formatDateValue).filter(Boolean));
  const descansosObrigatorios = new Set((opcoes.descansosObrigatorios || []).map(formatDateValue).filter(Boolean));
  const bloqueados = new Set((opcoes.bloqueados || []).map(formatDateValue).filter(Boolean));
  const maxFolgasSemana = opcoes.maxFolgasSemana || 2;
  const considerarDescansos = (data) => folgas.has(data) || descansosObrigatorios.has(data);
  getWeekGroups(datasGeradas).forEach((semana) => {
    const weekKey = getWeekKeyFromIso(semana[0]);
    const limiteSemana = getMaxFolgasSemana(maxFolgasSemana, weekKey);
    const minimoSemana = Math.min(2, Math.round(semana.length * 2 / 7));
    let folgasSemana = semana.filter(considerarDescansos).length;
    if (folgasSemana >= minimoSemana) return;

    const candidatos = semana
      .filter((data) => !considerarDescansos(data) && !bloqueados.has(data) && !isDomingoIso(data))
      .sort((left, right) => {
        const leftDay = new Date(`${left}T00:00:00`).getDay();
        const rightDay = new Date(`${right}T00:00:00`).getDay();
        return rightDay - leftDay || left.localeCompare(right);
      });

    for (const data of candidatos) {
      if (folgasSemana >= minimoSemana) break;
      if (semana.filter(considerarDescansos).length >= limiteSemana) break;
      if (isFolgaVizinha(new Set([...folgas, ...descansosObrigatorios]), data)) continue;
      folgas.add(data);
      folgasSemana += 1;
    }
  });
  return [...folgas].sort();
}

function getMaxFolgasSemana(maxFolgasSemana = 2, weekKey = '') {
  if (maxFolgasSemana instanceof Map) return Number(maxFolgasSemana.get(weekKey) || 2);
  if (typeof maxFolgasSemana === 'function') return Number(maxFolgasSemana(weekKey) || 2);
  return Number(maxFolgasSemana || 2);
}

function hasMaxFolgasPorSemanaDatas(folgas = [], maxFolgasSemana = 2) {
  const counter = new Map();
  for (const data of folgas || []) {
    const weekKey = getWeekKeyFromIso(data);
    const total = (counter.get(weekKey) || 0) + 1;
    if (total > getMaxFolgasSemana(maxFolgasSemana, weekKey)) return false;
    counter.set(weekKey, total);
  }
  return true;
}

function getFolgasFixasFuncionario(diasFixos, funcionario, datasGeradas = []) {
  const escfuncId = funcionario.ESCFUNC_ID || funcionario.escfuncId;
  const datasSet = new Set((datasGeradas || []).map(formatDateValue));
  const folgas = [];
  for (const [key, fixo] of diasFixos.entries()) {
    const [fixoEscfuncId, data] = String(key).split('|');
    if (String(fixoEscfuncId) !== String(escfuncId)) continue;
    if (datasSet.size && !datasSet.has(data)) continue;
    const programacao = String(fixo.PROGRAMACAO || fixo.programacao || '').toUpperCase();
    if (programacao && programacao !== 'TRB') folgas.push(data);
  }
  return [...new Set(folgas)].sort();
}

function getDescansosObrigatoriosFuncionario(diasFixos, indiceAusencias, funcionario, datasGeradas = []) {
  const datasSet = new Set((datasGeradas || []).map(formatDateValue));
  const descansos = new Set(getFolgasFixasFuncionario(diasFixos, funcionario, datasGeradas));
  (datasGeradas || []).forEach((data) => {
    const dataIso = formatDateValue(data);
    if (datasSet.size && !datasSet.has(dataIso)) return;
    if (encontrarAusencia(indiceAusencias, funcionario, dataIso)) descansos.add(dataIso);
  });
  return [...descansos].sort();
}

function getMaxFolgasSemanaFuncionario(indiceAusencias, funcionario, datasGeradas = []) {
  const datas = (datasGeradas || []).map(formatDateValue).filter(Boolean).sort();
  const datasSet = new Set(datas);
  const maxPorSemana = new Map();
  datas.forEach((data) => {
    const ausencia = encontrarAusencia(indiceAusencias, funcionario, data);
    if (!ausencia || !isAusenciaFerias(ausencia)) return;
    const proximo = new Date(`${data}T00:00:00`);
    proximo.setDate(proximo.getDate() + 1);
    if (datasSet.has(formatDateValue(proximo)) && isAusenciaFerias(encontrarAusencia(indiceAusencias, funcionario, formatDateValue(proximo)))) return;
    for (let offset = 1; offset <= 3; offset += 1) {
      const dataRetorno = new Date(`${data}T00:00:00`);
      dataRetorno.setDate(dataRetorno.getDate() + offset);
      const dataRetornoIso = formatDateValue(dataRetorno);
      if (datasSet.has(dataRetornoIso)) maxPorSemana.set(getWeekKeyFromIso(dataRetornoIso), 3);
    }
  });
  return maxPorSemana;
}

function getDatasBloqueadasFolgaAutomatica(diasFixos, indiceAusencias, funcionario, datasGeradas = [], extras = []) {
  const escfuncId = funcionario.ESCFUNC_ID || funcionario.escfuncId;
  const bloqueados = new Set((extras || []).map(formatDateValue).filter(Boolean));
  (datasGeradas || []).forEach((data) => {
    const dataIso = formatDateValue(data);
    if (diasFixos.has(`${escfuncId}|${dataIso}`) || encontrarAusencia(indiceAusencias, funcionario, dataIso)) {
      bloqueados.add(dataIso);
    }
  });
  return [...bloqueados].sort();
}

function hasMaxFolgasAutomaticasComFixos(folgasAutomaticas = [], folgasFixas = [], maxFolgasSemana = 2) {
  const counter = new Map();
  (folgasFixas || []).forEach((data) => {
    const weekKey = getWeekKeyFromIso(data);
    counter.set(weekKey, (counter.get(weekKey) || 0) + 1);
  });
  for (const data of folgasAutomaticas || []) {
    const weekKey = getWeekKeyFromIso(data);
    const total = (counter.get(weekKey) || 0) + 1;
    if (total > getMaxFolgasSemana(maxFolgasSemana, weekKey)) return false;
    counter.set(weekKey, total);
  }
  return true;
}

function limitarFolgasAutomaticasPorFixos(folgasAutomaticas = [], folgasFixas = [], maxFolgasSemana = 2) {
  const counter = new Map();
  (folgasFixas || []).forEach((data) => {
    const weekKey = getWeekKeyFromIso(data);
    counter.set(weekKey, (counter.get(weekKey) || 0) + 1);
  });
  return [...new Set((folgasAutomaticas || []).map(formatDateValue).filter(Boolean))]
    .sort()
    .filter((data) => {
      const weekKey = getWeekKeyFromIso(data);
      const totalAtual = counter.get(weekKey) || 0;
      if (totalAtual >= getMaxFolgasSemana(maxFolgasSemana, weekKey)) return false;
      counter.set(weekKey, totalAtual + 1);
      return true;
    });
}

function hasNoAutomaticRestNearFixedRest(folgasAutomaticas = [], folgasFixas = []) {
  const fixasSet = new Set((folgasFixas || []).map(formatDateValue));
  if (!fixasSet.size) return true;
  return !(folgasAutomaticas || []).some((data) => isFolgaVizinha(fixasSet, data));
}

function getPlanoSemanalGreedy({
  datasGeradas,
  contagemFolgasSecao,
  contagemFolgasTurno,
  contagemFolgasSemanaSecao,
  domingosFolgaSet,
  domingosTrabalhoSet,
  seed = 0
}) {
  const folgas = new Set(domingosFolgaSet);
  const localSecao = new Map(contagemFolgasSecao);
  const localTurno = new Map(contagemFolgasTurno);
  const localSemana = new Map(contagemFolgasSemanaSecao);
  [...folgas].forEach((data) => {
    localSecao.set(data, (localSecao.get(data) || 0) + 1);
    localTurno.set(data, (localTurno.get(data) || 0) + 1);
    const weekKey = getWeekKeyFromIso(data);
    localSemana.set(weekKey, (localSemana.get(weekKey) || 0) + 1);
  });

  const escolherCandidatos = (candidatos, quantidade) => {
    let restantes = Math.max(0, quantidade);
    while (restantes > 0) {
      const opcoes = candidatos
        .filter((data) => {
          if (folgas.has(data) || domingosTrabalhoSet.has(data) || isDomingoIso(data) || isFolgaVizinha(folgas, data)) return false;
          const weekKey = getWeekKeyFromIso(data);
          return [...folgas].filter((folga) => getWeekKeyFromIso(folga) === weekKey).length < 2;
        })
        .map((data, index) => ({
          data,
          score: ((localTurno.get(data) || 0) * 1000)
            + ((localSecao.get(data) || 0) * 700)
            + ((localSemana.get(getWeekKeyFromIso(data)) || 0) * 60)
            + (((index + seed) % 17) / 100)
        }))
        .sort((left, right) => left.score - right.score || left.data.localeCompare(right.data));
      if (!opcoes.length) break;
      const data = opcoes[0].data;
      folgas.add(data);
      localSecao.set(data, (localSecao.get(data) || 0) + 1);
      localTurno.set(data, (localTurno.get(data) || 0) + 1);
      const weekKey = getWeekKeyFromIso(data);
      localSemana.set(weekKey, (localSemana.get(weekKey) || 0) + 1);
      restantes -= 1;
    }
  };

  getWeekGroups(datasGeradas).forEach((semana) => {
    const folgasSemana = semana.filter((data) => folgas.has(data)).length;
    const alvoSemana = Math.max(folgasSemana, Math.round(semana.length * 2 / 7));
    const candidatos = [...semana].sort((left, right) => {
      const leftDay = new Date(`${left}T00:00:00`).getDay();
      const rightDay = new Date(`${right}T00:00:00`).getDay();
      return ((leftDay + seed) % 7) - ((rightDay + seed) % 7) || left.localeCompare(right);
    });
    escolherCandidatos(candidatos, alvoSemana - folgasSemana);
  });

  const alvoMes = Math.max(folgas.size, Math.round(datasGeradas.length * 2 / 7));
  escolherCandidatos([...datasGeradas], alvoMes - folgas.size);
  return [...folgas].sort();
}

function getPlanosFolgaGreedyCandidatos(args) {
  const planos = new Map();
  for (let seed = 0; seed < 14; seed += 1) {
    addPlanoUnico(planos, getPlanoSemanalGreedy({ ...args, seed }), { padrao: [] });
  }
  return [...planos.values()];
}

function escolherPadraoBalanceado({
  funcionario,
  turno,
  mesRef,
  hojeIso,
  indiceSecao,
  diasMes,
  contagemFolgasSecao,
  contagemFolgasTurno,
  contagemFolgasSemanaSecao,
  secaoSize,
  turnoSize,
  domingosFolgaAlvo = [],
  domingosTrabalhoAlvo = [],
  indiceAusencias = null,
  diasFixos = new Map(),
  intervaloSuspensao = null,
  domingo6h = false,
  domingo1x1 = true,
  allowedProfiles = null,
  apprenticeProfiles = null
}) {
  const datasGeradas = getDatasGeradas(diasMes, hojeIso)
    .filter((data) => !dataIndisponivel(intervaloSuspensao, funcionario, indiceAusencias, data));
  const primeiraJanela = datasGeradas.slice(0, Math.min(7, datasGeradas.length));
  const folgasEsperadas = Math.round(datasGeradas.length * 2 / 7);
  const folgasFixasFuncionario = getFolgasFixasFuncionario(diasFixos, funcionario, datasGeradas);
  const folgasFixasSet = new Set(folgasFixasFuncionario);
  const descansosObrigatoriosFuncionario = getDescansosObrigatoriosFuncionario(diasFixos, indiceAusencias, funcionario, datasGeradas);
  const maxFolgasSemanaFuncionario = getMaxFolgasSemanaFuncionario(indiceAusencias, funcionario, datasGeradas);
  const domingosFolgaSet = new Set((domingosFolgaAlvo || []).map(formatDateValue));
  const domingosTrabalhoSet = new Set((domingosTrabalhoAlvo || []).map(formatDateValue));
  const planosMap = new Map();
  getPlanosFolgaCandidatos(diasMes, hojeIso, domingo1x1).forEach((plano) => addPlanoUnico(planosMap, plano.folgas, plano));
  getPlanosFolgaGreedyCandidatos({
    datasGeradas,
    contagemFolgasSecao,
    contagemFolgasTurno,
    contagemFolgasSemanaSecao,
    domingosFolgaSet,
    domingosTrabalhoSet
  }).forEach((plano) => addPlanoUnico(planosMap, plano.folgas, plano));
  const planos = [...planosMap.values()];
  let melhor = null;
  let melhorIdeal = null;
  let melhorComCobertura = null;
  planos.forEach(({ padrao, folgas, repeticaoExata }, planoIndex) => {
    const folgasPossiveis = folgas.filter((data) => datasGeradas.includes(data) && !encontrarAusencia(indiceAusencias, funcionario, data)
      && !diasFixos.has(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${data}`));
    const folgasLimitadas = limitarFolgasAutomaticasPorFixos(folgasPossiveis, descansosObrigatoriosFuncionario, maxFolgasSemanaFuncionario);
    const folgasEfetivas = completarFolgasMinimasSemanais(datasGeradas, folgasLimitadas, {
      descansosObrigatorios: descansosObrigatoriosFuncionario,
      bloqueados: getDatasBloqueadasFolgaAutomatica(
        diasFixos,
        indiceAusencias,
        funcionario,
        datasGeradas,
        [...domingosTrabalhoSet]
      ),
      maxFolgasSemana: maxFolgasSemanaFuncionario
    });
    if (!hasMaxFolgasPorSemanaDatas(folgasEfetivas, maxFolgasSemanaFuncionario)) return;
    if (!hasMaxFolgasAutomaticasComFixos(folgasEfetivas, descansosObrigatoriosFuncionario, maxFolgasSemanaFuncionario)) return;
    const rascunho = buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso, folgasEfetivas,
      { indiceAusencias, diasFixos, intervaloSuspensao, domingo6h, domingo1x1,
        allowedProfiles, apprenticeProfiles, restCounts: contagemFolgasSecao });
    const folgasProjetadas = rascunho.dias
      .filter((dia) => (dia.programacao === 'F' || isFolgaEspecial(dia.programacao))
        && !diasFixos.has(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${dia.data}`))
      .map((dia) => dia.data);
    const folgasSemanaisProjetadas = rascunho.dias
      .filter((dia) => dia.programacao === 'F'
        && !diasFixos.has(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${dia.data}`))
      .map((dia) => dia.data);
    if (!hasNoConsecutiveAutomaticRests(rascunho.dias)) return;
    const errors = validateEscalaPayload({
      lojaId: Number(funcionario.LOJA || 0) || 1,
      mesRef,
      funcionarios: [rascunho]
    }, { domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles });
    if (errors.some((error) => /domingos/i.test(String(error || '')))) return;

    const projetadaSecao = new Map(contagemFolgasSecao);
    const projetadaTurno = new Map(contagemFolgasTurno);
    const projetadaSemanaSecao = new Map(contagemFolgasSemanaSecao);
    folgasProjetadas.forEach((data) => {
      projetadaSecao.set(data, (projetadaSecao.get(data) || 0) + 1);
      projetadaTurno.set(data, (projetadaTurno.get(data) || 0) + 1);
    });
    folgasSemanaisProjetadas.forEach((data) => {
      const weekKey = getWeekKeyFromIso(data);
      projetadaSemanaSecao.set(weekKey, (projetadaSemanaSecao.get(weekKey) || 0) + 1);
    });

    const folgasDiasComunsSecao = [...projetadaSecao.entries()]
      .filter(([data]) => !isDomingoIso(data))
      .map(([, total]) => total);
    const maxFolgasSecaoDia = Math.max(...folgasDiasComunsSecao, 0);
    const maxFolgasTurnoDia = Math.max(...getCounterValues(projetadaTurno));
    const excessoFolgaSecao = calcularExcessoFolgasPorDia(projetadaSecao, secaoSize, { ignorarDomingos: true });
    const limiteFolgasDomingo = Math.ceil(Number(secaoSize || 1) / 2);
    const minimoFolgasDomingo = Math.floor(Number(secaoSize || 1) / 2);
    const funcionariosRestantes = Math.max(0, Number(secaoSize || 1) - indiceSecao - 1);
    const desvioFolgasDomingo = [...projetadaSecao.entries()]
      .filter(([data]) => isDomingoIso(data))
      .reduce((total, [, folgasDia]) => total
        + Math.max(0, folgasDia - limiteFolgasDomingo) ** 2
        + Math.max(0, minimoFolgasDomingo - folgasDia - funcionariosRestantes) ** 2, 0);
    const somaQuadradosSecao = folgasDiasComunsSecao.reduce((acc, value) => acc + (value * value), 0);
    const somaQuadradosTurno = getCounterValues(projetadaTurno).reduce((acc, value) => acc + (value * value), 0);
    const somaQuadradosSemana = getCounterValues(projetadaSemanaSecao).reduce((acc, value) => acc + (value * value), 0);
    const primeiraJanelaCounts = primeiraJanela.map((data) => projetadaSecao.get(data) || 0);
    const maxFolgasInicio = Math.max(...primeiraJanelaCounts, 0);
    const somaQuadradosInicio = primeiraJanelaCounts.reduce((acc, value, index) => acc + (value * value * (primeiraJanela.length - index)), 0);
    const folgasPrimeiroDia = hojeIso ? (projetadaSecao.get(hojeIso) || 0) : 0;
    const turnoSemCobertura = Number(turnoSize || 0) > 1 && folgasProjetadas.some((data) => (projetadaTurno.get(data) || 0) >= Number(turnoSize || 0));
    const limiteDesejadoTurno = Math.max(1, Math.ceil(Number(turnoSize || 1) / 2));
    const excessoFolgaTurno = Math.max(0, maxFolgasTurnoDia - limiteDesejadoTurno);
    const folgasPlanejadasFuncionario = new Set([
      ...folgasSemanaisProjetadas,
      ...descansosObrigatoriosFuncionario
    ]);
    const folgasAbaixoMinimo = Math.max(0, folgasEsperadas - folgasPlanejadasFuncionario.size);
    const folgasAcimaEsperado = Math.max(0, folgasPlanejadasFuncionario.size - folgasEsperadas);
    const domingosFolgaPerdidos = [...domingosFolgaSet].filter((data) => !encontrarAusencia(indiceAusencias, funcionario, data) && !folgasFixasSet.has(data) && !folgasProjetadas.includes(data)).length;
    const domingosTrabalhoViraramFolga = [...domingosTrabalhoSet].filter((data) => folgasProjetadas.includes(data)).length;
    const folgasAutomaticasPertoFixo = hasNoAutomaticRestNearFixedRest(folgasSemanaisProjetadas, folgasFixasFuncionario) ? 0 : 1;
    const desempate = Math.abs(planoIndex - (indiceSecao % Math.max(planos.length, 1)));
    const score = (errors.length * 100000)
      + (turnoSemCobertura ? 50000 : 0)
      + (folgasAutomaticasPertoFixo * 42000)
      + (folgasAbaixoMinimo * 180000)
      + (folgasAcimaEsperado * 9000)
      + (domingosFolgaPerdidos * 8500)
      + (domingosTrabalhoViraramFolga * 3500)
      + (excessoFolgaSecao * 26000)
      + (desvioFolgasDomingo * 50000)
      + (excessoFolgaTurno * 70000)
      + (maxFolgasTurnoDia * 2600)
      + (folgasPrimeiroDia * folgasPrimeiroDia * 120)
      + (maxFolgasInicio * 220)
      + (maxFolgasSecaoDia * 1400)
      + (somaQuadradosInicio * 4)
      + (somaQuadradosSecao * 10)
      + (somaQuadradosTurno * 8)
      + (somaQuadradosSemana * 3)
      + (repeticaoExata ? 250 : 0)
      + (desempate / 1000);
    const candidato = { padrao, folgas: folgasEfetivas, score, folgasAbaixoMinimo };
    if (!melhor || score < melhor.score) melhor = candidato;
    if (!errors.length && !folgasAbaixoMinimo && !excessoFolgaTurno && !excessoFolgaSecao && !desvioFolgasDomingo && (!melhorIdeal || score < melhorIdeal.score)) {
      melhorIdeal = candidato;
    }
    if (!errors.length && !folgasAbaixoMinimo && !excessoFolgaTurno && !desvioFolgasDomingo && (!melhorComCobertura || score < melhorComCobertura.score)) {
      melhorComCobertura = candidato;
    }
  });
  return melhorIdeal || melhorComCobertura || melhor || { padrao: [], folgas: [] };
}

function isFolgaAutomaticaMovivel(dia = {}) {
  return String(dia.programacao || '').toUpperCase() === 'F'
    && /automatica/i.test(String(dia.justificativa || ''));
}

function isTrabalhoAutomaticoMovivel(dia = {}) {
  return String(dia.programacao || '').toUpperCase() === 'TRB'
    && /automatica|liberacao/i.test(String(dia.justificativa || ''));
}

function contarFolgasPorData(funcionariosPayload = []) {
  const counter = new Map();
  funcionariosPayload.forEach((funcionario) => {
    (funcionario.dias || []).forEach((dia) => {
      if (String(dia.programacao || '').toUpperCase() === 'F') {
        counter.set(dia.data, (counter.get(dia.data) || 0) + 1);
      }
    });
  });
  return counter;
}

function contarDescansosSemanaFuncionario(funcionario, weekKey, trocas = {}) {
  return (funcionario.dias || []).filter((dia) => {
    if (getWeekKeyFromIso(dia.data) !== weekKey) return false;
    const programacao = dia.data === trocas.origem
      ? 'TRB'
      : dia.data === trocas.destino
        ? 'F'
        : String(dia.programacao || '').toUpperCase();
    return programacao !== 'TRB';
  }).length;
}

function contarDiasSemanaFuncionario(funcionario, weekKey) {
  return (funcionario.dias || []).filter((dia) => getWeekKeyFromIso(dia.data) === weekKey).length;
}

function getMinimoDescansosSemana(totalDiasSemana) {
  return Math.min(2, Math.round((Number(totalDiasSemana) || 0) * 2 / 7));
}

function hasFolgaVizinhaAposTroca(funcionario, origem, destino) {
  const programacoes = new Map((funcionario.dias || []).map((dia) => [dia.data, String(dia.programacao || '').toUpperCase()]));
  programacoes.set(origem, 'TRB');
  programacoes.set(destino, 'F');
  const destinoDate = new Date(`${destino}T00:00:00`);
  const anterior = new Date(destinoDate);
  anterior.setDate(anterior.getDate() - 1);
  const proximo = new Date(destinoDate);
  proximo.setDate(proximo.getDate() + 1);
  return programacoes.get(formatDateValue(anterior)) === 'F' || programacoes.get(formatDateValue(proximo)) === 'F';
}

function podeMoverFolgaAutomatica(funcionario, origemDia, destinoDia) {
  if (!isFolgaAutomaticaMovivel(origemDia) || !isTrabalhoAutomaticoMovivel(destinoDia)) return false;
  if (isDomingoIso(origemDia.data) || isDomingoIso(destinoDia.data)) return false;
  if (hasFolgaVizinhaAposTroca(funcionario, origemDia.data, destinoDia.data)) return false;
  const origemWeek = getWeekKeyFromIso(origemDia.data);
  const destinoWeek = getWeekKeyFromIso(destinoDia.data);
  if (origemWeek !== destinoWeek) {
    const descansoOrigemAposTroca = contarDescansosSemanaFuncionario(funcionario, origemWeek, { origem: origemDia.data, destino: destinoDia.data });
    const minimoOrigem = getMinimoDescansosSemana(contarDiasSemanaFuncionario(funcionario, origemWeek));
    if (descansoOrigemAposTroca < minimoOrigem) return false;
    if (contarDescansosSemanaFuncionario(funcionario, destinoWeek, { origem: origemDia.data, destino: destinoDia.data }) > 2) {
      return false;
    }
  }
  return true;
}

function moverFolgaAutomatica(funcionario, origemDia, destinoDia) {
  origemDia.programacao = 'TRB';
  origemDia.hrEnt1 = funcionario.turnoOficial?.hrEnt1 || origemDia.hrEnt1;
  origemDia.hrSai1 = funcionario.turnoOficial?.hrSai1 || origemDia.hrSai1;
  origemDia.hrEnt2 = funcionario.turnoOficial?.hrEnt2 || origemDia.hrEnt2;
  origemDia.hrSai2 = funcionario.turnoOficial?.hrSai2 || origemDia.hrSai2;
  origemDia.justificativa = 'Liberacao automatica mensal';

  destinoDia.programacao = 'F';
  destinoDia.hrEnt1 = 'F';
  destinoDia.hrSai1 = 'F';
  destinoDia.hrEnt2 = 'F';
  destinoDia.hrSai2 = 'F';
  destinoDia.justificativa = 'Folga 5x2 automatica';
}

function rebalancearFolgasDiasComunsSecao(funcionariosPayload = [], secaoSize = 1) {
  const limiteFolgasDiaComum = Math.max(1, Math.ceil(Number(secaoSize || 1) * 2 / 7));
  let contador = contarFolgasPorData(funcionariosPayload);
  let tentativas = 0;
  const maxTentativas = Math.max(20, funcionariosPayload.length * 40);

  while (tentativas < maxTentativas) {
    tentativas += 1;
    const origemEntry = [...contador.entries()]
      .filter(([data, total]) => !isDomingoIso(data) && total > limiteFolgasDiaComum)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0];
    if (!origemEntry) break;

    const [origemData] = origemEntry;
    const destinos = [...contador.entries()]
      .filter(([data, total]) => !isDomingoIso(data) && total < limiteFolgasDiaComum)
      .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]));
    let moveu = false;
    for (const [destinoData] of destinos) {
      for (const funcionario of funcionariosPayload) {
        const origemDia = (funcionario.dias || []).find((dia) => dia.data === origemData);
        const destinoDia = (funcionario.dias || []).find((dia) => dia.data === destinoData);
        if (!origemDia || !destinoDia || !podeMoverFolgaAutomatica(funcionario, origemDia, destinoDia)) continue;
        moverFolgaAutomatica(funcionario, origemDia, destinoDia);
        contador = contarFolgasPorData(funcionariosPayload);
        moveu = true;
        break;
      }
      if (moveu) break;
    }
    if (!moveu) break;
  }

  return funcionariosPayload;
}

function buildFuncionariosRascunhoBalanceado(funcionarios, turnos, mesRef, hojeIso = formatDateValue(new Date()), opcoes = {}) {
  const indiceAusencias = opcoes.indiceAusencias || criarIndiceAusencias(opcoes.ausencias || []);
  const diasFixos = opcoes.diasFixos || criarIndiceFixos(opcoes.fixos || []);
  const suspensoes = opcoes.suspensoes || new Map();
  const secoes = new Map();
  (funcionarios || []).forEach((funcionario) => {
    if (!temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes, indiceAusencias)) return;
    const turno = findTurnoParaFuncionario(funcionario, turnos);
    const secaoKey = getSecaoKey(funcionario);
    if (!secoes.has(secaoKey)) secoes.set(secaoKey, []);
    secoes.get(secaoKey).push({
      funcionario,
      turno,
      turnoKey: getTurnoKey(funcionario, turno)
    });
  });

  const diasMes = getMonthDays(mesRef);
  const domingosGerados = getDatasGeradas(diasMes, hojeIso).filter(isDomingoIso);
  const payload = [];
  [...secoes.values()].forEach((secao) => {
    const contagemAusencias = contarBloqueiosPorData(secao, diasMes, indiceAusencias, diasFixos, suspensoes);
    const contagemFolgasSecao = new Map(contagemAusencias.contagemSecao);
    const contagemFolgasSemanaSecao = new Map(diasMes.map((date) => [getWeekKeyFromIso(formatDateValue(date)), 0]));
    const contagensTurno = new Map(contagemAusencias.contagensTurno);
    const turnoSizes = new Map();

    diasMes.forEach((date) => {
      const data = formatDateValue(date);
      const weekKey = getWeekKeyFromIso(data);
      contagemFolgasSemanaSecao.set(weekKey, (contagemFolgasSemanaSecao.get(weekKey) || 0) + (contagemFolgasSecao.get(data) || 0));
    });

    secao.forEach(({ turnoKey }) => {
      turnoSizes.set(turnoKey, (turnoSizes.get(turnoKey) || 0) + 1);
      if (!contagensTurno.has(turnoKey)) {
        contagensTurno.set(turnoKey, new Map(diasMes.map((date) => [formatDateValue(date), 0])));
      }
    });

    const secaoOrdenada = secao
      .sort((left, right) => left.turnoKey.localeCompare(right.turnoKey)
        || String(left.funcionario.NOME || '').localeCompare(String(right.funcionario.NOME || ''))
        || String(left.funcionario.CHAPA || '').localeCompare(String(right.funcionario.CHAPA || '')));

    const payloadSecao = [];
    secaoOrdenada
      .forEach(({ funcionario, turno, turnoKey }, indiceSecao) => {
        const intervaloSuspensao = suspensoes.get(Number(funcionario.ESCFUNC_ID));
        const contagemFolgasTurno = contagensTurno.get(turnoKey);
        if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) {
          const rascunho = buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso, [],
            { indiceAusencias, diasFixos, intervaloSuspensao, domingo6h: false });
          for (const dia of rascunho.dias) {
            if (dia.programacao !== 'F') continue;
            contagemFolgasSecao.set(dia.data, (contagemFolgasSecao.get(dia.data) || 0) + 1);
            contagemFolgasTurno.set(dia.data, (contagemFolgasTurno.get(dia.data) || 0) + 1);
          }
          payloadSecao.push(rascunho);
          return;
        }
        const paridadeDomingo = indiceSecao % 2;
        const domingosFolgaAlvo = opcoes.domingo1x1 === false ? [] : domingosGerados.filter((data, index) => index % 2 === paridadeDomingo
          && !dataIndisponivel(intervaloSuspensao, funcionario, indiceAusencias, data));
        const domingosTrabalhoAlvo = opcoes.domingo1x1 === false ? [] : domingosGerados.filter((data, index) => index % 2 !== paridadeDomingo
          && !dataIndisponivel(intervaloSuspensao, funcionario, indiceAusencias, data));
        const escolhido = escolherPadraoBalanceado({
          funcionario,
          turno,
          mesRef,
          hojeIso,
          indiceSecao,
          diasMes,
          contagemFolgasSecao,
          contagemFolgasTurno,
          contagemFolgasSemanaSecao,
          secaoSize: secao.length,
          turnoSize: turnoSizes.get(turnoKey) || 1,
          domingosFolgaAlvo,
          domingosTrabalhoAlvo,
          indiceAusencias,
          diasFixos,
          intervaloSuspensao,
          domingo6h: opcoes.domingo6h,
          domingo1x1: opcoes.domingo1x1 !== false,
          allowedProfiles: opcoes.allowedProfiles, apprenticeProfiles: opcoes.apprenticeProfiles
        });
        const rascunho = buildFuncionarioRascunhoComFolgas(funcionario, turno, mesRef, hojeIso, escolhido.folgas,
          { indiceAusencias, diasFixos, intervaloSuspensao, domingo6h: opcoes.domingo6h,
            domingo1x1: opcoes.domingo1x1 !== false, allowedProfiles: opcoes.allowedProfiles,
            apprenticeProfiles: opcoes.apprenticeProfiles,
            restCounts: contagemFolgasSecao });
        rascunho.dias.filter((dia) => (dia.programacao === 'F' || isFolgaEspecial(dia.programacao))
          && !diasFixos.has(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${dia.data}`)).forEach(({ data }) => {
          contagemFolgasSecao.set(data, (contagemFolgasSecao.get(data) || 0) + 1);
          contagemFolgasTurno.set(data, (contagemFolgasTurno.get(data) || 0) + 1);
        });
        rascunho.dias.filter((dia) => dia.programacao === 'F'
          && !diasFixos.has(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${dia.data}`)).forEach(({ data }) => {
          const weekKey = getWeekKeyFromIso(data);
          contagemFolgasSemanaSecao.set(weekKey, (contagemFolgasSemanaSecao.get(weekKey) || 0) + 1);
        });
        payloadSecao.push(rascunho);
      });
    const balanceados = rebalancearFolgasDiasComunsSecao(payloadSecao, secao.length);
    for (const rascunho of balanceados) {
      payload.push(rascunho);
    }
  });
  return payload;
}

function montarDiasProtegidosLiberacao(funcionario, horario, mesRef, hojeIso, opcoes = {}) {
  if (!mesRef) return [];
  const indiceAusencias = opcoes.indiceAusencias || criarIndiceAusencias(opcoes.ausencias || []);
  if (temAfastamentoIntegral(funcionario, mesRef, indiceAusencias)) return [];
  const diasFixos = opcoes.diasFixos || criarIndiceFixos(opcoes.fixos || []);
  const intervaloSuspensao = opcoes.suspensoes?.get(Number(funcionario.ESCFUNC_ID));
  return getMonthDays(mesRef)
    .map(formatDateValue)
    .filter((data) => data >= hojeIso && !dataIndisponivel(intervaloSuspensao, funcionario, indiceAusencias, data))
    .map((data) => {
      const ausencia = encontrarAusencia(indiceAusencias, funcionario, data);
      if (ausencia) {
        const motivo = getAusenciaMotivo(ausencia);
        const sigla = normalizarAusenciaSigla(motivo);
        return {
          data,
          hrEnt1: sigla,
          hrSai1: sigla,
          hrEnt2: sigla,
          hrSai2: sigla,
          programacao: sigla,
          justificativa: motivo || 'Ausencia'
        };
      }

      const fixo = diasFixos.get(`${funcionario.ESCFUNC_ID || funcionario.escfuncId}|${data}`);
      if (!fixo) return null;
      const programacaoFixa = String(fixo.programacao || fixo.PROGRAMACAO || 'TRB').toUpperCase();
      const descansoFixo = programacaoFixa !== 'TRB';
      const horarioFixoOriginal = descansoFixo ? null : {
        hrEnt1: normalizeTime(fixo.hrEnt1 || fixo.HR_ENT1, horario.hrEnt1),
        hrSai1: normalizeTime(fixo.hrSai1 || fixo.HR_SAI1, horario.hrSai1),
        hrEnt2: normalizeTime(fixo.hrEnt2 || fixo.HR_ENT2, horario.hrEnt2),
        hrSai2: normalizeTime(fixo.hrSai2 || fixo.HR_SAI2, horario.hrSai2)
      };
      const horarioFixo = horarioFixoOriginal && !isFuncionarioAprendiz(funcionario)
        ? converterJornada824(horarioFixoOriginal, mesRef) : horarioFixoOriginal;
      const fixoConvertido = horarioFixo !== horarioFixoOriginal;
      return {
        data,
        hrEnt1: descansoFixo ? programacaoFixa : horarioFixo.hrEnt1,
        hrSai1: descansoFixo ? programacaoFixa : horarioFixo.hrSai1,
        hrEnt2: descansoFixo ? programacaoFixa : horarioFixo.hrEnt2,
        hrSai2: descansoFixo ? programacaoFixa : horarioFixo.hrSai2,
        jornadaMinutos: descansoFixo ? null : fixoConvertido ? 504 : fixo.jornadaMinutos ?? fixo.JORNADA_MINUTOS ?? null,
        intervaloMinutos: descansoFixo ? null : fixoConvertido ? 70 : fixo.intervaloMinutos ?? fixo.INTERVALO_MINUTOS ?? null,
        programacao: programacaoFixa,
        justificativa: fixo.justificativa || fixo.JUSTIFICATIVA || 'Horario/folga fixa'
      };
    })
    .filter(Boolean);
}

function buildFuncionariosLiberacao(funcionarios, turnos, mesRef = null, hojeIso = formatDateValue(new Date()), opcoes = {}) {
  return (funcionarios || []).map((funcionario) => {
    const turno = findTurnoParaFuncionario(funcionario, turnos);
    const horario = getHorarioBaseFuncionario(funcionario, turno, opcoes.apprenticeProfiles, mesRef);
    const dias = permiteEscala(funcionario.STATUS)
      ? montarDiasProtegidosLiberacao(funcionario, horario, mesRef, hojeIso, opcoes)
      : [];
    return montarFuncionarioRascunho(funcionario, turno, dias, horario);
  });
}

function normalizarDiaAtualParaPayload(row = {}) {
  const programacao = String(pick(row, 'PROGRAMACAO', 'programacao') || 'TRB').trim().toUpperCase() || 'TRB';
  const descanso = programacao !== 'TRB';
  return {
    data: formatDateValue(pick(row, 'DT', 'dt') || row.data),
    hrEnt1: descanso ? null : pick(row, 'HR_ENT1', 'hr_ent1', 'hrEnt1'),
    hrSai1: descanso ? null : pick(row, 'HR_SAI1', 'hr_sai1', 'hrSai1'),
    hrEnt2: descanso ? null : pick(row, 'HR_ENT2', 'hr_ent2', 'hrEnt2'),
    hrSai2: descanso ? null : pick(row, 'HR_SAI2', 'hr_sai2', 'hrSai2'),
    programacao,
    justificativa: null
  };
}

function agruparDiasPassadosPorFuncionario(diasAtuais = [], hojeIso = formatDateValue(new Date()), datasPermitidas = null) {
  const grupos = new Map();
  const permitidas = datasPermitidas ? new Set([...datasPermitidas].map(formatDateValue)) : null;
  (diasAtuais || []).forEach((dia) => {
    const data = formatDateValue(pick(dia, 'DT', 'dt') || dia.data);
    if (!data || data >= hojeIso) return;
    if (permitidas && !permitidas.has(data)) return;
    const escfuncId = pick(dia, 'ESCFUNC_ID', 'escfunc_id', 'escfuncId');
    if (!escfuncId) return;
    if (!grupos.has(String(escfuncId))) grupos.set(String(escfuncId), []);
    grupos.get(String(escfuncId)).push(normalizarDiaAtualParaPayload(dia));
  });
  grupos.forEach((dias) => dias.sort((left, right) => left.data.localeCompare(right.data)));
  return grupos;
}

function anexarDiasPassados(funcionariosPayload = [], diasAtuais = [], hojeIso = formatDateValue(new Date()), mesRef = null) {
  const datasPermitidas = mesRef ? new Set(getMonthDays(mesRef).map(formatDateValue)) : null;
  const passadosPorFuncionario = agruparDiasPassadosPorFuncionario(diasAtuais, hojeIso, datasPermitidas);
  return (funcionariosPayload || []).map((funcionario) => {
    const passados = passadosPorFuncionario.get(String(funcionario.escfuncId || funcionario.ESCFUNC_ID)) || [];
    const datasPassadas = new Set(passados.map((dia) => dia.data));
    const diasFuturos = (funcionario.dias || [])
      .filter((dia) => !datasPassadas.has(formatDateValue(dia.data || dia.DT)));
    return {
      ...funcionario,
      dias: [...passados, ...diasFuturos].sort((left, right) => left.data.localeCompare(right.data))
    };
  });
}

async function listSecoesEscopoOperacionalIds(lojaId) {
  const secoes = await catalogService.listSecoesByLoja(lojaId);
  const incluirFiscalRemoto = Number(lojaId) === 999;
  return secoes
    .filter((secao) => isSecaoEscopoOperacional(secao)
      || isApprenticeManagementSection(secao, lojaId)
      || (incluirFiscalRemoto && isSecaoFiscalRemoto(secao)))
    .map((secao) => Number(pick(secao, 'ESCSECAO_ID', 'escsecao_id', 'escsecaoId')))
    .filter(Boolean);
}

async function escalaMensalJaExiste(lojaId, mesRef, secoesPermitidas = null) {
  const existentes = await escalaService.listEscalasResumo({ lojaId, mesRef, lojasPermitidas: [lojaId], secoesPermitidas });
  return existentes.length > 0;
}

async function liberarEscalaLojaMes({
  lojaId,
  mesRef,
  hojeIso = formatDateValue(new Date()),
  somenteFrenteCaixa = true,
  todasSecoesHabilitadas = false,
  dryRun = false
}) {
  const escopoAmpliado = somenteFrenteCaixa && todasSecoesHabilitadas;
  const secoesLiberacao = somenteFrenteCaixa
    ? escopoAmpliado
      ? (await catalogService.listSecoesByLoja(lojaId)).map((secao) => Number(secao.ESCSECAO_ID)).filter(Boolean)
      : await listSecoesEscopoOperacionalIds(lojaId)
    : null;
  const incluiFiscalRemoto = Number(lojaId) === 999;
  const escopoOperacionalTexto = incluiFiscalRemoto
    ? 'Frente de Caixa, Servicos a Clientes, Transportes, Portaria e Fiscal Remoto'
    : 'Frente de Caixa, Servicos a Clientes, Transportes e Portaria';

  if (somenteFrenteCaixa && !secoesLiberacao.length) {
    return { lojaId, mesRef, criada: false, motivo: `Nenhuma secao ativa de ${escopoOperacionalTexto} encontrada para liberacao.` };
  }

  const escalaExiste = await escalaMensalJaExiste(lojaId, mesRef, secoesLiberacao);
  const gerenciaAprendizIds = escalaExiste && !escopoAmpliado
    ? new Set((await catalogService.listSecoesByLoja(lojaId))
      .filter((secao) => isApprenticeManagementSection(secao, lojaId))
      .map((secao) => Number(secao.ESCSECAO_ID)))
    : new Set();
  if (escalaExiste && !escopoAmpliado && !gerenciaAprendizIds.size) {
    return { lojaId, mesRef, criada: false, motivo: 'Escala mensal ja existente.' };
  }
  const escfuncIdsExistentes = escalaExiste
    ? new Set((await escalaService.listEscalas({ lojaId, mesRef })).map((row) => Number(row.ESCFUNC_ID)))
    : new Set();

  const inicio = getMonthStartIso(mesRef);
  const fim = getMonthEndIso(mesRef);
  if (!dryRun && parametros.valor('FIXOS_MATERIALIZACAO_HABILITADA', { mesRef })) {
    await escalaService.materializarFixosProximoMes({ lojaId, mesRef, todayIso: hojeIso });
  }
  const [funcionarios, turnos, ausencias, fixos, suspensoes] = await Promise.all([
    catalogService.listFuncionariosByLoja(lojaId, secoesLiberacao
      ? { mesRef, secoesPermitidas: secoesLiberacao } : { mesRef }),
    catalogService.listTurnosByLoja(lojaId, secoesLiberacao ? { secoesPermitidas: secoesLiberacao } : {}),
    catalogService.listAusenciasByLojaMes(lojaId, inicio, fim),
    escalaService.listFixosEscala({ lojaId, mesRef }),
    pendenciaFuncionarioService.listarIntervalosSuspensos({ lojaId, inicio, fim })
  ]);

  const indiceAusencias = criarIndiceAusencias(ausencias);
  const elegiveis = funcionarios.filter((funcionario) => !escfuncIdsExistentes.has(Number(funcionario.ESCFUNC_ID))
    && (!escalaExiste || escopoAmpliado || gerenciaAprendizIds.has(Number(funcionario.ESCSECAO_ID)))
    && temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes, indiceAusencias));
  const funcionariosPayload = buildFuncionariosLiberacao(elegiveis, turnos, mesRef, hojeIso, { indiceAusencias, fixos, suspensoes })
    .filter((funcionario) => funcionario.escfuncId && funcionario.chapa);

  if (escalaExiste && !funcionariosPayload.length) {
    return { lojaId, mesRef, criada: false, motivo: 'Todas as secoes elegiveis ja foram liberadas.' };
  }

  if (!funcionariosPayload.length && elegiveis.length === 0) {
    return {
      lojaId,
      mesRef,
      criada: false,
      motivo: somenteFrenteCaixa
        ? `Nenhum funcionario de ${escopoOperacionalTexto} apto para liberacao.`
        : 'Nenhum funcionario apto para liberacao.'
    };
  }

  if (dryRun) {
    return {
      lojaId,
      mesRef,
      criada: false,
      prevista: true,
      funcionarios: funcionariosPayload.length,
      escopo: escopoAmpliado || !somenteFrenteCaixa ? 'Todas as secoes ativas' : escopoOperacionalTexto,
      pendenteGeracao: true
    };
  }

  const saved = await escalaService.saveEscalasBatch({
    lojaId,
    mesRef,
    funcionarios: funcionariosPayload,
    oficializada: 0,
    criarRevisao: false
  });

  return {
    lojaId,
    mesRef,
    criada: true,
    funcionarios: saved.length,
    escopo: escopoAmpliado || !somenteFrenteCaixa ? 'Todas as secoes ativas' : escopoOperacionalTexto,
    pendenteGeracao: true,
    criticas: []
  };
}

async function gerarEscalaSecao({ lojaId, mesRef, escsecaoId, escfuncIds = null, hojeIso = formatDateValue(new Date()), actor }) {
  const inicio = getMonthStartIso(mesRef);
  const fim = getMonthEndIso(mesRef);
  const [funcionarios, turnos, ausencias, fixos, suspensoes, domingo1x1, allowedProfiles, apprenticeProfiles, transferDates] = await Promise.all([
    catalogService.listFuncionariosByLoja(lojaId, { mesRef, secoesPermitidas: [Number(escsecaoId)], includeInactive: true }),
    catalogService.listTurnosByLoja(lojaId),
    catalogService.listAusenciasByLojaMes(lojaId, inicio, fim),
    escalaService.listFixosEscala({ lojaId, mesRef, escsecaoId }),
    pendenciaFuncionarioService.listarIntervalosSuspensos({ lojaId, inicio, fim }),
    sundayAlternationService.getStoreEnabled(lojaId),
    catalogService.getAllowedProfileKeys(lojaId),
    catalogService.getAllowedProfileKeys(lojaId, null, { apprentice: true }),
    catalogService.listTransferDatesByLojaMes(lojaId, mesRef)
  ]);
  funcionarios.forEach((funcionario) => {
    funcionario.DT_TRANSFERENCIA = transferDates.get(Number(funcionario.ESCFUNC_ID)) || null;
  });
  const domingo6h = false;
  const diasAtuaisSecao = await escalaService.listDiasSecaoAtual({ lojaId, mesRef, escsecaoId });
  const expectedSnapshots = escalaService.buildEscalaSnapshots(diasAtuaisSecao);
  const expectedFixoSnapshots = escalaService.buildFixoSnapshots(fixos);
  const idsComDiasAtuais = new Set(diasAtuaisSecao.map((dia) => Number(pick(dia, 'ESCFUNC_ID', 'escfunc_id'))));
  const filtroFuncionarios = Array.isArray(escfuncIds) && escfuncIds.length
    ? new Set(escfuncIds.map(Number).filter(Boolean))
    : null;
  const indiceAusencias = criarIndiceAusencias(ausencias);
  const funcionariosSecaoTodos = funcionarios.filter((funcionario) =>
    Number(funcionario.ESCSECAO_ID) === Number(escsecaoId)
    && (!funcionario.DT_DEMISS || idsComDiasAtuais.has(Number(funcionario.ESCFUNC_ID))));
  const funcionariosGeraveis = funcionariosSecaoTodos.filter((funcionario) =>
    temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes, indiceAusencias));
  const funcionariosParaLimpar = funcionariosSecaoTodos.filter((funcionario) =>
    !temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes, indiceAusencias)
    && idsComDiasAtuais.has(Number(funcionario.ESCFUNC_ID)));
  const turnosSecao = turnos.filter((turno) => Number(turno.ESCSECAO_ID) === Number(escsecaoId));
  const funcionariosPayloadCompleto = anexarDiasPassados(
    [
      ...buildFuncionariosRascunhoBalanceado(funcionariosGeraveis, turnosSecao, mesRef, hojeIso,
        { indiceAusencias, fixos, suspensoes, domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles }),
      ...buildFuncionariosLiberacao(funcionariosParaLimpar, turnosSecao, mesRef, hojeIso, { indiceAusencias, fixos, suspensoes, apprenticeProfiles })
    ],
    diasAtuaisSecao,
    hojeIso,
    mesRef
  )
    .filter((funcionario) => funcionario.escfuncId && funcionario.chapa
      && (funcionario.dias.length > 0 || idsComDiasAtuais.has(Number(funcionario.escfuncId))));
  const funcionariosPayload = funcionariosPayloadCompleto
    .filter((funcionario) => !filtroFuncionarios || filtroFuncionarios.has(Number(funcionario.escfuncId)));

  if (!funcionariosPayload.length) {
    let motivo = 'Nenhum funcionario apto para geracao da secao.';
    if (filtroFuncionarios) {
      const idsFaltantes = [...filtroFuncionarios].filter((id) => !funcionarios.some((item) => Number(item.ESCFUNC_ID) === id));
      const todos = idsFaltantes.length
        ? await catalogService.listFuncionariosByLoja(lojaId, { includeInactive: true, includeInactiveSecoes: true })
        : [];
      const detalhes = [...filtroFuncionarios].map((id) => {
        const funcionario = funcionarios.find((item) => Number(item.ESCFUNC_ID) === id)
          || todos.find((item) => Number(item.ESCFUNC_ID) === id);
        return motivoGeracaoFuncionario(funcionario, escsecaoId, mesRef, hojeIso, suspensoes, indiceAusencias);
      });
      motivo = detalhes.length === 1
        ? detalhes[0]
        : `${detalhes.slice(0, 3).join(' ')}${detalhes.length > 3 ? ` E mais ${detalhes.length - 3} funcionario(s) sem geracao.` : ''}`;
    } else if (!funcionariosSecaoTodos.length) {
      motivo = 'Nenhum funcionario vinculado a esta secao ativa para gerar.';
    } else {
      motivo = `Nenhum funcionario apto para geracao da secao. ${motivoGeracaoFuncionario(funcionariosSecaoTodos[0], escsecaoId, mesRef, hojeIso, suspensoes, indiceAusencias)}`;
    }
    return { lojaId, mesRef, escsecaoId, criada: false, motivo };
  }

  const ruleErrors = [
    ...validateEscalaPayload({ lojaId, mesRef, funcionarios: funcionariosPayload }, { domingo6h, domingo1x1, allowedProfiles, apprenticeProfiles }),
    ...getCriticasCoberturaMinima(funcionariosPayloadCompleto, 60, hojeIso)
  ];
  const saved = await escalaService.saveEscalasBatch({
    lojaId,
    mesRef,
    funcionarios: funcionariosPayload,
    oficializada: 0,
    criarRevisao: false,
    actor,
    acao: 'GERAR_ESCALA_SECAO',
    expectedSnapshots,
    expectedFixoSnapshots
  });

  return {
    lojaId,
    mesRef,
    escsecaoId,
    escfuncIds: filtroFuncionarios ? [...filtroFuncionarios] : null,
    criada: true,
    funcionarios: saved.length,
    criticas: ruleErrors.slice(0, 100)
  };
}

async function resetarEscalaSecao({ lojaId, mesRef, escsecaoId, escfuncIds = null, hojeIso = formatDateValue(new Date()), actor }) {
  if (await escalaService.isEscalaSecaoOficializada({ lojaId, mesRef, escsecaoId, escfuncIds })) {
    const error = new Error('Escala oficializada nao pode ser resetada.');
    error.statusCode = 422;
    throw error;
  }
  const inicio = getMonthStartIso(mesRef);
  const fim = getMonthEndIso(mesRef);
  const [funcionarios, turnos, ausencias, fixos, suspensoes] = await Promise.all([
    catalogService.listFuncionariosByLoja(lojaId, { mesRef, secoesPermitidas: [Number(escsecaoId)], includeInactive: true }),
    catalogService.listTurnosByLoja(lojaId),
    catalogService.listAusenciasByLojaMes(lojaId, inicio, fim),
    escalaService.listFixosEscala({ lojaId, mesRef, escsecaoId }),
    pendenciaFuncionarioService.listarIntervalosSuspensos({ lojaId, inicio, fim })
  ]);
  const diasAtuaisSecao = await escalaService.listDiasSecaoAtual({ lojaId, mesRef, escsecaoId });
  const expectedSnapshots = escalaService.buildEscalaSnapshots(diasAtuaisSecao);
  const expectedFixoSnapshots = escalaService.buildFixoSnapshots(fixos);
  const idsComDiasAtuais = new Set(diasAtuaisSecao.map((dia) => Number(pick(dia, 'ESCFUNC_ID', 'escfunc_id'))));
  const idsFaltantes = [...idsComDiasAtuais].filter((id) => id
    && (!Array.isArray(escfuncIds) || !escfuncIds.length || escfuncIds.map(Number).includes(id))
    && !funcionarios.some((item) => Number(item.ESCFUNC_ID) === id));
  if (idsFaltantes.length) {
    const todos = await catalogService.listFuncionariosByLoja(lojaId, { includeInactive: true, includeInactiveSecoes: true });
    for (const funcionario of todos) {
      if (idsFaltantes.includes(Number(funcionario.ESCFUNC_ID))) {
        funcionarios.push({ ...funcionario, ESCSECAO_ID: Number(escsecaoId) });
      }
    }
    const aindaFaltantes = idsFaltantes.filter((id) => !funcionarios.some((item) => Number(item.ESCFUNC_ID) === id));
    if (aindaFaltantes.length) {
      const error = new Error(`Funcionarios com escala gravada nao encontrados no cadastro: ${aindaFaltantes.join(', ')}. Nenhuma escala foi resetada.`);
      error.statusCode = 422;
      throw error;
    }
  }
  const filtroFuncionarios = Array.isArray(escfuncIds) && escfuncIds.length
    ? new Set(escfuncIds.map(Number).filter(Boolean))
    : null;
  const indiceAusencias = criarIndiceAusencias(ausencias);
  const funcionariosSecao = funcionarios.filter((funcionario) => Number(funcionario.ESCSECAO_ID) === Number(escsecaoId)
    && (temDiasElegiveis(funcionario, mesRef, hojeIso, suspensoes, indiceAusencias)
      || idsComDiasAtuais.has(Number(funcionario.ESCFUNC_ID))));
  const funcionariosReset = funcionariosSecao
    .filter((funcionario) => !filtroFuncionarios || filtroFuncionarios.has(Number(funcionario.ESCFUNC_ID)));
  const turnosSecao = turnos.filter((turno) => Number(turno.ESCSECAO_ID) === Number(escsecaoId));
  const funcionariosPayload = anexarDiasPassados(
    buildFuncionariosLiberacao(funcionariosReset, turnosSecao, mesRef, hojeIso, { indiceAusencias, fixos, suspensoes }),
    diasAtuaisSecao,
    hojeIso,
    mesRef
  )
    .filter((funcionario) => funcionario.escfuncId && funcionario.chapa);

  if (!funcionariosPayload.length) {
    return { lojaId, mesRef, escsecaoId, resetada: false, motivo: 'Nenhum funcionario encontrado para resetar a secao.' };
  }

  const saved = await escalaService.saveEscalasBatch({
    lojaId,
    mesRef,
    funcionarios: funcionariosPayload,
    oficializada: 0,
    criarRevisao: false,
    actor,
    acao: 'RESETAR_ESCALA_SECAO',
    expectedSnapshots,
    expectedFixoSnapshots
  });

  return {
    lojaId,
    mesRef,
    escsecaoId,
    escfuncIds: filtroFuncionarios ? [...filtroFuncionarios] : null,
    resetada: true,
    funcionarios: saved.length
  };
}

async function liberarEscalasMensais({
  mesRef = formatDateValue(getMonthStart()),
  lojas = null,
  hojeIso = formatDateValue(new Date()),
  somenteFrenteCaixa = true,
  dryRun = false
} = {}) {
  const lojasCatalogo = await catalogService.listLojas();
  const lojasBase = lojas || lojasCatalogo.map((loja) => Number(loja.LOJA)).filter(Boolean);
  const habilitadas = new Set(lojasCatalogo.filter((loja) => Number(loja.TODAS_SECOES_HABILITADAS) === 1)
    .map((loja) => Number(loja.LOJA)));
  const resultados = [];
  for (const lojaId of [...new Set(lojasBase.map(Number).filter(Boolean))]) {
    try {
      resultados.push(await liberarEscalaLojaMes({ lojaId, mesRef, hojeIso, somenteFrenteCaixa,
        todasSecoesHabilitadas: habilitadas.has(lojaId), dryRun }));
    } catch (error) {
      resultados.push({
        lojaId,
        mesRef,
        criada: false,
        erro: error.message
      });
    }
  }
  return resultados;
}

// No dia 1 do mes M: fecha (oficializa) a competencia M e libera a competencia M+1.
function competenciasDoDia(date = new Date()) {
  return {
    mesAtual: formatDateValue(new Date(date.getFullYear(), date.getMonth(), 1)),
    mesSeguinte: formatDateValue(new Date(date.getFullYear(), date.getMonth() + 1, 1))
  };
}

function resumirFechamento(fechamento = {}) {
  const contagem = {};
  for (const loja of fechamento.lojas || []) {
    if (loja.ignorada || loja.erro) contagem[loja.ignorada ? 'LOJA_IGNORADA' : 'LOJA_ERRO'] = (contagem[loja.ignorada ? 'LOJA_IGNORADA' : 'LOJA_ERRO'] || 0) + 1;
    for (const secao of loja.secoes || []) contagem[secao.status || secao.previsto] = (contagem[secao.status || secao.previsto] || 0) + 1;
  }
  return { lojas: (fechamento.lojas || []).length, ignorado: fechamento.ignorado || null, contagem };
}

function startMonthlyReleaseScheduler(env) {
  if (!env?.scheduler?.monthlyReleaseEnabled) return null;

  let running = false;
  let lastRunKey = '';
  const tick = async () => {
    const now = new Date();
    const shouldRun = now.getDate() === env.scheduler.monthlyReleaseDay
      && now.getHours() === env.scheduler.monthlyReleaseHour
      && now.getMinutes() === env.scheduler.monthlyReleaseMinute;
    const runKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (!shouldRun || running || lastRunKey === runKey) return;

    running = true;
    lastRunKey = runKey;
    const { mesAtual, mesSeguinte } = competenciasDoDia(now);
    try {
      // 1) Fechamento: oficializa a competencia do mes nas lojas com AUTO_OFICIALIZAR (escopo v2, secao 4.2).
      try {
        const fechamento = await require('./autoOficializacaoService').executarFechamentoMensal({
          mesRef: mesAtual, hojeIso: formatDateValue(now), aplicar: true });
        console.log(JSON.stringify({ event: 'monthly_closing_finished', mesRef: mesAtual, resumo: resumirFechamento(fechamento) }));
      } catch (error) {
        console.error(JSON.stringify({ event: 'monthly_closing_failed', mesRef: mesAtual, message: error.message }));
      }
      // 2) Liberacao: rascunhos da competencia seguinte, que os lideres montam durante o mes.
      const resultados = await liberarEscalasMensais({ mesRef: mesSeguinte });
      console.log(JSON.stringify({ event: 'monthly_release_finished', mesRef: mesSeguinte, resultados }));
    } catch (error) {
      console.error(JSON.stringify({ event: 'monthly_release_failed', mesRef: mesSeguinte, message: error.message }));
    } finally {
      running = false;
    }
  };

  const interval = setInterval(tick, env.scheduler.monthlyReleaseIntervalMs);
  tick();
  return interval;
}

module.exports = {
  isSecaoEscopoOperacional,
  isSecaoFiscalRemoto,
  buildFuncionarioRascunho,
  buildFuncionariosRascunhoBalanceado,
  buildFuncionariosLiberacao,
  getPadroesFolgaValidos,
  isFolgaAutomatica,
  liberarEscalaLojaMes,
  liberarEscalasMensais,
  gerarEscalaSecao,
  resetarEscalaSecao,
  startMonthlyReleaseScheduler,
  _private: { temDiasElegiveis, motivoGeracaoFuncionario, criarIndiceAusencias,
    listSecoesEscopoOperacionalIds, competenciasDoDia, resumirFechamento }
};
