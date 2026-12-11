const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  buildFuncionarioRascunho, buildFuncionariosRascunhoBalanceado, _private
} = require('../src/services/monthlyReleaseService');

const admitida = (extra = {}) => ({
  ESCFUNC_ID: 34, CHAPA: '0034', NOME: 'Admitida Dezembro', STATUS: 'A',
  ESCSECAO_ID: 20, ESCFUNCAO_ID: 30, DT_ADMISS: '2026-12-04',
  HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58', ...extra
});

test('geracao nao distribui dias antes da admissao registrada no RM', () => {
  const draft = buildFuncionarioRascunho(admitida(), null, '2026-12-01', '2026-12-03');
  assert.equal(draft.dias[0].data, '2026-12-04');
  assert.ok(!draft.dias.some((day) => day.data < '2026-12-04'));

  const [balanceado] = buildFuncionariosRascunhoBalanceado([admitida()], [], '2026-12-01', '2026-12-03');
  assert.ok(balanceado.dias.length > 0);
  assert.ok(!balanceado.dias.some((day) => day.data < '2026-12-04'));
});

test('admissao depois do periodo nao deixa dias elegiveis', () => {
  assert.equal(_private.temDiasElegiveis(admitida({ DT_ADMISS: '2027-01-10' }), '2026-12-01', '2026-12-03'), false);
  assert.equal(_private.temDiasElegiveis(admitida(), '2026-12-01', '2026-12-03'), true);
});

test('gravacao recusa programacao nova antes da admissao em todos os fluxos', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  const demissao = source.match(/assertSemNovaProgramacaoAposDemissao\(/g).length - 1;
  const admissao = source.match(/assertSemNovaProgramacaoAntesAdmissao\(/g).length - 1;
  assert.equal(admissao, demissao);
  assert.match(source, /Nao e permitido programar dias antes da admissao registrada no RM/);
});

test('RM ignora dias antes da admissao e tela bloqueia a celula', () => {
  const rm = fs.readFileSync(path.join(__dirname, '../src/services/rmIntegrationService.js'), 'utf8');
  assert.match(rm, /trunc\(d\.dt\) < trunc\(f\.dt_admiss\) then 'ADM'/);
  assert.match(rm, /'AFASTAMENTO', 'ADM'\]\.includes\(programacao\)/);
  const tela = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/EscalaMensal.tsx'), 'utf8');
  assert.match(tela, /disabled=\{quickBusy \|\| aposDemissao \|\| antesAdmissao/);
});

test('remocao de dias antes da admissao so por script e com previa', () => {
  const { parseArgs } = require('../scripts/remover-dias-antes-admissao');
  assert.deepEqual(parseArgs(['--loja=65', '--mes=2026-12']),
    { loja: 65, mesRef: '2026-12-01', escfuncId: null, apply: false, by: null });
  assert.throws(() => parseArgs(['--loja=65', '--mes=2026-12', '--apply', '--by=op']), /exige --escfunc/);
  assert.throws(() => parseArgs(['--loja=65', '--mes=2026-12', '--escfunc=1', '--apply']));
  const source = fs.readFileSync(path.join(__dirname, '../src/services/escalaService.js'), 'utf8');
  assert.match(source, /removerDiasAntesAdmissao && admissaoFuncionario/);
  assert.match(source, /filter\(\(data\) => data < admissaoFuncionario\)/);
  const rotas = fs.readFileSync(path.join(__dirname, '../src/routes/escalaRoutes.js'), 'utf8');
  assert.doesNotMatch(rotas, /removerDiasAntesAdmissao/);
});
