// DESCONTINUADO em 18/12/2026: as folgas passaram a ir ao RM com CONSEXTRAINTER = 0 e o
// envio aceita 0 ou 1 nas folgas existentes. A previa segue disponivel; --apply e recusado.
// Antes: trocava CONSEXTRAINTER 0 -> 1 nas folgas lancadas manualmente no RM.
const { createHash } = require('node:crypto');
const { initOraclePool, closeOraclePool, withConnection } = require('../src/db/oracle');
const { getEnv } = require('../src/config/env');
const { getOperationalPeriodIso } = require('../src/domain/operationalPeriod');
const rm = require('../src/services/rmIntegrationService');
const audit = require('../src/services/auditService');

const { getEscalaParaRm, agruparPorFuncionario, planejarFolgasRm, getFolgaKey, isFolgaRmCompleta, pick } = rm._private;

function parseArgs(args) {
  const valor = (regex) => args.find((arg) => regex.test(arg))?.split('=')[1] || null;
  const loja = valor(/^--loja=[1-9]\d*$/);
  const mes = valor(/^--mes=\d{4}-(0[1-9]|1[0-2])$/);
  const snapshot = valor(/^--snapshot=[0-9a-f]{64}$/);
  const operador = valor(/^--by=[\w.@-]{2,80}$/);
  const apply = args.includes('--apply');
  if (!loja || !mes || args.length !== 2 + (apply ? 3 : 0) || (apply && (!snapshot || !operador))) {
    throw new Error('Use --loja=9 --mes=2026-12 [--apply --by=OPERADOR --snapshot=SHA_DA_PREVIA].');
  }
  return { lojaId: Number(loja), mesRef: `${mes}-01`, apply, operador, snapshot };
}

const campo = (folga, nome) => pick(folga, nome, `ADTTABFOLGA.${nome}`);

function soDifereNoMarcador(folga) {
  return Number(campo(folga, 'CONSEXTRAINTER')) === 0
    && isFolgaRmCompleta({ ...folga, CONSEXTRAINTER: 1, 'ADTTABFOLGA.CONSEXTRAINTER': 1 });
}

function classificar({ existentesRows, funcionario, codColigada, codTabFolga }) {
  const { payloadInclusao } = planejarFolgasRm({ existentesRows, funcionario, codColigada, codTabFolga });
  const cobertos = new Set(funcionario.diasCobertos);
  const dataDe = (folga) => String(getFolgaKey(folga)).split('|')[0];
  const noRm = existentesRows.filter((folga) => cobertos.has(dataDe(folga)));
  const datasRm = noRm.map(dataDe).sort();
  const datasEscala = funcionario.eventos.map((evento) => evento.data).sort();
  const soRm = datasRm.filter((data) => !datasEscala.includes(data));
  const soEscala = datasEscala.filter((data) => !datasRm.includes(data));
  const trocar = noRm.filter((folga) => !isFolgaRmCompleta(folga));
  let acao = 'CORRIGIR';
  if (soRm.length || soEscala.length) acao = 'DATAS_DIFERENTES';
  else if (new Set(datasRm).size !== datasRm.length || trocar.some((folga) => !soDifereNoMarcador(folga))) acao = 'REVISAR';
  else if (!trocar.length) acao = 'JA_CORRETO';
  else if (payloadInclusao.length !== trocar.length) acao = 'REVISAR';
  return { acao, trocar: trocar.map(dataDe).sort(), soRm, soEscala };
}

async function avaliar({ lojaId, mesRef, item }) {
  const { inicio, fim } = getOperationalPeriodIso(mesRef);
  const rows = await withConnection((connection) => getEscalaParaRm(connection, { lojaId, mesRef,
    revisao: Number(item.REVISAO), escsecaoId: Number(item.ESCSECAO_ID), escfuncIds: [Number(item.ESCFUNC_ID)],
    apenasOficializada: true, exigirRevisaoAtual: true }));
  const [funcionario] = agruparPorFuncionario(rows);
  if (!funcionario) return { acao: 'REVISAR', motivo: 'Escala oficializada nao encontrada.', trocar: [], soRm: [], soEscala: [] };
  const consulta = await rm.consultarFolgasFuncionarioMes({ cpf: funcionario.cpf, inicio, fim,
    codColigadaFallback: funcionario.codcoligada });
  const vinculo = pick(consulta.funcionarioRm, 'CODTABFOLGA', 'codTabFolga', 'codtabfolga', 'CodTabFolga');
  return { ...classificar({ existentesRows: consulta.folgas, funcionario, codColigada: consulta.codColigada,
    codTabFolga: consulta.codTabFolga }), semVinculo: !String(vinculo ?? '').trim() };
}

async function main() {
  const { lojaId, mesRef, apply, operador, snapshot } = parseArgs(process.argv.slice(2));
  if (apply) throw new Error('Correcao 0 -> 1 descontinuada: as folgas agora vao ao RM com CONSEXTRAINTER = 0.');
  if (apply && !getEnv().rm.enabled) throw new Error('Integracao RM desabilitada.');
  await initOraclePool();
  try {
    const candidatos = (await rm.listarCandidatosReenvioRm({ lojaId, mesRef }))
      .filter((item) => Number(item.OFICIALIZADA) === 1);
    const plano = [];
    const contagem = {};
    for (const item of candidatos) {
      let resultado;
      if (item.BLOQUEIO) resultado = { acao: 'BLOQUEADO', motivo: item.BLOQUEIO };
      else {
        try { resultado = await avaliar({ lojaId, mesRef, item }); }
        catch (error) { resultado = { acao: 'ERRO_CONSULTA', motivo: error.message }; }
      }
      contagem[resultado.acao] = (contagem[resultado.acao] || 0) + 1;
      plano.push({ item, resultado });
      if (resultado.acao !== 'JA_CORRETO') {
        console.log([item.CHAPA, item.NOME, `rev=${item.REVISAO}`, resultado.acao,
          resultado.trocar?.length ? `trocar=${resultado.trocar.length}` : '',
          resultado.soRm?.length ? `so_no_rm=${resultado.soRm.join(',')}` : '',
          resultado.soEscala?.length ? `so_na_escala=${resultado.soEscala.join(',')}` : '',
          resultado.semVinculo ? 'SEM_VINCULO' : '', resultado.motivo || ''].filter(Boolean).join(' | '));
      }
    }
    const alvos = plano.filter(({ resultado }) => resultado.acao === 'CORRIGIR');
    const hash = createHash('sha256').update(JSON.stringify(alvos.map(({ item, resultado }) =>
      [Number(item.ESCFUNC_ID), Number(item.REVISAO), resultado.trocar]))).digest('hex');
    const folgas = alvos.reduce((total, { resultado }) => total + resultado.trocar.length, 0);
    console.log(`${apply ? 'APLICACAO' : 'PREVIA'} loja=${lojaId} mes=${mesRef} resumo=${JSON.stringify(contagem)} folgas_a_trocar=${folgas} snapshot=${hash}`);
    if (!apply) return;
    if (hash !== snapshot) throw new Error('Alvos mudaram desde a previa. Nenhum envio iniciado.');
    let corrigidos = 0;
    for (const { item, resultado } of alvos) {
      // Reconsulta imediatamente antes de escrever: o RH pode ter mexido no RM desde a previa.
      const atual = await avaliar({ lojaId, mesRef, item });
      if (atual.acao !== 'CORRIGIR' || atual.trocar.join() !== resultado.trocar.join()) {
        throw new Error(`Chapa ${item.CHAPA} mudou desde a previa. Interrompido com ${corrigidos} corrigido(s).`);
      }
      const envio = await rm.reenviarRevisaoAtualRm({ lojaId, mesRef, escfuncId: Number(item.ESCFUNC_ID),
        revisaoEsperada: Number(item.REVISAO) });
      await audit.registerAudit({ action: 'CORRIGIR_MARCADOR_FOLGA_RM', user: { login: operador, perfil: 'OPERADOR' },
        lojaId, mesRef, revisao: Number(item.REVISAO), details: { escfuncId: item.ESCFUNC_ID, chapa: item.CHAPA,
          datas: resultado.trocar.join(','), status: envio.status, erros: envio.erros?.join('; ') || null } });
      // O reenvio apaga e recria: uma falha pode deixar folga faltando. Para no primeiro erro.
      if (envio.status !== 'ENVIADO') {
        throw new Error(`Chapa ${item.CHAPA} ${envio.status}: ${envio.erros?.join('; ')}. Interrompido com ${corrigidos} corrigido(s); confira as folgas ${resultado.trocar.join(',')} no RM.`);
      }
      const depois = await avaliar({ lojaId, mesRef, item });
      if (depois.acao !== 'JA_CORRETO') throw new Error(`Chapa ${item.CHAPA} nao confirmada no RM (${depois.acao}). Interrompido.`);
      corrigidos += 1;
      console.log(`${item.CHAPA} CORRIGIDO ${resultado.trocar.length}`);
    }
    console.log(`Concluido: ${corrigidos} funcionario(s), conferidos no RM.`);
  } finally {
    await closeOraclePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Correcao interrompida: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, classificar, main };
