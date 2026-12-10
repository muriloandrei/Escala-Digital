import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, Printer, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import {
  getAcessoV2, getCobertura, getMinimos, podeVerEscalaV2, salvarMinimos,
  type AcessoV2, type CoberturaResposta, type DiaCobertura, type EstadoCobertura, type ItemMinimo, type SecaoCobertura,
  normalizarMesRef,
} from './api';
import { IndiceMovimento, avisoMovimento, textoMovimento } from './Movimento';
import { getMovimento, podeVerMovimento, type MovimentoResposta } from './api';
import './cobertura.css';

const ESTADOS: Record<EstadoCobertura, { icone: string; texto: string }> = {
  FURO: { icone: '▼', texto: 'Furo' },
  COBERTO: { icone: '✓', texto: 'Coberto' },
  ACIMA: { icone: '▲', texto: 'Acima do mínimo' },
  SEM_MINIMO: { icone: '–', texto: 'Sem mínimo cadastrado' },
};
const DIAS = ['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const faixaTexto = (horaIni: number, horaFim: number) => `${String(horaIni).padStart(2, '0')}–${String(horaFim).padStart(2, '0')}`;
const diaMes = (data: string) => `${data.slice(8, 10)}/${data.slice(5, 7)}`;

function mesVizinho(mesRef: string, delta: number) {
  const data = new Date(`${mesRef.slice(0, 7)}-01T12:00:00Z`);
  data.setUTCMonth(data.getUTCMonth() + delta);
  return `${data.toISOString().slice(0, 7)}-01`;
}

function mesAtual() {
  return `${new Date().toLocaleDateString('sv-SE').slice(0, 7)}-01`;
}

// Valor mostrado na celula: o pior momento do dia ou a faixa escolhida no filtro.
function valorCelula(dia: DiaCobertura | undefined, faixa: string) {
  if (!dia) return null;
  if (!faixa) return { escalados: dia.escalados, minimo: dia.minimo, estado: dia.estado, faixa: dia.faixaCritica };
  const item = dia.faixas.find((linha) => `${linha.horaIni}-${linha.horaFim}` === faixa);
  return item ? { escalados: item.escalados, minimo: item.minimo, estado: item.estado, faixa: [item.horaIni, item.horaFim] as [number, number] } : null;
}

function descricao(nome: string, data: string, dia: DiaCobertura | undefined, valor: ReturnType<typeof valorCelula>) {
  if (!dia || !valor) return `${nome}, ${diaMes(data)}: sem dados.`;
  const faixa = valor.faixa ? ` na faixa ${faixaTexto(valor.faixa[0], valor.faixa[1])}` : '';
  const minimo = valor.minimo === null ? 'sem mínimo cadastrado' : `mínimo ${valor.minimo}`;
  return `${nome}, ${diaMes(data)}: ${valor.escalados} escalado(s)${faixa}, ${minimo} (${ESTADOS[valor.estado].texto.toLowerCase()}). `
    + `Trabalhando ${dia.trabalhando}, de folga ${dia.folga}, ausentes ${dia.ausentes}.`;
}

function Celula({ nome, data, dia, faixa, link }: { nome: string; data: string; dia?: DiaCobertura; faixa: string; link?: string }) {
  const valor = valorCelula(dia, faixa);
  if (!valor) return <td className="cov-cell empty">–</td>;
  const texto = descricao(nome, data, dia, valor);
  const conteudo = <>
    <span className="cov-value">{valor.escalados}/{valor.minimo ?? '–'}</span>
    <span className="cov-icon" aria-hidden="true">{ESTADOS[valor.estado].icone}</span>
  </>;
  return <td className={`cov-cell ${valor.estado.toLowerCase()}`} title={texto}>
    {link ? <Link to={link} aria-label={texto}>{conteudo}</Link> : <span aria-label={texto}>{conteudo}</span>}
  </td>;
}

function MinimoDialog({ lojaId, mesRef, secao, onClose, onSaved }: {
  lojaId: string; mesRef: string; secao: SecaoCobertura; onClose: () => void; onSaved: () => void;
}) {
  const [faixas, setFaixas] = useState<Array<{ horaIni: number; horaFim: number }>>([]);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bloqueado = mesRef < mesAtual();

  useEffect(() => {
    const controller = new AbortController();
    getMinimos(lojaId, mesRef, controller.signal).then((resposta) => {
      setFaixas(resposta.faixas);
      const iniciais: Record<string, string> = {};
      for (const item of resposta.minimos.filter((linha) => linha.COD_SECAO_BASE === secao.COD_SECAO_BASE)) {
        iniciais[`${item.DIA_SEMANA}|${item.HORA_INI}`] = String(item.QTDE_MIN);
      }
      setValores(iniciais);
      if (!resposta.disponivel) setError('O cadastro do mínimo ainda não está disponível neste servidor.');
      setLoading(false);
    }).catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId, mesRef, secao.COD_SECAO_BASE]);

  function copiarSegunda() {
    setValores((atual) => {
      const proximo = { ...atual };
      for (let dia = 2; dia <= 5; dia += 1) {
        for (const faixa of faixas) proximo[`${dia}|${faixa.horaIni}`] = atual[`1|${faixa.horaIni}`] ?? '';
      }
      return proximo;
    });
  }

  async function salvar(event: FormEvent) {
    event.preventDefault();
    if (busy || bloqueado) return;
    const itens: ItemMinimo[] = [];
    for (let dia = 1; dia <= 7; dia += 1) {
      for (const faixa of faixas) {
        const texto = (valores[`${dia}|${faixa.horaIni}`] ?? '').trim();
        if (texto && !/^\d{1,3}$/.test(texto)) {
          setError(`Quantidade inválida em ${DIAS[dia]} ${faixaTexto(faixa.horaIni, faixa.horaFim)}.`);
          return;
        }
        itens.push({ diaSemana: dia, horaIni: faixa.horaIni, horaFim: faixa.horaFim, qtdeMin: texto ? Number(texto) : null });
      }
    }
    setBusy(true);
    setError('');
    try {
      await salvarMinimos({ lojaId: Number(lojaId), mesRef, codSecao: secao.COD_SECAO || secao.COD_SECAO_BASE, itens });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar o mínimo.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="confirm-backdrop" role="presentation">
    <form className="confirm-dialog cov-dialog" role="dialog" aria-modal="true" aria-labelledby="cov-min-title" onSubmit={salvar}>
      <h2 id="cov-min-title">Mínimo · {secao.DESCR || secao.COD_SECAO_BASE}</h2>
      <p>Pessoas trabalhando ao mesmo tempo, no pior momento de cada faixa. Vale a partir desta competência; deixe em branco para não exigir mínimo.</p>
      {bloqueado && <div className="notice warning">Competência passada: o mínimo não pode mais ser alterado.</div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading ? <div className="empty-state" role="status">Carregando...</div> : <div className="table-scroll"><table className="cov-min-table">
        <thead><tr><th scope="col">Faixa</th>{DIAS.slice(1).map((dia) => <th key={dia} scope="col">{dia}</th>)}</tr></thead>
        <tbody>{faixas.map((faixa) => <tr key={faixa.horaIni}><th scope="row">{faixaTexto(faixa.horaIni, faixa.horaFim)}</th>
          {DIAS.slice(1).map((dia, index) => {
            const chave = `${index + 1}|${faixa.horaIni}`;
            return <td key={dia}><input inputMode="numeric" aria-label={`${dia} ${faixaTexto(faixa.horaIni, faixa.horaFim)}`} value={valores[chave] ?? ''}
              disabled={bloqueado} onChange={(event) => setValores((atual) => ({ ...atual, [chave]: event.target.value }))} /></td>;
          })}</tr>)}</tbody></table></div>}
      <div className="confirm-actions">
        <button className="button secondary" type="button" onClick={copiarSegunda} disabled={loading || bloqueado}>Copiar segunda para ter–sex</button>
        <button className="button secondary" type="button" onClick={onClose}>Cancelar</button>
        <button className="button primary" type="submit" disabled={loading || busy || bloqueado}>{busy ? 'Salvando...' : 'Salvar'}</button>
      </div>
    </form>
  </div>;
}

function exportarCsv(dados: CoberturaResposta) {
  const linhas = [['Secao', 'Data', 'Dia', 'Faixa', 'Escalados', 'Minimo', 'Situacao']];
  const adicionar = (nome: string, dias: Record<string, DiaCobertura>) => {
    for (const { data, diaSemana } of dados.datas) {
      for (const faixa of dias[data]?.faixas || []) {
        linhas.push([nome, data, DIAS[diaSemana], faixaTexto(faixa.horaIni, faixa.horaFim), String(faixa.escalados),
          faixa.minimo === null ? '' : String(faixa.minimo), ESTADOS[faixa.estado].texto]);
      }
    }
  };
  adicionar('Total da loja', dados.total.dias);
  for (const secao of dados.secoes) adicionar(`${secao.COD_SECAO || ''} ${secao.DESCR || ''}`.trim(), secao.dias);
  const csv = linhas.map((linha) => linha.map((campo) => `"${campo.replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `cobertura-loja-${dados.lojaId}-${dados.mesRef.slice(0, 7)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export default function Cobertura() {
  const { lojaId = '', mesRef: mesParam = '' } = useParams();
  const mesRef = normalizarMesRef(mesParam);
  const [dados, setDados] = useState<CoberturaResposta | null>(null);
  const [acesso, setAcesso] = useState<AcessoV2 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [semana, setSemana] = useState('');
  const [faixa, setFaixa] = useState('');
  const [soFuros, setSoFuros] = useState(false);
  const [abertas, setAbertas] = useState<Set<number>>(new Set());
  const [editando, setEditando] = useState<SecaoCobertura | null>(null);

  const [movimento, setMovimento] = useState<MovimentoResposta | null>(null);
  useEffect(() => { getAcessoV2(lojaId).then(setAcesso); }, [lojaId]);
  // Movimento de vendas so para quem tem o recurso VENDAS no piloto; falha nao derruba a tela.
  useEffect(() => {
    setMovimento(null);
    if (!podeVerMovimento(acesso)) return undefined;
    const controller = new AbortController();
    getMovimento(lojaId, mesRef, controller.signal).then(setMovimento).catch(() => setMovimento(null));
    return () => controller.abort();
  }, [acesso, lojaId, mesRef, reload]);
  const movimentoPorData = useMemo(() => new Map((movimento?.dias || []).map((dia) => [dia.data, dia])), [movimento]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getCobertura(lojaId, mesRef, controller.signal)
      .then((resposta) => { setDados(resposta); setLoading(false); })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId, mesRef, reload]);

  const semanas = useMemo(() => {
    const grupos: string[][] = [];
    for (const { data, diaSemana } of dados?.datas || []) {
      if (!grupos.length || diaSemana === 1) grupos.push([]);
      grupos[grupos.length - 1].push(data);
    }
    return grupos;
  }, [dados]);
  const datasVisiveis = semana ? semanas[Number(semana)] || [] : semanas.flat();
  const secoes = (dados?.secoes || []).filter((secao) => !soFuros
    || datasVisiveis.some((data) => valorCelula(secao.dias[data], faixa)?.estado === 'FURO'));
  const rotuloDia = new Map((dados?.datas || []).map((item) => [item.data, DIAS[item.diaSemana]]));
  const podeEditar = Boolean(acesso?.paginas.coberturaEditar);
  const linkSecao = (secaoId: number) => (podeVerEscalaV2(acesso) ? `/v2/escala/${lojaId}/${mesRef}?secao=${secaoId}`
    : `/escalas/${lojaId}/${mesRef}?secao=${secaoId}`);

  function alternar(secaoId: number) {
    setAbertas((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(secaoId)) proximo.delete(secaoId); else proximo.add(secaoId);
      return proximo;
    });
  }

  return <main className="content cov-page">
    <div className="page-heading">
      <div>
        <h1>Cobertura · Loja {lojaId}</h1>
        <p>Pessoas no quadro em cada seção e dia, no pior momento de cada faixa horária, contra o mínimo cadastrado.
          {dados && ` Período ${diaMes(dados.periodo.inicio)} a ${diaMes(dados.periodo.fim)}.`}</p>
      </div>
      <div className="cov-actions">
        <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesVizinho(mesRef, -1)}`} aria-label="Competência anterior"><ChevronLeft size={16} /></Link>
        <strong className="cov-month">{mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</strong>
        <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesVizinho(mesRef, 1)}`} aria-label="Próxima competência"><ChevronRight size={16} /></Link>
        <button className="button secondary" type="button" onClick={() => setReload((valor) => valor + 1)}><RefreshCw size={16} /> Atualizar</button>
        <button className="button secondary" type="button" disabled={!dados} onClick={() => dados && exportarCsv(dados)}><Download size={16} /> CSV</button>
        <button className="button secondary" type="button" onClick={() => window.print()}><Printer size={16} /> Imprimir</button>
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {dados && !dados.escalaGerada && <div className="notice warning">A escala desta competência ainda não foi gerada: a contagem fica zerada.</div>}
    {dados && !dados.minimoDisponivel && <div className="notice warning">O cadastro do mínimo ainda não está disponível neste servidor; a tela mostra só quem está escalado.</div>}
    {movimento && avisoMovimento(movimento) && <div className="notice info">{avisoMovimento(movimento)}</div>}
    {dados?.semDadosMovimento && (!movimento || movimento.semDados) && <div className="notice info">Sem dados de movimento (vendas): a necessidade é o mínimo cadastrado por seção, dia da semana e faixa. Excesso fora de pico só aparece com vendas.</div>}
    {dados?.modo === 'BLOQUEIO' && <div className="notice info">Nesta loja, cobertura abaixo do mínimo está configurada para bloquear a oficialização.</div>}

    <div className="cov-filters">
      <label>Semana<select value={semana} onChange={(event) => setSemana(event.target.value)}>
        <option value="">Todas</option>
        {semanas.map((datas, index) => <option key={datas[0]} value={index}>{diaMes(datas[0])} a {diaMes(datas[datas.length - 1])}</option>)}
      </select></label>
      <label>Faixa<select value={faixa} onChange={(event) => setFaixa(event.target.value)}>
        <option value="">Pior momento do dia</option>
        {(dados?.faixas || []).map((item) => <option key={item.horaIni} value={`${item.horaIni}-${item.horaFim}`}>{faixaTexto(item.horaIni, item.horaFim)}</option>)}
      </select></label>
      <label className="cov-check"><input type="checkbox" checked={soFuros} onChange={(event) => setSoFuros(event.target.checked)} /> Só seções com furo</label>
      <ul className="cov-legend" aria-label="Legenda">
        {(Object.keys(ESTADOS) as EstadoCobertura[]).map((estado) => <li key={estado} className={estado.toLowerCase()}><span aria-hidden="true">{ESTADOS[estado].icone}</span> {ESTADOS[estado].texto}</li>)}
      </ul>
    </div>

    <section className="list-surface" aria-label="Cobertura por seção e dia">
      {loading ? <div className="empty-state" role="status">Calculando cobertura...</div> : !dados ? null : <div className="table-scroll"><table className="cov-table">
        <thead><tr><th scope="col" className="cov-name">Seção</th>
          {datasVisiveis.map((data) => <th key={data} scope="col" className={rotuloDia.get(data) === 'Seg' ? 'week-start' : undefined}>
            <span>{rotuloDia.get(data)}</span><small>{diaMes(data)}</small></th>)}
          <th scope="col">Resumo</th></tr></thead>
        <tbody>
          {movimento && !movimento.semDados && <tr className="cov-movimento"><th scope="row" className="cov-name">Movimento da loja <small>índice 1–5</small></th>
            {datasVisiveis.map((data) => {
              const dia = movimentoPorData.get(data);
              const alvo = faixa ? dia?.faixas.find((item) => `${item.horaIni}-${item.horaFim}` === faixa) : undefined;
              const indice = faixa ? alvo?.indice : dia?.indice;
              return <td key={data}><IndiceMovimento indice={indice} titulo={`${diaMes(data)}: ${textoMovimento(dia, alvo)}`} /></td>;
            })}
            <td />
          </tr>}
          <tr className="cov-total"><th scope="row" className="cov-name">Total da loja</th>
            {datasVisiveis.map((data) => <Celula key={data} nome="Total da loja" data={data} dia={dados.total.dias[data]} faixa={faixa} />)}
            <td />
          </tr>
          {secoes.map((secao) => {
            const nome = `${secao.COD_SECAO || secao.COD_SECAO_BASE} · ${secao.DESCR || ''}`;
            const furos = datasVisiveis.filter((data) => valorCelula(secao.dias[data], faixa)?.estado === 'FURO').length;
            const aberta = abertas.has(secao.ESCSECAO_ID);
            return <Fragment key={secao.ESCSECAO_ID}>
              <tr>
                <th scope="row" className="cov-name">
                  <button type="button" className="cov-toggle" aria-expanded={aberta} onClick={() => alternar(secao.ESCSECAO_ID)}>{aberta ? '−' : '+'}</button>
                  <span>{nome}</span>
                  {podeEditar && <button type="button" className="cov-edit" onClick={() => setEditando(secao)} aria-label={`Editar mínimo de ${secao.DESCR || secao.COD_SECAO_BASE}`}><SlidersHorizontal size={14} /> Mínimo</button>}
                </th>
                {datasVisiveis.map((data) => <Celula key={data} nome={nome} data={data} dia={secao.dias[data]} faixa={faixa} link={linkSecao(secao.ESCSECAO_ID)} />)}
                <td className="cov-summary">{!secao.resumo.temMinimo ? 'Sem mínimo' : furos ? `${furos} dia(s) com furo` : 'Sem furo'}</td>
              </tr>
              {aberta && dados.faixas.map((item) => {
                const chave = `${item.horaIni}-${item.horaFim}`;
                return <tr key={chave} className="cov-band"><th scope="row" className="cov-name">{faixaTexto(item.horaIni, item.horaFim)}</th>
                  {datasVisiveis.map((data) => <Celula key={data} nome={`${nome} ${faixaTexto(item.horaIni, item.horaFim)}`} data={data} dia={secao.dias[data]} faixa={chave} />)}
                  <td /></tr>;
              })}
            </Fragment>;
          })}
          {!secoes.length && <tr><td colSpan={datasVisiveis.length + 2} className="empty-state">{soFuros ? 'Nenhuma seção com furo no filtro.' : 'Nenhuma seção visível para você nesta loja.'}</td></tr>}
        </tbody>
      </table></div>}
    </section>
    {editando && <MinimoDialog lojaId={lojaId} mesRef={mesRef} secao={editando} onClose={() => setEditando(null)}
      onSaved={() => { setEditando(null); setReload((valor) => valor + 1); }} />}
    <p className="cov-footnote">Clique numa célula da seção para abrir a escala daquela seção.</p>
  </main>;
}
