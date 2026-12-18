const { getOperationalPeriodIso } = require('./operationalPeriod');

function datePartsSaoPaulo(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return { year: value('year'), month: value('month'), day: value('day') };
}

function currentMonth(now = new Date()) {
  const { year, month } = datePartsSaoPaulo(now);
  return `${year}-${month}`;
}

function todayIsoSaoPaulo(now = new Date()) {
  const { year, month, day } = datePartsSaoPaulo(now);
  return `${year}-${month}-${day}`;
}

// A competencia segue em andamento ate o fim do periodo operacional, que pode
// passar da virada do mes (ex.: dezembro/2026 vai ate 03/01/2027).
function isCompetenciaEmAndamento(mesRef, now = new Date()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(String(mesRef || '').slice(0, 10))) return false;
  return getOperationalPeriodIso(String(mesRef).slice(0, 10)).fim >= todayIsoSaoPaulo(now);
}

function isEditableMonth(mesRef, now = new Date()) {
  return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(String(mesRef || ''))
    && (String(mesRef).slice(0, 7) >= currentMonth(now) || isCompetenciaEmAndamento(mesRef, now));
}

module.exports = { currentMonth, todayIsoSaoPaulo, isCompetenciaEmAndamento, isEditableMonth };
