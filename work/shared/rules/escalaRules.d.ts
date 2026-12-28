// Tipos de entrada deliberadamente abertos: as mesmas linhas da API (MAIUSCULAS) e do servico.
// A validacao na celula da v2 deve chamar estas funcoes em vez de reimplementar regra.
export type RegraVigente = { codigo: string; titulo: string; descricao: string };
export const REGRAS_VIGENTES: RegraVigente[];
export function isFolgaSemanal(dia: unknown): boolean;
export function timeToMinutes(value: unknown): number | null;
export function minutesToTime(value: number): string;
export function validateEscalaPayload(payload: unknown, options?: Record<string, unknown>): string[];
export function validarRegrasFuncionario(funcionario: Record<string, unknown>,
  onCritica: (...args: any[]) => void, options?: Record<string, unknown>): unknown;
export function getCriticasCoberturaMinima(funcionarios?: unknown[], percentualMinimo?: number, hojeIso?: string): unknown[];
export function validarCriticasEscopo(input: { lojaId: number | string; mesRef: string; funcionarios: unknown[] } & Record<string, unknown>): any[];
export function agruparCriticasPorSubsecao(input: { escala: unknown } & Record<string, unknown>): any[];
export type DiaPendente = { escfuncId: number; chapa?: string; nome?: string; data: string; motivo?: string };
export function criticasDiasPendentes(diasPendentes?: DiaPendente[]): { escfuncId: number; datas: string[]; mensagem: string }[];
