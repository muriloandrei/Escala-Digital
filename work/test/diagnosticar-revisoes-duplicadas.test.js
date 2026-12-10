const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, classificar, resumir, diagnosticar } = require('../scripts/diagnosticar-revisoes-duplicadas');

test('diagnostico de revisoes aceita so filtros de leitura', () => {
  assert.deepEqual(parseArgs([]), { desde: null, limite: 50 });
  assert.deepEqual(parseArgs(['--desde=2026-11', '--limite=10']), { desde: '2026-11-01', limite: 10 });
  assert.throws(() => parseArgs(['--apply']), /Argumento invalido/);
});

test('duplicata classificada pelo numero de cabecalhos ativos', () => {
  assert.equal(classificar({ ATIVOS: 2 }), 'ATIVOS_DUPLICADOS');
  assert.equal(classificar({ ATIVOS: 1 }), 'ATIVO_COM_INATIVO');
  assert.equal(classificar({ ATIVOS: 0 }), 'SO_INATIVOS');
  assert.deepEqual(resumir([{ ATIVOS: 2 }, { ATIVOS: 2 }, { ATIVOS: 0 }]), { ATIVOS_DUPLICADOS: 2, SO_INATIVOS: 1 });
});

test('diagnostico so executa SELECT e agrupa pela chave com secao', async () => {
  const sqls = [];
  const connection = {
    async execute(sql, binds) {
      sqls.push({ sql, binds });
      if (/user_tab_columns/.test(sql)) return { rows: [{ TOTAL: 1 }] };
      if (/having count\(\*\) > 1\s+order by/.test(sql)) {
        return { rows: [{ LOJA: 1, MES: '2026-12', ESCFUNC_ID: 9, ESCSECAO_ID: 3, REVISAO: 4,
          CABECALHOS: 2, ATIVOS: 2, OFICIALIZADOS: 0, DIAS: 31, DATAS_REPETIDAS: 0 }] };
      }
      if (/count\(distinct p\.escsecao_id\)/.test(sql)) return { rows: [{ TOTAL: 5 }] };
      if (/user_constraints/.test(sql)) return { rows: [] };
      throw new Error(`SQL inesperado: ${sql}`);
    },
    async commit() { throw new Error('diagnostico nao pode gravar'); }
  };
  const resultado = await diagnosticar(connection, { desde: '2026-11-01', limite: 5 });
  assert.ok(sqls.every(({ sql }) => /^\s*select/i.test(sql)));
  assert.match(sqls[1].sql, /group by p\.loja, p\.mes_ref, p\.escfunc_id, p\.escsecao_id, p\.revisao/);
  assert.equal(sqls[1].binds.desde, '2026-11-01');
  assert.equal(resultado.gruposDuplicados, 1);
  assert.equal(resultado.revisoesComMaisDeUmaSecao, 5);
  assert.deepEqual(resultado.porSituacao, { ATIVOS_DUPLICADOS: 1 });
});
