import type { DiaEscala, Funcionario } from './api';
import { inferStandardProfile, validateStandardHours, type StandardHours } from './shiftValidation';

export function quickShiftProfile(hours: { HR_ENT1?: string | null; HR_SAI1?: string | null; HR_ENT2?: string | null; HR_SAI2?: string | null }) {
  if (!hours.HR_ENT2 && !hours.HR_SAI2) {
    const start = /^\d{2}:\d{2}$/.test(hours.HR_ENT1 || '') ? Number(hours.HR_ENT1!.slice(0, 2)) * 60 + Number(hours.HR_ENT1!.slice(3)) : 0;
    const end = /^\d{2}:\d{2}$/.test(hours.HR_SAI1 || '') ? Number(hours.HR_SAI1!.slice(0, 2)) * 60 + Number(hours.HR_SAI1!.slice(3)) : 0;
    return { work: (end - start + 1440) % 1440, interval: 0 };
  }
  return inferStandardProfile({ HR_ENT1: hours.HR_ENT1 || '', HR_SAI1: hours.HR_SAI1 || '',
    HR_ENT2: hours.HR_ENT2 || '', HR_SAI2: hours.HR_SAI2 || '' }, { work: 528, interval: 70 });
}

export function quickShift(employee: Funcionario, reference?: DiaEscala, domingo6h = false, mesRef?: string) {
  const apprentice = /APRENDIZ/i.test(employee.FUNCAO_DESCR || '');
  if (apprentice) {
    const source = employee.HR_ENT1 && employee.HR_SAI1 ? employee
      : reference?.PROGRAMACAO === 'TRB' ? reference : employee;
    if (source.HR_ENT1 && source.HR_SAI1) {
      return { HR_ENT1: source.HR_ENT1, HR_SAI1: source.HR_SAI1,
        HR_ENT2: source.HR_ENT2 || null, HR_SAI2: source.HR_SAI2 || null };
    }
    const start = employee.HR_ENT1 || '08:00';
    const match = /^(\d{2}):(\d{2})$/.exec(start);
    const entry = match && Number(match[1]) < 24 && Number(match[2]) < 60
      ? Number(match[1]) * 60 + Number(match[2]) : 480;
    const first = entry >= 0 && entry + 315 < 1440 ? entry : 480;
    const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    return { HR_ENT1: clock(first), HR_SAI1: clock(first + 315), HR_ENT2: null, HR_SAI2: null };
  }
  const from = (source?: Funcionario | DiaEscala): StandardHours => ({
    HR_ENT1: source?.HR_ENT1 || '', HR_SAI1: source?.HR_SAI1 || '',
    HR_ENT2: source?.HR_ENT2 || '', HR_SAI2: source?.HR_SAI2 || '',
  });
  const fallback = { HR_ENT1: '08:00', HR_SAI1: '12:00', HR_ENT2: '13:10', HR_SAI2: '17:58' };
  const base = [from(employee), from(reference), fallback].find((hours) => {
    const profile = quickShiftProfile(hours);
    return profile.work > 0 && !validateStandardHours(hours, profile.work, profile.interval);
  }) || fallback;
  return mesRef ? converterJornada824(base, mesRef) : base;
}

const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const minutesClock = (value: number) => {
  const total = (value + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

// Mesma regra de converterJornada824 (monthlyReleaseService): a partir de 2026-12 a jornada
// de 8h48 vira 8h24, mantendo o intervalo de 1h10 e encurtando o segundo periodo.
export function converterJornada824(hours: StandardHours, mesRef: string): StandardHours {
  if (String(mesRef || '').slice(0, 7) < '2026-12' || !hours.HR_ENT2 || !hours.HR_SAI2) return hours;
  const profile = quickShiftProfile(hours);
  if (profile.work !== 528) return hours;
  const segundoPeriodo = (clockMinutes(hours.HR_SAI2) - clockMinutes(hours.HR_ENT2) + 1440) % 1440;
  const retorno = clockMinutes(hours.HR_SAI1) + 70;
  return { ...hours, HR_ENT2: minutesClock(retorno), HR_SAI2: minutesClock(retorno + segundoPeriodo - 24) };
}
