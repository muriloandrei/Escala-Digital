export type LinhaVenda = { data: string; hora: number; cupons?: number; itens?: number; valor?: number };
export type PerfilMovimento = {
  inicio: string; fim: string; semanas: number; diasComDados: number;
  porDiaHora: Record<string, { cupons: number; p80: number; itens: number; valor: number }>;
};
export type FaixaMovimento = { horaIni: number; horaFim: number; indice: number | null; cupons?: number; picoHora?: number; itens?: number; valor?: number };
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
export function necessidadePorMeta(picoHora: number | null | undefined, meta: number | null | undefined): number | null;
export type ProdutividadeFaixa = { horaIni: number; horaFim: number; horas: number; mediana: number | null; p75: number | null };
export type Produtividade = { horas: number; mediana: number | null; p75: number | null; metaSugerida: number | null; porFaixa: ProdutividadeFaixa[] };
export function produtividadeObservada(input: { vendas?: Array<Record<string, unknown>>; presencas?: Record<string, number>; faixas?: Array<[number, number]> }): Produtividade;
export function sugerirMinimos(input: { perfil?: PerfilMovimento | null; faixas?: Array<[number, number]>; meta?: number | null }):
  Array<{ diaSemana: number; horaIni: number; horaFim: number; qtdeMin: number | null }>;
