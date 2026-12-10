export type CriticaComDatas = { escfuncId: number; mensagem: string; datas: string[]; bloqueante: boolean };
export function criticasComDatas(input: {
  funcionarios?: Array<Record<string, unknown>>; dias?: Array<Record<string, unknown>>;
  periodo?: { inicio: string; fim: string } | null; options?: Record<string, unknown>; hoje: string;
}): CriticaComDatas[];
export function dataIso(value: unknown): string | null;
