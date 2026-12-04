// Retira da escala os dias gravados antes da data de admissao registrada no RM.
// Previa por padrao (lista os casos da loja/mes). Aplicacao exige um funcionario:
//   node scripts/remover-dias-antes-admissao.js --loja=65 --mes=2026-12
//   node scripts/remover-dias-antes-admissao.js --loja=65 --mes=2026-12 --escfunc=34857 --apply --by=OPERADOR
// A remocao cria uma nova revisao (pendente de reoficializacao) e registra o evento;
// revisoes anteriores nao sao alteradas.
const { withConnection, closeOraclePool, oracledb } = require('../src/db/oracle');
const escalaService = require('../src/services/escalaService');

const queryOptions = { outFormat: oracledb.OUT_FORMAT_OBJECT };

function parseArgs(args) {
  const loja = args.find((arg) => /^--loja=[1-9]\d*$/.test(arg));
  const mes = args.find((arg) => /^--mes=\d{4}-(0[1-9]|1[0-2])$/.test(arg));
  const escfunc = args.find((arg) => /^--escfunc=[1-9]\d*$/.test(arg));
  const by = args.find((arg) => /^--by=[\w.@-]{2,80}$/.test(arg));
  const apply = args.includes('--apply');
  const known = [loja, mes, escfunc, by, apply ? '--apply' : null].filter(Boolean).length;
  if (!loja || !mes || known !== args.length || apply !== Boolean(by) || (apply && !escfunc)) {
    throw new Error('Use --loja=N --mes=AAAA-MM [--escfunc=ID] [--apply --by=OPERADOR]; --apply exige --escfunc.');
  }
  return {
    loja: Number(loja.slice(7)), mesRef: `${mes.slice(6)}-01`,
    escfuncId: escfunc ? Number(escfunc.slice(10)) : null, apply, by: by ? by.slice(5) : null
  };
}

async function listarCasos(connection, { loja, mesRef, escfuncId }) {
  const result = await connection.execute(
    `select p.escfunc_id, p.chapa, p.revisao, nvl(p.oficializada, 0) oficializada,
            to_char(f.dt_admiss, 'YYYY-MM-DD') dt_admiss,
            to_char(d.dt, 'YYYY-MM-DD') dt, d.programacao
       from sgn_esc_prog p
       join sgn_esc_funcionario f on f.escfunc_id = p.escfunc_id and f.loja = p.loja
       join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
      where p.loja = :loja and p.mes_ref = to_date(:mesRef, 'YYYY-MM-DD')
        and nvl(p.ativa, 1) = 1
        and f.dt_admiss is not null and trunc(d.dt) < trunc(f.dt_admiss)
        ${escfuncId ? 'and p.escfunc_id = :escfuncId' : ''}
        and p.revisao = (select max(px.revisao) from sgn_esc_prog px
          where px.loja = p.loja and px.mes_ref = p.mes_ref
            and px.escfunc_id = p.escfunc_id and nvl(px.ativa, 1) = 1)
      order by p.escfunc_id, d.dt`,
    escfuncId ? { loja, mesRef, escfuncId } : { loja, mesRef }, queryOptions
  );
  const casos = new Map();
  for (const row of result.rows) {
    const id = Number(row.ESCFUNC_ID);
    if (!casos.has(id)) {
      casos.set(id, { escfuncId: id, chapa: row.CHAPA, revisao: Number(row.REVISAO),
        oficializada: Number(row.OFICIALIZADA) === 1, admissao: row.DT_ADMISS, dias: [] });
    }
    casos.get(id).dias.push(`${row.DT} ${row.PROGRAMACAO}`);
  }
  return [...casos.values()];
}

function diaPayload(dia) {
  const pick = (upper, lower) => dia[upper] ?? dia[lower] ?? null;
  const dt = pick('DT', 'dt');
  const data = dt instanceof Date
    ? `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    : String(dt || '').slice(0, 10);
  return {
    data, programacao: pick('PROGRAMACAO', 'programacao'),
    hrEnt1: pick('HR_ENT1', 'hr_ent1'), hrSai1: pick('HR_SAI1', 'hr_sai1'),
    hrEnt2: pick('HR_ENT2', 'hr_ent2'), hrSai2: pick('HR_SAI2', 'hr_sai2'),
    jornadaMinutos: pick('JORNADA_MINUTOS', 'jornada_minutos'),
    intervaloMinutos: pick('INTERVALO_MINUTOS', 'intervalo_minutos')
  };
}

async function aplicar({ loja, mesRef, by }, caso) {
  const atual = await escalaService.getEscalaFuncionarioAtual({ lojaId: loja, mesRef, escfuncId: caso.escfuncId });
  if (!atual || Number(atual.revisao) !== caso.revisao) {
    throw new Error('A revisao ativa mudou desde a previa; execute novamente.');
  }
  const header = atual.header;
  const dias = atual.dias.map(diaPayload).filter((dia) => dia.data >= caso.admissao);
  if (dias.length !== atual.dias.length - caso.dias.length) {
    throw new Error('Dias encontrados diferem da previa; execute novamente.');
  }
  return escalaService.saveEscalasFuncionariosRevision({
    lojaId: loja, mesRef, oficializada: 0, removerDiasAntesAdmissao: true,
    actor: { login: by, perfil: 'ADMIN' }, acao: 'REMOVER_DIAS_ANTES_ADMISSAO',
    funcionarios: [{
      escfuncId: caso.escfuncId, revisaoBase: caso.revisao, chapa: caso.chapa,
      escsecaoId: Number(header.ESCSECAO_ID ?? header.escsecao_id),
      escfuncaoId: Number(header.ESCFUNCAO_ID ?? header.escfuncao_id) || null,
      dias
    }]
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    const casos = await withConnection((connection) => listarCasos(connection, args));
    for (const caso of casos) console.log(JSON.stringify({ loja: args.loja, ...caso }));
    let aplicados = 0;
    if (args.apply) {
      if (casos.length !== 1) throw new Error(`Esperado 1 funcionario para aplicar; encontrados ${casos.length}.`);
      const saved = await aplicar(args, casos[0]);
      aplicados = saved.length;
      console.log(JSON.stringify({ escfuncId: casos[0].escfuncId, novaRevisao: saved[0]?.revisao }));
    }
    console.log(JSON.stringify({ modo: args.apply ? 'APLICACAO' : 'PREVIA', loja: args.loja,
      mesRef: args.mesRef, funcionarios: casos.length, aplicados }));
  } finally {
    await closeOraclePool();
  }
}

if (require.main === module) main().catch((error) => {
  console.error(`Correcao interrompida: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { parseArgs };
