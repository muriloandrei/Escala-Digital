import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Download, Printer, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import {
  getAcessoV2, getCobertura, getMinimos, podeVerEscalaV2, salvarMinimos,
  type AcessoV2, type CoberturaResposta, type DiaCobertura, type EstadoCobertura, type ItemMinimo, type SecaoCobertura,
  normalizarMesRef,
} from './api';
import { IndiceMovimento, avisoMovimento, textoMovimento } from './Movimento';
import {
  getDatasEspeciais, getMetas, getMovimento, getProdutividadeObservada, getSugestaoMinimos, podeVerMovimento, removerDataEspecial,
  salvarDataEspecial, salvarMeta, type DataEspecial, type MovimentoResposta, type ProdutividadeObservada,
} from './api';
import './cobertura.css';

const ESTADOS: Record<EstadoCobertura, { icone: string; texto: string }> = {
  FURO: { icone: '▼', texto: 'Furo' },
  COBERTO: { icone: '✓', texto: 'Coberto' },
  ACIMA: { icone: '▲', texto: 'Acima do mínimo' },
  EXCESSO: { icone: '◆', texto: 'Excesso fora de pico' },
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
  const minimo = valor.minimo === null ? 'sem mínimo cadastrado' : `necessidade ${valor.minimo}`;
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

function MinimoDialog({ lojaId, mesRef, secao, vendas, onClose, onSaved }: {
  lojaId: string; mesRef: string; secao: SecaoCobertura; vendas: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [meta, setMeta] = useState('');
  const [metaSalva, setMetaSalva] = useState<number | null>(null);
  const [observada, setObservada] = useState<ProdutividadeObservada | null>(null);
  const [aviso, setAviso] = useState('');
  const codSecao = secao.COD_SECAO || secao.COD_SECAO_BASE;
  useEffect(() => {
    if (!vendas) return undefined;
    const controller = new AbortController();
    getMetas(lojaId, mesRef, controller.signal).then(({ metas }) => {
      const atual = metas.find((item) => item.codSecaoBase === secao.COD_SECAO_BASE)?.meta ?? null;
      setMetaSalva(atual);
      setMeta(atual === null ? '' : String(atual));
    }).catch(() => undefined);
    return () => controller.abort();
  }, [vendas, lojaId, mesRef, secao.COD_SECAO_BASE]);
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

  async function verProdutividade() {
    setAviso('');
    setError('');
    setBusy(true);
    try {
      setObservada(await getProdutividadeObservada(lojaId, codSecao));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível calcular a produtividade.');
    } finally {
      setBusy(false);
    }
  }
  async function gravarMeta() {
    const texto = meta.trim().replace(',', '.');
    const valor = texto ? Number(texto) : null;
    if (valor !== null && !(valor > 0 && valor <= 1000)) { setError('Meta por pessoa deve ficar entre 0 e 1000 cupons por hora.'); return; }
    setBusy(true);
    setError('');
    try {
      await salvarMeta({ lojaId: Number(lojaId), mesRef, codSecao, meta: valor });
      setMetaSalva(valor);
      setAviso(valor === null ? 'Meta removida: a necessidade volta a ser só o mínimo.' : 'Meta salva. A necessidade por vendas passa a valer nesta seção.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a meta.');
    } finally {
      setBusy(false);
    }
  }
  async function sugerir() {
    const texto = meta.trim().replace(',', '.');
    setBusy(true);
    setError('');
    try {
      const sugestao = await getSugestaoMinimos(lojaId, mesRef, codSecao, texto ? Number(texto) : undefined);
      setValores((atual) => {
        const proximo = { ...atual };
        for (const item of sugestao.itens) proximo[`${item.diaSemana}|${item.horaIni}`] = item.qtdeMin === null ? '' : String(item.qtdeMin);
        return proximo;
      });
      setAviso(`Sugestão com meta de ${sugestao.meta} cupons/hora por pessoa e vendas de ${diaMes(sugestao.perfil.de)} a ${diaMes(sugestao.perfil.ate)}. Revise e salve.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível sugerir o mínimo.');
    } finally {
      setBusy(false);
    }
  }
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
      {vendas && <fieldset className="cov-meta">
        <legend>Movimento de vendas</legend>
        <p>A necessidade da faixa é o maior entre o mínimo abaixo e o pico de cupons por hora ÷ a meta por pessoa.</p>
        <div className="cov-meta-linha">
          <label>Meta por pessoa (cupons/hora)<input inputMode="decimal" value={meta} disabled={bloqueado || busy}
            onChange={(event) => setMeta(event.target.value)} placeholder="sem meta" /></label>
          <button className="button secondary" type="button" onClick={gravarMeta} disabled={bloqueado || busy
            || meta.trim().replace(',', '.') === (metaSalva === null ? '' : String(metaSalva))}>Salvar meta</button>
          <button className="button secondary" type="button" onClick={verProdutividade} disabled={busy}>Ver produtividade real</button>
          <button className="button secondary" type="button" onClick={sugerir} disabled={bloqueado || busy || loading}>Sugerir mínimo pelas vendas</button>
        </div>
        {observada && <div className="cov-produtividade" role="status">
          {observada.horas ? <>
            <p>De {diaMes(observada.de)} a {diaMes(observada.ate)} ({observada.horas} horas com venda e equipe): mediana
              de <strong>{observada.mediana}</strong> cupons/hora por pessoa (75% das horas até {observada.p75}).</p>
            <ul>{observada.porFaixa.filter((item) => item.horas).map((item) => <li key={item.horaIni}>
              {faixaTexto(item.horaIni, item.horaFim)}: mediana {item.mediana}, até {item.p75} ({item.horas} h)</li>)}</ul>
            {observada.metaSugerida && <button className="button secondary" type="button" disabled={bloqueado}
              onClick={() => setMeta(String(observada.metaSugerida))}>Usar {observada.metaSugerida} como meta</button>}
          </> : <p>Sem horas com venda e equipe escalada nas últimas semanas para esta seção.</p>}
        </div>}
      </fieldset>}
      {aviso && <div className="notice info" role="status">{aviso}</div>}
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

const TIPOS_DATA: Record<string, string> = { FERIADO: 'Feriado', VESPERA: 'Véspera', PAGAMENTO: 'Pagamento', PROMOCAO: 'Promoção', OUTRO: 'Outro' };

function DatasEspeciaisDialog({ lojaId, mesRef, admin, onClose, onSaved }: {
  lojaId: string; mesRef: string; admin: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [datas, setDatas] = useState<DataEspecial[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [alterou, setAlterou] = useState(false);
  const [form, setForm] = useState({ data: '', tipo: 'PAGAMENTO', fator: '1.2', descr: '', geral: false });
  const carregar = (signal?: AbortSignal) => getDatasEspeciais(lojaId, mesRef, signal)
    .then((resposta) => { setDatas(resposta.datas); setLoading(false); })
    .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
  useEffect(() => {
    const controller = new AbortController();
    carregar(controller.signal);
    return () => controller.abort();
  }, [lojaId, mesRef]);
  async function incluir(event: FormEvent) {
    event.preventDefault();
    const fator = Number(form.fator.replace(',', '.'));
    if (!form.data) { setError('Informe a data.'); return; }
    if (!(fator > 0 && fator <= 10)) { setError('Fator deve ficar entre 0 e 10 (1 = movimento normal).'); return; }
    setBusy(true);
    setError('');
    try {
      await salvarDataEspecial({ lojaId: Number(lojaId), data: form.data, tipo: form.tipo, fator, descr: form.descr.trim() || null, geral: form.geral });
      setAlterou(true);
      setForm((atual) => ({ ...atual, data: '', descr: '' }));
      await carregar();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a data.');
    } finally {
      setBusy(false);
    }
  }
  async function remover(item: DataEspecial) {
    setBusy(true);
    setError('');
    try {
      await removerDataEspecial(lojaId, item.id);
      setAlterou(true);
      await carregar();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível remover a data.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="confirm-backdrop" role="presentation">
    <div className="confirm-dialog cov-dialog" role="dialog" aria-modal="true" aria-labelledby="cov-datas-title">
      <h2 id="cov-datas-title">Datas especiais · competência {mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</h2>
      <p>O movimento previsto do dia é multiplicado pelo fator (1,2 = 20% acima do normal; 0,5 = metade). Data da loja vale sobre a geral.</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      <form className="cov-datas-form" onSubmit={incluir}>
        <label>Data<input type="date" value={form.data} onChange={(event) => setForm({ ...form, data: event.target.value })} /></label>
        <label>Tipo<select value={form.tipo} onChange={(event) => setForm({ ...form, tipo: event.target.value })}>
          {Object.entries(TIPOS_DATA).map(([chave, texto]) => <option key={chave} value={chave}>{texto}</option>)}</select></label>
        <label>Fator<input inputMode="decimal" value={form.fator} onChange={(event) => setForm({ ...form, fator: event.target.value })} /></label>
        <label>Descrição<input maxLength={100} value={form.descr} onChange={(event) => setForm({ ...form, descr: event.target.value })} /></label>
        {admin && <label className="cov-check"><input type="checkbox" checked={form.geral} onChange={(event) => setForm({ ...form, geral: event.target.checked })} /> Todas as lojas</label>}
        <button className="button primary" type="submit" disabled={busy}>Incluir</button>
      </form>
      {loading ? <div className="empty-state" role="status">Carregando...</div> : !datas.length
        ? <div className="empty-state">Nenhuma data especial nesta competência.</div>
        : <table className="cov-min-table"><thead><tr><th>Data</th><th>Tipo</th><th>Fator</th><th>Descrição</th><th>Vale para</th><th /></tr></thead>
          <tbody>{datas.map((item) => <tr key={item.id}><td>{diaMes(item.data)}</td><td>{TIPOS_DATA[item.tipo] || item.tipo}</td>
            <td>{String(item.fator).replace('.', ',')}</td><td>{item.descr || '–'}</td><td>{item.loja === null ? 'Todas as lojas' : `Loja ${item.loja}`}</td>
            <td>{(item.loja !== null || admin) && <button className="button secondary" type="button" disabled={busy} onClick={() => remover(item)}>Remover</button>}</td></tr>)}</tbody></table>}
      <div className="confirm-actions">
        <button className="button secondary" type="button" onClick={() => (alterou ? onSaved() : onClose())}>Fechar</button>
      </div>
    </div>
  </div>;
}

// Alertas de cobertura (furos e excessos fora de pico), do mais grave para o menos grave.
function alertasCobertura(dados: CoberturaResposta, datas: string[]) {
  const alertas: Array<{ chave: string; secaoId: number; secao: string; data: string; faixa: string; tipo: 'FURO' | 'EXCESSO'; diferenca: number; texto: string }> = [];
  for (const secao of dados.secoes) {
    for (const data of datas) {
      for (const faixa of secao.dias[data]?.faixas || []) {
        if (faixa.estado !== 'FURO' && faixa.estado !== 'EXCESSO') continue;
        const diferenca = Math.abs(faixa.escalados - (faixa.minimo || 0));
        alertas.push({ chave: `${secao.ESCSECAO_ID}|${data}|${faixa.horaIni}`, secaoId: secao.ESCSECAO_ID,
          secao: secao.DESCR || secao.COD_SECAO_BASE, data, faixa: faixaTexto(faixa.horaIni, faixa.horaFim), tipo: faixa.estado, diferenca,
          texto: faixa.estado === 'FURO' ? `${faixa.escalados} de ${faixa.minimo}, faltam ${diferenca}`
            : `${faixa.escalados} para necessidade ${faixa.minimo}, ${diferenca} a mais fora de pico` });
      }
    }
  }
  return alertas.sort((a, b) => (a.tipo === b.tipo ? b.diferenca - a.diferenca || a.data.localeCompare(b.data) : a.tipo === 'FURO' ? -1 : 1));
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
  const [datasAbertas, setDatasAbertas] = useState(false);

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
  const vendasEditar = podeEditar && podeVerMovimento(acesso);
  const alertas = useMemo(() => (dados ? alertasCobertura(dados, datasVisiveis) : []), [dados, datasVisiveis.join(',')]);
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
        <p>Pessoas no quadro em cada seção e dia, no pior momento de cada faixa horária, contra a necessidade (o mínimo cadastrado ou, com meta e vendas, o que o movimento pede).
          {dados && ` Período ${diaMes(dados.periodo.inicio)} a ${diaMes(dados.periodo.fim)}.`}</p>
      </div>
      <div className="cov-actions">
        <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesVizinho(mesRef, -1)}`} aria-label="Competência anterior"><ChevronLeft size={16} /></Link>
        <strong className="cov-month">{mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</strong>
        <Link className="button secondary" to={`/v2/cobertura/${lojaId}/${mesVizinho(mesRef, 1)}`} aria-label="Próxima competência"><ChevronRight size={16} /></Link>
        <button className="button secondary" type="button" onClick={() => setReload((valor) => valor + 1)}><RefreshCw size={16} /> Atualizar</button>
        <button className="button secondary" type="button" disabled={!dados} onClick={() => dados && exportarCsv(dados)}><Download size={16} /> CSV</button>
        <button className="button secondary" type="button" onClick={() => window.print()}><Printer size={16} /> Imprimir</button>
        {vendasEditar && <button className="button secondary" type="button" onClick={() => setDatasAbertas(true)}><CalendarClock size={16} /> Datas especiais</button>}
      </div>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {dados && !dados.escalaGerada && <div className="notice warning">A escala desta competência ainda não foi gerada: a contagem fica zerada.</div>}
    {dados && !dados.minimoDisponivel && <div className="notice warning">O cadastro do mínimo ainda não está disponível neste servidor; a tela mostra só quem está escalado.</div>}
    {movimento?.indisponivel && <div className="notice info">{avisoMovimento(movimento)}</div>}
    {dados?.semDadosMovimento && movimento && !movimento.semDados && <div className="notice info">Há movimento de vendas, mas nenhuma seção tem meta por pessoa: a necessidade segue o mínimo cadastrado. Informe a meta no botão "Mínimo" da seção.</div>}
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

    {alertas.length > 0 && <details className="cov-alertas" open={alertas.length <= 12}>
      <summary>Alertas de cobertura: {alertas.filter((item) => item.tipo === 'FURO').length} furo(s), {alertas.filter((item) => item.tipo === 'EXCESSO').length} excesso(s) fora de pico</summary>
      <ol>{alertas.slice(0, 40).map((item) => <li key={item.chave} className={item.tipo.toLowerCase()}>
        <Link to={linkSecao(item.secaoId)}><span aria-hidden="true">{ESTADOS[item.tipo].icone}</span> {DIAS[new Date(`${item.data}T12:00:00Z`).getUTCDay() || 7]} {diaMes(item.data)}, {item.faixa} · {item.secao}: {item.texto}</Link>
      </li>)}</ol>
      {alertas.length > 40 && <p>E mais {alertas.length - 40}. Use os filtros de semana e faixa para ver os demais.</p>}
    </details>}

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
    {datasAbertas && <DatasEspeciaisDialog lojaId={lojaId} mesRef={mesRef} admin={false} onClose={() => setDatasAbertas(false)}
      onSaved={() => { setDatasAbertas(false); setReload((valor) => valor + 1); }} />}
    {editando && <MinimoDialog lojaId={lojaId} mesRef={mesRef} secao={editando} vendas={vendasEditar} onClose={() => setEditando(null)}
      onSaved={() => { setEditando(null); setReload((valor) => valor + 1); }} />}
    <p className="cov-footnote">Clique numa célula da seção para abrir a escala daquela seção.</p>
  </main>;
}
