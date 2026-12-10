import { useCallback, useEffect, useRef, useState } from 'react';
import { createOperationId } from '../operationId';
import {
  DEBOUNCE_MS, LOTE_IMEDIATO, chaveCelula, enfileirar, esperaNovaTentativa, separarLote, type Operacao,
} from './filaV2';

export type EstadoSalvamento =
  | { tipo: 'SALVO' }
  | { tipo: 'PENDENTE'; n: number }
  | { tipo: 'SALVANDO'; n: number }
  | { tipo: 'SEM_CONEXAO'; n: number; proximaEm: number }
  | { tipo: 'ERRO'; mensagem: string };

export type ResultadoOperacao = { clientOpId: string; escfuncId: number; data: string;
  status: 'APLICADA' | 'CONFLITO' | 'BLOQUEADA'; motivo: string | null; revisao: number | null };
export type RespostaLote = { operacaoId: string | null; resultados: ResultadoOperacao[];
  linhas: Array<{ escfuncId: number; conflito: boolean; revisao?: number | null }> };
export type OutraSessao = { login: string; ultimaAtividade: string };

type Opcoes = {
  lojaId: string; mesRef: string; escsecaoId: number | null;
  onResposta: (resposta: RespostaLote, lote: Operacao[]) => void;
  onErro: (mensagem: string) => void;
};

const HEARTBEAT_MS = 60000;

export type Retificacao = { funcionarios: number; revisao: number; operacaoId: string;
  statusRm: Record<string, number>; rm: { status: string; assincrono: boolean; enviados: number; falhas: number } };
export type ResultadoConcluir = { ok: boolean; retificacao?: Retificacao | null; codigo?: string; erro?: string;
  erros?: string[]; funcionarios?: number };

async function postV2(path: string, body: unknown, keepalive = false) {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', keepalive,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 401) {
    window.location.assign('/');
    throw Object.assign(new Error('Sessão expirada. Entre novamente.'), { status: 401 });
  }
  const data = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, data };
}

// Sessao de edicao e fila do auto-save (escopo v2, secao 2.4). A tela nunca espera o servidor para aceitar
// a proxima pintura; um lote por vez em voo, com a revisao-base de cada funcionario no momento do envio.
export function useEdicaoV2({ lojaId, mesRef, escsecaoId, onResposta, onErro }: Opcoes) {
  const [ativa, setAtiva] = useState(false);
  const [estado, setEstado] = useState<EstadoSalvamento>({ tipo: 'SALVO' });
  const [pendentes, setPendentes] = useState<Set<string>>(new Set());
  const [outras, setOutras] = useState<OutraSessao[]>([]);
  const sessao = useRef<number | null>(null);
  const fila = useRef<Operacao[]>([]);
  const emVoo = useRef<Operacao[] | null>(null);
  const revisoes = useRef(new Map<number, number>());
  const tentativa = useRef(0);
  const erroFatal = useRef(false);
  const timer = useRef<number | null>(null);
  const callbacks = useRef({ onResposta, onErro });
  callbacks.current = { onResposta, onErro };
  const escopo = useRef({ lojaId, mesRef, escsecaoId });
  escopo.current = { lojaId, mesRef, escsecaoId };

  const atualizarPendentes = useCallback(() => {
    const todas = [...(emVoo.current || []), ...fila.current];
    setPendentes(new Set(todas.map((op) => chaveCelula(op.escfuncId, op.data))));
    if (emVoo.current) setEstado({ tipo: 'SALVANDO', n: todas.length });
    else if (fila.current.length) setEstado((atual) => (atual.tipo === 'SEM_CONEXAO' || atual.tipo === 'ERRO' ? atual : { tipo: 'PENDENTE', n: fila.current.length }));
    else setEstado((atual) => (atual.tipo === 'ERRO' ? atual : { tipo: 'SALVO' }));
  }, []);

  const limparTimer = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };

  const abrir = useCallback(async () => {
    const { lojaId: loja, mesRef: mes, escsecaoId: secao } = escopo.current;
    const resposta = await postV2('/api/v2/escala/sessao', { lojaId: Number(loja), mesRef: mes, escsecaoId: secao });
    if (!resposta.ok) throw new Error(resposta.data.error || 'Não foi possível abrir o Modo Edição.');
    sessao.current = Number(resposta.data.sessaoId);
    setOutras(resposta.data.outras || []);
    return sessao.current;
  }, []);

  // Devolve o lote a frente da fila, sem passar por cima de pinturas mais novas na mesma celula.
  const devolverLote = (lote: Operacao[]) => {
    const novas = new Set(fila.current.map((op) => chaveCelula(op.escfuncId, op.data)));
    fila.current = [...lote.filter((op) => !novas.has(chaveCelula(op.escfuncId, op.data))), ...fila.current];
  };

  const enviar = useCallback(async (keepalive = false): Promise<void> => {
    limparTimer();
    if (emVoo.current || !fila.current.length || !sessao.current) return;
    const { lojaId: loja, mesRef: mes, escsecaoId: secao } = escopo.current;
    const [lote, resto] = separarLote(fila.current);
    fila.current = resto;
    emVoo.current = lote;
    atualizarPendentes();
    const corpo = { sessaoId: sessao.current, lojaId: Number(loja), mesRef: mes, escsecaoId: secao,
      operacoes: lote.map((op) => ({ ...op, horario: op.horario ? {
        hrEnt1: op.horario.hrEnt1, hrSai1: op.horario.hrSai1, hrEnt2: op.horario.hrEnt2 || null, hrSai2: op.horario.hrSai2 || null,
        jornadaMinutos: op.horario.jornadaMinutos || null, intervaloMinutos: op.horario.intervaloMinutos ?? null } : null,
      revisaoBase: revisoes.current.get(op.escfuncId) ?? 0 })) };
    try {
      const resposta = await postV2('/api/v2/escala/alteracoes', corpo, keepalive);
      if (resposta.ok) {
        emVoo.current = null;
        tentativa.current = 0;
        erroFatal.current = false;
        for (const linha of (resposta.data as RespostaLote).linhas || []) {
          if (linha.revisao !== undefined && linha.revisao !== null) revisoes.current.set(linha.escfuncId, Number(linha.revisao));
        }
        callbacks.current.onResposta(resposta.data as RespostaLote, lote);
        setEstado({ tipo: 'SALVO' });
        atualizarPendentes();
        if (fila.current.length >= LOTE_IMEDIATO) void enviar(keepalive);
        else if (fila.current.length) timer.current = window.setTimeout(() => void enviar(), DEBOUNCE_MS);
        return;
      }
      emVoo.current = null;
      if (resposta.status === 409 && resposta.data.codigo === 'SESSAO_ENCERRADA') {
        devolverLote(lote);
        await abrir();
        return enviar(keepalive);
      }
      if (resposta.status >= 500 || (resposta.status === 409 && resposta.data.codigo === 'LOTE_EM_ANDAMENTO')) {
        throw Object.assign(new Error(resposta.data.error || 'Falha temporária.'), { temporaria: true });
      }
      // 4xx de regra ou permissao: o lote nao vai passar; a tela recarrega a escala.
      erroFatal.current = true;
      setEstado({ tipo: 'ERRO', mensagem: resposta.data.error || 'Não foi possível salvar.' });
      atualizarPendentes();
      callbacks.current.onErro(resposta.data.error || 'Não foi possível salvar.');
    } catch (error) {
      emVoo.current = null;
      devolverLote(lote);
      tentativa.current += 1;
      const espera = esperaNovaTentativa(tentativa.current);
      setEstado({ tipo: 'SEM_CONEXAO', n: fila.current.length, proximaEm: Date.now() + espera });
      setPendentes(new Set(fila.current.map((op) => chaveCelula(op.escfuncId, op.data))));
      timer.current = window.setTimeout(() => void enviar(), espera);
      if ((error as { status?: number }).status === 401) limparTimer();
    }
  }, [abrir, atualizarPendentes]);

  const adicionar = useCallback((operacoes: Array<Omit<Operacao, 'clientOpId'>>) => {
    for (const op of operacoes) fila.current = enfileirar(fila.current, { ...op, clientOpId: createOperationId() });
    atualizarPendentes();
    limparTimer();
    if (fila.current.length >= LOTE_IMEDIATO) void enviar();
    else timer.current = window.setTimeout(() => void enviar(), DEBOUNCE_MS);
  }, [atualizarPendentes, enviar]);

  const definirRevisoes = useCallback((lista: Array<{ escfuncId: number; revisao: number | null }>) => {
    for (const item of lista) if (item.revisao !== null && item.revisao !== undefined) revisoes.current.set(item.escfuncId, Number(item.revisao));
  }, []);

  const iniciar = useCallback(async () => {
    erroFatal.current = false;
    await abrir();
    setEstado({ tipo: 'SALVO' });
    setAtiva(true);
  }, [abrir]);

  // Espera a fila esvaziar (com limite) antes de concluir.
  const esvaziar = useCallback(async () => {
    for (let volta = 0; volta < 40 && (fila.current.length || emVoo.current); volta += 1) {
      if (!emVoo.current) await enviar();
      else await new Promise((resolve) => window.setTimeout(resolve, 250));
      if (tentativa.current > 0 || erroFatal.current) break;
    }
    return !fila.current.length && !emVoo.current;
  }, [enviar]);

// Concluir: esvazia a fila e fecha a sessao. Na retificacao (escala ja oficializada) o servidor pede a
  // justificativa e reoficializa; com erro de regra a sessao continua aberta para corrigir.
  const concluir = useCallback(async (justificativa?: string): Promise<ResultadoConcluir> => {
    const vazia = await esvaziar();
    if (!vazia) return { ok: false, erro: 'Ainda há alterações não salvas. Confira a conexão e tente concluir de novo.' };
    let retificacao: Retificacao | null = null;
    if (sessao.current) {
      const resposta = await postV2(`/api/v2/escala/sessao/${sessao.current}/concluir`,
        { lojaId: Number(escopo.current.lojaId), ...(justificativa ? { justificativa } : {}) }).catch(() => null);
      if (!resposta) return { ok: false, erro: 'Sem conexão para concluir. Tente de novo.' };
      if (!resposta.ok) {
        return { ok: false, codigo: resposta.data.codigo, erro: resposta.data.error || 'Não foi possível concluir a edição.',
          erros: resposta.data.errors || [], funcionarios: resposta.data.funcionarios };
      }
      retificacao = resposta.data.retificacao || null;
    }
    sessao.current = null;
    setAtiva(false);
    setOutras([]);
    return { ok: true, retificacao };
  }, [esvaziar]);

  const descartarPendentes = useCallback(() => {
    fila.current = [];
    limparTimer();
    atualizarPendentes();
  }, [atualizarPendentes]);

  const operacoesPendentes = useCallback(() => [...(emVoo.current || []), ...fila.current], []);

  // Heartbeat a cada 60 s; avisa outras sessoes abertas na secao (nao bloqueia).
  useEffect(() => {
    if (!ativa) return undefined;
    const intervalo = window.setInterval(() => {
      if (!sessao.current) return;
      void postV2(`/api/v2/escala/sessao/${sessao.current}/heartbeat`, { lojaId: Number(escopo.current.lojaId) })
        .then((resposta) => {
          if (resposta.ok) setOutras(resposta.data.outras || []);
          else if (resposta.data.codigo === 'SESSAO_ENCERRADA') void abrir().catch(() => null);
        }).catch(() => null);
    }, HEARTBEAT_MS);
    return () => window.clearInterval(intervalo);
  }, [ativa, abrir]);

  // Saida da pagina: envia o pendente com keepalive e pergunta antes de sair com pendencia.
  useEffect(() => {
    if (!ativa) return undefined;
    const antesDeSair = (event: BeforeUnloadEvent) => {
      if (!fila.current.length && !emVoo.current) return;
      void enviar(true);
      event.preventDefault();
      event.returnValue = '';
    };
    const oculta = () => { if (document.visibilityState === 'hidden') void enviar(true); };
    const saindo = () => { void enviar(true); };
    window.addEventListener('beforeunload', antesDeSair);
    document.addEventListener('visibilitychange', oculta);
    window.addEventListener('pagehide', saindo);
    return () => {
      window.removeEventListener('beforeunload', antesDeSair);
      document.removeEventListener('visibilitychange', oculta);
      window.removeEventListener('pagehide', saindo);
      void enviar(true);
    };
  }, [ativa, enviar]);

  useEffect(() => () => limparTimer(), []);

  return { ativa, estado, pendentes, outras, iniciar, concluir, adicionar, enviar, definirRevisoes,
    descartarPendentes, operacoesPendentes };
}
