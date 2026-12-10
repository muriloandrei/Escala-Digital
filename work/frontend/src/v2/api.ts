import { deleteJson, getJson, postJson, putJson } from '../api';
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
  metas?: MetaProdutividade[];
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
  return getJson<{ enabled: boolean; piloto: PilotoLinha[]; regimeMisto?: boolean }>(`/api/v2/piloto/${encodeURIComponent(lojaId)}`, signal);
}

export function salvarPiloto(lojaId: string, payload: { usuarioId?: number | null; recurso: string; dtIni: string; dtFim?: string | null; ativo?: boolean }) {
  return putJson<{ enabled: boolean; piloto: PilotoLinha[] }>(`/api/v2/piloto/${encodeURIComponent(lojaId)}`, payload);
}

export function salvarRegimeMisto(lojaId: string, habilitado: boolean) {
  return putJson<{ regimeMisto: boolean }>(`/api/v2/regime-misto/${encodeURIComponent(lojaId)}`, { habilitado });
}

export type DiaGrade = {
  escfuncId: number; data: string; programacao: string | null;
  ent1: string | null; sai1: string | null; ent2: string | null; sai2: string | null;
  jornadaMinutos: number | null; intervaloMinutos: number | null; revisao: number | null;
  fixo: boolean; justificativa: string | null; ausencia: boolean; motivoAusencia: string | null;
};
export type FuncionarioV2 = {
  ESCFUNC_ID: number; CHAPA: string | null; NOME: string | null; FUNCAO_DESCR: string | null;
  ESCSUBSECAO_ID: number | null; SUBSECAO_DESCR: string | null; REGIME_ESCALA: string;
  DT_ADMISS: string | null; DT_DEMISS: string | null; STATUS: string | null; REVISAO: number | null; SEM_CADASTRO: boolean;
  DT_HR_INCL?: string | null; DT_TRANSFERENCIA?: string | null; DT_ANCORA_12X36?: string | null;
  HR_ENT1?: string | null; HR_SAI1?: string | null; HR_ENT2?: string | null; HR_SAI2?: string | null;
};
export type HorarioPadrao = { ESCHORPAD_ID: number; DESCR: string | null; HR_ENT1: string | null; HR_SAI1: string | null;
  HR_ENT2: string | null; HR_SAI2: string | null; JORNADA_MINUTOS: number | null; INTERVALO_MINUTOS: number | null; LIBERAR_HORARIO_APRENDIZ: number };
export type CriticaV2 = { escfuncId: number; mensagem: string; datas: string[]; bloqueante: boolean };
export type StatusRm = 'ENVIADO' | 'NA_FILA' | 'FALHA' | 'INCERTO' | 'SEM_ENVIO';
export type RmFuncionario = { status: StatusRm; revisao: number | null; revisaoSuperada: boolean; tentativas: number;
  atualizadoEm: string | null; motivo?: string };
export type SecaoV2 = { ESCSECAO_ID: number; COD_SECAO: string | null; DESCR: string | null; FUNCIONARIOS?: number; OFICIALIZADA: number };
export type EscalaV2Resposta = {
  lojaId: number; mesRef: string; periodo: { inicio: string; fim: string }; status: string | null; escalaGerada: boolean;
  feriados: Array<{ data: string; nome: string }>;
  secoes: SecaoV2[]; secao: SecaoV2 | null;
  funcionarios: FuncionarioV2[]; dias: DiaGrade[]; criticas: CriticaV2[];
  cobertura: null | { minimoDisponivel: boolean; minimos?: MinimoCobertura[];
    necessidades?: import('../../../shared/rules/cobertura').NecessidadeVendas[]; meta?: number | null; faixas: Array<{ horaIni: number; horaFim: number }>;
    dias: Record<string, import('../../../shared/rules/cobertura').DiaCobertura>; resumo: unknown };
  rm: { porFuncionario: Record<string, RmFuncionario>; resumo: Record<StatusRm, number> | null };
  regras?: { domingo1x1: boolean; allowedProfiles: string[]; apprenticeProfiles: string[] };
  domingoAnterior?: Record<string, { DT: string | null; PROGRAMACAO: string | null }>;
  horarios?: HorarioPadrao[];
  edicao?: { permitida: boolean; regimeMisto?: boolean; regime?: boolean; retificacao?: boolean; retroativo?: boolean };
};
export type HistoricoDia = { eventoId: number; quando: string; login: string; acao: string; origem: string; situacao: string;
  anterior: Record<string, unknown> | null; novo: Record<string, unknown> | null; justificativa: string | null };

export function podeVerEscalaV2(acesso: AcessoV2 | null) {
  return Boolean(acesso?.enabled && acesso.recursos.includes('VISUALIZAR') && acesso.paginas.escalaV2);
}

export function getEscalaV2(lojaId: string, mesRef: string, secao: string | null, signal?: AbortSignal) {
  const params = new URLSearchParams({ lojaId, mesRef });
  if (secao) params.set('secao', secao);
  return getJson<EscalaV2Resposta>(`/api/v2/escala?${params}`, signal);
}

export function getHistoricoDia(lojaId: string, mesRef: string, escfuncId: number, data: string, signal?: AbortSignal) {
  return getJson<{ historico: HistoricoDia[] }>(`/api/v2/escala/dia?${new URLSearchParams({ lojaId, mesRef,
    escfuncId: String(escfuncId), data })}`, signal);
}

// Aba Funcionarios (etapa 2, parte 2): horario-base e jornada em lote, com previa.
export type HorarioBaseV2 = { hrEnt1: string; hrSai1: string; hrEnt2: string | null; hrSai2: string | null;
  jornadaMinutos: number | null; intervaloMinutos: number | null };
export type ItemPreviaHorario = { escfuncId: number; nome: string | null; chapa: string | null;
  situacao: 'APLICAR' | 'SEM_MUDANCA' | 'BLOQUEADO'; motivo: string | null; diasAlterados?: number; diasFixos?: number;
  possuiEscala?: boolean; revisao?: number | null };
export type PreviaHorario = { operacaoId?: string | null; itens: ItemPreviaHorario[]; totais: { afetados: number; diasAlterados: number;
  diasFixosPreservados: number; bloqueados: number; semMudanca: number; competenciasParaReoficializar: string[] } };
export type PedidoHorarioV2 = { lojaId: number; mesRef: string; escsecaoId: number; escfuncIds: number[]; horario: HorarioBaseV2 };

export function previaHorarioV2(pedido: PedidoHorarioV2) {
  return postJson<PreviaHorario>('/api/v2/escala/funcionarios/horario/previa', pedido);
}

export function aplicarHorarioV2(pedido: PedidoHorarioV2) {
  return postJson<PreviaHorario>('/api/v2/escala/funcionarios/horario', pedido);
}

// Regime por funcionario (etapa 2b).
export type ItemPreviaRegime = { escfuncId: number; nome: string | null; chapa: string | null; regimeAtual: string | null;
  situacao: 'APLICAR' | 'SEM_MUDANCA' | 'BLOQUEADO'; motivo: string | null; possuiRascunho?: boolean };
export type PreviaRegime = { operacaoId?: string | null; itens: ItemPreviaRegime[];
  totais: { afetados: number; comRascunho: number; bloqueados: number; semMudanca: number };
  regeracao?: { ok: boolean; funcionarios: number; motivo: string | null } | null };
export type PedidoRegimeV2 = { lojaId: number; mesRef: string; escsecaoId: number; escfuncIds: number[]; regime: '5X2' | '12X36';
  dtAncora: string | null; horario: { hrEnt1: string; hrSai1: string; hrEnt2: string; hrSai2: string } | null; regerar?: boolean };

export function previaRegimeV2(pedido: PedidoRegimeV2) {
  return postJson<PreviaRegime>('/api/v2/escala/funcionarios/regime/previa', pedido);
}

export function aplicarRegimeV2(pedido: PedidoRegimeV2) {
  return postJson<PreviaRegime>('/api/v2/escala/funcionarios/regime', pedido);
}

// Aceita a competencia digitada como AAAA-MM no endereco; a API exige AAAA-MM-01.
export function normalizarMesRef(mesRef: string) {
  return /^\d{4}-\d{2}$/.test(mesRef) ? `${mesRef}-01` : mesRef;
}

// Movimento de vendas (etapa 4): indice 1-5 por dia e faixa; cupons e R$ so com a permissao vendas-valor.
export type MovimentoResposta = import('../../../shared/rules/movimento').ProjecaoMovimento & {
  lojaId: number; mesRef: string; periodo: { inicio: string; fim: string }; incluirValores: boolean;
  indisponivel?: boolean; ultimaData?: string | null; ultimaCarga?: string | null;
};
export type { DiaMovimento, FaixaMovimento } from '../../../shared/rules/movimento';

export function podeVerMovimento(acesso: AcessoV2 | null) {
  return Boolean(acesso?.enabled && acesso.recursos.includes('VENDAS') && (acesso.paginas.cobertura || acesso.paginas.escalaV2));
}

export function getMovimento(lojaId: string, mesRef: string, signal?: AbortSignal) {
  return getJson<MovimentoResposta>(`/api/v2/movimento?${new URLSearchParams({ lojaId, mesRef })}`, signal);
}

// Etapa 4, parte 2: meta de produtividade, sugestao de minimo e datas especiais.
export type MetaProdutividade = { codSecaoBase: string; meta: number; mesIni: string; usuario: string | null };
export type ProdutividadeObservada = import('../../../shared/rules/movimento').Produtividade & {
  codSecaoBase: string; de: string; ate: string; diasEscala: number };
export type SugestaoMinimos = { codSecaoBase: string; meta: number; perfil: { de: string; ate: string };
  itens: Array<{ diaSemana: number; horaIni: number; horaFim: number; qtdeMin: number | null }> };
export type DataEspecial = { id: number; loja: number | null; data: string; tipo: string; fator: number; descr: string | null; usuario: string | null };

export function getMetas(lojaId: string, mesRef: string, signal?: AbortSignal) {
  return getJson<{ metas: MetaProdutividade[] }>(`/api/v2/produtividade?${new URLSearchParams({ lojaId, mesRef })}`, signal);
}
export function salvarMeta(payload: { lojaId: number; mesRef: string; codSecao: string; meta: number | null }) {
  return putJson<{ meta: { codSecaoBase: string; meta: number | null } }>('/api/v2/produtividade', payload);
}
export function getProdutividadeObservada(lojaId: string, codSecao: string, signal?: AbortSignal) {
  return getJson<ProdutividadeObservada>(`/api/v2/produtividade/observada?${new URLSearchParams({ lojaId, codSecao })}`, signal);
}
export function getSugestaoMinimos(lojaId: string, mesRef: string, codSecao: string, meta?: number) {
  const params = new URLSearchParams({ lojaId, mesRef, codSecao });
  if (meta) params.set('meta', String(meta));
  return getJson<SugestaoMinimos>(`/api/v2/cobertura-minima/sugestao?${params}`);
}
export function getDatasEspeciais(lojaId: string, mesRef: string, signal?: AbortSignal) {
  return getJson<{ datas: DataEspecial[]; tipos: string[] }>(`/api/v2/datas-especiais?${new URLSearchParams({ lojaId, mesRef })}`, signal);
}
export function salvarDataEspecial(payload: { lojaId: number; data: string; tipo: string; fator: number; descr?: string | null; geral?: boolean }) {
  return putJson<{ data: unknown }>('/api/v2/datas-especiais', payload);
}
export function removerDataEspecial(lojaId: string, id: number) {
  return deleteJson<{ id: number }>(`/api/v2/datas-especiais/${id}?${new URLSearchParams({ lojaId })}`);
}
