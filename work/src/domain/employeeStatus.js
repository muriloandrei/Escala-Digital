const { permiteEscala, STATUS_PERMITE_ESCALA } = require('../../shared/rules/employeeStatus');

// Mesma lista da regra compartilhada, para filtros em SQL.
function statusPermiteEscalaSql(column, { negate = false } = {}) {
  const lista = STATUS_PERMITE_ESCALA.map((status) => `'${status}'`).join(', ');
  return `upper(trim(nvl(${column}, 'A'))) ${negate ? 'not in' : 'in'} (${lista})`;
}

module.exports = { permiteEscala, statusPermiteEscalaSql, STATUS_PERMITE_ESCALA };
