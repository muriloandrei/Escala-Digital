// Diagnostico somente leitura antes de criar a UK de revisao em SGN_ESC_PROG (escopo v2, item S3).
// Uma revisao pode ter mais de um cabecalho do mesmo funcionario (um por secao, apos transferencia),
// por isso a chave candidata inclui a secao: (LOJA, MES_REF, ESCFUNC_ID, ESCSECAO_ID, REVISAO).
// Uso: node scripts/diagnosticar-revisoes-duplicadas.js [--desde=AAAA-MM] [--limite=50]
const { withConnection, closeOraclePool, oracledb } = require('../src/db/oracle');

function parseArgs(argv) {
  const opcoes = { desde: null, limite: 50 };
  for (const arg of argv) {
    const desde = /^--desde=(\d{4}-\d{2})$/.exec(arg);
    const limite = /^--limite=(\d{1,4})$/.exec(arg);
    if (desde) opcoes.desde = `${desde[1]}-01`;
    else if (limite) opcoes.limite = Math.max(1, Number(limite[1]));
    else throw new Error(`Argumento invalido: ${arg}. Use --desde=AAAA-MM e --limite=N; nada e gravado.`);
  }
  return opcoes;
}

// Duplicata em que ao menos um cabecalho segue ativo bloqueia a UK e pode duplicar dias na leitura;
// duplicata so entre cabecalhos inativos e historico e pode ser resolvida pela UK so de ativos.
function classificar(row) {
  if (Number(row.ATIVOS) > 1) return 'ATIVOS_DUPLICADOS';
  if (Number(row.ATIVOS) === 1) return 'ATIVO_COM_INATIVO';
  return 'SO_INATIVOS';
}

function resumir(rows) {
  const porSituacao = {};
  for (const row of rows) {
    const situacao = classificar(row);
    porSituacao[situacao] = (porSituacao[situacao] || 0) + 1;
  }
  return porSituacao;
}

async function temColunaAtiva(connection) {
  const result = await connection.execute(
    "select count(*) as total from user_tab_columns where table_name = 'SGN_ESC_PROG' and column_name = 'ATIVA'",
    {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return Number(result.rows?.[0]?.TOTAL) > 0;
}

async function diagnosticar(connection, { desde = null, limite = 50 } = {}) {
  const ativaExpr = (await temColunaAtiva(connection)) ? 'nvl(p.ativa, 1)' : '1';
  const binds = {};
  let filtro = '';
  if (desde) {
    filtro = "where p.mes_ref >= to_date(:desde, 'YYYY-MM-DD')";
    binds.desde = desde;
  }
  const duplicadas = await connection.execute(
    `select p.loja, to_char(p.mes_ref, 'YYYY-MM') as mes, p.escfunc_id, p.escsecao_id, p.revisao,
            count(*) as cabecalhos, sum(case when ${ativaExpr} = 1 then 1 else 0 end) as ativos,
            sum(p.oficializada) as oficializados,
            (select count(*) from sgn_esc_prog_dia d
              where d.escprog_id in (select px.escprog_id from sgn_esc_prog px
                                      where px.loja = p.loja and px.mes_ref = p.mes_ref
                                        and px.escfunc_id = p.escfunc_id and px.escsecao_id = p.escsecao_id
                                        and px.revisao = p.revisao)) as dias,
            (select count(*) from (select d.dt from sgn_esc_prog_dia d
                                     join sgn_esc_prog px on px.escprog_id = d.escprog_id
                                    where px.loja = p.loja and px.mes_ref = p.mes_ref
                                      and px.escfunc_id = p.escfunc_id and px.escsecao_id = p.escsecao_id
                                      and px.revisao = p.revisao
                                    group by d.dt having count(*) > 1)) as datas_repetidas
       from sgn_esc_prog p
       ${filtro}
      group by p.loja, p.mes_ref, p.escfunc_id, p.escsecao_id, p.revisao
     having count(*) > 1
      order by p.mes_ref desc, p.loja, p.escfunc_id, p.revisao`,
    binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const multiSecao = await connection.execute(
    `select count(*) as total from (
       select p.loja, p.mes_ref, p.escfunc_id, p.revisao
         from sgn_esc_prog p
         ${filtro}
        group by p.loja, p.mes_ref, p.escfunc_id, p.revisao
       having count(distinct p.escsecao_id) > 1)`,
    binds, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const uk = await connection.execute(
    `select c.constraint_name, listagg(cc.column_name, ',') within group (order by cc.position) as colunas
       from user_constraints c
       join user_cons_columns cc on cc.constraint_name = c.constraint_name
      where c.table_name = 'SGN_ESC_PROG' and c.constraint_type = 'U'
      group by c.constraint_name`,
    {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const rows = duplicadas.rows || [];
  return {
    filtro: desde ? `mes_ref >= ${desde.slice(0, 7)}` : 'todas as competencias',
    ukExistentes: (uk.rows || []).map((row) => ({ nome: row.CONSTRAINT_NAME, colunas: row.COLUNAS })),
    revisoesComMaisDeUmaSecao: Number(multiSecao.rows?.[0]?.TOTAL || 0),
    gruposDuplicados: rows.length,
    porSituacao: resumir(rows),
    comDatasRepetidas: rows.filter((row) => Number(row.DATAS_REPETIDAS) > 0).length,
    amostra: rows.slice(0, limite).map((row) => ({
      loja: row.LOJA, mes: row.MES, escfuncId: row.ESCFUNC_ID, escsecaoId: row.ESCSECAO_ID,
      revisao: row.REVISAO, cabecalhos: row.CABECALHOS, ativos: row.ATIVOS,
      oficializados: row.OFICIALIZADOS, dias: row.DIAS, datasRepetidas: row.DATAS_REPETIDAS,
      situacao: classificar(row)
    }))
  };
}

async function main() {
  const opcoes = parseArgs(process.argv.slice(2));
  try {
    const resultado = await withConnection((connection) => diagnosticar(connection, opcoes));
    console.log(JSON.stringify(resultado, null, 2));
    if (resultado.gruposDuplicados) process.exitCode = 1;
  } finally {
    await closeOraclePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Diagnostico interrompido: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, classificar, resumir, diagnosticar };
