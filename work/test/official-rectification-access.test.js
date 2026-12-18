const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  appendEvent, createOperationId, podeRetificarEscalaOficializada, isCompetenciaFutura, podeAlterarEscalaOficializada
} = require('../src/services/escalaEventService');

function fakeConnection() {
  const calls = [];
  return { calls, async execute(sql, binds, options) { calls.push({ sql, binds, options }); return { rowsAffected: 1 }; } };
}

function posOficializacao(perfil, extra = {}) {
  return {
    operacaoId: createOperationId(), lojaId: 35, mesRef: '2020-01-01', escsecaoId: 20, escfuncId: 100,
    actor: { sub: 42, login: 'usuario35', perfil }, acao: 'EDITAR_DIA_ESCALA',
    origem: 'USUARIO', situacao: 'POS_OFICIALIZACAO', detalhe: { alteracoes: [] }, ...extra
  };
}

test('somente RH e ADMIN podem retificar escala oficializada', () => {
  assert.equal(podeRetificarEscalaOficializada({ perfil: 'ADMIN' }), true);
  assert.equal(podeRetificarEscalaOficializada({ perfil: 'rh' }), true);
  for (const perfil of ['GERENTE', 'LIDER', 'CONTROLADORIA', 'OPERADOR', '', undefined]) {
    assert.equal(podeRetificarEscalaOficializada({ perfil }), false, `perfil ${perfil}`);
  }
  assert.equal(podeRetificarEscalaOficializada(null), false);
});

for (const perfil of ['GERENTE', 'LIDER', 'CONTROLADORIA']) {
  test(`${perfil} nao grava alteracao apos oficializacao e nada e inserido`, async () => {
    const connection = fakeConnection();
    await assert.rejects(appendEvent(connection, posOficializacao(perfil)), (error) => {
      assert.equal(error.statusCode, 403);
      assert.match(error.message, /Escala em vigência, para fazer alterações procure o RH da sua loja/);
      return true;
    });
    assert.equal(connection.calls.length, 0);
  });

  test(`${perfil} altera escala oficializada de competencia futura`, async () => {
    const connection = fakeConnection();
    await appendEvent(connection, posOficializacao(perfil, { mesRef: '2099-01-01' }));
    assert.equal(connection.calls.length, 1);
  });
}

test('competencia futura comeca quando o periodo operacional ainda nao iniciou', () => {
  // Dezembro/2026 vai de 30/11/2026 a 03/01/2027; janeiro/2027 comeca em 04/01/2027.
  assert.equal(isCompetenciaFutura('2027-01-01', '2026-12-02'), true);
  assert.equal(isCompetenciaFutura('2027-01-01', '2027-01-03'), true);
  assert.equal(isCompetenciaFutura('2027-01-01', '2027-01-04'), false);
  assert.equal(isCompetenciaFutura('2026-12-01', '2026-11-29'), true);
  assert.equal(isCompetenciaFutura('2026-12-01', '2026-11-30'), false);
  assert.equal(isCompetenciaFutura('2026-11-01', '2026-12-02'), false);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'GERENTE' }, '2026-12-01', '2026-12-02'), false);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'LIDER' }, '2027-01-01', '2026-12-02'), true);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'RH' }, '2026-11-01', '2026-12-02'), true);
});

test('lider altera escala oficializada da competencia vigente, mas nao de mes encerrado', () => {
  // Dezembro/2026 vai de 30/11/2026 a 03/01/2027.
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'LIDER' }, '2026-12-01', '2026-12-18'), true);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'lider' }, '2026-12-01', '2027-01-03'), true);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'LIDER' }, '2026-12-01', '2027-01-04'), false);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'LIDER' }, '2026-11-01', '2026-12-18'), false);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'GERENTE' }, '2026-12-01', '2026-12-18'), false);
  // A liberacao expira em 03/01/2027: janeiro vigente volta a travar para o Lider.
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'LIDER' }, '2027-01-01', '2027-01-04'), false);
  assert.equal(podeAlterarEscalaOficializada({ perfil: 'RH' }, '2027-01-01', '2027-01-04'), true);
  assert.equal(podeRetificarEscalaOficializada({ perfil: 'LIDER' }), false);
});

test('editar dia grava origem USUARIO para passar pela trava', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  assert.match(source, /acao: 'EDITAR_DIA_ESCALA', origem: actor \? 'USUARIO' : 'SISTEMA'/);
});

for (const perfil of ['RH', 'ADMIN']) {
  test(`${perfil} grava retificacao apos oficializacao`, async () => {
    const connection = fakeConnection();
    await appendEvent(connection, posOficializacao(perfil));
    assert.equal(connection.calls.length, 1);
    assert.equal(connection.calls[0].binds.situacao, 'POS_OFICIALIZACAO');
  });
}

test('rascunho e fluxos de sistema/RM continuam liberados para outros perfis', async () => {
  const connection = fakeConnection();
  await appendEvent(connection, posOficializacao('LIDER', { situacao: 'RASCUNHO' }));
  await appendEvent(connection, posOficializacao('LIDER', { situacao: 'OFICIALIZADA', acao: 'OFICIALIZAR_ESCALA' }));
  await appendEvent(connection, posOficializacao('GERENTE', { origem: 'RM' }));
  await appendEvent(connection, posOficializacao(undefined, { origem: 'SISTEMA', actor: null }));
  assert.equal(connection.calls.length, 4);
});

test('inativacao de mes com escala oficializada exige RH ou ADMIN', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const body = source.slice(source.indexOf('async function inativarEscala'), source.indexOf('function diasTrabalhoAlterados'));
  assert.match(body, /podeAlterarEscalaOficializada\(actor, mesRef\)/);
  assert.match(body, /nvl\(p\.oficializada, 0\) = 1/);
  assert.match(body, /sgn_esc_rm_envio/);
  assert.ok(body.indexOf('assertPodeAlterarEscalaOficializada') < body.indexOf('set ativa = 0'));
});

test('interface bloqueia edicao de escala oficializada fora de RH e ADMIN', () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/EscalaMensal.tsx'), 'utf8');
  assert.match(source, /const isFutureCompetence = Boolean\(periodo && periodo\.inicio > localToday\(\)\);/);
  assert.match(source, /const canRectifyOfficial = canRectifyHistorical \|\| isFutureCompetence\n    \|\| \(user\.perfil === 'LIDER' && isCurrentCompetence\);/);
  assert.match(source, /Escala em vigência, para fazer alterações procure o RH da sua loja\./);
  assert.match(source, /const isOfficialLocked = \(employee: Funcionario\) => !canRectifyOfficial/);
  assert.ok((source.match(/isOfficialLocked\(/g) || []).length >= 7);
});

test('lider so troca horario de dia de trabalho em escala oficializada vigente', async () => {
  const trb = (hrEnt1) => ({ programacao: 'TRB', hrEnt1, hrSai1: '16:00', hrEnt2: '17:10', hrSai2: '21:24' });
  const horario = { alteracoes: [{ data: '2020-01-10', anterior: trb('11:50'), novo: trb('12:00') }] };
  const folga = { alteracoes: [{ data: '2020-01-10', anterior: { programacao: 'F' }, novo: trb('12:00') }] };

  const permitido = fakeConnection();
  await appendEvent(permitido, posOficializacao('LIDER', { somenteHorarioValidado: true, detalhe: horario }));
  assert.equal(permitido.calls.length, 1);

  for (const extra of [{ detalhe: horario }, { somenteHorarioValidado: true, detalhe: folga }]) {
    const bloqueado = fakeConnection();
    await assert.rejects(appendEvent(bloqueado, posOficializacao('LIDER', extra)), (error) => error.statusCode === 403);
    assert.equal(bloqueado.calls.length, 0);
  }
});

test('troca apenas de horario nao aceita mudar tipo do dia nem remover dia', () => {
  const { apenasHorarioDeTrabalho } = require('../src/services/escalaService');
  const { buildDiaAlteracoes } = require('../src/utils/scheduleDiff');
  const dia = (data, programacao, hrEnt1 = null) => ({ data, programacao, hrEnt1, hrSai1: hrEnt1 ? '16:00' : null });
  const anteriores = [dia('2026-12-10', 'TRB', '08:00'), dia('2026-12-11', 'F'), dia('2026-12-12', 'FDO')];
  const check = (novos) => apenasHorarioDeTrabalho(anteriores, novos, buildDiaAlteracoes(anteriores, novos));

  assert.equal(check([dia('2026-12-10', 'TRB', '09:00'), anteriores[1], anteriores[2]]), true);
  assert.equal(check([dia('2026-12-10', 'F'), anteriores[1], anteriores[2]]), false);
  assert.equal(check([anteriores[0], dia('2026-12-11', 'TRB', '08:00'), anteriores[2]]), false);
  assert.equal(check([anteriores[0], anteriores[1], dia('2026-12-12', 'F')]), false);
  assert.equal(check([dia('2026-12-10', 'TRB', '09:00'), anteriores[1]]), false);
  assert.equal(check([...anteriores, dia('2026-12-13', 'TRB', '08:00')]), false);
});

test('trava vale enquanto a escala aguarda reoficializacao', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const fn = source.slice(source.indexOf('async function funcionarioJaOficializadoNaCompetencia'), source.indexOf('function apenasHorarioDeTrabalho'));
  assert.match(fn, /nvl\(px\.oficializada, 0\) = 1/);
  assert.match(fn, /sgn_esc_rm_envio/);
  const mudanca = source.slice(source.indexOf('async function appendMudancaEscala'), source.indexOf('async function hasProgAtivaColumn'));
  assert.ok(mudanca.indexOf('assertAlteracaoPermitidaAposOficializacao') < mudanca.indexOf('update sgn_esc_rm_envio'));
  assert.match(source, /as ja_oficializada,/);
  const editor = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/EditarDiaEscala.tsx'), 'utf8');
  assert.match(editor, /disabled=\{hoursOnly \|\| \(plantao12x36 && diaPlantao\)\}/);
  assert.match(editor, /disabled=\{hoursOnly\} onClick=\{\(\) => setMode\('FDO'\)\}/);
  assert.match(editor, /disabled=\{hoursOnly\} onClick=\{\(\) => setMode\('FDX'\)\}/);
});

test('dia passado do mes vigente aceita so ajuste de horario de trabalho', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const fnStart = source.indexOf('function isAjusteSomenteHorarioTrabalho');
  const fnSrc = source.slice(fnStart, source.indexOf('function assertSemAlteracaoEmDiasBloqueados'));
  const helpers = new Function('normalizeDiaComparavel', 'formatDateValue', 'pick', 'isDiaBloqueadoParaEdicao', 'diasSaoIguais',
    `${fnSrc}; return { isAjusteSomenteHorarioTrabalho, getAlteracoesDiasBloqueados };`);
  const norm = (d) => ({ data: d.data, programacao: d.programacao || 'TRB', hrEnt1: d.hrEnt1 || null });
  const api = helpers(norm, (v) => String(v || '').slice(0, 10), (r, a, b) => r?.[a] ?? r?.[b],
    (data, hoje) => data < hoje, (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b)));
  const atuais = [{ data: '2026-12-05', programacao: 'TRB', hrEnt1: '08:00' }, { data: '2026-12-06', programacao: 'F' }];
  const horario = [{ data: '2026-12-05', programacao: 'TRB', hrEnt1: '09:00' }, atuais[1]];
  const folga = [{ data: '2026-12-05', programacao: 'F' }, atuais[1]];
  const trabalho = [atuais[0], { data: '2026-12-06', programacao: 'TRB', hrEnt1: '08:00' }];
  const opt = { permitirSomenteHorario: true };
  assert.deepEqual(api.getAlteracoesDiasBloqueados(atuais, horario, '2026-12-09', opt), []);
  assert.deepEqual(api.getAlteracoesDiasBloqueados(atuais, horario, '2026-12-09'), ['2026-12-05']);
  assert.deepEqual(api.getAlteracoesDiasBloqueados(atuais, folga, '2026-12-09', opt), ['2026-12-05']);
  assert.deepEqual(api.getAlteracoesDiasBloqueados(atuais, trabalho, '2026-12-09', opt), ['2026-12-06']);
  assert.deepEqual(api.getAlteracoesDiasBloqueados(atuais, [atuais[1]], '2026-12-09', opt), ['2026-12-05']);
  const tela = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/EscalaMensal.tsx'), 'utf8');
  assert.match(tela, /const isPastHoursOnly = \(date: string\) => !canRectifyHistorical && date < localToday\(\) && escala\?\.status !== 'FINALIZADA';/);
});
