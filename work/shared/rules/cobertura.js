// Cobertura por secao x dia x faixa horaria (escopo v2, secoes 3.3 e 3.6). Regra pura, usada pelo
// servidor (GET /api/v2/cobertura) e pela tela. Sem dados de vendas, a necessidade e o minimo cadastrado.
//
// - Conta so TRB que nao esteja coberto por ausencia do RM (ferias/afastamento projetados na leitura).
//   Folga, FDO, FDX, folga fixa e ausencia ficam fora.
// - "Escalados" numa faixa e o pior momento dela: o menor numero de pessoas presentes ao mesmo tempo,
//   descontado o intervalo de refeicao.
// - Trecho de turno que passa da meia-noite nao e contado no dia seguinte (as faixas comecam de manha).
const { unfoldShiftMinutes, isAbsentSecondPeriod } = require('./shiftValidation');

const DIAS_SEMANA = ['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab', 'Dom'];

function pick(row, ...keys) {
  for (const key of keys) if (row?.[key] !== undefined) return row[key];
  return undefined;
}

function isoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : null;
}

// 1 = segunda ... 7 = domingo.
function diaSemana(data) {
  const dia = new Date(`${data}T12:00:00Z`).getUTCDay();
  return dia === 0 ? 7 : dia;
}

// "302.02.006" -> "02.006"; o mesmo criterio das regras de secao por codigo (sufixo grupo.secao).
function codSecaoBase(codSecao) {
  const partes = String(codSecao || '').trim().split('.').filter(Boolean);
  return partes.length >= 2 ? partes.slice(-2).join('.') : partes.join('.');
}

function minutos(valor) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(valor || ''));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

// Intervalos de presenca do dia, em minutos desde 00:00 (podem passar de 1440).
function intervalosPresenca(dia) {
  if (String(pick(dia, 'PROGRAMACAO', 'programacao') || '').toUpperCase() !== 'TRB') return [];
  if (Number(pick(dia, 'AUSENCIA_OBRIGATORIA', 'ausenciaObrigatoria') || 0) === 1) return [];
  const ent1 = pick(dia, 'HR_ENT1', 'hrEnt1');
  const sai1 = pick(dia, 'HR_SAI1', 'hrSai1');
  const ent2 = pick(dia, 'HR_ENT2', 'hrEnt2');
  const sai2 = pick(dia, 'HR_SAI2', 'hrSai2');
  if (isAbsentSecondPeriod(ent2, sai2)) {
    const inicio = minutos(ent1);
    let fim = minutos(sai1);
    if (inicio === null || fim === null) return [];
    if (fim <= inicio) fim += 1440;
    return [[inicio, fim]];
  }
  const linha = unfoldShiftMinutes([ent1, sai1, ent2, sai2]);
  return linha ? [[linha[0], linha[1]], [linha[2], linha[3]]] : [];
}

// Menor numero de pessoas presentes ao mesmo tempo em [inicio, fim).
function presencaMinima(pessoas, inicio, fim) {
  const cortes = new Set([inicio]);
  for (const intervalos of pessoas) {
    for (const [a, b] of intervalos) {
      if (a > inicio && a < fim) cortes.add(a);
      if (b > inicio && b < fim) cortes.add(b);
    }
  }
  const pontos = [...cortes].sort((a, b) => a - b);
  let menor = Infinity;
  pontos.forEach((ponto, index) => {
    const proximo = pontos[index + 1] ?? fim;
    const meio = (ponto + proximo) / 2;
    const presentes = pessoas.filter((intervalos) => intervalos.some(([a, b]) => a <= meio && b > meio)).length;
    menor = Math.min(menor, presentes);
  });
  return menor === Infinity ? 0 : menor;
}

// EXCESSO: acima da necessidade numa faixa de movimento baixo (indice 1-2), so quando ha vendas.
function estadoFaixa(escalados, minimo, indiceMovimento = null) {
  if (minimo === null || minimo === undefined) return 'SEM_MINIMO';
  if (escalados < minimo) return 'FURO';
  if (escalados === minimo) return 'COBERTO';
  return indiceMovimento !== null && indiceMovimento !== undefined && indiceMovimento <= 2 ? 'EXCESSO' : 'ACIMA';
}

// Pior faixa do dia: a de maior falta (escalados - minimo); sem minimo, a de menos gente.
function piorFaixa(faixas) {
  const comMinimo = faixas.filter((faixa) => faixa.minimo !== null);
  const candidatas = comMinimo.length ? comMinimo : faixas;
  const chave = (faixa) => (comMinimo.length ? faixa.escalados - faixa.minimo : faixa.escalados);
  return candidatas.reduce((pior, faixa) => (pior === null || chave(faixa) < chave(pior) ? faixa : pior), null);
}

function indiceMinimos(minimos) {
  const indice = new Map();
  for (const item of minimos || []) {
    const chave = [codSecaoBase(pick(item, 'COD_SECAO_BASE', 'codSecaoBase')), Number(pick(item, 'DIA_SEMANA', 'diaSemana')),
      Number(pick(item, 'HORA_INI', 'horaIni')), Number(pick(item, 'HORA_FIM', 'horaFim'))].join('|');
    indice.set(chave, Number(pick(item, 'QTDE_MIN', 'qtdeMin')));
  }
  return indice;
}

// Necessidade da faixa = maior entre o minimo cadastrado e o que o movimento pede (pessoas por meta).
function calcularDia(pessoas, contagem, faixas, minimoDe, necessidadeDe = () => null) {
  const detalhes = faixas.map(([horaIni, horaFim]) => {
    const escalados = presencaMinima(pessoas, horaIni * 60, horaFim * 60);
    const minimoCadastrado = minimoDe(horaIni, horaFim);
    const vendas = necessidadeDe(horaIni, horaFim);
    const necessidadeVendas = vendas?.pessoas ?? null;
    const valores = [minimoCadastrado, necessidadeVendas].filter((valor) => valor !== null && valor !== undefined);
    const minimo = valores.length ? Math.max(...valores) : null;
    return { horaIni, horaFim, escalados, minimo, minimoCadastrado, necessidadeVendas,
      estado: estadoFaixa(escalados, minimo, necessidadeVendas !== null ? vendas?.indice ?? null : null) };
  });
  const pior = piorFaixa(detalhes);
  return {
    faixas: detalhes,
    escalados: pior ? pior.escalados : 0,
    minimo: pior ? pior.minimo : null,
    faixaCritica: pior ? [pior.horaIni, pior.horaFim] : null,
    estado: detalhes.some((faixa) => faixa.estado === 'FURO') ? 'FURO'
      : detalhes.every((faixa) => faixa.estado === 'SEM_MINIMO') ? 'SEM_MINIMO'
        : detalhes.some((faixa) => faixa.estado === 'EXCESSO') ? 'EXCESSO'
          : detalhes.some((faixa) => faixa.estado === 'ACIMA') ? 'ACIMA' : 'COBERTO',
    ...contagem
  };
}

// necessidades: [{ COD_SECAO_BASE, data, horaIni, horaFim, pessoas, indice }] vindas das vendas (opcional).
function calcularCobertura({ dias = [], secoes = [], datas = [], faixas = [], minimos = [], necessidades = [] } = {}) {
  const indice = indiceMinimos(minimos);
  const indiceNecessidades = new Map((necessidades || []).map((item) => [[codSecaoBase(pick(item, 'COD_SECAO_BASE', 'codSecaoBase')),
    isoDate(item.data), Number(item.horaIni), Number(item.horaFim)].join('|'), item]));
  const datasPeriodo = [...new Set(datas.map(isoDate).filter(Boolean))].sort();
  const porSecaoDia = new Map();
  for (const dia of dias) {
    const data = isoDate(pick(dia, 'DT', 'dt'));
    const secaoId = Number(pick(dia, 'ESCSECAO_ID', 'escsecaoId'));
    if (!data || !secaoId) continue;
    const chave = `${secaoId}|${data}`;
    if (!porSecaoDia.has(chave)) porSecaoDia.set(chave, new Map());
    porSecaoDia.get(chave).set(String(pick(dia, 'ESCFUNC_ID', 'escfuncId')), dia);
  }

  const contar = (linhas) => {
    const contagem = { trabalhando: 0, folga: 0, ausentes: 0 };
    for (const dia of linhas) {
      if (Number(pick(dia, 'AUSENCIA_OBRIGATORIA', 'ausenciaObrigatoria') || 0) === 1) contagem.ausentes += 1;
      else if (String(pick(dia, 'PROGRAMACAO', 'programacao') || '').toUpperCase() === 'TRB') contagem.trabalhando += 1;
      else contagem.folga += 1;
    }
    return contagem;
  };

  const resultadoSecoes = secoes.map((secao) => {
    const secaoId = Number(pick(secao, 'ESCSECAO_ID', 'escsecaoId'));
    const base = codSecaoBase(pick(secao, 'COD_SECAO', 'codSecao'));
    const porDia = {};
    let diasComFuro = 0;
    let faixasComFuro = 0;
    for (const data of datasPeriodo) {
      const linhas = [...(porSecaoDia.get(`${secaoId}|${data}`)?.values() || [])];
      const semana = diaSemana(data);
      const minimoDe = (horaIni, horaFim) => {
        const valor = indice.get([base, semana, horaIni, horaFim].join('|'));
        return valor === undefined ? null : valor;
      };
      const necessidadeDe = (horaIni, horaFim) => indiceNecessidades.get([base, data, horaIni, horaFim].join('|')) || null;
      const resultado = calcularDia(linhas.map(intervalosPresenca), contar(linhas), faixas, minimoDe, necessidadeDe);
      porDia[data] = resultado;
      if (resultado.estado === 'FURO') diasComFuro += 1;
      faixasComFuro += resultado.faixas.filter((faixa) => faixa.estado === 'FURO').length;
    }
    return {
      ESCSECAO_ID: secaoId,
      COD_SECAO: pick(secao, 'COD_SECAO', 'codSecao') || null,
      COD_SECAO_BASE: base,
      DESCR: pick(secao, 'DESCR', 'descr') || null,
      dias: porDia,
      resumo: { diasComFuro, faixasComFuro, temMinimo: [...indice.keys()].some((chave) => chave.startsWith(`${base}|`))
        || [...indiceNecessidades.keys()].some((chave) => chave.startsWith(`${base}|`)) }
    };
  });

  const totalDias = {};
  for (const data of datasPeriodo) {
    const pessoas = [];
    const linhas = [];
    for (const secao of resultadoSecoes) {
      const doDia = [...(porSecaoDia.get(`${secao.ESCSECAO_ID}|${data}`)?.values() || [])];
      linhas.push(...doDia);
      pessoas.push(...doDia.map(intervalosPresenca));
    }
    const minimoDe = (horaIni, horaFim) => {
      const valores = resultadoSecoes
        .map((secao) => secao.dias[data].faixas.find((faixa) => faixa.horaIni === horaIni && faixa.horaFim === horaFim)?.minimo)
        .filter((valor) => valor !== null && valor !== undefined);
      return valores.length ? valores.reduce((soma, valor) => soma + valor, 0) : null;
    };
    totalDias[data] = calcularDia(pessoas, contar(linhas), faixas, minimoDe);
  }

  return {
    datas: datasPeriodo.map((data) => ({ data, diaSemana: diaSemana(data), rotulo: DIAS_SEMANA[diaSemana(data)] })),
    faixas: faixas.map(([horaIni, horaFim]) => ({ horaIni, horaFim })),
    secoes: resultadoSecoes,
    total: { dias: totalDias }
  };
}

module.exports = {
  DIAS_SEMANA, calcularCobertura, codSecaoBase, diaSemana, intervalosPresenca, presencaMinima, estadoFaixa
};
