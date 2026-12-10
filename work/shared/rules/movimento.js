// Movimento de vendas da loja (escopo v2, secoes 3.2 a 3.4). Regra pura, usada pelo servidor e pela tela.
//
// - Perfil: media por dia da semana x hora das ultimas N semanas (padrao 8) antes do inicio da competencia.
//   A media divide so pelas semanas em que aquele dia da semana tem dado carregado (dia sem carga nao vira zero).
// - Projecao da competencia: perfil do dia da semana x fator da data especial (1 quando nao ha).
// - Indice 1 a 5: posicao entre o menor e o maior valor do proprio periodo (dia pelo total de cupons; faixa
//   pelos cupons por hora, para comparar faixas de tamanhos diferentes). 1 = mais fraco, 5 = pico. Escala
//   proporcional ao pico jogava quase todos os dias de supermercado (80% do pico ou mais) no 5.
// - Ano anterior: o mesmo dia da semana 364 dias antes.
// So dados agregados; valores (itens e R$) so saem quando pedidos (permissao vendas-valor).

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

function somarDias(data, dias) {
  const date = new Date(`${data}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dias);
  return date.toISOString().slice(0, 10);
}

function numero(valor) {
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function linhaNormalizada(row) {
  const data = isoDate(row?.data ?? row?.DATA);
  const hora = Number(row?.hora ?? row?.HORA);
  if (!data || !Number.isInteger(hora) || hora < 0 || hora > 23) return null;
  return { data, hora, cupons: numero(row?.cupons ?? row?.QTDE_CUPONS),
    itens: numero(row?.itens ?? row?.QTDE_ITENS), valor: numero(row?.valor ?? row?.VALOR_VENDA) };
}

function percentil(valores, p) {
  if (!valores.length) return 0;
  const ordenados = [...valores].sort((a, b) => a - b);
  const posicao = (ordenados.length - 1) * p;
  const base = Math.floor(posicao);
  const resto = posicao - base;
  return ordenados[base] + (ordenados[base + 1] !== undefined ? resto * (ordenados[base + 1] - ordenados[base]) : 0);
}

function arredondar(valor, casas = 1) {
  const fator = 10 ** casas;
  return Math.round(valor * fator) / fator;
}

// Perfil por dia da semana x hora a partir das linhas carregadas, olhando as `semanas` antes de `ate` (exclusivo).
function perfilSemanal(linhas = [], { ate, semanas = 8 } = {}) {
  const fim = isoDate(ate);
  if (!fim) throw new Error('perfilSemanal: informe a data limite (ate).');
  const inicio = somarDias(fim, -7 * semanas);
  const porData = new Map();
  for (const bruta of linhas) {
    const linha = linhaNormalizada(bruta);
    if (!linha || linha.data < inicio || linha.data >= fim) continue;
    if (!porData.has(linha.data)) porData.set(linha.data, new Map());
    const horas = porData.get(linha.data);
    const atual = horas.get(linha.hora) || { cupons: 0, itens: 0, valor: 0 };
    horas.set(linha.hora, { cupons: atual.cupons + linha.cupons, itens: atual.itens + linha.itens,
      valor: atual.valor + linha.valor });
  }
  // Datas com dado por dia da semana: a media divide por elas.
  const datasPorDia = new Map();
  for (const data of porData.keys()) {
    const dia = diaSemana(data);
    if (!datasPorDia.has(dia)) datasPorDia.set(dia, []);
    datasPorDia.get(dia).push(data);
  }
  const porDiaHora = {};
  for (const [dia, datas] of datasPorDia) {
    for (let hora = 0; hora < 24; hora += 1) {
      const valores = datas.map((data) => porData.get(data).get(hora) || { cupons: 0, itens: 0, valor: 0 });
      const cupons = valores.map((item) => item.cupons);
      const soma = (campo) => valores.reduce((total, item) => total + item[campo], 0);
      if (!soma('cupons') && !soma('itens') && !soma('valor')) continue;
      porDiaHora[`${dia}|${hora}`] = {
        cupons: arredondar(soma('cupons') / datas.length), p80: arredondar(percentil(cupons, 0.8)),
        itens: arredondar(soma('itens') / datas.length), valor: arredondar(soma('valor') / datas.length, 2)
      };
    }
  }
  return { inicio, fim, semanas, diasComDados: porData.size, porDiaHora };
}

function indiceRelativo(valor, minimo, maximo) {
  // Sem movimento projetado (loja fechada ou dia da semana sem carga) nao tem indice.
  if (!(maximo > 0) || !(valor > 0)) return null;
  if (!(maximo > minimo)) return 3;
  return Math.min(5, Math.max(1, 1 + Math.round((4 * (valor - minimo)) / (maximo - minimo))));
}

function indiceDatasEspeciais(datasEspeciais = []) {
  const porData = new Map();
  for (const item of datasEspeciais) {
    const data = isoDate(item?.data ?? item?.DATA);
    if (!data || Number(item?.ativo ?? item?.ATIVO ?? 1) === 0) continue;
    const fator = Number(item?.fator ?? item?.FATOR ?? 1);
    const atual = porData.get(data);
    const especial = { tipo: String(item?.tipo ?? item?.TIPO ?? 'OUTRO'), descr: item?.descr ?? item?.DESCR ?? null,
      fator: Number.isFinite(fator) && fator > 0 ? fator : 1, loja: item?.loja ?? item?.LOJA ?? null };
    // Data especial da loja vence a geral (loja nula); entre iguais, o maior fator.
    if (!atual || (atual.loja === null && especial.loja !== null)
      || ((atual.loja === null) === (especial.loja === null) && especial.fator > atual.fator)) porData.set(data, especial);
  }
  return porData;
}

// Projecao por dia e faixa da competencia. `anoAnterior` sao linhas brutas do mesmo periodo menos 364 dias.
function projetarMovimento({ datas = [], faixas = [], perfil, anoAnterior = [], datasEspeciais = [], feriados = [],
  incluirValores = false } = {}) {
  const datasPeriodo = [...new Set(datas.map(isoDate).filter(Boolean))].sort();
  const especiais = indiceDatasEspeciais(datasEspeciais);
  const feriadosPorData = new Map(feriados.map((item) => [isoDate(item?.data ?? item), item?.nome || item?.descr || 'Feriado']));
  const anterior = new Map();
  for (const bruta of anoAnterior) {
    const linha = linhaNormalizada(bruta);
    if (!linha) continue;
    anterior.set(linha.data, (anterior.get(linha.data) || 0) + linha.cupons);
  }
  const semDados = !perfil || !Object.keys(perfil.porDiaHora || {}).length;
  const dias = datasPeriodo.map((data) => {
    const dia = diaSemana(data);
    const especial = especiais.get(data) || null;
    const fator = especial?.fator || 1;
    const hora = (h) => perfil?.porDiaHora?.[`${dia}|${h}`] || { cupons: 0, itens: 0, valor: 0 };
    const somaHoras = (ini, fim, campo) => {
      let total = 0;
      for (let h = ini; h < fim; h += 1) total += hora(h)[campo] * fator;
      return total;
    };
    const picoHoras = (ini, fim) => {
      let pico = 0;
      for (let h = ini; h < fim; h += 1) pico = Math.max(pico, hora(h).cupons * fator);
      return arredondar(pico);
    };
    const faixasDia = faixas.map(([horaIni, horaFim]) => ({ horaIni, horaFim,
      cupons: arredondar(somaHoras(horaIni, horaFim, 'cupons')), picoHora: picoHoras(horaIni, horaFim),
      ...(incluirValores ? { itens: arredondar(somaHoras(horaIni, horaFim, 'itens')),
        valor: arredondar(somaHoras(horaIni, horaFim, 'valor'), 2) } : {}) }));
    const dataAnterior = somarDias(data, -364);
    return {
      data, diaSemana: dia, fator, especial: especial ? { tipo: especial.tipo, descr: especial.descr } : null,
      feriado: feriadosPorData.get(data) || null,
      cupons: arredondar(somaHoras(0, 24, 'cupons')),
      ...(incluirValores ? { itens: arredondar(somaHoras(0, 24, 'itens')), valor: arredondar(somaHoras(0, 24, 'valor'), 2) } : {}),
      anoAnterior: anterior.has(dataAnterior) ? { data: dataAnterior, cupons: arredondar(anterior.get(dataAnterior)) } : null,
      faixas: faixasDia
    };
  });
  // Extremos so entre valores com movimento (dia ou faixa sem venda fica sem indice).
  const extremos = (valores) => {
    const positivos = valores.filter((valor) => valor > 0);
    return positivos.length ? [Math.min(...positivos), Math.max(...positivos)] : [0, 0];
  };
  const [minDia, maxDia] = extremos(dias.map((dia) => dia.cupons));
  const taxa = (faixa) => faixa.cupons / Math.max(1, faixa.horaFim - faixa.horaIni);
  const [minFaixa, maxFaixa] = extremos(dias.flatMap((dia) => dia.faixas.map(taxa)));
  for (const dia of dias) {
    dia.indice = semDados ? null : indiceRelativo(dia.cupons, minDia, maxDia);
    // Variacao sobre o mesmo dia da semana do ano anterior (%), que o lider tambem ve.
    if (dia.anoAnterior) dia.anoAnterior.variacao = dia.anoAnterior.cupons
      ? Math.round(((dia.cupons - dia.anoAnterior.cupons) / dia.anoAnterior.cupons) * 100) : null;
    for (const faixa of dia.faixas) faixa.indice = semDados ? null : indiceRelativo(taxa(faixa), minFaixa, maxFaixa);
    // O indice e o que o lider ve; sem a permissao de valores, cupons absolutos tambem nao saem.
    if (!incluirValores) {
      delete dia.cupons;
      if (dia.anoAnterior) delete dia.anoAnterior.cupons;
      for (const faixa of dia.faixas) { delete faixa.cupons; delete faixa.picoHora; }
    }
  }
  return { semDados, semanasPerfil: perfil?.semanas || 0, diasComDados: perfil?.diasComDados || 0, dias };
}

// Pessoas que o movimento pede: pico de cupons por hora da faixa / meta por pessoa (arredonda para cima).
function necessidadePorMeta(picoHora, meta) {
  const pico = Number(picoHora);
  const valor = Number(meta);
  if (!(pico > 0) || !(valor > 0)) return null;
  return Math.ceil(pico / valor);
}

function mediana(valores) {
  return valores.length ? percentil(valores, 0.5) : null;
}

// Produtividade real (cupons por pessoa por hora): para cada data x hora com venda e gente presente,
// cupons da hora / pessoas presentes no meio da hora. Por faixa e no geral: mediana e percentil 75.
// A meta sugerida e a mediana geral: o ritmo que a equipe ja sustenta.
function produtividadeObservada({ vendas = [], presencas = {}, faixas = [] } = {}) {
  const amostras = [];
  for (const bruta of vendas) {
    const linha = linhaNormalizada(bruta);
    if (!linha || !(linha.cupons > 0)) continue;
    const pessoas = Number(presencas[`${linha.data}|${linha.hora}`] || 0);
    if (!(pessoas > 0)) continue;
    amostras.push({ hora: linha.hora, diaSemana: diaSemana(linha.data), taxa: linha.cupons / pessoas });
  }
  const resumo = (lista) => ({ horas: lista.length,
    mediana: lista.length ? arredondar(mediana(lista.map((item) => item.taxa))) : null,
    p75: lista.length ? arredondar(percentil(lista.map((item) => item.taxa), 0.75)) : null });
  const geral = resumo(amostras);
  return {
    ...geral,
    metaSugerida: geral.mediana ? Math.max(1, Math.round(geral.mediana)) : null,
    porFaixa: faixas.map(([horaIni, horaFim]) => ({ horaIni, horaFim,
      ...resumo(amostras.filter((item) => item.hora >= horaIni && item.hora < horaFim)) }))
  };
}

// Minimo sugerido por dia da semana x faixa: pico medio por hora do perfil / meta (para o gestor aceitar ou ajustar).
function sugerirMinimos({ perfil, faixas = [], meta } = {}) {
  const itens = [];
  for (let dia = 1; dia <= 7; dia += 1) {
    for (const [horaIni, horaFim] of faixas) {
      let pico = 0;
      for (let h = horaIni; h < horaFim; h += 1) pico = Math.max(pico, perfil?.porDiaHora?.[`${dia}|${h}`]?.cupons || 0);
      itens.push({ diaSemana: dia, horaIni, horaFim, qtdeMin: necessidadePorMeta(pico, meta) });
    }
  }
  return itens;
}

module.exports = { perfilSemanal, projetarMovimento, indiceRelativo, diaSemana, somarDias, necessidadePorMeta,
  produtividadeObservada, sugerirMinimos };
