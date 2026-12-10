// Carga do movimento de vendas (escopo v2, secao 3.2) da view para SGN_ESC_VENDA_HORA.
// --verificar: so confere se a view e legivel e o tempo de um dia (sem gravar).
// Previa por padrao (conta o que viria); --apply --by=OPERADOR grava com MERGE idempotente.
// Uso: node scripts/carga-vendas.js --verificar [--loja=1] [--data=2026-12-09]
//      node scripts/carga-vendas.js --de=2025-12-01 --ate=2026-12-09 [--loja=1] [--lote-dias=1] [--apply --by=LOGIN]
// A view nao escala para periodos longos da rede inteira (1 dia ~7 s; 31 dias > 10 min em 10/12/2026):
// por padrao cada consulta pega 1 dia. Para uma loja so, lotes maiores (ex.: 31) sao mais rapidos.
const { closeOraclePool } = require('../src/db/oracle');
const vendasService = require('../src/services/vendasService');

const LOTE_PADRAO = 1;

function parseArgs(argv) {
  const args = { verificar: false, de: null, ate: null, data: null, lojas: [], apply: false, by: null, loteDias: LOTE_PADRAO };
  for (const arg of argv) {
    if (arg === '--verificar' && !args.verificar) args.verificar = true;
    else if (/^--de=\d{4}-\d{2}-\d{2}$/.test(arg) && !args.de) args.de = arg.slice(5);
    else if (/^--ate=\d{4}-\d{2}-\d{2}$/.test(arg) && !args.ate) args.ate = arg.slice(6);
    else if (/^--data=\d{4}-\d{2}-\d{2}$/.test(arg) && !args.data) args.data = arg.slice(7);
    else if (/^--loja=[1-9]\d{0,9}$/.test(arg)) args.lojas.push(Number(arg.slice(7)));
    else if (/^--lote-dias=([1-9]|[12]\d|3[01])$/.test(arg)) args.loteDias = Number(arg.slice(12));
    else if (arg === '--apply' && !args.apply) args.apply = true;
    else if (/^--by=[\w.-]{2,80}$/.test(arg) && !args.by) args.by = arg.slice(5);
    else throw new Error(`Argumento desconhecido ou repetido: ${arg}`);
  }
  if (args.verificar) {
    if (args.apply || args.de || args.ate) throw new Error('--verificar nao grava nem usa --de/--ate.');
    return args;
  }
  if (!args.de || !args.ate) throw new Error('Informe --de=AAAA-MM-DD e --ate=AAAA-MM-DD (ou --verificar).');
  if (args.apply !== Boolean(args.by)) throw new Error('Para aplicar, informe --apply --by=LOGIN_DO_OPERADOR.');
  return args;
}

function somarDias(data, dias) {
  const date = new Date(`${data}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dias);
  return date.toISOString().slice(0, 10);
}

// Intervalo longo vai em lotes (padrao 1 dia), para nao segurar a fonte numa consulta so.
function lotes(de, ate, tamanho = LOTE_PADRAO) {
  const resultado = [];
  for (let inicio = de; inicio <= ate; inicio = somarDias(inicio, tamanho)) {
    const fim = somarDias(inicio, tamanho - 1);
    resultado.push([inicio, fim < ate ? fim : ate]);
  }
  return resultado;
}

async function run(argv = process.argv.slice(2), service = vendasService) {
  const args = parseArgs(argv);
  if (args.verificar) {
    const lojas = args.lojas.length ? args.lojas : [null];
    for (const lojaId of lojas) {
      const r = await service.verificarFonte({ lojaId, data: args.data });
      console.log(r.acessivel
        ? `Fonte ${r.fonte} legivel: ${r.data}${lojaId ? ` loja ${lojaId}` : ''} - ${r.linhas} linha(s), ${r.cupons} cupom(ns), ${r.ms} ms`
        : `Fonte ${r.fonte} NAO legivel: ${r.erro}`);
      if (!r.acessivel) process.exitCode = 1;
    }
    return;
  }
  const lojas = args.lojas.length ? args.lojas : null;
  let total = 0;
  for (const [de, ate] of lotes(args.de, args.ate, args.loteDias)) {
    const r = await service.carregarPeriodo({ de, ate, lojas, aplicar: args.apply });
    total += r.linhas;
    console.log(args.apply
      ? `GRAVADO ${de} a ${ate}: ${r.linhas} linha(s)`
      : `PREVIA ${de} a ${ate}: ${r.linhas} linha(s), ${r.lojas} loja(s), ${r.dias} dia(s), ${r.cupons} cupom(ns)`);
  }
  console.log(`Resumo: ${total} linha(s) ${args.apply ? `gravadas por ${args.by}` : 'previstas (nada gravado)'}.`);
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`Carga de vendas interrompida: ${error.message}`);
    process.exitCode = 1;
  }).finally(() => closeOraclePool());
}

module.exports = { parseArgs, lotes, run };
