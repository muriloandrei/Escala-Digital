const { unfoldShiftMinutes, validate12x36Shift, isAbsentSecondPeriod, isFolgaEspecial } = require('./shiftValidation');
const { effectiveRegime, isDutyDay, TWELVE_THIRTY_SIX } = require('./workRegime');

const REGRAS_VIGENTES = [
  { codigo: 'DOMINGO_1X1', titulo: 'Domingo 1x1', descricao: 'O colaborador nao deve trabalhar dois domingos consecutivos.' },
  { codigo: 'INTERJORNADA_11H', titulo: 'Interjornada minima', descricao: 'Entre o fim de um dia trabalhado e o inicio do proximo deve haver ao menos 11 horas.' },
  { codigo: 'DESCANSO_POS_FOLGA_35H', titulo: 'Descanso apos folga', descricao: 'Ao retornar de uma ou mais folgas, o descanso minimo acumulado deve ser de 35 horas.' },
  { codigo: 'MAX_5_DIAS_CONSECUTIVOS', titulo: 'Limite 5x2', descricao: 'No regime 5x2, seis dias consecutivos sao permitidos quando a sequencia atravessa semanas ou na primeira semana parcial apos admissao ou transferencia.' },
  { codigo: 'MIN_2_FOLGAS_SEMANA', titulo: 'Minimo semanal de folgas', descricao: 'No regime 5x2, o colaborador deve ter ao menos 2 descansos em semanas completas, com ajuste proporcional em semanas parciais; a primeira semana parcial apos admissao ou transferencia nao exige folga semanal.' },
  { codigo: 'MAX_2_FOLGAS_SEMANA', titulo: 'Limite semanal de folgas', descricao: 'O colaborador nao deve ter mais que 2 folgas na mesma semana, contando domingo. Nas semanas do Natal e do Ano Novo (ex.: 21/12 a 27/12 e 28/12 a 03/01) o limite e de 3 folgas.' },
  { codigo: 'JORNADA_08H48', titulo: 'Jornada padrao', descricao: 'Dias trabalhados devem ter jornada total de 08:48.' },
  { codigo: 'INTERVALO_01H10', titulo: 'Intervalo minimo', descricao: 'Dias trabalhados devem ter intervalo minimo de 01:10.' },
  { codigo: 'MAX_06H_CONTINUAS', titulo: 'Jornada continua maxima', descricao: 'Nenhum periodo continuo de trabalho deve passar de 06:00.' },
  { codigo: 'SEM_REGRA_FOLGAS_SEGUIDAS', titulo: 'Folgas seguidas', descricao: 'Nao ha bloqueio automatico para duas folgas seguidas; o sistema valida descanso e domingo.' }
];

function timeToMinutes(value) {
  const text = String(value || '');
  if (!/^\d{2}:\d{2}$/.test(text)) return null;
  const [hours, minutes] = text.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value || '').slice(0, 10);
}

function diasNoPeriodo(dias, periodo) {
  if (!periodo) return dias || [];
  return (dias || []).filter((dia) => {
    const data = formatDate(dia.data || dia.DT);
    return data >= periodo.inicio && data <= periodo.fim;
  });
}

function minutesToTime(value) {
  const safeValue = Math.max(0, Number(value) || 0);
  const hours = Math.floor(safeValue / 60);
  const minutes = safeValue % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function isDescanso(dia) {
  return String(dia?.programacao || dia?.PROGRAMACAO || 'TRB').trim().toUpperCase() !== 'TRB';
}

function isFolgaSemanal(dia) {
  const programacao = String(dia?.programacao || dia?.PROGRAMACAO || 'TRB').trim().toUpperCase();
  return programacao === 'F' || programacao === 'FOLGA' || programacao === 'FXF' || programacao === 'FOLGA_FIXA';
}

function isSunday(dataIso) {
  return new Date(`${formatDate(dataIso)}T12:00:00`).getDay() === 0;
}

function isFerias(dia) {
  const programacao = String(dia?.programacao || dia?.PROGRAMACAO || dia?.hrEnt1 || dia?.HR_ENT1 || '').trim().toUpperCase();
  return programacao === 'FER' || programacao === 'FERIAS';
}

function getWeekKey(dataIso) {
  const date = new Date(`${formatDate(dataIso)}T00:00:00`);
  const day = date.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diffToMonday);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const dayOfMonth = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${dayOfMonth}`;
}

function addDaysIso(dataIso, days) {
  const date = new Date(`${formatDate(dataIso)}T00:00:00`);
  date.setDate(date.getDate() + Number(days || 0));
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getSemanasComFerias(dias = []) {
  const semanas = new Set();
  (dias || []).forEach((dia) => {
    if (isFerias(dia)) semanas.add(getWeekKey(dia.data || dia.DT));
  });
  return semanas;
}

// Semanas do Natal (25/12) e do Ano Novo (01/01): limite de 3 folgas semanais.
// Em 2026/2027 correspondem a 21/12 a 27/12 e 28/12 a 03/01.
function isSemanaFolgaExtraFimDeAno(weekKey) {
  for (let offset = 0; offset < 7; offset += 1) {
    const diaMes = addDaysIso(weekKey, offset).slice(5);
    if (diaMes === '12-25' || diaMes === '01-01') return true;
  }
  return false;
}

function getSemanasExcecaoPosFerias(dias = []) {
  const datasFerias = new Set((dias || [])
    .filter(isFerias)
    .map((dia) => formatDate(dia.data || dia.DT))
    .filter(Boolean));
  const semanas = new Set();
  datasFerias.forEach((dataIso) => {
    if (datasFerias.has(addDaysIso(dataIso, 1))) return;
    for (let offset = 1; offset <= 3; offset += 1) {
      semanas.add(getWeekKey(addDaysIso(dataIso, offset)));
    }
  });
  return semanas;
}

function getHorarioDia(dia, apprentice = false) {
  const values = [dia.hrEnt1 ?? dia.HR_ENT1, dia.hrSai1 ?? dia.HR_SAI1,
    dia.hrEnt2 ?? dia.HR_ENT2, dia.hrSai2 ?? dia.HR_SAI2];
  if (apprentice && isAbsentSecondPeriod(values[2], values[3])) {
    values[2] = null;
    values[3] = null;
  }
  if (!values[2] && !values[3]) {
    return { entrada: timeToMinutes(values[0]), saidaIntervalo: timeToMinutes(values[1]),
      retornoIntervalo: null, saida: null };
  }
  const timeline = unfoldShiftMinutes(values);
  return { entrada: timeline?.[0] ?? null, saidaIntervalo: timeline?.[1] ?? null,
    retornoIntervalo: timeline?.[2] ?? null, saida: timeline?.[3] ?? null };
}

function validarTurnoDia(funcionarioLabel, dia, { lojaId = null, allowedProfiles = null } = {}) {
  if (isDescanso(dia)) return [];
  const data = formatDate(dia.data || dia.DT);
  const horario = getHorarioDia(dia);
  const errors = [];

  if ([horario.entrada, horario.saidaIntervalo].some((value) => value === null)
    || ((horario.retornoIntervalo === null) !== (horario.saida === null))) {
    errors.push(`${funcionarioLabel}: horario incompleto ou turno superior a 24h em ${data}.`);
    return errors;
  }
  const single = horario.retornoIntervalo === null;
  if (single) {
    const jornada = (horario.saidaIntervalo - horario.entrada + 1440) % 1440;
    const selected = Number(dia.jornadaMinutos ?? dia.JORNADA_MINUTOS) || jornada;
    const allowed = allowedProfiles instanceof Set ? allowedProfiles : new Set();
    if (jornada <= 0 || jornada > 360 || selected !== jornada || !allowed.has(`${selected}:0`)) {
      errors.push(`${funcionarioLabel}: jornada sem intervalo invalida em ${data}.`);
    }
    return errors;
  }
  if (!(horario.entrada < horario.saidaIntervalo && horario.saidaIntervalo < horario.retornoIntervalo && horario.retornoIntervalo < horario.saida)) {
    errors.push(`${funcionarioLabel}: horarios fora de ordem em ${data}.`);
    return errors;
  }
  const intervalo = horario.retornoIntervalo - horario.saidaIntervalo;
  const primeiraJornada = horario.saidaIntervalo - horario.entrada;
  const segundaJornada = horario.saida - horario.retornoIntervalo;
  const jornada = primeiraJornada + segundaJornada;
  if (intervalo <= 0 || primeiraJornada <= 0 || segundaJornada <= 0) {
    errors.push(`${funcionarioLabel}: jornada ou intervalo invalido em ${data}.`);
  }
  const posto = Number(lojaId) >= 700 && Number(lojaId) <= 799;
  const perfisPermitidos = allowedProfiles || new Set(posto
    ? ['528:70', '528:100', '504:70', '504:100', '360:70', '300:15']
    : ['528:70', '360:70', '300:15']);
  const selectedWork = Number(dia.jornadaMinutos ?? dia.JORNADA_MINUTOS);
  const selectedRest = Number(dia.intervaloMinutos ?? dia.INTERVALO_MINUTOS ?? 70);
  const perfilSelecionado = Number.isFinite(selectedWork) && selectedWork > 0
    ? `${selectedWork}:${selectedRest}` : null;
  const perfilCalculado = [...perfisPermitidos].map((key) => {
    const [work, rest] = key.split(':').map(Number);
    return { work, rest, exact: ![504, 528].includes(work) || rest !== 70 };
  }).filter((profile) => profile.work === jornada
    && (profile.exact || (perfilSelecionado && !perfisPermitidos.has(perfilSelecionado))
      ? profile.rest === intervalo : intervalo >= profile.rest))
    .sort((left, right) => Number(right.rest === intervalo) - Number(left.rest === intervalo))[0];
  const jornadaSelecionada = perfilCalculado?.work
    ?? (selectedWork || 528);
  const intervaloSelecionado = perfilCalculado?.rest
    ?? selectedRest;
  if (!perfisPermitidos.has(`${jornadaSelecionada}:${intervaloSelecionado}`)) {
    errors.push(`${funcionarioLabel}: jornada selecionada invalida em ${data}.`);
  }
  if (jornada !== jornadaSelecionada) {
    errors.push(`${funcionarioLabel}: jornada total deve ser ${minutesToTime(jornadaSelecionada)} em ${data}. Atual: ${minutesToTime(jornada)}.`);
  }
  const intervaloEsperado = intervaloSelecionado;
  const intervaloExato = intervaloSelecionado !== 70 || ![504, 528].includes(jornadaSelecionada);
  if (intervalo < intervaloEsperado || (intervaloExato && intervalo !== intervaloEsperado)) {
    errors.push(`${funcionarioLabel}: intervalo deve ser ${intervaloExato ? 'exatamente' : 'no minimo'} ${minutesToTime(intervaloEsperado)} em ${data}. Atual: ${minutesToTime(intervalo)}.`);
  }
  if (primeiraJornada > 360 || segundaJornada > 360) {
    errors.push(`${funcionarioLabel}: jornada continua maior que 06:00 em ${data}.`);
  }
  return errors;
}

function isFuncionarioAprendiz(funcionario = {}) {
  const funcao = String(funcionario.funcao || funcionario.FUNCAO_DESCR || funcionario.funcaoDescr || funcionario.cargo || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /aprendiz/i.test(funcao) || funcionario.aprendiz === true || funcionario.APRENDIZ === true;
}

function validarTurnoAprendiz(funcionarioLabel, dia, { apprenticeProfiles = null } = {}) {
  if (isDescanso(dia)) return [];
  const data = formatDate(dia.data || dia.DT);
  const secondEntry = dia.hrEnt2 ?? dia.HR_ENT2;
  const secondExit = dia.hrSai2 ?? dia.HR_SAI2;
  if (!isAbsentSecondPeriod(secondEntry, secondExit) && Boolean(secondEntry) !== Boolean(secondExit)) {
    return [`${funcionarioLabel}: horario de aprendiz incompleto em ${data}.`];
  }
  const horario = getHorarioDia(dia, true);
  const errors = [];
  if (horario.entrada === null || horario.saidaIntervalo === null) {
    errors.push(`${funcionarioLabel}: horario de aprendiz incompleto em ${data}.`);
    return errors;
  }
  const single = horario.retornoIntervalo === null && horario.saida === null;
  if ((!single && (horario.retornoIntervalo === null || horario.saida === null))
    || horario.entrada === horario.saidaIntervalo) {
    errors.push(`${funcionarioLabel}: horarios de aprendiz fora de ordem em ${data}.`);
    return errors;
  }
  const first = single ? (horario.saidaIntervalo - horario.entrada + 1440) % 1440
    : horario.saidaIntervalo - horario.entrada;
  const second = single ? 0 : horario.saida - horario.retornoIntervalo;
  const interval = single && first === 315 && apprenticeProfiles?.has('300:15') ? 15
    : single ? 0 : horario.retornoIntervalo - horario.saidaIntervalo;
  const jornada = first + second - (single ? interval : 0);
  if (first <= 0 || second < 0 || interval < 0 || (!single && (second === 0 || interval === 0))
    || (apprenticeProfiles instanceof Set && !apprenticeProfiles.has(`${jornada}:${interval}`))) {
    errors.push(`${funcionarioLabel}: jornada nao liberada para aprendizes em ${data}. Atual: ${minutesToTime(jornada)}.`);
  }
  if (first > 360 || second > 360) {
    errors.push(`${funcionarioLabel}: jornada continua maior que 06:00 em ${data}.`);
  }
  return errors;
}

function validarRegras12x36(funcionario, onCritica) {
  const label = funcionario.nome || funcionario.NOME || funcionario.chapa || funcionario.CHAPA || funcionario.escfuncId || 'Funcionario';
  const anchor = formatDate(funcionario.dtAncora12x36 || funcionario.DT_ANCORA_12X36);
  const days = [...(funcionario.dias || [])].sort((a, b) => formatDate(a.data || a.DT).localeCompare(formatDate(b.data || b.DT)));
  const errors = [];
  const addCritica = (message, dates) => {
    errors.push(message);
    if (onCritica) onCritica({ mensagem: message, datas: dates });
  };
  let lastWork = null;
  for (const day of days) {
    const date = formatDate(day.data || day.DT);
    if (!date) continue;
    let duty;
    try { duty = isDutyDay(anchor, date); }
    catch (_) { addCritica(`${label}: data ancora 12x36 invalida.`, [date]); break; }
    const code = String(day.programacao || day.PROGRAMACAO || 'TRB').trim().toUpperCase();
    const work = code === 'TRB';
    const protectedAbsence = ['AFA', 'FER'].includes(code);
    if (duty && !work && !protectedAbsence && !isFolgaEspecial(code)) {
      addCritica(`${label}: plantao 12x36 esperado em ${date}; encontrado ${code}.`, [date]);
    }
    if (!duty && work) addCritica(`${label}: descanso 12x36 esperado em ${date}.`, [date]);
    if (!work) continue;
    const shift = {
      HR_ENT1: day.hrEnt1 ?? day.HR_ENT1, HR_SAI1: day.hrSai1 ?? day.HR_SAI1,
      HR_ENT2: day.hrEnt2 ?? day.HR_ENT2, HR_SAI2: day.hrSai2 ?? day.HR_SAI2
    };
    validate12x36Shift(shift).forEach((message) => addCritica(`${label}: ${message} (${date}).`, [date]));
    const timeline = unfoldShiftMinutes([shift.HR_ENT1, shift.HR_SAI1, shift.HR_ENT2, shift.HR_SAI2]);
    if (lastWork && timeline) {
      const minutes = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${lastWork.date}T00:00:00Z`)) / 60000
        + timeline[0] - lastWork.exit;
      if (minutes < 2160) addCritica(`${label}: descanso entre plantoes menor que 36:00 (${lastWork.date} e ${date}).`, [lastWork.date, date]);
    }
    if (timeline) lastWork = { date, exit: timeline[3] };
  }
  return errors;
}

function validarRegrasFuncionario(funcionario, onCritica, options = {}) {
  if (effectiveRegime(funcionario) === TWELVE_THIRTY_SIX) return validarRegras12x36(funcionario, onCritica);
  const label = funcionario.nome || funcionario.NOME || funcionario.chapa || funcionario.CHAPA || funcionario.escfuncId || 'Funcionario';
  const dias = [...(funcionario.dias || [])].sort((a, b) => formatDate(a.data || a.DT).localeCompare(formatDate(b.data || b.DT)));
  const errors = [];
  const addCritica = (mensagem, datas) => {
    errors.push(mensagem);
    if (onCritica) onCritica({ mensagem, datas });
  };
  let ultimoTrabalho = null;
  const domingoAnterior = options.domingoAnteriorPorFuncionario?.get(Number(funcionario.escfuncId || funcionario.ESCFUNC_ID));
  let ultimoDomingoTrabalhado = options.domingo1x1 !== false && domingoAnterior?.PROGRAMACAO === 'TRB'
    ? new Date(`${domingoAnterior.DT}T00:00:00Z`) : null;
  let diasTrabalhadosConsecutivos = 0;
  let inicioSequencia = null;
  let ultimoDiaSequencia = null;
  const maxDiasConsecutivos = Number(funcionario.maxDiasConsecutivos || 5);
  const folgasPorSemana = new Map();
  const descansosPorSemana = new Map();
  const diasPorSemana = new Map();
  const semanasComFerias = getSemanasComFerias(dias);
  const semanasExcecaoPosFerias = getSemanasExcecaoPosFerias(dias);
  const datasInicio = [funcionario.dtAdmiss, funcionario.DT_ADMISS, funcionario.dtHrIncl,
    funcionario.DT_HR_INCL, funcionario.dtTransferencia, funcionario.DT_TRANSFERENCIA]
    .map(formatDate).filter((data) => /^\d{4}-\d{2}-\d{2}$/.test(data));
  const semanasInicioParcial = new Set(datasInicio.map((inicio) => {
    const semana = getWeekKey(inicio);
    const diasSemana = dias.map((dia) => formatDate(dia.data || dia.DT))
      .filter((data) => getWeekKey(data) === semana);
    return diasSemana.length && inicio <= diasSemana.at(-1)
      && (inicio > semana || diasSemana[0] > semana) ? semana : null;
  }).filter(Boolean));

  for (const dia of dias) {
    const dataIso = formatDate(dia.data || dia.DT);
    const data = new Date(`${dataIso}T00:00:00`);
    const descanso = isDescanso(dia);
    const weekKey = getWeekKey(dataIso);
    diasPorSemana.set(weekKey, (diasPorSemana.get(weekKey) || 0) + 1);
    if (descanso && !isFolgaEspecial(dia.programacao || dia.PROGRAMACAO)) {
      descansosPorSemana.set(weekKey, (descansosPorSemana.get(weekKey) || 0) + 1);
    }
    (isFuncionarioAprendiz(funcionario) ? validarTurnoAprendiz(label, dia, options) : validarTurnoDia(label, dia, options))
      .forEach((mensagem) => addCritica(mensagem, [dataIso]));

    if (isFolgaSemanal(dia)) {
      const totalFolgasSemana = (folgasPorSemana.get(weekKey) || 0) + 1;
      folgasPorSemana.set(weekKey, totalFolgasSemana);
      const limiteFolgasSemana = semanasExcecaoPosFerias.has(weekKey) || isSemanaFolgaExtraFimDeAno(weekKey) ? 3 : 2;
      if (totalFolgasSemana > limiteFolgasSemana) {
        addCritica(`${label}: Dia ${Number(dataIso.slice(8, 10))}: possui ${totalFolgasSemana} folgas na semana iniciada em ${weekKey}; limite permitido: ${limiteFolgasSemana}, contando domingo.`, [dataIso]);
      }
    }

    if (descanso) {
      diasTrabalhadosConsecutivos = 0;
      inicioSequencia = null;
      ultimoDiaSequencia = null;
      continue;
    }

    if (ultimoDiaSequencia && addDaysIso(ultimoDiaSequencia, 1) !== dataIso) {
      diasTrabalhadosConsecutivos = 0;
    }
    if (diasTrabalhadosConsecutivos === 0) inicioSequencia = dataIso;
    diasTrabalhadosConsecutivos += 1;
    ultimoDiaSequencia = dataIso;
    const limiteSequencia = maxDiasConsecutivos === 5
      && (getWeekKey(inicioSequencia) !== weekKey || semanasInicioParcial.has(weekKey)) ? 6 : maxDiasConsecutivos;
    if (diasTrabalhadosConsecutivos > limiteSequencia) {
      addCritica(`${label}: trabalhou ${diasTrabalhadosConsecutivos} dias consecutivos ate ${dataIso}; limite permitido no 5x2: ${limiteSequencia}.`, [dataIso]);
    }

    const horario = getHorarioDia(dia, isFuncionarioAprendiz(funcionario));
    if (ultimoTrabalho && horario.entrada !== null && ultimoTrabalho.saida !== null) {
      const diffDias = Math.round((data - ultimoTrabalho.data) / 86400000);
      const descansoMin = ((diffDias - 1) * 1440) + (1440 - ultimoTrabalho.saida) + horario.entrada;
      if (diffDias === 1 && descansoMin < 660) {
        addCritica(`${label}: interjornada menor que 11h entre ${ultimoTrabalho.dataIso} e ${dataIso}.`, [ultimoTrabalho.dataIso, dataIso]);
      }
      if (diffDias > 1 && descansoMin < 2100) {
        addCritica(`${label}: descanso apos folga menor que 35h entre ${ultimoTrabalho.dataIso} e ${dataIso}.`, [ultimoTrabalho.dataIso, dataIso]);
      }
    }

    if (options.domingo1x1 !== false && data.getDay() === 0) {
      if (ultimoDomingoTrabalhado) {
        const diffDomingos = Math.round((data - ultimoDomingoTrabalhado) / 86400000);
        if (diffDomingos === 7) {
          addCritica(`${label}: trabalhou dois domingos consecutivos (${formatDate(ultimoDomingoTrabalhado.toISOString())} e ${dataIso}).`, [formatDate(ultimoDomingoTrabalhado.toISOString()), dataIso]);
        }
      }
      ultimoDomingoTrabalhado = data;
    }

    ultimoTrabalho = {
      data,
      dataIso,
      saida: isFuncionarioAprendiz(funcionario) ? horario.saidaIntervalo : horario.saida
    };
  }

  diasPorSemana.forEach((totalDiasSemana, weekKey) => {
    if (semanasComFerias.has(weekKey) || semanasInicioParcial.has(weekKey)) return;
    const minimoDescansosSemana = Math.min(2, Math.round((Number(totalDiasSemana) || 0) * 2 / 7));
    const totalDescansosSemana = descansosPorSemana.get(weekKey) || 0;
    if (minimoDescansosSemana > 0 && totalDescansosSemana < minimoDescansosSemana) {
      addCritica(`${label}: possui ${totalDescansosSemana} descanso(s) na semana iniciada em ${weekKey}; minimo esperado no 5x2: ${minimoDescansosSemana}.`,
        Array.from({ length: 7 }, (_, index) => addDaysIso(weekKey, index)));
    }
  });

  return errors;
}

function validateEscalaPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object') {
    return ['Payload da escala invalido.'];
  }

  const errors = [];
  if (!payload.lojaId) errors.push('Loja obrigatoria.');
  if (!payload.mesRef) errors.push('Mes de referencia obrigatorio.');
  if (!Array.isArray(payload.funcionarios)) errors.push('Lista de funcionarios obrigatoria.');
  if (Array.isArray(payload.funcionarios)) {
    payload.funcionarios.forEach((funcionario) => {
      errors.push(...validarRegrasFuncionario(funcionario, null, { ...options, lojaId: payload.lojaId }));
    });
  }

  return errors;
}

function getCriticasCoberturaMinima(funcionarios = [], percentualMinimo = 60, hojeIso = formatDate(new Date().toISOString())) {
  const dias = new Map();
  funcionarios.forEach((funcionario) => {
    (funcionario.dias || []).forEach((dia) => {
      const data = formatDate(dia.data || dia.DT);
      if (!data || data < hojeIso) return;
      if (!dias.has(data)) dias.set(data, { total: 0, trabalhando: 0, fdo: 0 });
      const item = dias.get(data);
      item.total += 1;
      const programacao = String(dia.programacao || dia.PROGRAMACAO || 'TRB').toUpperCase();
      if (programacao === 'TRB') item.trabalhando += 1;
      if (isFolgaEspecial(programacao)) item.fdo += 1;
    });
  });
  return [...dias.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .filter(([, item]) => item.fdo !== item.total && item.total > 0 && (item.trabalhando / item.total) * 100 < percentualMinimo)
    .map(([data, item]) => `Cobertura minima da secao abaixo de ${percentualMinimo}% em ${data}. Trabalhando: ${item.trabalhando}/${item.total}.`);
}

function validarCriticasEscopo({ lojaId, mesRef, funcionarios, domingo6h = false, domingo1x1 = true,
  domingoAnteriorPorFuncionario = null, apenasBloqueantes = false, hojeIso = null, allowedProfiles = null, apprenticeProfiles = null, periodo = null }) {
  const funcionariosDoPeriodo = funcionarios.map((funcionario) => ({ ...funcionario,
    dias: diasNoPeriodo(funcionario.dias, periodo) }));
  const incompletos = funcionariosDoPeriodo.filter((funcionario) => !funcionario.dias.length)
    .map((funcionario) => `${funcionario.nome || funcionario.chapa || funcionario.escfuncId}: escala sem dias gerados.`);
  if (apenasBloqueantes) {
    const limite = hojeIso || new Date().toISOString().slice(0, 10);
    const bloqueantes = [...incompletos];
    for (const funcionario of funcionariosDoPeriodo.filter((item) => item.dias.length)) {
      validarRegrasFuncionario(funcionario, ({ mensagem, datas }) => {
        if (!datas?.length || datas.some((data) => data >= limite)) bloqueantes.push(mensagem);
      }, { domingo6h, domingo1x1, domingoAnteriorPorFuncionario, allowedProfiles, apprenticeProfiles, lojaId });
    }
    return bloqueantes;
  }
  return [
    ...incompletos,
    ...validateEscalaPayload({ lojaId, mesRef, funcionarios: funcionariosDoPeriodo.filter((funcionario) => funcionario.dias.length) },
      { domingo6h, domingo1x1, domingoAnteriorPorFuncionario, allowedProfiles, apprenticeProfiles, lojaId })
  ];
}

function agruparCriticasPorSubsecao({ escala, lojaId = null, domingo6h = false, domingo1x1 = true,
  domingoAnteriorPorFuncionario = null, allowedProfiles = null, apprenticeProfiles = null, periodo = null }) {
  const secoes = new Map((escala.secoes || []).map((secao) => [Number(secao.ESCSECAO_ID), secao]));
  const diasPorFuncionario = new Map();
  for (const dia of diasNoPeriodo(escala.dias, periodo)) {
    const id = Number(dia.ESCFUNC_ID);
    if (!diasPorFuncionario.has(id)) diasPorFuncionario.set(id, []);
    diasPorFuncionario.get(id).push(dia);
  }
  const grupos = new Map();
  for (const funcionario of escala.funcionarios || []) {
    const escsecaoId = Number(funcionario.ESCSECAO_ID);
    if (!secoes.has(escsecaoId)) continue;
    const escsubsecaoId = Number(funcionario.ESCSUBSECAO_ID) || null;
    const key = `${escsecaoId}:${escsubsecaoId || 'sem'}`;
    if (!grupos.has(key)) {
      grupos.set(key, {
        escsecaoId,
        escsubsecaoId,
        secao: secoes.get(escsecaoId).DESCR || `Seção ${escsecaoId}`,
        subsecao: funcionario.SUBSECAO_DESCR || (escsubsecaoId ? `Subseção ${escsubsecaoId}` : 'Sem subseção'),
        funcionarios: []
      });
    }
    grupos.get(key).funcionarios.push({
      escfuncId: Number(funcionario.ESCFUNC_ID), chapa: funcionario.CHAPA,
      nome: funcionario.NOME, funcao: funcionario.FUNCAO_DESCR,
      dtAdmiss: funcionario.DT_ADMISS, dtHrIncl: funcionario.DT_HR_INCL,
      dtTransferencia: funcionario.DT_TRANSFERENCIA,
      regimeEscala: funcionario.REGIME_ESCALA, dtAncora12x36: funcionario.DT_ANCORA_12X36,
      dias: diasPorFuncionario.get(Number(funcionario.ESCFUNC_ID)) || []
    });
  }
  return [...grupos.values()].map(({ funcionarios, ...grupo }) => {
    const criticas = [];
    const marcadores = [];
    for (const funcionario of funcionarios) {
      if (!funcionario.dias.length) {
        const mensagem = `${funcionario.nome || funcionario.chapa || funcionario.escfuncId}: escala sem dias gerados.`;
        criticas.push(mensagem);
        marcadores.push({ escfuncId: funcionario.escfuncId, datas: [], mensagem });
        continue;
      }
      criticas.push(...validarRegrasFuncionario(funcionario, ({ mensagem, datas }) => {
        marcadores.push({ escfuncId: funcionario.escfuncId, datas, mensagem });
      }, { domingo6h, domingo1x1, domingoAnteriorPorFuncionario, allowedProfiles, apprenticeProfiles, lojaId }));
    }
    return { ...grupo, criticas, marcadores };
  }).filter((grupo) => grupo.criticas.length > 0);
}

// Dias que o progresso da oficializacao exige e que nao tem escala gravada (ex.: volta de afastamento
// sem programacao). Sao eles que impedem oficializar e imprimir a secao; viram critica para a loja ver.
const MOTIVO_DIA_PENDENTE = {
  SEM_PROGRAMACAO: 'sem escala',
  FIXO_NAO_MATERIALIZADO: 'dia fixo ainda nao gravado',
  AUSENCIA_NAO_GRAVADA: 'ausencia ainda nao gravada na escala'
};

function diaMes(data) {
  const [, mes, dia] = String(data).slice(0, 10).split('-');
  return `${dia}/${mes}`;
}

function faixasDeDatas(datas) {
  const ordenadas = [...new Set(datas.map((data) => String(data).slice(0, 10)))].sort();
  const faixas = [];
  for (const data of ordenadas) {
    const ultima = faixas[faixas.length - 1];
    const seguinte = ultima && new Date(`${ultima.fim}T12:00:00Z`);
    if (seguinte) seguinte.setUTCDate(seguinte.getUTCDate() + 1);
    if (seguinte && seguinte.toISOString().slice(0, 10) === data) ultima.fim = data;
    else faixas.push({ inicio: data, fim: data });
  }
  return faixas.map(({ inicio, fim }) => (inicio === fim ? diaMes(inicio) : `${diaMes(inicio)} a ${diaMes(fim)}`));
}

function criticasDiasPendentes(diasPendentes = []) {
  const grupos = new Map();
  for (const dia of diasPendentes || []) {
    const chave = `${Number(dia.escfuncId)}|${dia.motivo || 'SEM_PROGRAMACAO'}`;
    if (!grupos.has(chave)) grupos.set(chave, { ...dia, datas: [] });
    grupos.get(chave).datas.push(String(dia.data).slice(0, 10));
  }
  return [...grupos.values()].map((grupo) => {
    const datas = [...new Set(grupo.datas)].sort();
    const motivo = MOTIVO_DIA_PENDENTE[grupo.motivo] || MOTIVO_DIA_PENDENTE.SEM_PROGRAMACAO;
    const quem = grupo.nome || grupo.chapa || grupo.escfuncId;
    return {
      escfuncId: Number(grupo.escfuncId),
      datas,
      mensagem: `${quem}: ${motivo} em ${faixasDeDatas(datas).join(', ')} (${datas.length} dia(s)). `
        + 'Enquanto faltar, a secao nao pode ser oficializada nem impressa.'
    };
  });
}

module.exports = { REGRAS_VIGENTES, isFolgaSemanal, validateEscalaPayload, validarRegrasFuncionario,
  getCriticasCoberturaMinima, validarCriticasEscopo, agruparCriticasPorSubsecao, criticasDiasPendentes,
  timeToMinutes, minutesToTime };
