import type { DiaEscala, Funcionario } from './api';

export function compareEmployeesByShift(
  first: Funcionario,
  second: Funcionario,
  daysByEmployee: Map<string, Map<string, DiaEscala>>,
  dates: readonly string[],
) {
  const firstStart = (employee: Funcionario) => {
    const days = daysByEmployee.get(String(employee.ESCFUNC_ID));
    const shift = dates.map((date) => days?.get(date)).find((day) =>
      day && !day.AUSENCIA_OBRIGATORIA && String(day.PROGRAMACAO || 'TRB').toUpperCase() === 'TRB',
    );
    return shift?.HR_ENT1 || '99:99';
  };
  const label = (employee: Funcionario) => String(employee.NOME || employee.CHAPA || employee.ESCFUNC_ID || '');
  return firstStart(first).localeCompare(firstStart(second))
    || label(first).localeCompare(label(second), 'pt-BR')
    || Number(first.ESCFUNC_ID) - Number(second.ESCFUNC_ID);
}
