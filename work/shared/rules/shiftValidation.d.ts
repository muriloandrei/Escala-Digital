export type Horario = { HR_ENT1?: string | null; HR_SAI1?: string | null; HR_ENT2?: string | null; HR_SAI2?: string | null };
export type PerfilJornada = { workMinutes: number; intervalMinutes: number; exactInterval: boolean };
export const SHIFT_PROFILES: PerfilJornada[];
export const POST_SHIFT_PROFILES: PerfilJornada[];
/** Linha do tempo em minutos, virando a meia-noite quando preciso; null se invalido ou com 24h ou mais. */
export function unfoldShiftMinutes(values: Array<string | null | undefined>): number[] | null;
export function validateStandardShift(data: Horario, options?: {
  exactInterval?: boolean; workMinutes?: number; intervalMinutes?: number;
  allowProfiles?: boolean; allowPostProfiles?: boolean; profileKeys?: Set<string> | null;
}): string[];
export function validateApprenticeShift(data: Horario, profileKeys?: Set<string> | null): string[];
export function validate12x36Shift(data: Horario): string[];
/** FDO (folga de feriado) e FDX (folga Memorar). */
export const FOLGAS_ESPECIAIS: readonly ['FDO', 'FDX'];
export function isFolgaEspecial(programacao?: string | null): boolean;
export function isAbsentSecondPeriod(entry?: string | null, exit?: string | null): boolean;
