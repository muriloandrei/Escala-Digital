export type EstadoCobertura = 'FURO' | 'COBERTO' | 'ACIMA' | 'EXCESSO' | 'SEM_MINIMO';
export type FaixaCobertura = { horaIni: number; horaFim: number; escalados: number; minimo: number | null;
  minimoCadastrado?: number | null; necessidadeVendas?: number | null; estado: EstadoCobertura };
export type NecessidadeVendas = { COD_SECAO_BASE: string; data: string; horaIni: number; horaFim: number; pessoas: number; indice: number | null };
export type DiaCobertura = {
  faixas: FaixaCobertura[]; escalados: number; minimo: number | null; faixaCritica: [number, number] | null;
  estado: EstadoCobertura; trabalhando: number; folga: number; ausentes: number;
};
export type SecaoCobertura = {
  ESCSECAO_ID: number; COD_SECAO: string | null; COD_SECAO_BASE: string; DESCR: string | null;
  dias: Record<string, DiaCobertura>;
  resumo: { diasComFuro: number; faixasComFuro: number; temMinimo: boolean };
};
export type ResultadoCobertura = {
  datas: Array<{ data: string; diaSemana: number; rotulo: string }>;
  faixas: Array<{ horaIni: number; horaFim: number }>;
  secoes: SecaoCobertura[];
  total: { dias: Record<string, DiaCobertura> };
};
export type MinimoCobertura = { COD_SECAO_BASE: string; DIA_SEMANA: number; HORA_INI: number; HORA_FIM: number; QTDE_MIN: number };
export const DIAS_SEMANA: string[];
export function calcularCobertura(input: {
  dias?: Array<Record<string, unknown>>; secoes?: Array<Record<string, unknown>>; datas?: string[];
  faixas?: Array<[number, number]>; minimos?: MinimoCobertura[]; necessidades?: NecessidadeVendas[];
}): ResultadoCobertura;
export function codSecaoBase(codSecao?: string | null): string;
export function diaSemana(data: string): number;
export function intervalosPresenca(dia: Record<string, unknown>): Array<[number, number]>;
export function presencaMinima(pessoas: Array<Array<[number, number]>>, inicio: number, fim: number): number;
export function estadoFaixa(escalados: number, minimo: number | null | undefined, indiceMovimento?: number | null): EstadoCobertura;
