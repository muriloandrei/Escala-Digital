export function permiteEscala(status?: string | null) {
  return ['A', 'F', 'P', 'Y', 'Z'].includes(String(status || 'A').trim().toUpperCase());
}
