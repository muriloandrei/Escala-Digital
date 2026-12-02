const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { appendEvent, createOperationId, podeRetificarEscalaOficializada } = require('../src/services/escalaEventService');

function fakeConnection() {
  const calls = [];
  return { calls, async execute(sql, binds, options) { calls.push({ sql, binds, options }); return { rowsAffected: 1 }; } };
}

function posOficializacao(perfil, extra = {}) {
  return {
    operacaoId: createOperationId(), lojaId: 35, mesRef: '2026-12-01', escsecaoId: 20, escfuncId: 100,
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
      assert.match(error.message, /somente RH ou ADMIN/);
      return true;
    });
    assert.equal(connection.calls.length, 0);
  });
}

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
  assert.match(body, /podeRetificarEscalaOficializada\(actor\)/);
  assert.match(body, /nvl\(oficializada, 0\) = 1/);
  assert.ok(body.indexOf('assertPodeRetificarEscalaOficializada') < body.indexOf('set ativa = 0'));
});

test('interface bloqueia edicao de escala oficializada fora de RH e ADMIN', () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/EscalaMensal.tsx'), 'utf8');
  assert.match(source, /const canRectifyOfficial = canRectifyHistorical;/);
  assert.match(source, /const isOfficialLocked = \(employee: Funcionario\) => !canRectifyOfficial/);
  assert.ok((source.match(/isOfficialLocked\(/g) || []).length >= 7);
});
