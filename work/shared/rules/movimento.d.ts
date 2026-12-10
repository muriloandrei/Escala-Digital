export type LinhaVenda = { data: string; hora: number; cupons?: number; itens?: number; valor?: number };
export type PerfilMovimento = {
  inicio: string; fim: string; semanas: number; diasComDados: number;
  porDiaHora: Record<string, { cupons: number; p80: number; itens: number; valor: number }>;
};
export type FaixaMovimento = { horaIni: number; horaFim: number; indice: number | null; cupons?: number; itens?: number; valor?: number };
export type DiaMovimento = {
  data: string; diaSemana: number; fator: number; indice: number | null;
  especial: { tipo: string; descr: string | null } | null; feriado: string | null;
  anoAnterior: { data: string; variacao: number | null; cupons?: number } | null;
  faixas: FaixaMovimento[]; cupons?: number; itens?: number; valor?: number;
};
export type ProjecaoMovimento = { semDados: boolean; semanasPerfil: number; diasComDados: number; dias: DiaMovimento[] };
export function perfilSemanal(linhas: Array<Record<string, unknown>>, opcoes: { ate: string; semanas?: number }): PerfilMovimento;
export function projetarMovimento(input: {
  datas?: string[]; faixas?: Array<[number, number]>; perfil?: PerfilMovimento | null;
  anoAnterior?: Array<Record<string, unknown>>; datasEspeciais?: Array<Record<string, unknown>>;
  feriados?: Array<{ data: string; nome?: string } | string>; incluirValores?: boolean;
}): ProjecaoMovimento;
export function indiceRelativo(valor: number, minimo: number, maximo: number): number | null;
export function diaSemana(data: string): number;
export function somarDias(data: string, dias: number): string;
