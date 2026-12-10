// Criticas por funcionario com as datas, para marcar a celula (escopo v2, secoes 2.2 e 2.3).
// Mesmas mensagens da v1: validateEscalaPayload chama validarRegrasFuncionario por pessoa.
// Usado pelo servidor (leitura v2) e pela tela (a cada pintura), sem copia de regra.
const { validarRegrasFuncionario } = require('./escalaRules');

function dataIso(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : null;
}

function campo(objeto, ...nomes) {
  for (const nome of nomes) if (objeto?.[nome] !== undefined && objeto?.[nome] !== null) return objeto[nome];
  return undefined;
}

// Bloqueante segue a oficializacao: sem data ou com alguma data de hoje em diante.
function criticasComDatas({ funcionarios = [], dias = [], periodo = null, options = {}, hoje }) {
  const diasPorFuncionario = new Map();
  for (const dia of dias) {
    const data = dataIso(campo(dia, 'data', 'DT'));
    if (!data || (periodo && (data < periodo.inicio || data > periodo.fim))) continue;
    const id = Number(campo(dia, 'escfuncId', 'ESCFUNC_ID'));
    if (!diasPorFuncionario.has(id)) diasPorFuncionario.set(id, []);
    diasPorFuncionario.get(id).push(dia);
  }
  const criticas = [];
  for (const funcionario of funcionarios) {
    const escfuncId = Number(campo(funcionario, 'escfuncId', 'ESCFUNC_ID'));
    const pessoa = {
      escfuncId, chapa: campo(funcionario, 'chapa', 'CHAPA'), nome: campo(funcionario, 'nome', 'NOME'),
      funcao: campo(funcionario, 'funcao', 'FUNCAO_DESCR'), dtAdmiss: campo(funcionario, 'dtAdmiss', 'DT_ADMISS'),
      dtHrIncl: campo(funcionario, 'dtHrIncl', 'DT_HR_INCL'), dtTransferencia: campo(funcionario, 'dtTransferencia', 'DT_TRANSFERENCIA'),
      regimeEscala: campo(funcionario, 'regimeEscala', 'REGIME_ESCALA'), dtAncora12x36: campo(funcionario, 'dtAncora12x36', 'DT_ANCORA_12X36'),
      dias: diasPorFuncionario.get(escfuncId) || []
    };
    if (!pessoa.dias.length) {
      criticas.push({ escfuncId, mensagem: `${pessoa.nome || pessoa.chapa || escfuncId}: escala sem dias gerados.`, datas: [], bloqueante: true });
      continue;
    }
    validarRegrasFuncionario(pessoa, ({ mensagem, datas }) => {
      const lista = (datas || []).map(dataIso).filter(Boolean);
      criticas.push({ escfuncId, mensagem, datas: lista, bloqueante: !lista.length || lista.some((data) => data >= hoje) });
    }, options);
  }
  return criticas;
}

module.exports = { criticasComDatas, dataIso };
