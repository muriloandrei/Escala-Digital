const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

process.env.JWT_SECRET ||= 'teste';
process.env.ORACLE_USER ||= 'teste';
process.env.ORACLE_PASSWORD ||= 'teste';
process.env.ORACLE_CONNECT_STRING ||= 'teste';

const db = require('../src/db/oracle');
const escalaService = require('../src/services/escalaService');
const edicaoService = require('../src/services/escalaV2EdicaoService');
const router = require('../src/routes/v2/v2Routes');
const { criticasComDatas } = require('../shared/rules/criticasLinha');
const escalaV2Service = require('../src/services/escalaV2Service');

async function loadFila() {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src/v2/filaV2.ts'), 'utf8');
  const compiled = stripTypeScriptTypes(source, { mode: 'strip' });
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const USER = { sub: 7, login: 'teste' };
const OP = (n, extra = {}) => ({ clientOpId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, escfuncId: 10,
  data: '2026-12-20', programacao: 'F', horario: null, revisaoBase: 2, ...extra });

// Conexao falsa: responde por padrao de SQL e registra o que foi gravado.
function conexaoFalsa({ sessao = {}, jaProcessadas = [], sessaoRev = null, falhaInsert = null } = {}) {
  const registro = { commits: 0, rollbacks: 0, operacoes: [], sessaoRev: [], sqls: [] };
  const connection = {
    registro,
    async execute(sql, binds = {}) {
      registro.sqls.push(sql);
      if (/from user_tables/.test(sql)) return { rows: [{ TOTAL: 3 }] };
      if (/from sgn_esc_v2_sessao where sessao_id/.test(sql)) {
        return { rows: [{ SESSAO_ID: binds.sessaoId, LOJA: 1, MES_REF: '2026-12-01', ESCSECAO_ID: 5, USUARIO_ID: 7,
          STATUS: 'ABERTA', VENCIDA: 0, ...sessao }] };
      }
      if (/from sgn_esc_v2_operacao where client_op_id/.test(sql)) {
        const ids = new Set(Object.values(binds));
        return { rows: jaProcessadas.filter((item) => ids.has(item.CLIENT_OP_ID)) };
      }
      if (/select escprog_id, revisao from sgn_esc_v2_sessao_rev/.test(sql)) return { rows: sessaoRev ? [sessaoRev] : [] };
      if (/insert into sgn_esc_v2_sessao_rev/.test(sql)) { registro.sessaoRev.push(binds); return { rowsAffected: 1 }; }
      return { rowsAffected: 1, rows: [] };
    },
    async executeMany(sql, rows) {
      if (falhaInsert) throw falhaInsert;
      if (/insert into sgn_esc_v2_operacao/.test(sql)) registro.operacoes.push(...rows);
      return { rowsAffected: rows.length };
    },
    async commit() { registro.commits += 1; },
    async rollback() { registro.rollbacks += 1; }
  };
  return connection;
}

async function comConexao(connection, aplicar, fn) {
  const original = db.withConnection;
  const originalAplicar = escalaService.aplicarOperacoesV2ComConnection;
  db.withConnection = async (callback) => callback(connection);
  escalaService.aplicarOperacoesV2ComConnection = aplicar;
  try {
    return await fn();
  } finally {
    db.withConnection = original;
    escalaService.aplicarOperacoesV2ComConnection = originalAplicar;
  }
}

test('lote repetido devolve o resultado gravado sem reaplicar', async () => {
  const connection = conexaoFalsa({ jaProcessadas: [{ CLIENT_OP_ID: OP(1).clientOpId, ESCFUNC_ID: 10, DT: '2026-12-20',
    STATUS: 'APLICADA', MOTIVO: null, REVISAO: 3 }] });
  let chamadas = 0;
  const resposta = await comConexao(connection, async () => { chamadas += 1; return { resultados: [] }; },
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, operacoes: [OP(1)], user: USER }));
  assert.equal(chamadas, 0);
  assert.equal(resposta.resultados[0].repetida, true);
  assert.equal(resposta.resultados[0].status, 'APLICADA');
  assert.equal(resposta.operacaoId, null);
  assert.equal(connection.registro.operacoes.length, 0);
  assert.equal(connection.registro.commits, 1);
});

test('lote aplica por funcionario em ordem fixa, grava as operacoes e guarda a revisao criada na sessao', async () => {
  const connection = conexaoFalsa();
  const vistos = [];
  const aplicar = async (_conn, args) => {
    vistos.push(args.escfuncId);
    assert.equal(args.revisaoSessao, null);
    return { resultados: args.operacoes.map((op) => ({ clientOpId: op.clientOpId, data: op.data, status: 'APLICADA', motivo: null })),
      revisao: 3, escprogId: 99, criada: true, dias: [] };
  };
  const resposta = await comConexao(connection, aplicar, () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1,
    mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1, { escfuncId: 20 }), OP(2, { escfuncId: 10 })] }));
  assert.deepEqual(vistos, [10, 20]);
  assert.deepEqual(resposta.resultados.map((item) => item.escfuncId), [20, 10]);
  assert.ok(resposta.operacaoId);
  assert.equal(connection.registro.operacoes.length, 2);
  assert.deepEqual(connection.registro.sessaoRev.map((item) => [item.escfuncId, item.revisao]), [[10, 3], [20, 3]]);
});

test('revisoes-base diferentes no mesmo funcionario viram conflito sem gravar a linha', async () => {
  const connection = conexaoFalsa();
  let chamadas = 0;
  const resposta = await comConexao(connection, async () => { chamadas += 1; return { resultados: [] }; },
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER,
      operacoes: [OP(1, { revisaoBase: 2 }), OP(2, { data: '2026-12-21', revisaoBase: 3 })] }));
  assert.equal(chamadas, 0);
  assert.deepEqual(resposta.resultados.map((item) => item.status), ['CONFLITO', 'CONFLITO']);
  assert.equal(resposta.linhas[0].conflito, true);
});

test('lote fora do escopo da sessao e recusado', async () => {
  const connection = conexaoFalsa({ sessao: { ESCSECAO_ID: 6 } });
  await assert.rejects(comConexao(connection, async () => ({ resultados: [] }),
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1)] })),
  (error) => error.statusCode === 409 && error.codigo === 'SESSAO_ESCOPO');
  assert.equal(connection.registro.rollbacks, 1);
});

test('sessao de outro usuario nao e encontrada e sessao vencida pede reabertura', async () => {
  await assert.rejects(comConexao(conexaoFalsa({ sessao: { USUARIO_ID: 8 } }), async () => ({ resultados: [] }),
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1)] })),
  (error) => error.statusCode === 404);
  await assert.rejects(comConexao(conexaoFalsa({ sessao: { VENCIDA: 1 } }), async () => ({ resultados: [] }),
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1)] })),
  (error) => error.statusCode === 409 && error.codigo === 'SESSAO_ENCERRADA');
});

test('mesmo clientOpId gravado por outra requisicao vira 409 LOTE_EM_ANDAMENTO com rollback', async () => {
  const falha = Object.assign(new Error('ORA-00001: unique constraint violated'), { errorNum: 1 });
  const connection = conexaoFalsa({ falhaInsert: falha });
  const aplicar = async (_conn, args) => ({ resultados: args.operacoes.map((op) => ({ clientOpId: op.clientOpId, data: op.data,
    status: 'APLICADA', motivo: null })), revisao: 2, criada: false, dias: [] });
  await assert.rejects(comConexao(connection, aplicar,
    () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1)] })),
  (error) => error.statusCode === 409 && error.codigo === 'LOTE_EM_ANDAMENTO');
  assert.equal(connection.registro.rollbacks, 1);
  assert.equal(connection.registro.commits, 0);
});

test('revisao ja criada nesta sessao e repassada para gravar no lugar', async () => {
  const connection = conexaoFalsa({ sessaoRev: { ESCPROG_ID: 99, REVISAO: 3 } });
  let recebida = null;
  await comConexao(connection, async (_conn, args) => { recebida = args.revisaoSessao;
    return { resultados: args.operacoes.map((op) => ({ clientOpId: op.clientOpId, data: op.data, status: 'APLICADA', motivo: null })),
      revisao: 3, escprogId: 99, criada: false, dias: [] }; },
  () => edicaoService.aplicarLote({ sessaoId: 1, lojaId: 1, mesRef: '2026-12-01', escsecaoId: 5, user: USER, operacoes: [OP(1, { revisaoBase: 3 })] }));
  assert.deepEqual(recebida, { escprogId: 99, revisao: 3 });
  assert.equal(connection.registro.sessaoRev.length, 0);
});

test('rotas de edicao exigem loja, acesso a loja e a permissao de edicao da v2', () => {
  for (const rota of ['/escala/sessao', '/escala/sessao/:sessaoId/heartbeat', '/escala/sessao/:sessaoId/concluir', '/escala/alteracoes']) {
    const layer = router.stack.find((item) => item.route?.path === rota && item.route.methods.post);
    assert.ok(layer, rota);
    const pilha = layer.route.stack.map((item) => item.handle.name);
    assert.deepEqual(pilha.slice(0, 2), ['resolveLojaRequest', 'requireLojaAccess'], rota);
    assert.equal(pilha.length, 4, rota);
  }
});

test('fila do auto-save: ultima pintura vence, lote limitado e espera crescente', async () => {
  const { enfileirar, separarLote, esperaNovaTentativa, retangulo, chaveCelula } = await loadFila();
  let fila = [];
  fila = enfileirar(fila, OP(1));
  fila = enfileirar(fila, OP(2, { data: '2026-12-21' }));
  fila = enfileirar(fila, OP(3, { programacao: 'FDO' }));
  assert.deepEqual(fila.map((op) => op.clientOpId.slice(-1)), ['2', '3']);
  assert.equal(chaveCelula(10, '2026-12-20'), '10|2026-12-20');
  const grande = Array.from({ length: 250 }, (_, index) => OP(index, { data: `2026-12-${String(index % 28 + 1).padStart(2, '0')}`, escfuncId: index }));
  const [lote, resto] = separarLote(grande);
  assert.equal(lote.length, 200);
  assert.equal(resto.length, 50);
  assert.deepEqual([1, 2, 3, 10].map(esperaNovaTentativa), [2000, 4000, 8000, 60000]);
  assert.deepEqual(retangulo({ linha: 1, coluna: 3 }, { linha: 0, coluna: 2 }),
    [{ linha: 0, coluna: 2 }, { linha: 0, coluna: 3 }, { linha: 1, coluna: 2 }, { linha: 1, coluna: 3 }]);
});

test('celula bloqueada na tela: passado, ausencia, fixo, admissao e oficializada', async () => {
  const { motivoBloqueio } = await loadFila();
  const funcionario = { DT_ADMISS: '2026-12-15', DT_DEMISS: null };
  const dia = { data: '2026-12-20', programacao: 'TRB', ausencia: false, fixo: false };
  assert.equal(motivoBloqueio(funcionario, dia, '2026-12-20', '2026-12-10', false), null);
  assert.match(motivoBloqueio(funcionario, dia, '2026-12-20', '2026-12-21', false), /passado/);
  assert.match(motivoBloqueio(funcionario, { ...dia, ausencia: true, motivoAusencia: 'Ferias' }, '2026-12-20', '2026-12-10', false), /Ferias/);
  assert.match(motivoBloqueio(funcionario, { ...dia, fixo: true }, '2026-12-20', '2026-12-10', false), /fixo/);
  assert.match(motivoBloqueio(funcionario, dia, '2026-12-12', '2026-12-10', false), /admiss/);
  assert.match(motivoBloqueio(funcionario, dia, '2026-12-20', '2026-12-10', true), /oficializada/);
  assert.match(motivoBloqueio(funcionario, undefined, '2026-12-20', '2026-12-10', false), /sem escala/);
});

test('pintura otimista: FDO e folga limpam horario, trabalho leva o horario e mesmo conteudo nao gera operacao', async () => {
  const { diaPintado, mesmoConteudo } = await loadFila();
  const dia = { escfuncId: 10, data: '2026-12-20', programacao: 'TRB', ent1: '08:00', sai1: '12:00', ent2: '13:00', sai2: '17:20',
    jornadaMinutos: 440, intervaloMinutos: 60 };
  const fdo = diaPintado(dia, OP(1, { programacao: 'FDO' }));
  assert.equal(fdo.programacao, 'FDO');
  assert.equal(fdo.jornadaMinutos, null);
  const trb = diaPintado(fdo, OP(2, { programacao: 'TRB', horario: { hrEnt1: '08:00', hrSai1: '12:00', hrEnt2: '13:00', hrSai2: '17:20' } }));
  assert.equal(mesmoConteudo(dia, trb), true);
  assert.equal(mesmoConteudo(dia, fdo), false);
  assert.equal(mesmoConteudo(fdo, diaPintado(dia, OP(3, { programacao: 'FDO' }))), true);
});

test('criticas recalculadas na tela batem com as do servidor para a mesma linha', async () => {
  const { diaParaRegra } = await loadFila();
  const periodo = { inicio: '2026-12-07', fim: '2026-12-20' };
  const funcionarios = [{ ESCFUNC_ID: 1, NOME: 'Pessoa Um', REGIME_ESCALA: '5X2' }];
  const diasServidor = [];
  const diasTela = [];
  for (let i = 0; i < 14; i += 1) {
    const data = new Date(Date.UTC(2026, 11, 7 + i)).toISOString().slice(0, 10);
    const folga = i === 5;
    diasServidor.push({ ESCFUNC_ID: 1, DT: data, PROGRAMACAO: folga ? 'F' : 'TRB', HR_ENT1: folga ? 'F' : '08:00',
      HR_SAI1: folga ? 'F' : '12:00', HR_ENT2: folga ? 'F' : '13:00', HR_SAI2: folga ? 'F' : '17:20' });
    diasTela.push(diaParaRegra({ escfuncId: 1, data, programacao: folga ? 'F' : 'TRB', ent1: folga ? 'F' : '08:00',
      sai1: folga ? 'F' : '12:00', ent2: folga ? 'F' : '13:00', sai2: folga ? 'F' : '17:20', jornadaMinutos: null, intervaloMinutos: null,
      ausencia: false }, 5));
  }
  const servidor = escalaV2Service._private.criticasDaSecao({ funcionarios, dias: diasServidor, periodo, options: {}, hoje: '2026-12-01' });
  const tela = criticasComDatas({ funcionarios, dias: diasTela, periodo, options: {}, hoje: '2026-12-01' });
  assert.ok(servidor.length > 0);
  assert.deepEqual(tela.map((item) => [item.mensagem, item.datas, item.bloqueante]),
    servidor.map((item) => [item.mensagem, item.datas, item.bloqueante]));
});
