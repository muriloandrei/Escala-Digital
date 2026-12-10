// Situacoes do RM (SGN_ESC_FUNCIONARIO.STATUS) que permitem escala. Afastamentos com data
// de fim (como Y) entram: o RM nao devolve o status sozinho apos o retorno, e os dias do
// afastamento ja ficam protegidos pela tabela de ausencias (SGN_ESC_AUSENCIA).
const STATUS_PERMITE_ESCALA = ['A', 'F', 'P', 'Y', 'Z'];

function permiteEscala(status) {
  return STATUS_PERMITE_ESCALA.includes(String(status || 'A').trim().toUpperCase());
}

module.exports = { permiteEscala, STATUS_PERMITE_ESCALA };
