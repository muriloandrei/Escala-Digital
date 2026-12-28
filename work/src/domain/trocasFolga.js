const { isFolgaSemanal } = require('../../shared/rules/escalaRules');
const { isFolgaEspecial } = require('../../shared/rules/shiftValidation');

// Retificacao = troca de folga entre duas oficializacoes seguidas do funcionario na competencia: uma folga
// semanal saiu do dia X (que virou trabalho) e entrou no dia Y (que era trabalho). Conta uma vez por par
// X -> Y. Folga incluida sem outra retirada tambem conta (trocou um dia trabalhado por folga), com retirada = null.
// Edicoes intermediarias, trocas so de horario e folga so retirada nao contam.
// FDO e FDX valem como dia trabalhado, igual ao RM.

function isTrabalho(dia) {
  const programacao = String(dia?.programacao || 'TRB').trim().toUpperCase();
  return programacao === 'TRB' || isFolgaEspecial(programacao);
}

// Segunda-feira da semana da data.
function semanaDe(data) {
  const date = new Date(`${data}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

// Dias: [{ data, programacao, ... }]. So compara datas presentes nas duas revisoes.
function trocasEntreRevisoes(diasAnteriores = [], diasNovos = []) {
  const anteriores = new Map(diasAnteriores.map((dia) => [dia.data, dia]));
  const retiradas = [];
  const incluidas = [];
  for (const novo of [...diasNovos].sort((a, b) => a.data.localeCompare(b.data))) {
    const anterior = anteriores.get(novo.data);
    if (!anterior) continue;
    if (isFolgaSemanal(anterior) && isTrabalho(novo)) retiradas.push({ data: novo.data, anterior, novo });
    else if (isTrabalho(anterior) && isFolgaSemanal(novo)) incluidas.push({ data: novo.data, anterior, novo });
  }
  // Primeiro casa folgas da mesma semana; o que sobrar casa em ordem de data.
  const trocas = [];
  const semPar = [];
  for (const retirada of retiradas) {
    const indice = incluidas.findIndex((item) => semanaDe(item.data) === semanaDe(retirada.data));
    if (indice < 0) semPar.push(retirada);
    else trocas.push({ retirada, incluida: incluidas.splice(indice, 1)[0] });
  }
  for (const retirada of semPar) {
    if (!incluidas.length) break;
    trocas.push({ retirada, incluida: incluidas.shift() });
  }
  trocas.push(...incluidas.map((incluida) => ({ retirada: null, incluida })));
  const dataDaTroca = (troca) => (troca.retirada || troca.incluida).data;
  return trocas.sort((a, b) => dataDaTroca(a).localeCompare(dataDaTroca(b)));
}

module.exports = { trocasEntreRevisoes };
