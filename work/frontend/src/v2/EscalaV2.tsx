import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BarChart3, Check, ChevronLeft, ChevronRight, Pencil, Printer, Redo2, RefreshCw, Undo2, X } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { Funcionario, User } from '../api';
import { quickShift } from '../quickShift';
import { criticasComDatas } from '../../../shared/rules/criticasLinha';
import { calcularCobertura } from '../../../shared/rules/cobertura';
import { chaveCelula, diaParaRegra, diaPintado, mesmoConteudo, motivoBloqueio, retangulo, textoRetificacao, type Operacao } from './filaV2';
import { useEdicaoV2, type EstadoSalvamento } from './useEdicaoV2';
import FuncionariosV2 from './FuncionariosV2';
import {
  getAcessoV2, getEscalaV2, getHistoricoDia, podeVerCobertura,
  type AcessoV2, type CriticaV2, type DiaCobertura, type DiaGrade, type EscalaV2Resposta, type FuncionarioV2,
  type HistoricoDia, type RmFuncionario, type StatusRm,
  normalizarMesRef,
} from './api';
import { IndiceMovimento, textoMovimento } from './Movimento';
import { getMovimento, podeVerMovimento, type MovimentoResposta } from './api';
import './escala-v2.css';

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const RM: Record<StatusRm, { icone: string; texto: string }> = {
  ENVIADO: { icone: '✓', texto: 'Enviado ao RM' },
  NA_FILA: { icone: '⟳', texto: 'Na fila do RM' },
  FALHA: { icone: '!', texto: 'Falha no RM' },
  INCERTO: { icone: '?', texto: 'Incerto, aguardando conferência' },
  SEM_ENVIO: { icone: '—', texto: 'Sem envio' },
};
const COBERTURA = { FURO: '▼', COBERTO: '✓', ACIMA: '▲', EXCESSO: '◆', SEM_MINIMO: '–' } as const;
const COBERTURA_TEXTO = { FURO: 'Furo', COBERTO: 'Coberto', ACIMA: 'Acima', EXCESSO: 'Excesso fora de pico', SEM_MINIMO: 'Sem mínimo' } as const;
const PERFIS_RETIFICACAO = ['ADMIN', 'RH'];
const VAZIO = new Map<string, DiaGrade>();
const SEM_CRITICAS: CriticaV2[] = [];
const SEM_BLOQUEIOS = new Map<string, string>();
const MENSAGEM_VIGENCIA = 'Escala em vigência, para fazer alterações procure o RH da sua loja.';

type Selecao = { tipo: 'dia'; escfuncId: number; data: string } | { tipo: 'cobertura'; data: string } | null;
type Turno = '' | 'MANHA' | 'TARDE' | 'NOITE' | '12X36';

const diaMes = (data: string) => `${data.slice(8, 10)}/${data.slice(5, 7)}`;
const diaSemana = (data: string) => new Date(`${data}T12:00:00Z`).getUTCDay();
const hojeIso = () => new Date().toLocaleDateString('sv-SE');
const minutosTexto = (minutos: number | null) => (minutos === null || minutos === undefined ? '–'
  : `${Math.floor(minutos / 60)}h${String(minutos % 60).padStart(2, '0')}`);

function mesVizinho(mesRef: string, delta: number) {
  const data = new Date(`${mesRef.slice(0, 7)}-01T12:00:00Z`);
  data.setUTCMonth(data.getUTCMonth() + delta);
  return `${data.toISOString().slice(0, 7)}-01`;
}

function datasDoPeriodo(inicio: string, fim: string) {
  const datas: string[] = [];
  const atual = new Date(`${inicio}T12:00:00Z`);
  while (atual.toISOString().slice(0, 10) <= fim && datas.length < 42) {
    datas.push(atual.toISOString().slice(0, 10));
    atual.setUTCDate(atual.getUTCDate() + 1);
  }
  return datas;
}

function programacao(dia?: DiaGrade) {
  return String(dia?.programacao || '').trim().toUpperCase();
}

// Texto curto da celula, com icone e texto (nunca so cor).
function textoCelula(dia?: DiaGrade) {
  if (!dia) return { classe: 'vazio', texto: '', titulo: 'Sem dia gerado' };
  if (dia.ausencia) return { classe: 'ausencia', texto: programacao(dia) || 'AUS', titulo: dia.motivoAusencia || 'Ausência do RM' };
  const tipo = programacao(dia);
  if (tipo === 'TRB') return { classe: 'trabalho', texto: `${dia.ent1 || ''}\n${dia.sai2 || dia.sai1 || ''}`, titulo: 'Trabalho' };
  if (tipo === 'F') return { classe: 'folga', texto: 'F', titulo: 'Folga' };
  if (tipo === 'FDO') return { classe: 'fdo', texto: '◆ FDO', titulo: 'Folga Feriado (FDO): não conta como folga semanal; no RM vale como dia trabalhado' };
  if (tipo === 'FDX') return { classe: 'fdx', texto: '◇ FDX', titulo: 'Folga Memorar (FDX): não conta como folga semanal; no RM vale como dia trabalhado' };
  return { classe: 'outro', texto: tipo || '?', titulo: tipo || 'Sem programação' };
}

function turnoDe(funcionario: FuncionarioV2, dias: DiaGrade[]): Turno {
  if (funcionario.REGIME_ESCALA === '12X36') return '12X36';
  const entradas = dias.filter((dia) => programacao(dia) === 'TRB' && !dia.ausencia && /^\d{2}:\d{2}/.test(dia.ent1 || ''))
    .map((dia) => Number(dia.ent1!.slice(0, 2)));
  if (!entradas.length) return '';
  const contagem = new Map<number, number>();
  for (const hora of entradas) contagem.set(hora, (contagem.get(hora) || 0) + 1);
  const hora = [...contagem.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return hora < 11 ? 'MANHA' : hora < 17 ? 'TARDE' : 'NOITE';
}

type Celula = { linha: number; coluna: number };
type LinhaProps = {
  funcionario: FuncionarioV2; datas: string[]; dias: Map<string, DiaGrade>; criticas: CriticaV2[];
  rm?: RmFuncionario; linha: number; focoColuna: number | null; selecionada: string | null;
  feriados: Map<string, string>; edicao: boolean; pendentes: string; previa: string; bloqueios: Map<string, string>;
  onSelect: (escfuncId: number, data: string) => void;
  onPressionar: (celula: Celula, shift: boolean) => void; onEntrar: (celula: Celula) => void; onNome: (linha: number) => void;
};

// pendentes/previa chegam como texto (datas separadas por virgula) para o memo comparar por valor.
const LinhaFuncionario = memo(function LinhaFuncionario({ funcionario, datas, dias, criticas, rm, linha, focoColuna, selecionada, feriados,
  edicao, pendentes, previa, bloqueios, onSelect, onPressionar, onEntrar, onNome }: LinhaProps) {
  const datasComCritica = new Set(criticas.flatMap((item) => item.datas));
  const pendentesSet = new Set(pendentes ? pendentes.split(',') : []);
  const previaSet = new Set(previa ? previa.split(',') : []);
  const statusRm = rm?.status || 'SEM_ENVIO';
  const nome = funcionario.SEM_CADASTRO ? `Sem cadastro (${funcionario.CHAPA || funcionario.ESCFUNC_ID})` : funcionario.NOME;
  return <tr>
    <th scope="row" className="v2-name">
      {edicao ? <button type="button" className="v2-person v2-row-paint" onClick={() => onNome(linha)} title="Pintar a linha toda com o carimbo">{nome}</button>
        : <span className="v2-person">{nome}</span>}
      <small>{[funcionario.CHAPA, funcionario.FUNCAO_DESCR, funcionario.REGIME_ESCALA !== '5X2' ? funcionario.REGIME_ESCALA : null].filter(Boolean).join(' · ')}</small>
      <span className="v2-badges">
        <span className={`v2-rm ${statusRm.toLowerCase()}`} title={rm?.motivo || RM[statusRm].texto}>
          <span aria-hidden="true">{RM[statusRm].icone}</span> RM {RM[statusRm].texto.replace(/ ao RM| no RM/, '').toLowerCase()}
          {rm?.revisaoSuperada ? ' (revisão anterior)' : ''}
        </span>
        {criticas.length > 0 && <span className="v2-crit-count" title={criticas.map((item) => item.mensagem).join('\n')}>⚠ {criticas.length} crítica(s)</span>}
      </span>
    </th>
    {datas.map((data, coluna) => {
      const dia = dias.get(data);
      const celula = textoCelula(dia);
      const critica = datasComCritica.has(data);
      const bloqueio = edicao ? bloqueios.get(data) : undefined;
      const pendente = pendentesSet.has(data);
      const rotulo = `${nome}, ${DIAS[diaSemana(data)]} ${diaMes(data)}: ${celula.titulo}${celula.classe === 'trabalho' ? ` ${dia?.ent1}–${dia?.sai2 || dia?.sai1}` : ''}`
        + `${dia?.fixo ? ', fixo' : ''}${critica ? ', com crítica' : ''}${pendente ? ', não salvo ainda' : ''}${bloqueio ? `. Bloqueado: ${bloqueio}` : ''}`;
      return <td key={data} role="gridcell" tabIndex={focoColuna === coluna ? 0 : -1} data-linha={linha} data-coluna={coluna}
        aria-selected={selecionada === data} aria-label={rotulo} aria-disabled={bloqueio ? true : undefined} title={rotulo}
        className={`v2-cell ${celula.classe}${critica ? ' critica' : ''}${diaSemana(data) === 1 ? ' week-start' : ''}${feriados.has(data) ? ' feriado' : ''}`
          + `${bloqueio ? ' bloqueada' : ''}${previaSet.has(data) ? ' previa' : ''}`}
        onMouseDown={edicao ? (event) => { if (event.button === 0 && !event.altKey) { event.preventDefault(); onPressionar({ linha, coluna }, event.shiftKey); } } : undefined}
        onMouseEnter={edicao ? () => onEntrar({ linha, coluna }) : undefined}
        onClick={(event) => { if (!edicao || event.altKey) onSelect(funcionario.ESCFUNC_ID, data); }}>
        <span className="v2-cell-text">{celula.texto}</span>
        {dia?.fixo && <span className="v2-mark fixo" aria-hidden="true">▪</span>}
        {critica && <span className="v2-mark crit" aria-hidden="true">⚠</span>}
        {pendente && <span className="v2-mark pend" aria-hidden="true">●</span>}
      </td>;
    })}
  </tr>;
});

function PainelDia({ lojaId, mesRef, funcionario, data, dia, criticas, rm, onClose }: {
  lojaId: string; mesRef: string; funcionario: FuncionarioV2; data: string; dia?: DiaGrade; criticas: CriticaV2[];
  rm?: RmFuncionario; onClose: () => void;
}) {
  const [historico, setHistorico] = useState<HistoricoDia[] | null>(null);
  const [erro, setErro] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setHistorico(null);
    setErro('');
    getHistoricoDia(lojaId, mesRef, funcionario.ESCFUNC_ID, data, controller.signal)
      .then((resposta) => setHistorico(resposta.historico))
      .catch((reason) => { if (reason.name !== 'AbortError') setErro(reason.message); });
    return () => controller.abort();
  }, [lojaId, mesRef, funcionario.ESCFUNC_ID, data]);
  const doDia = criticas.filter((item) => item.datas.includes(data));
  const gerais = criticas.filter((item) => !item.datas.length);
  const statusRm = rm?.status || 'SEM_ENVIO';
  const celula = textoCelula(dia);
  return <>
    <div className="v2-panel-head">
      <div><h2>{funcionario.NOME || `Sem cadastro (${funcionario.CHAPA || funcionario.ESCFUNC_ID})`}</h2>
        <p>{DIAS[diaSemana(data)]} {diaMes(data)} · {funcionario.CHAPA || '–'} · {funcionario.FUNCAO_DESCR || '–'}</p></div>
      <button type="button" className="v2-close" onClick={onClose} aria-label="Fechar detalhes"><X size={16} /></button>
    </div>
    <dl className="v2-details">
      <dt>Programação</dt><dd>{celula.titulo}</dd>
      {programacao(dia) === 'TRB' && !dia?.ausencia && <>
        <dt>Horário</dt><dd>{dia?.ent1}–{dia?.sai1}{dia?.ent2 ? ` · ${dia.ent2}–${dia.sai2}` : ''}</dd>
        <dt>Jornada</dt><dd>{minutosTexto(dia?.jornadaMinutos ?? null)} · intervalo {minutosTexto(dia?.intervaloMinutos ?? null)}</dd>
      </>}
      {dia?.ausencia && <><dt>Ausência</dt><dd>{dia.motivoAusencia || 'Ausência do RM'}. Vem do RM e não é alterada na escala; folga coberta por ausência não conta nem vai ao RM.</dd></>}
      <dt>Origem</dt><dd>{dia?.fixo ? `Fixo da escala${dia.justificativa ? ` (${dia.justificativa})` : ''}` : dia?.revisao ? `Revisão ${dia.revisao}` : 'Gerado'}</dd>
      <dt>RM</dt><dd>{RM[statusRm].icone} {RM[statusRm].texto}{rm?.revisao !== null && rm?.revisao !== undefined ? ` · revisão ${rm.revisao}` : ''}
        {rm?.revisaoSuperada ? ' (há revisão mais nova)' : ''}{rm?.motivo ? ` · ${rm.motivo}` : ''}</dd>
    </dl>
    <h3>Críticas</h3>
    {!doDia.length && !gerais.length ? <p className="v2-muted">Nenhuma crítica neste dia.</p> : <ul className="v2-crit-list">
      {doDia.map((item, index) => <li key={`d${index}`} className={item.bloqueante ? 'bloqueante' : ''}>⚠ {item.mensagem}</li>)}
      {gerais.map((item, index) => <li key={`g${index}`} className={item.bloqueante ? 'bloqueante' : ''}>⚠ {item.mensagem}</li>)}
    </ul>}
    <h3>Alterações deste dia</h3>
    {erro ? <p className="notice error" role="alert">{erro}</p> : historico === null ? <p className="v2-muted" role="status">Carregando...</p>
      : !historico.length ? <p className="v2-muted">Sem alteração registrada; o dia está como foi gerado.</p>
        : <ul className="v2-history">{historico.map((item) => <li key={item.eventoId}>
          <strong>{new Date(item.quando).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</strong> · {item.login}
          <span>{String(item.anterior?.programacao || '–')} → {String(item.novo?.programacao || '–')}
            {item.novo?.hrEnt1 ? ` (${String(item.novo.hrEnt1)}–${String(item.novo.hrSai2 || item.novo.hrSai1 || '')})` : ''}</span>
          {item.justificativa && <small>{item.justificativa}</small>}
        </li>)}</ul>}
  </>;
}

function PainelCobertura({ data, dia, onClose }: { data: string; dia?: DiaCobertura; onClose: () => void }) {
  return <>
    <div className="v2-panel-head">
      <div><h2>Cobertura · {DIAS[diaSemana(data)]} {diaMes(data)}</h2>
        <p>Pessoas trabalhando no pior momento de cada faixa, sem ausências, folgas, FDO e FDX. A necessidade é o maior entre o mínimo cadastrado e o que o movimento de vendas pede.</p></div>
      <button type="button" className="v2-close" onClick={onClose} aria-label="Fechar detalhes"><X size={16} /></button>
    </div>
    {!dia ? <p className="v2-muted">Sem dados para o dia.</p> : <>
      <table className="v2-band-table"><thead><tr><th>Faixa</th><th>Escalados</th><th>Necessidade</th><th>Situação</th></tr></thead>
        <tbody>{dia.faixas.map((faixa) => <tr key={faixa.horaIni} className={faixa.estado.toLowerCase()}>
          <td>{String(faixa.horaIni).padStart(2, '0')}–{String(faixa.horaFim).padStart(2, '0')}</td><td>{faixa.escalados}</td>
          <td title={`Mínimo cadastrado: ${faixa.minimoCadastrado ?? '–'}; pelas vendas: ${faixa.necessidadeVendas ?? '–'}`}>{faixa.minimo ?? '–'}
            {faixa.necessidadeVendas !== null && faixa.necessidadeVendas !== undefined
              && <small> (vendas {faixa.necessidadeVendas}, mín. {faixa.minimoCadastrado ?? '–'})</small>}</td>
          <td>{COBERTURA[faixa.estado]} {COBERTURA_TEXTO[faixa.estado]}</td>
        </tr>)}</tbody></table>
      <p className="v2-muted">No dia: {dia.trabalhando} trabalhando, {dia.folga} de folga, {dia.ausentes} ausente(s).</p>
    </>}
  </>;
}

type CarimboChave = 'T' | 'H' | 'F' | 'O' | 'X';
type Mudanca = { escfuncId: number; data: string; antes: DiaGrade; depois: DiaGrade };
type Confirmacao = { texto: string; acao: () => void } | null;
type Alvo = { escfuncId: number; data: string; dia: (atual: DiaGrade, funcionario: FuncionarioV2) => Omit<Operacao, 'clientOpId'> | null };

const CARIMBOS: Array<{ chave: CarimboChave; texto: string; dica: string }> = [
  { chave: 'T', texto: 'Trabalho', dica: 'Horário base do funcionário (aprendiz usa o próprio)' },
  { chave: 'H', texto: 'Horário…', dica: 'Trabalho com um horário padrão da loja' },
  { chave: 'F', texto: 'Folga', dica: 'Conta como folga semanal' },
  { chave: 'O', texto: '◆ Folga Feriado', dica: 'FDO: não conta como folga semanal, não substitui folga exigida e vai ao RM como dia trabalhado' },
  { chave: 'X', texto: '◇ Folga Memorar', dica: 'FDX: não conta como folga semanal, não substitui folga exigida e vai ao RM como dia trabalhado' },
];

function IndicadorSalvamento({ estado, onTentar }: { estado: EstadoSalvamento; onTentar: () => void }) {
  const texto = estado.tipo === 'SALVO' ? '✓ Salvo' : estado.tipo === 'PENDENTE' ? `Pendente (${estado.n})`
    : estado.tipo === 'SALVANDO' ? 'Salvando…' : estado.tipo === 'SEM_CONEXAO' ? 'Sem conexão — tentando de novo' : `Não salvo: ${estado.mensagem}`;
  return <span className={`v2-save ${estado.tipo.toLowerCase()}`} role="status" aria-live="polite">
    {texto}
    {estado.tipo === 'SEM_CONEXAO' && <button type="button" className="v2-link" onClick={onTentar}>Tentar agora</button>}
  </span>;
}

function operacaoDeDia(escfuncId: number, alvo: DiaGrade): Omit<Operacao, 'clientOpId'> | null {
  const tipo = String(alvo.programacao || '').toUpperCase();
  if (tipo === 'TRB') return { escfuncId, data: alvo.data, programacao: 'TRB',
    horario: { hrEnt1: alvo.ent1 || '', hrSai1: alvo.sai1 || '', hrEnt2: alvo.ent2, hrSai2: alvo.sai2,
      jornadaMinutos: alvo.jornadaMinutos, intervaloMinutos: alvo.intervaloMinutos } };
  if (tipo === 'F' || tipo === 'FDO' || tipo === 'FDX') return { escfuncId, data: alvo.data, programacao: tipo, horario: null };
  return null;
}

export default function EscalaV2({ user }: { user: User }) {
  const { lojaId = '', mesRef: mesParam = '' } = useParams();
  const mesRef = normalizarMesRef(mesParam);
  const [params, setParams] = useSearchParams();
  const secaoParam = params.get('secao');
  const [dados, setDados] = useState<EscalaV2Resposta | null>(null);
  const [dias, setDias] = useState<DiaGrade[]>([]);
  const [acesso, setAcesso] = useState<AcessoV2 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [reload, setReload] = useState(0);
  const [subsecao, setSubsecao] = useState('');
  const [turno, setTurno] = useState<Turno>('');
  const [soCritica, setSoCritica] = useState(false);
  const [soFuro, setSoFuro] = useState(false);
  const [selecao, setSelecao] = useState<Selecao>(null);
  const [foco, setFoco] = useState({ linha: 0, coluna: 0 });
  const [carimbo, setCarimbo] = useState<CarimboChave>('F');
  const [horarioId, setHorarioId] = useState('');
  const [arraste, setArraste] = useState<{ origem: Celula; atual: Celula } | null>(null);
  const [ancora, setAncora] = useState<Celula | null>(null);
  const [desfazer, setDesfazer] = useState<Mudanca[][]>([]);
  const [refazer, setRefazer] = useState<Mudanca[][]>([]);
  const [conflitos, setConflitos] = useState<Operacao[]>([]);
  const [concluindo, setConcluindo] = useState(false);
  const [justificativa, setJustificativa] = useState<{ texto: string; funcionarios: number; erro: string } | null>(null);
  const [confirmacao, setConfirmacao] = useState<Confirmacao>(null);
  const [abrindo, setAbrindo] = useState(false);
  const [aba, setAba] = useState<'GRADE' | 'FUNCIONARIOS'>('GRADE');
  const gridRef = useRef<HTMLTableElement>(null);
  const diasRef = useRef<DiaGrade[]>([]);
  diasRef.current = dias;

  const secaoId = dados?.secao?.ESCSECAO_ID ?? null;
  const edicaoRef = useRef<ReturnType<typeof useEdicaoV2> | null>(null);

  const edicao = useEdicaoV2({
    lojaId, mesRef, escsecaoId: secaoId,
    onResposta: (resposta, lote) => {
      const bloqueadas = resposta.resultados.filter((item) => item.status === 'BLOQUEADA');
      const conflitantes = resposta.resultados.filter((item) => item.status === 'CONFLITO');
      if (bloqueadas.length) {
        setAviso(`Não salvo: ${bloqueadas[0].motivo || 'regra'}${bloqueadas.length > 1 ? ` (e mais ${bloqueadas.length - 1})` : ''}. A célula voltou ao valor gravado.`);
      }
      if (conflitantes.length) {
        const ids = new Set(conflitantes.map((item) => item.clientOpId));
        setConflitos((atual) => [...atual, ...lote.filter((op) => ids.has(op.clientOpId))]);
      }
      if (bloqueadas.length || conflitantes.length) setReload((valor) => valor + 1);
    },
    onErro: (mensagem) => { setError(mensagem); setReload((valor) => valor + 1); },
  });
  edicaoRef.current = edicao;
  const emEdicao = edicao.ativa;

  useEffect(() => { getAcessoV2(lojaId).then(setAcesso); }, [lojaId]);
  // Faixa "Movimento" (etapa 4): so com o recurso VENDAS; sem dados ou com falha, a faixa nao aparece.
  const [movimento, setMovimento] = useState<MovimentoResposta | null>(null);
  useEffect(() => {
    setMovimento(null);
    if (!podeVerMovimento(acesso)) return undefined;
    const controller = new AbortController();
    getMovimento(lojaId, mesRef, controller.signal).then(setMovimento).catch(() => setMovimento(null));
    return () => controller.abort();
  }, [acesso, lojaId, mesRef]);
  const movimentoPorData = useMemo(() => new Map((movimento?.dias || []).map((dia) => [dia.data, dia])), [movimento]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getEscalaV2(lojaId, mesRef, secaoParam, controller.signal)
      .then((resposta) => {
        setDados(resposta);
        // O que ainda esta na fila continua pintado por cima da leitura nova.
        const pendentes = edicaoRef.current?.operacoesPendentes() || [];
        const porCelula = new Map(pendentes.map((op) => [chaveCelula(op.escfuncId, op.data), op]));
        setDias(resposta.dias.map((dia) => {
          const op = porCelula.get(chaveCelula(dia.escfuncId, dia.data));
          return op ? diaPintado(dia, op) : dia;
        }));
        edicaoRef.current?.definirRevisoes(resposta.funcionarios.map((item) => ({ escfuncId: item.ESCFUNC_ID, revisao: item.REVISAO })));
        setLoading(false);
      })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId, mesRef, secaoParam, reload]);

  useEffect(() => { setSelecao(null); setSubsecao(''); setTurno(''); setDesfazer([]); setRefazer([]); setConflitos([]); }, [secaoParam, mesRef]);

  const datasTodas = useMemo(() => (dados ? datasDoPeriodo(dados.periodo.inicio, dados.periodo.fim) : []), [dados]);
  const hoje = hojeIso();
  const regrasCliente = useMemo(() => (dados?.regras ? {
    domingo6h: false, domingo1x1: dados.regras.domingo1x1, lojaId: Number(lojaId),
    allowedProfiles: new Set(dados.regras.allowedProfiles), apprenticeProfiles: new Set(dados.regras.apprenticeProfiles),
    domingoAnteriorPorFuncionario: new Map(Object.entries(dados.domingoAnterior || {}).map(([id, dia]) => [Number(id), dia])),
  } : null), [dados, lojaId]);
  // No Modo Edicao, criticas e cobertura sao recalculadas na hora com as mesmas regras do servidor (shared/rules).
  const criticas = useMemo<CriticaV2[]>(() => {
    if (!dados) return [];
    if (!emEdicao || !regrasCliente || !secaoId) return dados.criticas;
    return criticasComDatas({ funcionarios: dados.funcionarios, dias: dias.map((dia) => diaParaRegra(dia, secaoId)),
      periodo: dados.periodo, options: regrasCliente, hoje });
  }, [dados, dias, emEdicao, regrasCliente, secaoId, hoje]);
  const coberturaDias = useMemo<Record<string, DiaCobertura>>(() => {
    if (!dados?.cobertura) return {};
    if (!emEdicao || !secaoId || !dados.secao) return dados.cobertura.dias;
    const resultado = calcularCobertura({ dias: dias.map((dia) => diaParaRegra(dia, secaoId)),
      secoes: [{ ESCSECAO_ID: secaoId, COD_SECAO: dados.secao.COD_SECAO }], datas: datasTodas,
      faixas: dados.cobertura.faixas.map((faixa) => [faixa.horaIni, faixa.horaFim] as [number, number]),
      minimos: dados.cobertura.minimos || [], necessidades: dados.cobertura.necessidades || [] });
    return resultado.secoes[0]?.dias || {};
  }, [dados, dias, emEdicao, secaoId, datasTodas]);

  const datas = useMemo(() => (soFuro && dados?.cobertura
    ? datasTodas.filter((data) => coberturaDias[data]?.estado === 'FURO') : datasTodas), [datasTodas, soFuro, dados, coberturaDias]);
  const feriados = useMemo(() => new Map((dados?.feriados || []).map((item) => [item.data, item.nome])), [dados]);
  const diasPorFuncionario = useMemo(() => {
    const mapa = new Map<number, Map<string, DiaGrade>>();
    for (const dia of dias) {
      if (!mapa.has(dia.escfuncId)) mapa.set(dia.escfuncId, new Map());
      mapa.get(dia.escfuncId)!.set(dia.data, dia);
    }
    return mapa;
  }, [dias]);
  const criticasPorFuncionario = useMemo(() => {
    const mapa = new Map<number, CriticaV2[]>();
    for (const critica of criticas) {
      if (!mapa.has(critica.escfuncId)) mapa.set(critica.escfuncId, []);
      mapa.get(critica.escfuncId)!.push(critica);
    }
    return mapa;
  }, [criticas]);
  const subsecoes = useMemo(() => [...new Map((dados?.funcionarios || []).filter((item) => item.ESCSUBSECAO_ID)
    .map((item) => [String(item.ESCSUBSECAO_ID), item.SUBSECAO_DESCR || `Subseção ${item.ESCSUBSECAO_ID}`])).entries()], [dados]);
  const funcionarios = useMemo(() => (dados?.funcionarios || []).filter((item) =>
    (!subsecao || String(item.ESCSUBSECAO_ID) === subsecao)
    && (!soCritica || criticasPorFuncionario.has(item.ESCFUNC_ID))
    && (!turno || turnoDe(item, [...(diasPorFuncionario.get(item.ESCFUNC_ID)?.values() || [])]) === turno)),
  [dados, subsecao, soCritica, turno, criticasPorFuncionario, diasPorFuncionario]);

  const secao = dados?.secao;
  const oficializada = Number(secao?.OFICIALIZADA || 0) === 1;
  const vigente = Boolean(dados && dados.periodo.inicio <= hoje);
  // Liberacao operacional (dezembro/2026, ate 03/01/2027): o Lider tambem altera a competencia
  // vigente oficializada. Mesma data de LIBERACAO_LIDER_ATE no backend.
  const competenciaAtual = Boolean(dados && dados.periodo.fim >= hoje && hoje <= '2027-01-03');
  const travaVigencia = oficializada && vigente && !PERFIS_RETIFICACAO.includes(String(user.perfil || '').toUpperCase())
    && !(String(user.perfil || '').toUpperCase() === 'LIDER' && competenciaAtual);
  // Retificacao (etapa 3): escala oficializada so abre o Modo Edicao para quem pode reoficializar.
  const podeRetificar = Boolean(dados?.edicao?.retificacao);
  const travaOficial = oficializada && !podeRetificar;
  const retroativo = Boolean(dados?.edicao?.retroativo);
  const podeEditarV2 = Boolean(dados?.edicao?.permitida && secao && !travaOficial && dados.escalaGerada);
  const bloqueiosPorFuncionario = useMemo(() => {
    const mapa = new Map<number, Map<string, string>>();
    if (!emEdicao) return mapa;
    for (const funcionario of funcionarios) {
      const linha = new Map<string, string>();
      for (const data of datas) {
        const motivo = motivoBloqueio(funcionario, diasPorFuncionario.get(funcionario.ESCFUNC_ID)?.get(data), data, hoje, travaOficial, retroativo);
        if (motivo) linha.set(data, motivo);
      }
      mapa.set(funcionario.ESCFUNC_ID, linha);
    }
    return mapa;
  }, [emEdicao, funcionarios, datas, diasPorFuncionario, hoje, travaOficial, retroativo]);

  useEffect(() => {
    setFoco((atual) => ({ linha: Math.min(atual.linha, Math.max(funcionarios.length - 1, 0)),
      coluna: Math.min(atual.coluna, Math.max(datas.length - 1, 0)) }));
  }, [funcionarios.length, datas.length]);

  const selecionar = useCallback((escfuncId: number, data: string) => setSelecao({ tipo: 'dia', escfuncId, data }), []);

  const horarioEscolhido = dados?.horarios?.find((item) => String(item.ESCHORPAD_ID) === horarioId) || null;

  function operacaoDoCarimbo(funcionario: FuncionarioV2, dia: DiaGrade): Omit<Operacao, 'clientOpId'> | null {
    const base = { escfuncId: funcionario.ESCFUNC_ID, data: dia.data };
    if (carimbo === 'F') return { ...base, programacao: 'F', horario: null };
    if (carimbo === 'O') return { ...base, programacao: 'FDO', horario: null };
    if (carimbo === 'X') return { ...base, programacao: 'FDX', horario: null };
    if (carimbo === 'H') {
      if (!horarioEscolhido?.HR_ENT1 || !horarioEscolhido.HR_SAI1) return null;
      return { ...base, programacao: 'TRB', horario: { hrEnt1: horarioEscolhido.HR_ENT1, hrSai1: horarioEscolhido.HR_SAI1,
        hrEnt2: horarioEscolhido.HR_ENT2, hrSai2: horarioEscolhido.HR_SAI2, jornadaMinutos: horarioEscolhido.JORNADA_MINUTOS,
        intervaloMinutos: horarioEscolhido.INTERVALO_MINUTOS, descr: horarioEscolhido.DESCR } };
    }
    const horas = quickShift(funcionario as unknown as Funcionario, undefined, false, mesRef);
    return { ...base, programacao: 'TRB', horario: { hrEnt1: horas.HR_ENT1, hrSai1: horas.HR_SAI1,
      hrEnt2: horas.HR_ENT2 || null, hrSai2: horas.HR_SAI2 || null } };
  }

  // Aplica as mudancas na tela e na fila; devolve o que mudou de fato (para desfazer).
  function aplicarMudancas(alvos: Alvo[]) {
    const porId = new Map((dados?.funcionarios || []).map((item) => [item.ESCFUNC_ID, item]));
    const atuais = new Map(diasRef.current.map((dia) => [chaveCelula(dia.escfuncId, dia.data), dia]));
    const mudancas: Mudanca[] = [];
    const operacoes: Array<Omit<Operacao, 'clientOpId'>> = [];
    const motivos = new Set<string>();
    for (const alvo of alvos) {
      const funcionario = porId.get(alvo.escfuncId);
      const atual = atuais.get(chaveCelula(alvo.escfuncId, alvo.data));
      if (!funcionario) continue;
      const motivo = motivoBloqueio(funcionario, atual, alvo.data, hoje, travaOficial, retroativo);
      if (motivo || !atual) { if (motivo) motivos.add(motivo); continue; }
      const operacao = alvo.dia(atual, funcionario);
      if (!operacao) continue;
      const depois = diaPintado(atual, { ...operacao, clientOpId: '' });
      if (mesmoConteudo(atual, depois)) continue;
      mudancas.push({ escfuncId: alvo.escfuncId, data: alvo.data, antes: atual, depois });
      operacoes.push(operacao);
      atuais.set(chaveCelula(alvo.escfuncId, alvo.data), depois);
    }
    if (motivos.size && !mudancas.length) setAviso(`Célula bloqueada: ${[...motivos][0]}`);
    if (!mudancas.length) return mudancas;
    const novos = [...atuais.values()];
    diasRef.current = novos;
    setDias(novos);
    edicao.adicionar(operacoes);
    return mudancas;
  }

  function pintar(celulas: Celula[]) {
    if (carimbo === 'H' && !horarioEscolhido) { setAviso('Escolha o horário do carimbo "Horário…" antes de pintar.'); return; }
    setAviso('');
    const alvos = celulas.flatMap(({ linha, coluna }) => {
      const funcionario = funcionarios[linha];
      const data = datas[coluna];
      return funcionario && data ? [{ escfuncId: funcionario.ESCFUNC_ID, data,
        dia: (atual: DiaGrade, pessoa: FuncionarioV2) => operacaoDoCarimbo(pessoa, atual) }] : [];
    });
    const mudancas = aplicarMudancas(alvos);
    if (mudancas.length) { setDesfazer((pilha) => [...pilha.slice(-49), mudancas]); setRefazer([]); }
  }

  function reverter(grupo: Mudanca[], lado: 'antes' | 'depois') {
    return aplicarMudancas(grupo.map((mudanca) => ({ escfuncId: mudanca.escfuncId, data: mudanca.data,
      dia: () => operacaoDeDia(mudanca.escfuncId, mudanca[lado]) })));
  }

  function desfazerUltimo() {
    const grupo = desfazer.at(-1);
    if (!grupo) return;
    reverter(grupo, 'antes');
    setDesfazer((pilha) => pilha.slice(0, -1));
    setRefazer((pilha) => [...pilha, grupo]);
  }

  function refazerUltimo() {
    const grupo = refazer.at(-1);
    if (!grupo) return;
    reverter(grupo, 'depois');
    setRefazer((pilha) => pilha.slice(0, -1));
    setDesfazer((pilha) => [...pilha, grupo]);
  }

  function pintarComConfirmacao(celulas: Celula[], texto: string) {
    if (celulas.length > 7) setConfirmacao({ texto, acao: () => pintar(celulas) });
    else pintar(celulas);
  }

  const pintarRef = useRef(pintar);
  pintarRef.current = pintar;
  const confirmarRef = useRef(pintarComConfirmacao);
  confirmarRef.current = pintarComConfirmacao;
  const ancoraRef = useRef<Celula | null>(null);
  ancoraRef.current = ancora;

  const pressionar = useCallback((celula: Celula, shift: boolean) => {
    if (shift && ancoraRef.current) { setArraste({ origem: ancoraRef.current, atual: celula }); return; }
    setAncora(celula);
    setArraste({ origem: celula, atual: celula });
  }, []);
  const entrar = useCallback((celula: Celula) => {
    setArraste((atual) => (atual ? { ...atual, atual: celula } : atual));
  }, []);
  const contexto = useRef({ datas, funcionarios, carimbo });
  contexto.current = { datas, funcionarios, carimbo };
  const pintarLinha = useCallback((linha: number) => {
    const { datas: colunas, funcionarios: pessoas, carimbo: atual } = contexto.current;
    confirmarRef.current(colunas.map((_, coluna) => ({ linha, coluna })),
      `Pintar ${colunas.length} dias de ${pessoas[linha]?.NOME || 'funcionário'} com "${CARIMBOS.find((item) => item.chave === atual)?.texto}"?`);
  }, []);

  // Soltar o mouse em qualquer lugar conclui o arraste.
  useEffect(() => {
    if (!arraste) return undefined;
    const soltar = () => {
      const celulas = retangulo(arraste.origem, arraste.atual);
      setArraste(null);
      pintarRef.current(celulas);
    };
    window.addEventListener('mouseup', soltar);
    return () => window.removeEventListener('mouseup', soltar);
  }, [arraste]);

  const previaPorLinha = useMemo(() => {
    const mapa = new Map<number, string>();
    if (!arraste) return mapa;
    for (const { linha, coluna } of retangulo(arraste.origem, arraste.atual)) {
      mapa.set(linha, [mapa.get(linha), datas[coluna]].filter(Boolean).join(','));
    }
    return mapa;
  }, [arraste, datas]);
  const pendentesPorFuncionario = useMemo(() => {
    const mapa = new Map<number, string[]>();
    for (const chave of edicao.pendentes) {
      const [id, data] = chave.split('|');
      if (!mapa.has(Number(id))) mapa.set(Number(id), []);
      mapa.get(Number(id))!.push(data);
    }
    return mapa;
  }, [edicao.pendentes]);

  async function entrarEdicao() {
    setAba('GRADE');
    setAbrindo(true);
    setError('');
    try {
      edicao.definirRevisoes((dados?.funcionarios || []).map((item) => ({ escfuncId: item.ESCFUNC_ID, revisao: item.REVISAO })));
      await edicao.iniciar();
      setSelecao(null);
      requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>('td[tabindex="0"]')?.focus());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível abrir o Modo Edição.');
    } finally {
      setAbrindo(false);
    }
  }

  async function concluirEdicao(texto?: string) {
    if (concluindo) return;
    setConcluindo(true);
    const resultado = await edicao.concluir(texto).finally(() => setConcluindo(false));
    if (!resultado.ok) {
      if (resultado.codigo === 'JUSTIFICATIVA_OBRIGATORIA') {
        setJustificativa({ texto: texto || '', funcionarios: resultado.funcionarios || 0, erro: texto ? resultado.erro || '' : '' });
        return;
      }
      setJustificativa(null);
      const detalhes = (resultado.erros || []).slice(0, 3).join(' ');
      setAviso(`${resultado.erro || 'Não foi possível concluir.'}${detalhes ? ` ${detalhes}` : ''}`);
      return;
    }
    setJustificativa(null);
    if (resultado.retificacao) setAviso(textoRetificacao(resultado.retificacao));
    setDesfazer([]);
    setRefazer([]);
    setReload((valor) => valor + 1);
  }

  function trocarSecao(valor: string) {
    if (emEdicao) { setAviso('Conclua a edição desta seção antes de trocar de seção.'); return; }
    setParams({ secao: valor });
  }

  function reaplicarConflitos() {
    const lista = conflitos;
    setConflitos([]);
    aplicarMudancas(lista.map((op) => ({ escfuncId: op.escfuncId, data: op.data,
      dia: () => ({ escfuncId: op.escfuncId, data: op.data, programacao: op.programacao, horario: op.horario }) })));
  }

  // Teclado: setas navegam; Enter abre o detalhe; no Modo Edicao, Espaco aplica o carimbo, T/H/F/O/X trocam o
  // carimbo, Ctrl+Z/Ctrl+Y desfazem e refazem e Esc sai salvando o pendente.
  function teclado(event: KeyboardEvent<HTMLTableElement>) {
    const alvo = (event.target as HTMLElement).closest('td[data-linha]') as HTMLElement | null;
    if (emEdicao && (event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.key.toLowerCase() === 'z' && !event.shiftKey) desfazerUltimo(); else refazerUltimo();
      return;
    }
    if (emEdicao && !event.ctrlKey && !event.metaKey && !event.altKey && ['t', 'h', 'f', 'o', 'x'].includes(event.key.toLowerCase())) {
      setCarimbo(event.key.toUpperCase() as CarimboChave);
      return;
    }
    if (event.key === 'Escape') {
      if (emEdicao) void concluirEdicao(); else setSelecao(null);
      return;
    }
    if (!alvo) return;
    let linha = Number(alvo.dataset.linha);
    let coluna = Number(alvo.dataset.coluna);
    if (event.key === ' ' && emEdicao) { event.preventDefault(); pintar([{ linha, coluna }]); return; }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const pessoa = funcionarios[linha];
      if (pessoa && datas[coluna]) selecionar(pessoa.ESCFUNC_ID, datas[coluna]);
      return;
    }
    const deltas: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (!deltas[event.key]) return;
    event.preventDefault();
    linha = Math.min(Math.max(linha + deltas[event.key][0], 0), funcionarios.length - 1);
    coluna = Math.min(Math.max(coluna + deltas[event.key][1], 0), datas.length - 1);
    setFoco({ linha, coluna });
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`td[data-linha="${linha}"][data-coluna="${coluna}"]`)?.focus());
  }

  const criticasTotal = criticas.length;
  const bloqueantes = criticas.filter((item) => item.bloqueante).length;
  const pessoaSelecionada = selecao?.tipo === 'dia' ? dados?.funcionarios.find((item) => item.ESCFUNC_ID === selecao.escfuncId) : null;
  const linkV1 = `/escalas/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}${secao ? `?secao=${secao.ESCSECAO_ID}` : ''}`;
  const motivoSemEdicao = !dados?.edicao?.permitida ? 'Edição pela nova escala não liberada para você nesta loja.'
    : travaOficial ? 'Escala oficializada: a retificação precisa de quem pode oficializar escalas (Admin em meses anteriores).'
      : !dados?.escalaGerada ? 'A escala desta competência ainda não foi gerada.' : '';
  const nomeCarimbo = CARIMBOS.find((item) => item.chave === carimbo)?.texto;

  return <main className={`content v2-page${oficializada ? '' : ' nao-oficial'}${emEdicao ? ' editando' : ''}`}>
    <div className="page-heading">
      <div>
        <h1>Escala · Loja {lojaId}{secao ? ` · ${secao.COD_SECAO || ''} ${secao.DESCR || ''}` : ''}</h1>
        <p>{emEdicao ? 'Modo edição: escolha um carimbo e pinte; tudo é salvo sozinho.' : 'Modo visualização: clicar numa célula só mostra os detalhes.'}
          {dados && ` Período operacional ${diaMes(dados.periodo.inicio)} a ${diaMes(dados.periodo.fim)}.`}
          {secao && (oficializada ? ' · OFICIALIZADA' : ' · não oficializada')}</p>
      </div>
      <div className="v2-actions">
        {!emEdicao && <>
          <Link className="button secondary" to={`/v2/escala/${lojaId}/${mesVizinho(mesRef, -1)}${secaoParam ? `?secao=${secaoParam}` : ''}`} aria-label="Competência anterior"><ChevronLeft size={16} /></Link>
          <strong className="v2-month">{mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</strong>
          <Link className="button secondary" to={`/v2/escala/${lojaId}/${mesVizinho(mesRef, 1)}${secaoParam ? `?secao=${secaoParam}` : ''}`} aria-label="Próxima competência"><ChevronRight size={16} /></Link>
          <button className="button secondary" type="button" onClick={() => setReload((valor) => valor + 1)}><RefreshCw size={16} /> Atualizar</button>
          {podeVerCobertura(acesso) && <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesRef}`}><BarChart3 size={16} /> Cobertura</Link>}
          {oficializada && secao ? <Link className="button secondary" to={`/escalas/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}/imprimir?secao=${secao.ESCSECAO_ID}`}><Printer size={16} /> Imprimir</Link>
            : <button className="button secondary" type="button" disabled={!dados} onClick={() => window.print()}><Printer size={16} /> Prévia (não oficial)</button>}
        </>}
        {emEdicao ? <>
          <IndicadorSalvamento estado={edicao.estado} onTentar={() => void edicao.enviar()} />
          <button className="button primary" type="button" disabled={concluindo} onClick={() => void concluirEdicao()}><Check size={16} /> {concluindo ? 'Concluindo...' : 'Concluir edição'}</button>
        </> : travaVigencia ? <button className="button secondary" type="button" disabled title={MENSAGEM_VIGENCIA}><Pencil size={16} /> Editar</button>
          : podeEditarV2 ? <button className="button primary" type="button" disabled={abrindo} onClick={() => void entrarEdicao()}><Pencil size={16} /> {abrindo ? 'Abrindo...' : 'Editar'}</button>
            : <>
              <button className="button secondary" type="button" disabled title={motivoSemEdicao}><Pencil size={16} /> Editar</button>
              <Link className="button secondary" to={linkV1}>Editar na escala atual</Link>
            </>}
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {emEdicao && oficializada && <div className="notice info v2-retificacao" role="note">Retificação de escala oficializada: ao concluir, pediremos uma justificativa; as alterações são oficializadas de novo e as folgas vão ao RM.</div>}
    {aviso && <div className="notice warning" role="status">{aviso} <button type="button" className="v2-link" onClick={() => setAviso('')}>Fechar</button></div>}
    {travaVigencia && <div className="notice info">{MENSAGEM_VIGENCIA}</div>}
    {!emEdicao && motivoSemEdicao && dados?.edicao?.permitida && <div className="notice info">{motivoSemEdicao}</div>}
    {dados && !dados.escalaGerada && <div className="notice warning">A escala desta competência ainda não foi gerada.</div>}
    {emEdicao && edicao.outras.length > 0 && <div className="notice warning">
      Outra sessão de edição aberta nesta seção: {edicao.outras.map((item) => item.login).join(', ')}. As gravações não se bloqueiam; se a mesma linha mudar lá, esta tela avisa o conflito.
    </div>}
    {conflitos.length > 0 && <div className="notice warning v2-conflict" role="alert">
      Conflito em {new Set(conflitos.map((op) => op.escfuncId)).size} linha(s): a escala mudou fora desta sessão e foi recarregada.
      <button type="button" className="button secondary" onClick={reaplicarConflitos}>Reaplicar minhas alterações</button>
      <button type="button" className="button secondary" onClick={() => setConflitos([])}>Descartar</button>
    </div>}

    {emEdicao && <div className="v2-stamps" role="toolbar" aria-label="Carimbos">
      {CARIMBOS.map((item) => <button key={item.chave} type="button" className={`v2-stamp ${item.chave.toLowerCase()}${carimbo === item.chave ? ' ativo' : ''}`}
        aria-pressed={carimbo === item.chave} title={`${item.dica} (tecla ${item.chave})`} onClick={() => setCarimbo(item.chave)}>
        <kbd>{item.chave}</kbd> {item.texto}{item.chave === 'H' && horarioEscolhido ? ` ${horarioEscolhido.HR_ENT1}–${horarioEscolhido.HR_SAI2 || horarioEscolhido.HR_SAI1}` : ''}
      </button>)}
      {carimbo === 'H' && <label className="v2-stamp-hour">Horário<select value={horarioId} onChange={(event) => setHorarioId(event.target.value)}>
        <option value="">Escolha...</option>
        {(dados?.horarios || []).map((item) => <option key={item.ESCHORPAD_ID} value={item.ESCHORPAD_ID}>
          {item.HR_ENT1}–{item.HR_SAI1}{item.HR_ENT2 ? ` / ${item.HR_ENT2}–${item.HR_SAI2}` : ''}{item.DESCR ? ` · ${item.DESCR}` : ''}</option>)}
      </select></label>}
      <span className="v2-stamp-sep" />
      <button type="button" className="button secondary" disabled={!desfazer.length} onClick={desfazerUltimo} title="Desfazer (Ctrl+Z)"><Undo2 size={15} /> Desfazer</button>
      <button type="button" className="button secondary" disabled={!refazer.length} onClick={refazerUltimo} title="Refazer (Ctrl+Y)"><Redo2 size={15} /> Refazer</button>
      <span className="v2-muted v2-stamp-help">Clique ou arraste para pintar · Shift+clique pinta até aqui · nome pinta a linha · dia pinta a coluna · Alt+clique mostra detalhes</span>
    </div>}

    {dados?.edicao?.permitida && secao && !emEdicao && <div className="v2-tabs" role="tablist" aria-label="Visões da seção">
      <button type="button" role="tab" aria-selected={aba === 'GRADE'} className={aba === 'GRADE' ? 'ativo' : ''} onClick={() => setAba('GRADE')}>Grade</button>
      <button type="button" role="tab" aria-selected={aba === 'FUNCIONARIOS'} className={aba === 'FUNCIONARIOS' ? 'ativo' : ''} onClick={() => { setAba('FUNCIONARIOS'); setSelecao(null); }}>Funcionários</button>
    </div>}

    {dados && <div className="v2-filters">
      <label>Seção<select value={String(secao?.ESCSECAO_ID || '')} disabled={emEdicao} onChange={(event) => trocarSecao(event.target.value)}>
        {dados.secoes.map((item) => <option key={item.ESCSECAO_ID} value={item.ESCSECAO_ID}>{item.COD_SECAO} · {item.DESCR}{item.OFICIALIZADA ? ' ✓' : ''}</option>)}
      </select></label>
      {subsecoes.length > 0 && <label>Subseção<select value={subsecao} onChange={(event) => setSubsecao(event.target.value)}>
        <option value="">Todas</option>{subsecoes.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
      </select></label>}
      <label>Turno<select value={turno} onChange={(event) => setTurno(event.target.value as Turno)}>
        <option value="">Todos</option><option value="MANHA">Manhã</option><option value="TARDE">Tarde</option>
        <option value="NOITE">Noite</option><option value="12X36">12x36</option>
      </select></label>
      <label className="v2-check"><input type="checkbox" checked={soCritica} onChange={(event) => setSoCritica(event.target.checked)} /> Só com crítica</label>
      <label className="v2-check"><input type="checkbox" checked={soFuro} disabled={!dados.cobertura?.minimoDisponivel} onChange={(event) => setSoFuro(event.target.checked)} /> Só dias com furo</label>
      <div className="v2-summary" aria-live="polite">
        <span>{criticasTotal ? `⚠ ${criticasTotal} crítica(s), ${bloqueantes} bloqueante(s)` : '✓ Sem críticas'}{emEdicao ? ' · recalculadas a cada pintura' : ''}</span>
        {dados.rm.resumo && <span>RM: {dados.rm.resumo.ENVIADO} enviados · {dados.rm.resumo.NA_FILA} na fila · {dados.rm.resumo.FALHA} falha · {dados.rm.resumo.INCERTO} incerto</span>}
      </div>
    </div>}

    {aba === 'FUNCIONARIOS' && dados && secao && !emEdicao ? <FuncionariosV2 lojaId={lojaId} mesRef={mesRef} escsecaoId={secao.ESCSECAO_ID}
      oficializada={oficializada} funcionarios={funcionarios} horarios={dados.horarios || []}
      podeRegime={Boolean(dados.edicao?.regime)} inicioPeriodo={dados.periodo.inicio}
      onAplicado={(mensagem) => { setAviso(mensagem); setReload((valor) => valor + 1); }} /> : <>
    <ul className="v2-legend" aria-label="Legenda">
      <li className="trabalho">08:00 Trabalho</li><li className="folga">F Folga</li><li className="fdo">◆ FDO Folga Feriado</li><li className="fdx">◇ FDX Folga Memorar</li>
      <li className="ausencia">FER/AFA Ausência do RM</li><li>▪ Fixo</li><li>⚠ Crítica</li><li>● Não salvo ainda</li><li>▼ Furo · ✓ Coberto · ▲ Acima</li>
    </ul>

    <div className={`v2-layout${selecao ? ' with-panel' : ''}`}>
      <section className="list-surface" aria-label="Escala da seção">
        {loading && !dados ? <div className="empty-state" role="status">Carregando escala...</div> : !dados ? null : !secao
          ? <div className="empty-state">Nenhuma seção visível para você nesta loja.</div>
          : <div className="table-scroll"><table className={`v2-grid${emEdicao ? ' editavel' : ''}`} role="grid" ref={gridRef} onKeyDown={teclado}
            onFocus={(event) => { const alvo = (event.target as HTMLElement).closest('td[data-linha]') as HTMLElement | null;
              if (alvo) setFoco({ linha: Number(alvo.dataset.linha), coluna: Number(alvo.dataset.coluna) }); }}
            aria-rowcount={funcionarios.length + 1} aria-readonly={!emEdicao}>
            <thead><tr><th scope="col" className="v2-name">Funcionário</th>
              {datas.map((data, coluna) => <th key={data} scope="col" className={`${diaSemana(data) === 1 ? 'week-start' : ''}${feriados.has(data) ? ' feriado' : ''}${diaSemana(data) === 0 ? ' domingo' : ''}`}
                title={feriados.get(data)}>
                {emEdicao ? <button type="button" className="v2-col-paint" onClick={() => pintarComConfirmacao(funcionarios.map((_, linha) => ({ linha, coluna })),
                  `Pintar ${funcionarios.length} funcionário(s) em ${DIAS[diaSemana(data)]} ${diaMes(data)} com "${nomeCarimbo}"?`)}
                  aria-label={`Pintar a coluna ${diaMes(data)}`}><span>{DIAS[diaSemana(data)]}</span><small>{diaMes(data)}</small></button>
                  : <><span>{DIAS[diaSemana(data)]}</span><small>{diaMes(data)}</small></>}
                {feriados.has(data) && <em aria-label={feriados.get(data)}>Feriado</em>}</th>)}
            </tr>
            {movimento && !movimento.semDados && <tr className="v2-movimento">
              <th scope="row" className="v2-name">Movimento <small>índice 1–5</small></th>
              {datas.map((data) => <td key={data}><IndiceMovimento indice={movimentoPorData.get(data)?.indice}
                titulo={`${diaMes(data)}: ${textoMovimento(movimentoPorData.get(data))}`} /></td>)}
            </tr>}
            {dados.cobertura && <tr className="v2-coverage">
              <th scope="row" className="v2-name">Cobertura <small>escalados/mínimo</small></th>
              {datas.map((data) => {
                const dia = coberturaDias[data];
                const estado = dia?.estado || 'SEM_MINIMO';
                return <td key={data} className={`v2-cov ${estado.toLowerCase()}`}>
                  <button type="button" onClick={() => setSelecao({ tipo: 'cobertura', data })}
                    aria-label={`Cobertura ${diaMes(data)}: ${dia?.escalados ?? 0} de ${dia?.minimo ?? 'sem mínimo'}`}>
                    {dia ? `${dia.escalados}/${dia.minimo ?? '–'}` : '–'} <span aria-hidden="true">{COBERTURA[estado]}</span>
                  </button>
                </td>;
              })}
            </tr>}
            </thead>
            <tbody>
              {funcionarios.map((funcionario, linha) => <LinhaFuncionario key={funcionario.ESCFUNC_ID} funcionario={funcionario} datas={datas}
                dias={diasPorFuncionario.get(funcionario.ESCFUNC_ID) || VAZIO} criticas={criticasPorFuncionario.get(funcionario.ESCFUNC_ID) || SEM_CRITICAS}
                rm={dados.rm.porFuncionario[String(funcionario.ESCFUNC_ID)]} linha={linha} focoColuna={foco.linha === linha ? foco.coluna : null} feriados={feriados}
                edicao={emEdicao} pendentes={(pendentesPorFuncionario.get(funcionario.ESCFUNC_ID) || []).join(',')}
                previa={previaPorLinha.get(linha) || ''} bloqueios={bloqueiosPorFuncionario.get(funcionario.ESCFUNC_ID) || SEM_BLOQUEIOS}
                selecionada={selecao?.tipo === 'dia' && selecao.escfuncId === funcionario.ESCFUNC_ID ? selecao.data : null}
                onSelect={selecionar} onPressionar={pressionar} onEntrar={entrar} onNome={pintarLinha} />)}
              {!funcionarios.length && <tr><td colSpan={datas.length + 1} className="empty-state">Nenhum funcionário no filtro.</td></tr>}
            </tbody>
          </table></div>}
      </section>
      {selecao && dados && <aside className="v2-panel" aria-label="Detalhes" aria-live="polite">
        {selecao.tipo === 'cobertura' ? <PainelCobertura data={selecao.data} dia={coberturaDias[selecao.data]} onClose={() => setSelecao(null)} />
          : pessoaSelecionada ? <PainelDia lojaId={lojaId} mesRef={mesRef} funcionario={pessoaSelecionada} data={selecao.data}
            dia={diasPorFuncionario.get(selecao.escfuncId)?.get(selecao.data)} criticas={criticasPorFuncionario.get(selecao.escfuncId) || []}
            rm={dados.rm.porFuncionario[String(selecao.escfuncId)]} onClose={() => setSelecao(null)} /> : null}
      </aside>}
    </div>
    </>}

    {justificativa && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape') setJustificativa(null); }}>
      <form className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-justificativa-title"
        onSubmit={(event) => { event.preventDefault(); void concluirEdicao(justificativa.texto.trim()); }}>
        <h2 id="v2-justificativa-title">Justificativa da retificação</h2>
        <p>{justificativa.funcionarios ? `${justificativa.funcionarios} funcionário(s) com escala oficializada alterada. ` : ''}Ao confirmar, a escala deles é oficializada de novo e as folgas seguem para o RM.</p>
        <label className="v2-justificativa">Motivo (mínimo de 5 caracteres)
          <textarea autoFocus rows={3} maxLength={500} value={justificativa.texto}
            onChange={(event) => setJustificativa({ ...justificativa, texto: event.target.value, erro: '' })} /></label>
        {justificativa.erro && <div className="notice warning" role="alert">{justificativa.erro}</div>}
        <div className="confirm-actions">
          <button className="button secondary" type="button" onClick={() => setJustificativa(null)}>Continuar editando</button>
          <button className="button primary" type="submit" disabled={concluindo || justificativa.texto.trim().length < 5}>{concluindo ? 'Oficializando...' : 'Oficializar retificação'}</button>
        </div>
      </form>
    </div>}

    {confirmacao && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape') setConfirmacao(null); }}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-confirm-title">
        <h2 id="v2-confirm-title">{confirmacao.texto}</h2>
        <p>Dias bloqueados (passados, fixos, com ausência) ficam como estão. Dá para desfazer com Ctrl+Z.</p>
        <div className="confirm-actions">
          <button className="button secondary" type="button" autoFocus onClick={() => setConfirmacao(null)}>Cancelar</button>
          <button className="button primary" type="button" onClick={() => { const acao = confirmacao.acao; setConfirmacao(null); acao(); }}>Pintar</button>
        </div>
      </div>
    </div>}
  </main>;
}
