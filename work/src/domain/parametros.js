// Parametros de regra com vigencia por competencia (escopo v2, item S1).
// O valor vem de SGN_ESC_PARAM_VIGENCIA quando houver linha aplicavel; senao vale o padrao abaixo,
// que reproduz o comportamento anterior a tabela. Sem a tabela, nada muda.
// Precedencia: secao > loja > geral; no mesmo nivel, a vigencia que comeca mais tarde.

const INICIO = '2000-01-01';

const CATALOGO = Object.freeze({
  JORNADA_PADRAO_MINUTOS: {
    tipo: 'inteiro', min: 60, max: 720, publico: true,
    descricao: 'Jornada diaria padrao (minutos) para dia novo sem horario cadastrado e para a conversao da jornada cheia.',
    padrao: [{ mesIni: INICIO, valor: '528' }, { mesIni: '2026-12-01', valor: '504' }]
  },
  GERENCIA_APRENDIZ_LOJAS: {
    tipo: 'faixas',
    descricao: 'Lojas (faixas) em que a Gerencia (01.001) entra na escala para aprendizes.',
    padrao: [{ mesIni: INICIO, valor: '400-499,700-799' }]
  },
  DOMINGO_ANTERIOR_HABILITADO: {
    tipo: 'booleano',
    descricao: 'Considera o domingo anterior ao inicio da competencia (gravado na competencia anterior) nas regras de domingo.',
    padrao: [{ mesIni: INICIO, valor: 'N' }, { mesIni: '2026-12-01', valor: 'S' }]
  },
  FIXOS_MATERIALIZACAO_HABILITADA: {
    tipo: 'booleano',
    descricao: 'Grava os dias fixos do proximo mes ao liberar a escala mensal.',
    padrao: [{ mesIni: INICIO, valor: 'N' }, { mesIni: '2026-12-01', valor: 'S' }]
  },
  COBERTURA_MODO: {
    tipo: 'opcao', opcoes: ['AVISO', 'BLOQUEIO'],
    descricao: 'AVISO so alerta; BLOQUEIO trata cobertura abaixo do minimo como critica bloqueante.',
    padrao: [{ mesIni: INICIO, valor: 'AVISO' }]
  },
  COBERTURA_FAIXAS: {
    tipo: 'faixasHorarias', publico: true,
    descricao: 'Faixas horarias da cobertura (HH-HH, separadas por virgula), por loja ou geral.',
    padrao: [{ mesIni: INICIO, valor: '06-09,09-12,12-15,15-18,18-22' }]
  },
  COBERTURA_MIN_PERCENTUAL: {
    tipo: 'inteiro', min: 0, max: 100, opcional: true,
    descricao: 'Cobertura minima exigida em relacao a necessidade, quando o modo for BLOQUEIO.',
    padrao: []
  }
});

let registros = [];

function normalizarMes(valor) {
  const texto = valor instanceof Date ? valor.toISOString().slice(0, 10) : String(valor || '').trim();
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?/.exec(texto);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return null;
  return `${match[1]}-${match[2]}-01`;
}

function converter(nome, bruto) {
  const definicao = CATALOGO[nome];
  const texto = String(bruto ?? '').trim();
  if (!definicao) throw new Error(`Parametro desconhecido: ${nome}.`);
  if (definicao.tipo === 'inteiro') {
    if (!/^\d{1,6}$/.test(texto)) throw new Error(`${nome}: valor inteiro invalido.`);
    const numero = Number(texto);
    if (numero < definicao.min || numero > definicao.max) throw new Error(`${nome}: fora de ${definicao.min}..${definicao.max}.`);
    return numero;
  }
  if (definicao.tipo === 'booleano') {
    if (!['S', 'N'].includes(texto.toUpperCase())) throw new Error(`${nome}: use S ou N.`);
    return texto.toUpperCase() === 'S';
  }
  if (definicao.tipo === 'opcao') {
    if (!definicao.opcoes.includes(texto.toUpperCase())) throw new Error(`${nome}: use ${definicao.opcoes.join(' ou ')}.`);
    return texto.toUpperCase();
  }
  if (definicao.tipo === 'faixas') {
    if (!texto) return [];
    return texto.split(',').map((parte) => {
      const match = /^\s*(\d{1,6})(?:\s*-\s*(\d{1,6}))?\s*$/.exec(parte);
      if (!match) throw new Error(`${nome}: faixa invalida "${parte}".`);
      const inicio = Number(match[1]);
      const fim = Number(match[2] ?? match[1]);
      if (fim < inicio) throw new Error(`${nome}: faixa invertida "${parte}".`);
      return [inicio, fim];
    });
  }
  if (definicao.tipo === 'faixasHorarias') {
    const faixas = texto.split(',').map((parte) => {
      const match = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(parte);
      if (!match) throw new Error(`${nome}: faixa horaria invalida "${parte}".`);
      const inicio = Number(match[1]);
      const fim = Number(match[2]);
      if (inicio > 23 || fim > 24 || fim <= inicio) throw new Error(`${nome}: faixa horaria fora de 0-24 "${parte}".`);
      return [inicio, fim];
    }).sort((a, b) => a[0] - b[0]);
    if (faixas.some((faixa, index) => index > 0 && faixa[0] < faixas[index - 1][1])) {
      throw new Error(`${nome}: faixas horarias sobrepostas.`);
    }
    return faixas;
  }
  throw new Error(`${nome}: tipo sem conversao.`);
}

function normalizarRegistro(row) {
  const pick = (...keys) => keys.map((key) => row?.[key]).find((value) => value !== undefined);
  const nome = String(pick('PARAMETRO', 'parametro') || '').trim().toUpperCase();
  const loja = pick('LOJA', 'loja');
  const secao = pick('ESCSECAO_ID', 'escsecao_id', 'escsecaoId');
  const mesFim = pick('MES_FIM', 'mes_fim', 'mesFim');
  return {
    parametro: nome,
    loja: loja === null || loja === undefined ? null : Number(loja),
    escsecaoId: secao === null || secao === undefined ? null : Number(secao),
    mesIni: normalizarMes(pick('MES_INI', 'mes_ini', 'mesIni')),
    mesFim: mesFim === null || mesFim === undefined ? null : normalizarMes(mesFim),
    valor: pick('VALOR', 'valor')
  };
}

// Mantem so as linhas validas; devolve as recusadas para log.
function definirRegistros(rows) {
  const aceitos = [];
  const recusados = [];
  for (const row of rows || []) {
    const registro = normalizarRegistro(row);
    try {
      if (!CATALOGO[registro.parametro]) throw new Error(`Parametro desconhecido: ${registro.parametro}.`);
      if (!registro.mesIni) throw new Error(`${registro.parametro}: MES_INI invalido.`);
      if (registro.mesFim && registro.mesFim < registro.mesIni) throw new Error(`${registro.parametro}: MES_FIM antes de MES_INI.`);
      converter(registro.parametro, registro.valor);
      aceitos.push(registro);
    } catch (error) {
      recusados.push({ ...registro, erro: error.message });
    }
  }
  registros = aceitos;
  return { aceitos: aceitos.length, recusados };
}

function aplicavel(registro, { mes, lojaId, escsecaoId }) {
  if (registro.mesIni > mes || (registro.mesFim && registro.mesFim < mes)) return false;
  if (registro.loja !== null && registro.loja !== Number(lojaId)) return false;
  if (registro.escsecaoId !== null && registro.escsecaoId !== Number(escsecaoId)) return false;
  return true;
}

function nivel(registro) {
  return (registro.escsecaoId !== null ? 2 : 0) + (registro.loja !== null ? 1 : 0);
}

function escolher(candidatos) {
  return [...candidatos].sort((a, b) => nivel(b) - nivel(a) || (a.mesIni < b.mesIni ? 1 : a.mesIni > b.mesIni ? -1 : 0))[0] || null;
}

function resolver(nome, { mesRef, lojaId = null, escsecaoId = null } = {}) {
  const definicao = CATALOGO[nome];
  if (!definicao) throw new Error(`Parametro desconhecido: ${nome}.`);
  const mes = normalizarMes(mesRef);
  if (!mes) throw new Error(`${nome}: competencia invalida.`);
  const contexto = { mes, lojaId, escsecaoId };
  const daTabela = escolher(registros.filter((registro) => registro.parametro === nome && aplicavel(registro, contexto)));
  if (daTabela) return { valor: converter(nome, daTabela.valor), origem: 'TABELA', registro: daTabela };
  const padrao = escolher(definicao.padrao
    .map((item) => ({ parametro: nome, loja: null, escsecaoId: null, mesFim: null, ...item }))
    .filter((registro) => aplicavel(registro, contexto)));
  if (padrao) return { valor: converter(nome, padrao.valor), origem: 'PADRAO', registro: padrao };
  return { valor: null, origem: 'PADRAO', registro: null };
}

function valor(nome, contexto) {
  return resolver(nome, contexto).valor;
}

// Faixas sao globais (sem competencia na regra de secao): usa a vigencia do mes corrente.
function mesCorrente() {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-01`;
}

function faixas(nome, { mesRef = mesCorrente(), lojaId = null } = {}) {
  return valor(nome, { mesRef, lojaId }) || [];
}

function lojaNasFaixas(nome, lojaId, contexto = {}) {
  const loja = Number(lojaId);
  return Number.isFinite(loja) && faixas(nome, contexto).some(([inicio, fim]) => loja >= inicio && loja <= fim);
}

// Os limites sao inteiros validados em converter(), entao podem entrar no SQL sem bind.
function faixasSql(nome, lojaSql, contexto = {}) {
  const lista = faixas(nome, contexto);
  if (!lista.length) return '1 = 0';
  return `(${lista.map(([inicio, fim]) => `${lojaSql} between ${Number(inicio)} and ${Number(fim)}`).join(' or ')})`;
}

function descreverFaixas(nome, contexto = {}) {
  const lista = faixas(nome, contexto);
  if (!lista.length) return 'nenhuma loja';
  return lista.map(([inicio, fim]) => (inicio === fim ? String(inicio) : `${inicio}–${fim}`)).join(' e ');
}

// Vigencias gerais de um parametro publico, para a interface resolver por competencia.
function vigenciasPublicas() {
  const resultado = {};
  for (const [nome, definicao] of Object.entries(CATALOGO)) {
    if (!definicao.publico) continue;
    const daTabela = registros.filter((registro) => registro.parametro === nome && registro.loja === null && registro.escsecaoId === null);
    const base = definicao.padrao.map((item) => ({ mesIni: item.mesIni, mesFim: null, valor: converter(nome, item.valor), origem: 'PADRAO' }));
    resultado[nome] = [...base, ...daTabela.map((registro) => ({
      mesIni: registro.mesIni, mesFim: registro.mesFim, valor: converter(nome, registro.valor), origem: 'TABELA'
    }))];
  }
  return resultado;
}

module.exports = {
  CATALOGO,
  definirRegistros,
  resolver,
  valor,
  lojaNasFaixas,
  faixasSql,
  descreverFaixas,
  vigenciasPublicas,
  _private: { converter, normalizarMes, normalizarRegistro }
};
