// Fechamento mensal (escopo v2, secao 4.2): oficializa a competencia nas lojas com AUTO_OFICIALIZAR.
// Previa por padrao; --apply --by=OPERADOR grava (registro em SGN_ESC_JOB_EXECUCAO, nada roda duas vezes).
// Uso: node scripts/fechamento-mensal.js --mes=2027-01 [--loja=1] [--apply --by=LOGIN]
const { closeOraclePool } = require('../src/db/oracle');
const { executarFechamentoMensal } = require('../src/services/autoOficializacaoService');
const { getOperationalPeriodIso } = require('../src/domain/operationalPeriod');

function parseArgs(argv) {
  const args = { mesRef: null, apply: false, by: null, lojas: [] };
  for (const arg of argv) {
    if (/^--mes=\d{4}-(0[1-9]|1[0-2])$/.test(arg) && !args.mesRef) args.mesRef = `${arg.slice(6)}-01`;
    else if (arg === '--apply' && !args.apply) args.apply = true;
    else if (/^--by=[\w.-]{2,80}$/.test(arg) && !args.by) args.by = arg.slice(5);
    else if (/^--loja=[1-9]\d{0,9}$/.test(arg)) args.lojas.push(Number(arg.slice(7)));
    else throw new Error(`Argumento desconhecido ou repetido: ${arg}`);
  }
  if (!args.mesRef) throw new Error('Informe --mes=AAAA-MM.');
  if (args.apply !== Boolean(args.by)) throw new Error('Para aplicar, informe --apply --by=LOGIN_DO_OPERADOR.');
  return args;
}

async function run(argv = process.argv.slice(2), dependencies = {}) {
  const args = parseArgs(argv);
  const periodo = getOperationalPeriodIso(args.mesRef);
  if (!dependencies.executar) {
    const parametroService = require('../src/services/parametroService');
    await parametroService.carregar?.();
  }
  const executar = dependencies.executar || executarFechamentoMensal;
  const resultado = await executar({ mesRef: args.mesRef, lojas: args.lojas.length ? args.lojas : null,
    aplicar: args.apply, operador: args.by || 'PREVIA' });
  console.log(`${args.apply ? 'APLICACAO' : 'PREVIA'} - fechamento ${args.mesRef.slice(0, 7)} - ` +
    `${periodo.inicio} a ${periodo.fim}`);
  if (resultado.ignorado) {
    console.log(`Nada a fazer: ${resultado.ignorado}`);
    return resultado;
  }
  if (!resultado.lojas.length) console.log('Nenhuma loja com AUTO_OFICIALIZAR vigente.');
  const contagem = {};
  for (const loja of resultado.lojas) {
    if (loja.ignorada || loja.erro) {
      console.log(`Loja ${loja.lojaId}: ${loja.ignorada ? `IGNORADA: ${loja.ignorada}` : `ERRO: ${loja.erro}`}`);
      continue;
    }
    console.log(`Loja ${loja.lojaId}: ${loja.secoes.length} secao(oes)${loja.aviso ? ` - AVISO: ${loja.aviso}` : ''}`);
    for (const secao of loja.secoes) {
      const status = secao.status || secao.previsto;
      contagem[status] = (contagem[status] || 0) + 1;
      console.log(`  ${String(secao.secao || secao.escsecaoId).padEnd(40)} ${status}${secao.motivo ? ` - ${secao.motivo}` : ''}`);
    }
  }
  console.log(`Resumo: ${Object.entries(contagem).map(([status, total]) => `${status}=${total}`).join(', ') || 'nenhuma secao'}`);
  if (resultado.lojas.some((loja) => loja.erro) || contagem.ERRO) process.exitCode = 1;
  return resultado;
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`Fechamento interrompido: ${error.message}`);
    process.exitCode = 1;
  }).finally(() => closeOraclePool());
}

module.exports = { parseArgs, run };
