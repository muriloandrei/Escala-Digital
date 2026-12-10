import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BarChart3, ChevronLeft, ChevronRight, Pencil, Printer, RefreshCw, X } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { User } from '../api';
import {
  getAcessoV2, getEscalaV2, getHistoricoDia, podeVerCobertura,
  type AcessoV2, type CriticaV2, type DiaCobertura, type DiaGrade, type EscalaV2Resposta, type FuncionarioV2,
  type HistoricoDia, type RmFuncionario, type StatusRm,
} from './api';
import './escala-v2.css';

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const RM: Record<StatusRm, { icone: string; texto: string }> = {
  ENVIADO: { icone: '✓', texto: 'Enviado ao RM' },
  NA_FILA: { icone: '⟳', texto: 'Na fila do RM' },
  FALHA: { icone: '!', texto: 'Falha no RM' },
  INCERTO: { icone: '?', texto: 'Incerto, aguardando conferência' },
  SEM_ENVIO: { icone: '—', texto: 'Sem envio' },
};
const COBERTURA = { FURO: '▼', COBERTO: '✓', ACIMA: '▲', SEM_MINIMO: '–' } as const;
const PERFIS_RETIFICACAO = ['ADMIN', 'RH'];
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
  if (tipo === 'FDO') return { classe: 'fdo', texto: '◆ FDO', titulo: 'FDO: não conta como folga semanal e não vai ao RM' };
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

type LinhaProps = {
  funcionario: FuncionarioV2; datas: string[]; dias: Map<string, DiaGrade>; criticas: CriticaV2[];
  rm?: RmFuncionario; linha: number; foco: { linha: number; coluna: number }; selecionada: string | null;
  feriados: Map<string, string>; onSelect: (escfuncId: number, data: string) => void;
};

const LinhaFuncionario = memo(function LinhaFuncionario({ funcionario, datas, dias, criticas, rm, linha, foco, selecionada, feriados, onSelect }: LinhaProps) {
  const datasComCritica = new Set(criticas.flatMap((item) => item.datas));
  const statusRm = rm?.status || 'SEM_ENVIO';
  const nome = funcionario.SEM_CADASTRO ? `Sem cadastro (${funcionario.CHAPA || funcionario.ESCFUNC_ID})` : funcionario.NOME;
  return <tr>
    <th scope="row" className="v2-name">
      <span className="v2-person">{nome}</span>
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
      const ativa = foco.linha === linha && foco.coluna === coluna;
      const rotulo = `${nome}, ${DIAS[diaSemana(data)]} ${diaMes(data)}: ${celula.titulo}${celula.classe === 'trabalho' ? ` ${dia?.ent1}–${dia?.sai2 || dia?.sai1}` : ''}`
        + `${dia?.fixo ? ', fixo' : ''}${critica ? ', com crítica' : ''}`;
      return <td key={data} role="gridcell" tabIndex={ativa ? 0 : -1} data-linha={linha} data-coluna={coluna}
        aria-selected={selecionada === data} aria-label={rotulo} title={rotulo}
        className={`v2-cell ${celula.classe}${critica ? ' critica' : ''}${diaSemana(data) === 1 ? ' week-start' : ''}${feriados.has(data) ? ' feriado' : ''}`}
        onClick={() => onSelect(funcionario.ESCFUNC_ID, data)}>
        <span className="v2-cell-text">{celula.texto}</span>
        {dia?.fixo && <span className="v2-mark fixo" aria-hidden="true">▪</span>}
        {critica && <span className="v2-mark crit" aria-hidden="true">⚠</span>}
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
        <p>Pessoas trabalhando no pior momento de cada faixa, sem ausências, folgas e FDO.</p></div>
      <button type="button" className="v2-close" onClick={onClose} aria-label="Fechar detalhes"><X size={16} /></button>
    </div>
    {!dia ? <p className="v2-muted">Sem dados para o dia.</p> : <>
      <table className="v2-band-table"><thead><tr><th>Faixa</th><th>Escalados</th><th>Mínimo</th><th>Situação</th></tr></thead>
        <tbody>{dia.faixas.map((faixa) => <tr key={faixa.horaIni} className={faixa.estado.toLowerCase()}>
          <td>{String(faixa.horaIni).padStart(2, '0')}–{String(faixa.horaFim).padStart(2, '0')}</td><td>{faixa.escalados}</td>
          <td>{faixa.minimo ?? '–'}</td><td>{COBERTURA[faixa.estado]} {faixa.estado === 'FURO' ? 'Furo' : faixa.estado === 'COBERTO' ? 'Coberto' : faixa.estado === 'ACIMA' ? 'Acima' : 'Sem mínimo'}</td>
        </tr>)}</tbody></table>
      <p className="v2-muted">No dia: {dia.trabalhando} trabalhando, {dia.folga} de folga, {dia.ausentes} ausente(s).</p>
    </>}
  </>;
}

export default function EscalaV2({ user }: { user: User }) {
  const { lojaId = '', mesRef = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const secaoParam = params.get('secao');
  const [dados, setDados] = useState<EscalaV2Resposta | null>(null);
  const [acesso, setAcesso] = useState<AcessoV2 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [subsecao, setSubsecao] = useState('');
  const [turno, setTurno] = useState<Turno>('');
  const [soCritica, setSoCritica] = useState(false);
  const [soFuro, setSoFuro] = useState(false);
  const [selecao, setSelecao] = useState<Selecao>(null);
  const [foco, setFoco] = useState({ linha: 0, coluna: 0 });
  const gridRef = useRef<HTMLTableElement>(null);

  useEffect(() => { getAcessoV2(lojaId).then(setAcesso); }, [lojaId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getEscalaV2(lojaId, mesRef, secaoParam, controller.signal)
      .then((resposta) => { setDados(resposta); setLoading(false); })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId, mesRef, secaoParam, reload]);

  useEffect(() => { setSelecao(null); setSubsecao(''); setTurno(''); }, [secaoParam, mesRef]);

  const datasTodas = useMemo(() => (dados ? datasDoPeriodo(dados.periodo.inicio, dados.periodo.fim) : []), [dados]);
  const datas = useMemo(() => (soFuro && dados?.cobertura
    ? datasTodas.filter((data) => dados.cobertura!.dias[data]?.estado === 'FURO') : datasTodas), [datasTodas, soFuro, dados]);
  const feriados = useMemo(() => new Map((dados?.feriados || []).map((item) => [item.data, item.nome])), [dados]);
  const diasPorFuncionario = useMemo(() => {
    const mapa = new Map<number, Map<string, DiaGrade>>();
    for (const dia of dados?.dias || []) {
      if (!mapa.has(dia.escfuncId)) mapa.set(dia.escfuncId, new Map());
      mapa.get(dia.escfuncId)!.set(dia.data, dia);
    }
    return mapa;
  }, [dados]);
  const criticasPorFuncionario = useMemo(() => {
    const mapa = new Map<number, CriticaV2[]>();
    for (const critica of dados?.criticas || []) {
      if (!mapa.has(critica.escfuncId)) mapa.set(critica.escfuncId, []);
      mapa.get(critica.escfuncId)!.push(critica);
    }
    return mapa;
  }, [dados]);
  const subsecoes = useMemo(() => [...new Map((dados?.funcionarios || []).filter((item) => item.ESCSUBSECAO_ID)
    .map((item) => [String(item.ESCSUBSECAO_ID), item.SUBSECAO_DESCR || `Subseção ${item.ESCSUBSECAO_ID}`])).entries()], [dados]);
  const funcionarios = useMemo(() => (dados?.funcionarios || []).filter((item) =>
    (!subsecao || String(item.ESCSUBSECAO_ID) === subsecao)
    && (!soCritica || criticasPorFuncionario.has(item.ESCFUNC_ID))
    && (!turno || turnoDe(item, [...(diasPorFuncionario.get(item.ESCFUNC_ID)?.values() || [])]) === turno)),
  [dados, subsecao, soCritica, turno, criticasPorFuncionario, diasPorFuncionario]);

  // Mantem o foco do teclado dentro da grade quando os filtros mudam.
  useEffect(() => {
    setFoco((atual) => ({ linha: Math.min(atual.linha, Math.max(funcionarios.length - 1, 0)),
      coluna: Math.min(atual.coluna, Math.max(datas.length - 1, 0)) }));
  }, [funcionarios.length, datas.length]);

  const selecionar = useCallback((escfuncId: number, data: string) => setSelecao({ tipo: 'dia', escfuncId, data }), []);

  // Navegacao por setas na grade (roving tabindex); Enter ou Espaco abre o detalhe. Nada grava.
  function teclado(event: KeyboardEvent<HTMLTableElement>) {
    const alvo = (event.target as HTMLElement).closest('td[data-linha]') as HTMLElement | null;
    if (!alvo) return;
    let linha = Number(alvo.dataset.linha);
    let coluna = Number(alvo.dataset.coluna);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const pessoa = funcionarios[linha];
      if (pessoa && datas[coluna]) selecionar(pessoa.ESCFUNC_ID, datas[coluna]);
      return;
    }
    const deltas: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (event.key === 'Escape') { setSelecao(null); return; }
    if (!deltas[event.key]) return;
    event.preventDefault();
    linha = Math.min(Math.max(linha + deltas[event.key][0], 0), funcionarios.length - 1);
    coluna = Math.min(Math.max(coluna + deltas[event.key][1], 0), datas.length - 1);
    setFoco({ linha, coluna });
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`td[data-linha="${linha}"][data-coluna="${coluna}"]`)?.focus());
  }

  const secao = dados?.secao;
  const oficializada = Number(secao?.OFICIALIZADA || 0) === 1;
  const vigente = Boolean(dados && dados.periodo.inicio <= hojeIso());
  const travaVigencia = oficializada && vigente && !PERFIS_RETIFICACAO.includes(String(user.perfil || '').toUpperCase());
  const criticasTotal = dados?.criticas.length || 0;
  const bloqueantes = dados?.criticas.filter((item) => item.bloqueante).length || 0;
  const pessoaSelecionada = selecao?.tipo === 'dia' ? dados?.funcionarios.find((item) => item.ESCFUNC_ID === selecao.escfuncId) : null;
  const linkV1 = `/escalas/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}${secao ? `?secao=${secao.ESCSECAO_ID}` : ''}`;

  return <main className={`content v2-page${oficializada ? '' : ' nao-oficial'}`}>
    <div className="page-heading">
      <div>
        <h1>Escala · Loja {lojaId}{secao ? ` · ${secao.COD_SECAO || ''} ${secao.DESCR || ''}` : ''}</h1>
        <p>Modo visualização: clicar numa célula só mostra os detalhes. {dados && `Período operacional ${diaMes(dados.periodo.inicio)} a ${diaMes(dados.periodo.fim)}.`}
          {secao && (oficializada ? ' · OFICIALIZADA' : ' · não oficializada')}</p>
      </div>
      <div className="v2-actions">
        <Link className="button secondary" to={`/v2/escala/${lojaId}/${mesVizinho(mesRef, -1)}${secaoParam ? `?secao=${secaoParam}` : ''}`} aria-label="Competência anterior"><ChevronLeft size={16} /></Link>
        <strong className="v2-month">{mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</strong>
        <Link className="button secondary" to={`/v2/escala/${lojaId}/${mesVizinho(mesRef, 1)}${secaoParam ? `?secao=${secaoParam}` : ''}`} aria-label="Próxima competência"><ChevronRight size={16} /></Link>
        <button className="button secondary" type="button" onClick={() => setReload((valor) => valor + 1)}><RefreshCw size={16} /> Atualizar</button>
        {podeVerCobertura(acesso) && <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesRef}`}><BarChart3 size={16} /> Cobertura</Link>}
        {oficializada && secao ? <Link className="button secondary" to={`/escalas/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}/imprimir?secao=${secao.ESCSECAO_ID}`}><Printer size={16} /> Imprimir</Link>
          : <button className="button secondary" type="button" disabled={!dados} onClick={() => window.print()}><Printer size={16} /> Prévia (não oficial)</button>}
        {travaVigencia ? <button className="button secondary" type="button" disabled title={MENSAGEM_VIGENCIA}><Pencil size={16} /> Editar</button>
          : <Link className="button primary" to={linkV1} title="A edição pela nova escala chega na próxima etapa; por enquanto edite na escala atual."><Pencil size={16} /> Editar na escala atual</Link>}
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {travaVigencia && <div className="notice info">{MENSAGEM_VIGENCIA}</div>}
    {dados && !dados.escalaGerada && <div className="notice warning">A escala desta competência ainda não foi gerada.</div>}

    {dados && <div className="v2-filters">
      <label>Seção<select value={String(secao?.ESCSECAO_ID || '')} onChange={(event) => setParams({ secao: event.target.value })}>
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
        <span>{criticasTotal ? `⚠ ${criticasTotal} crítica(s), ${bloqueantes} bloqueante(s)` : '✓ Sem críticas'}</span>
        {dados.rm.resumo && <span>RM: {dados.rm.resumo.ENVIADO} enviados · {dados.rm.resumo.NA_FILA} na fila · {dados.rm.resumo.FALHA} falha · {dados.rm.resumo.INCERTO} incerto</span>}
      </div>
    </div>}

    <ul className="v2-legend" aria-label="Legenda">
      <li className="trabalho">08:00 Trabalho</li><li className="folga">F Folga</li><li className="fdo">◆ FDO (não é folga semanal)</li>
      <li className="ausencia">FER/AFA Ausência do RM</li><li>▪ Fixo</li><li>⚠ Crítica</li><li>▼ Furo · ✓ Coberto · ▲ Acima</li>
    </ul>

    <div className={`v2-layout${selecao ? ' with-panel' : ''}`}>
      <section className="list-surface" aria-label="Escala da seção">
        {loading && !dados ? <div className="empty-state" role="status">Carregando escala...</div> : !dados ? null : !secao
          ? <div className="empty-state">Nenhuma seção visível para você nesta loja.</div>
          : <div className="table-scroll"><table className="v2-grid" role="grid" ref={gridRef} onKeyDown={teclado}
            onFocus={(event) => { const alvo = (event.target as HTMLElement).closest('td[data-linha]') as HTMLElement | null;
              if (alvo) setFoco({ linha: Number(alvo.dataset.linha), coluna: Number(alvo.dataset.coluna) }); }} aria-rowcount={funcionarios.length + 1}>
            <thead><tr><th scope="col" className="v2-name">Funcionário</th>
              {datas.map((data) => <th key={data} scope="col" className={`${diaSemana(data) === 1 ? 'week-start' : ''}${feriados.has(data) ? ' feriado' : ''}${diaSemana(data) === 0 ? ' domingo' : ''}`}
                title={feriados.get(data)}><span>{DIAS[diaSemana(data)]}</span><small>{diaMes(data)}</small>{feriados.has(data) && <em aria-label={feriados.get(data)}>Feriado</em>}</th>)}
            </tr>
            {dados.cobertura && <tr className="v2-coverage">
              <th scope="row" className="v2-name">Cobertura <small>escalados/mínimo</small></th>
              {datas.map((data) => {
                const dia = dados.cobertura!.dias[data];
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
                dias={diasPorFuncionario.get(funcionario.ESCFUNC_ID) || new Map()} criticas={criticasPorFuncionario.get(funcionario.ESCFUNC_ID) || []}
                rm={dados.rm.porFuncionario[String(funcionario.ESCFUNC_ID)]} linha={linha} foco={foco} feriados={feriados}
                selecionada={selecao?.tipo === 'dia' && selecao.escfuncId === funcionario.ESCFUNC_ID ? selecao.data : null} onSelect={selecionar} />)}
              {!funcionarios.length && <tr><td colSpan={datas.length + 1} className="empty-state">Nenhum funcionário no filtro.</td></tr>}
            </tbody>
          </table></div>}
      </section>
      {selecao && dados && <aside className="v2-panel" aria-label="Detalhes" aria-live="polite">
        {selecao.tipo === 'cobertura' ? <PainelCobertura data={selecao.data} dia={dados.cobertura?.dias[selecao.data]} onClose={() => setSelecao(null)} />
          : pessoaSelecionada ? <PainelDia lojaId={lojaId} mesRef={mesRef} funcionario={pessoaSelecionada} data={selecao.data}
            dia={diasPorFuncionario.get(selecao.escfuncId)?.get(selecao.data)} criticas={criticasPorFuncionario.get(selecao.escfuncId) || []}
            rm={dados.rm.porFuncionario[String(selecao.escfuncId)]} onClose={() => setSelecao(null)} /> : null}
      </aside>}
    </div>
  </main>;
}
