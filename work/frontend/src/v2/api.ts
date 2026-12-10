import { getJson, putJson } from '../api';
import type { ResultadoCobertura, MinimoCobertura } from '../../../shared/rules/cobertura';

export type { ResultadoCobertura, MinimoCobertura };
export type { DiaCobertura, EstadoCobertura, FaixaCobertura, SecaoCobertura } from '../../../shared/rules/cobertura';

export type AcessoV2 = {
  enabled: boolean;
  pilotoDisponivel?: boolean;
  recursos: string[];
  paginas: { escalaV2?: boolean; cobertura?: boolean; coberturaEditar?: boolean };
};

export type CoberturaResposta = ResultadoCobertura & {
  lojaId: number;
  mesRef: string;
  periodo: { inicio: string; fim: string };
  escalaGerada: boolean;
  oficializada: boolean;
  minimoDisponivel: boolean;
  semDadosMovimento: boolean;
  modo: 'AVISO' | 'BLOQUEIO';
};

export type ItemMinimo = { diaSemana: number; horaIni: number; horaFim: number; qtdeMin: number | null };
export type PilotoLinha = {
  PILOTO_ID: number; LOJA: number; USUARIO_ID: number | null; LOGIN?: string | null; NOME?: string | null;
  RECURSO: string; DT_INI: string; DT_FIM: string | null; ATIVO: number; USUARIO_ALTER?: string | null; ALTERADO_EM?: string | null;
};

const cacheAcesso = new Map<string, Promise<AcessoV2>>();

// Resposta do servidor por loja; erro (ex.: 404 com a v2 desligada) vira "sem acesso".
export function getAcessoV2(lojaId: string | number) {
  const chave = String(lojaId);
  if (!cacheAcesso.has(chave)) {
    cacheAcesso.set(chave, getJson<AcessoV2>(`/api/v2/acesso?${new URLSearchParams({ lojaId: chave })}`)
      .catch(() => ({ enabled: false, recursos: [], paginas: {} })));
  }
  return cacheAcesso.get(chave)!;
}

export function podeVerCobertura(acesso: AcessoV2 | null) {
  return Boolean(acesso?.enabled && acesso.recursos.includes('VISUALIZAR') && acesso.paginas.cobertura);
}

export function getCobertura(lojaId: string, mesRef: string, signal?: AbortSignal) {
  return getJson<CoberturaResposta>(`/api/v2/cobertura?${new URLSearchParams({ lojaId, mesRef })}`, signal);
}

export function getMinimos(lojaId: string, mesRef: string, signal?: AbortSignal) {
  return getJson<{ disponivel: boolean; minimos: MinimoCobertura[]; faixas: Array<{ horaIni: number; horaFim: number }> }>(
    `/api/v2/cobertura-minima?${new URLSearchParams({ lojaId, mesRef })}`, signal);
}

export function salvarMinimos(payload: { lojaId: number; mesRef: string; codSecao: string; itens: ItemMinimo[] }) {
  return putJson<{ minimos: MinimoCobertura[] }>('/api/v2/cobertura-minima', payload);
}

export function getPiloto(lojaId: string, signal?: AbortSignal) {
  return getJson<{ enabled: boolean; piloto: PilotoLinha[] }>(`/api/v2/piloto/${encodeURIComponent(lojaId)}`, signal);
}

export function salvarPiloto(lojaId: string, payload: { usuarioId?: number | null; recurso: string; dtIni: string; dtFim?: string | null; ativo?: boolean }) {
  return putJson<{ enabled: boolean; piloto: PilotoLinha[] }>(`/api/v2/piloto/${encodeURIComponent(lojaId)}`, payload);
}
