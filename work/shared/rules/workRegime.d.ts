export const REGULAR: '5X2';
export const TWELVE_THIRTY_SIX: '12X36';
export function isIsoDate(value: unknown): boolean;
/** Lanca erro se a ancora ou a data nao forem AAAA-MM-DD validas. */
export function isDutyDay(anchor: string, date: string): boolean;
export function effectiveRegime(employee: { REGIME_ESCALA?: string | null; regimeEscala?: string | null } | null | undefined): '5X2' | '12X36';
