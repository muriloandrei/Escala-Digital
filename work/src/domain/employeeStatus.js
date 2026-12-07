// Situacoes do RM (SGN_ESC_FUNCIONARIO.STATUS) que permitem escala. Afastamentos com data
// de fim (como Y) entram: o RM nao devolve o status sozinho apos o retorno, e os dias do
// afastamento ja ficam protegidos pela tabela de ausencias (SGN_ESC_AUSENCIA).
const STATUS_PERMITE_ESCALA = ['A', 'F', 'P', 'Y', 'Z'];

function permiteEscala(status) {
  return STATUS_PERMITE_ESCALA.includes(String(status || 'A').trim().toUpperCase());
}

function statusPermiteEscalaSql(column, { negate = false } = {}) {
  const lista = STATUS_PERMITE_ESCALA.map((status) => `'${status}'`).join(', ');
  return `upper(trim(nvl(${column}, 'A'))) ${negate ? 'not in' : 'in'} (${lista})`;
}

module.exports = { permiteEscala, statusPermiteEscalaSql, STATUS_PERMITE_ESCALA };
