// Reclassifica como FALHA envios INCERTO cuja falha aconteceu ANTES de qualquer gravacao no RM.
// Criterio: status INCERTO e erro da consulta do funcionario (GET consultaSQLServer) ou CODTABFOLGA
// ausente. No envio, essa consulta vem antes de qualquer DELETE/POST de folga, entao nada ficou ambiguo
// no RM; a regra atual ja classifica esses casos como FALHA (registros antigos ficaram como INCERTO).
// INCERTO com erro de POST/DELETE nao entra: esses podem ter gravado e exigem conferencia no RM.
//
// Previa (padrao): node scripts/reclassificar-incerto-pre-escrita-rm.js [--loja=N]
// Aplicar:         node scripts/reclassificar-incerto-pre-escrita-rm.js [--loja=N] --apply --by=OPERADOR
const { initOraclePool, closeOraclePool, withConnection, oracledb } = require('../src/db/oracle');
const auditService = require('../src/services/auditService');

const CRITERIO_SQL = `status = 'INCERTO'
  and (erro like 'Falha ao chamar RM em GET /api/framework/v1/consultaSQLServer/%'
       or erro like 'RM nao retornou CODTABFOLGA%')`;

function parseArgs(args) {
  const lojaArg = args.find((arg) => /^--loja=\d{1,4}$/.test(arg));
  const byArg = args.find((arg) => /^--by=[\w.@-]{2,80}$/.test(arg));
  const apply = args.includes('--apply');
  if ((apply && !byArg) || (!apply && byArg)
    || args.length !== Number(Boolean(lojaArg)) + Number(apply) + Number(Boolean(byArg))) {
    throw new Error('Use [--loja=N] [--apply --by=OPERADOR].');
  }
  return { lojaId: lojaArg ? Number(lojaArg.slice(7)) : null, apply, operador: byArg?.slice(5) || null };
}

function tipoErro(erro) {
  return /^RM nao retornou CODTABFOLGA/.test(String(erro || '')) ? 'SEM_CODTABFOLGA' : 'CONSULTA_FUNCIONARIO';
}

async function main() {
  const { lojaId, apply, operador } = parseArgs(process.argv.slice(2));
  await initOraclePool();
  try {
    const binds = lojaId ? { lojaId } : {};
    const filtroLoja = lojaId ? 'and loja = :lojaId' : '';
    const envios = await withConnection(async (connection) => (await connection.execute(
      `select envio_id, loja, to_char(mes_ref, 'YYYY-MM-DD') mes_ref, escfunc_id, revisao, erro
         from sgn_esc_rm_envio where ${CRITERIO_SQL} ${filtroLoja} order by loja, envio_id`,
      binds, { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows || []);

    const resumo = new Map();
    for (const envio of envios) {
      const chave = `${envio.LOJA}|${envio.MES_REF.slice(0, 7)}|${tipoErro(envio.ERRO)}`;
      resumo.set(chave, (resumo.get(chave) || 0) + 1);
    }
    console.log('loja | competencia | tipo | envios');
    for (const [chave, total] of resumo) console.log(`${chave.split('|').join(' | ')} | ${total}`);
    console.log(`Total: ${envios.length} envio(s) INCERTO com falha antes de gravar no RM.`);
    console.log(`IDs: ${envios.map((envio) => envio.ENVIO_ID).join(',') || '-'}`);
    if (!apply) {
      console.log('Previa: nada foi alterado. Use --apply --by=OPERADOR para reclassificar como FALHA.');
      return;
    }
    if (!envios.length) return;

    const atualizados = await withConnection(async (connection) => {
      let total = 0;
      try {
        for (const envio of envios) {
          const result = await connection.execute(
            `update sgn_esc_rm_envio
                set status = 'FALHA', dt_hr_alter = sysdate,
                    erro = substr('Reclassificado de INCERTO por ' || :operador
                      || ': falha antes de qualquer gravacao no RM. Original: ' || erro, 1, 1000)
              where envio_id = :envioId and ${CRITERIO_SQL}`,
            { envioId: Number(envio.ENVIO_ID), operador }, { autoCommit: false });
          total += result.rowsAffected || 0;
        }
        if (total !== envios.length) throw new Error(`Esperado ${envios.length}, atualizado ${total}; nada foi gravado.`);
        await connection.commit();
        return total;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    });
    await auditService.registerAudit({ action: 'RECLASSIFICAR_INCERTO_RM', entity: 'RM_ENVIO',
      user: { login: operador, perfil: 'OPERADOR' }, lojaId,
      details: { criterio: 'INCERTO com falha antes de gravar no RM', total: atualizados,
        envioIds: envios.map((envio) => Number(envio.ENVIO_ID)) } });
    console.log(`Aplicado: ${atualizados} envio(s) reclassificado(s) como FALHA por ${operador}.`);
  } finally {
    await closeOraclePool();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
