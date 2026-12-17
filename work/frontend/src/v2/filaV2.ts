// Regras puras do Modo Edicao da v2 (escopo v2, secoes 2.3 e 2.4): fila do auto-save, carimbos e
// celulas bloqueadas. Sem React e sem rede, para ser testado direto.
import type { DiaGrade, FuncionarioV2 } from './api';

export type Carimbo =
  | { tipo: 'TRABALHO' }
  | { tipo: 'HORARIO'; horario: HorarioCarimbo }
  | { tipo: 'FOLGA' }
  | { tipo: 'FDO' }
  | { tipo: 'FDX' };

export type HorarioCarimbo = {
  hrEnt1: string; hrSai1: string; hrEnt2?: string | null; hrSai2?: string | null;
  jornadaMinutos?: number | null; intervaloMinutos?: number | null; descr?: string | null;
};

export type Operacao = {
  clientOpId: string;
  escfuncId: number;
  data: string;
  programacao: 'TRB' | 'F' | 'FDO' | 'FDX';
  horario: HorarioCarimbo | null;
};

export const DEBOUNCE_MS = 1500;
export const LOTE_IMEDIATO = 50;
export const LOTE_MAXIMO = 200;

export const chaveCelula = (escfuncId: number, data: string) => `${escfuncId}|${data}`;

// Pinturas na mesma celula se fundem: vale a ultima, que entra no fim da fila.
export function enfileirar(fila: Operacao[], operacao: Operacao): Operacao[] {
  const chave = chaveCelula(operacao.escfuncId, operacao.data);
  return [...fila.filter((item) => chaveCelula(item.escfuncId, item.data) !== chave), operacao];
}

export function separarLote(fila: Operacao[], maximo = LOTE_MAXIMO): [Operacao[], Operacao[]] {
  return [fila.slice(0, maximo), fila.slice(maximo)];
}

// Resumo da retificacao concluida, para o aviso da tela.
export function textoRetificacao(retificacao: { funcionarios: number; statusRm: Record<string, number>;
  rm: { status: string; assincrono: boolean; enviados: number; falhas: number } }): string {
  const partes = [`Retificação oficializada para ${retificacao.funcionarios} funcionário(s).`];
  const semImpacto = retificacao.statusRm.SEM_IMPACTO_RM || 0;
  const aguardando = retificacao.statusRm.AGUARD_RECONCILIACAO || 0;
  if (semImpacto) partes.push(`${semImpacto} só com troca de horário: nada a enviar ao RM.`);
  if (aguardando) partes.push(`${aguardando} aguardando conferência de envio anterior incerto; nada foi enviado ainda.`);
  const status = retificacao.rm.status;
  if (retificacao.rm.assincrono || status === 'PENDENTE') partes.push('Folgas na fila de envio ao RM.');
  else if (status === 'ENVIADO') partes.push('Folgas enviadas ao RM.');
  else if (status === 'FALHA') partes.push('Falha no envio ao RM: confira em Reenvio RM.');
  else if (status === 'INCERTO') partes.push('Envio ao RM incerto: confira em Reenvio RM antes de reenviar.');
  return partes.join(' ');
}

// Nova tentativa em 2, 4, 8... ate 60 s.
export function esperaNovaTentativa(tentativa: number) {
  return Math.min(60000, 2000 * 2 ** Math.max(0, tentativa - 1));
}

// Celula que nao recebe tinta, com o motivo mostrado no hover. O servidor confere de novo.
export function motivoBloqueio(funcionario: FuncionarioV2, dia: DiaGrade | undefined, data: string, hoje: string,
  oficializada: boolean, retroativo = false): string | null {
  if (oficializada) return 'Escala oficializada: a retificação precisa de quem pode oficializar escalas.';
  if (!dia) return 'Dia sem escala gerada.';
  if (dia.ausencia) return `Coberto por ${dia.motivoAusencia || 'ausência do RM'}.`;
  if (data < hoje && !retroativo) return 'Dia já passado.';
  if (funcionario.DT_ADMISS && data < funcionario.DT_ADMISS) return `Antes da admissão (${funcionario.DT_ADMISS}).`;
  if (funcionario.DT_DEMISS && data > funcionario.DT_DEMISS) return `Depois da demissão (${funcionario.DT_DEMISS}).`;
  if (dia.fixo) return 'Dia com fixo: altere pelo editor de fixos da escala atual.';
  return null;
}

// Dia otimista mostrado na hora, antes da confirmacao do servidor.
export function diaPintado(dia: DiaGrade, operacao: Operacao): DiaGrade {
  if (operacao.programacao !== 'TRB' || !operacao.horario) {
    return { ...dia, programacao: operacao.programacao, ent1: operacao.programacao, sai1: operacao.programacao,
      ent2: operacao.programacao, sai2: operacao.programacao, jornadaMinutos: null, intervaloMinutos: null };
  }
  const horario = operacao.horario;
  return { ...dia, programacao: 'TRB', ent1: horario.hrEnt1, sai1: horario.hrSai1, ent2: horario.hrEnt2 || null,
    sai2: horario.hrSai2 || null, jornadaMinutos: horario.jornadaMinutos ?? null, intervaloMinutos: horario.intervaloMinutos ?? null };
}

export function mesmoConteudo(a: DiaGrade | undefined, b: DiaGrade | undefined) {
  if (!a || !b) return false;
  const tipo = (dia: DiaGrade) => String(dia.programacao || '').toUpperCase();
  if (tipo(a) !== tipo(b)) return false;
  if (tipo(a) !== 'TRB') return true;
  return a.ent1 === b.ent1 && a.sai1 === b.sai1 && (a.ent2 || null) === (b.ent2 || null) && (a.sai2 || null) === (b.sai2 || null);
}

// Celulas de um retangulo (arrastar ou Shift+clique), por indice de linha e coluna.
export function retangulo(origem: { linha: number; coluna: number }, destino: { linha: number; coluna: number }) {
  const celulas: Array<{ linha: number; coluna: number }> = [];
  for (let linha = Math.min(origem.linha, destino.linha); linha <= Math.max(origem.linha, destino.linha); linha += 1) {
    for (let coluna = Math.min(origem.coluna, destino.coluna); coluna <= Math.max(origem.coluna, destino.coluna); coluna += 1) {
      celulas.push({ linha, coluna });
    }
  }
  return celulas;
}

// Linha do dia no formato das regras de shared/rules (criticas e cobertura).
export function diaParaRegra(dia: DiaGrade, escsecaoId: number) {
  return {
    escfuncId: dia.escfuncId, ESCFUNC_ID: dia.escfuncId, ESCSECAO_ID: escsecaoId, data: dia.data, DT: dia.data,
    programacao: dia.programacao, PROGRAMACAO: dia.programacao,
    hrEnt1: dia.ent1, hrSai1: dia.sai1, hrEnt2: dia.ent2, hrSai2: dia.sai2,
    HR_ENT1: dia.ent1, HR_SAI1: dia.sai1, HR_ENT2: dia.ent2, HR_SAI2: dia.sai2,
    jornadaMinutos: dia.jornadaMinutos, intervaloMinutos: dia.intervaloMinutos,
    JORNADA_MINUTOS: dia.jornadaMinutos, INTERVALO_MINUTOS: dia.intervaloMinutos,
    AUSENCIA_OBRIGATORIA: dia.ausencia ? 1 : 0,
  };
}
