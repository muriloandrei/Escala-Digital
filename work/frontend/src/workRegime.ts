import { isDutyDay } from '../../shared/rules/workRegime';

// Mesma regra do backend (shared/rules/workRegime). Na tela, data invalida nao e dia de plantao.
export function isDutyDay12x36(anchor: string, date: string): boolean {
  try {
    return isDutyDay(String(anchor || '').slice(0, 10), String(date || '').slice(0, 10));
  } catch {
    return false;
  }
}
