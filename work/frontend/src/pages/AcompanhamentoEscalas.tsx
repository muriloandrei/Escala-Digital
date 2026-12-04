import { Fragment, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, Download, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getJson } from '../api';

type Etapa = 'NAO_INICIADA' | 'INICIADA' | 'EM_ANDAMENTO' | 'PREENCHIDA' | 'OFICIALIZADA';
type SecaoAcompanhamento = {
  escsecaoId: number;
  codSecao: string;
  secao: string;
  funcionarios: number;
  funcionariosComEscala: number;
  funcionariosOficializados: number;
  diasPreenchidos: number;
  diasEsperados: number;
  percentualPreenchimento: number;
  etapa: Etapa;
  chave: string;
};
type LojaAcompanhamento = {
  loja: number;
  etapa: Etapa;
  totalSecoes: number;
  secoesPreenchidas: number;
  secoesOficializadas: number;
  percentualSecoes: number;
  percentualPreenchimento: number;
  funcionarios: number;
  funcionariosOficializados: number;
  secoesPorEtapa: Record<Etapa, number>;
  secoes: SecaoAcompanhamento[];
};
type Resposta = { mes: string; periodo: { inicio: string; fim: string }; lojas: LojaAcompanhamento[] };

const etapas: { key: Etapa; label: string; help: string }[] = [
  { key: 'NAO_INICIADA', label: 'Não iniciada', help: 'Ninguém gerou ou preencheu a escala ainda.' },
  { key: 'INICIADA', label: 'Iniciada', help: 'Começou, mas tem menos da metade dos dias preenchidos.' },
  { key: 'EM_ANDAMENTO', label: 'Em andamento', help: 'Metade ou mais dos dias preenchidos.' },
  { key: 'PREENCHIDA', label: 'Preenchida', help: 'Todos os dias preenchidos, aguardando oficialização.' },
  { key: 'OFICIALIZADA', label: 'Oficializada', help: 'Escala oficializada para todos os colaboradores.' },
];
const etapaLabel = Object.fromEntries(etapas.map((item) => [item.key, item.label])) as Record<Etapa, string>;
const etapaOrdem = Object.fromEntries(etapas.map((item, index) => [item.key, index])) as Record<Etapa, number>;

const meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function mesLabel(mes: string) {
  const [ano, numero] = mes.split('-').map(Number);
  return `${meses[numero - 1] || ''}/${ano}`;
}

function dataCurta(iso: string) {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : iso;
}

function segmentoInclui(loja: number, segmento: string) {
  if (segmento === '1-99') return loja >= 1 && loja <= 99;
  if (segmento === '300-399') return loja >= 300 && loja <= 399;
  if (segmento === '400-499') return loja >= 400 && loja <= 499;
  if (segmento === '700-799') return loja >= 700 && loja <= 799;
  if (segmento === '900+') return loja >= 900;
  return true;
}

function csvCell(value: string | number) {
  const text = String(value);
  const safe = /^[=+@\-]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

function exportarCsv(lojas: LojaAcompanhamento[], mes: string) {
  const header = ['Competência', 'Loja', 'Momento da loja', 'Seção', 'Momento da seção', '% preenchido',
    'Colaboradores', 'Com escala', 'Oficializados'];
  const linhas = lojas.flatMap((loja) => loja.secoes.map((secao) => [mes, loja.loja, etapaLabel[loja.etapa],
    `${secao.codSecao} ${secao.secao}`.trim(), etapaLabel[secao.etapa], secao.percentualPreenchimento,
    secao.funcionarios, secao.funcionariosComEscala, secao.funcionariosOficializados]));
  const blob = new Blob([`﻿${[header, ...linhas].map((linha) => linha.map(csvCell).join(';')).join('\r\n')}\r\n`],
    { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `acompanhamento-escalas-${mes}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function Badge({ etapa }: { etapa: Etapa }) {
  return <span className={`acomp-badge ${etapa}`}>{etapaLabel[etapa]}</span>;
}

function Barra({ percentual, etapa, label }: { percentual: number; etapa: Etapa; label: string }) {
  return <div className="acomp-bar" role="img" aria-label={label}>
    <span className={etapa} style={{ width: `${Math.max(0, Math.min(100, percentual))}%` }} />
  </div>;
}

function BarraSecoes({ loja }: { loja: LojaAcompanhamento }) {
  const total = loja.totalSecoes || 1;
  const ordem = etapas.slice().reverse();
  return <div className="acomp-bar stacked" role="img"
    aria-label={ordem.map((item) => `${item.label}: ${loja.secoesPorEtapa[item.key] || 0}`).join(', ')}>
    {ordem.map((item) => loja.secoesPorEtapa[item.key]
      ? <span key={item.key} className={item.key} style={{ width: `${100 * loja.secoesPorEtapa[item.key] / total}%` }}
        title={`${item.label}: ${loja.secoesPorEtapa[item.key]} seção(ões)`} />
      : null)}
  </div>;
}

export function AcompanhamentoEscalas() {
  const [mes, setMes] = useState(() => new Date().toLocaleDateString('sv-SE').slice(0, 7));
  const [segmento, setSegmento] = useState('all');
  const [busca, setBusca] = useState('');
  const [filtroEtapa, setFiltroEtapa] = useState<Etapa | 'all'>('all');
  const [abertas, setAbertas] = useState<Set<number>>(new Set());
  const [dados, setDados] = useState<Resposta | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [recarregar, setRecarregar] = useState(0);

  useEffect(() => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return;
    const controller = new AbortController();
    setCarregando(true);
    setErro('');
    getJson<Resposta>(`/api/relatorios/acompanhamento-escalas?${new URLSearchParams({ mes })}`, controller.signal)
      .then((resposta) => {
        setDados(resposta);
        setAbertas(resposta.lojas.length === 1 ? new Set([resposta.lojas[0].loja]) : new Set());
        setCarregando(false);
      })
      .catch((reason) => { if (reason.name !== 'AbortError') { setErro(reason.message); setCarregando(false); } });
    return () => controller.abort();
  }, [mes, recarregar]);

  const lojas = dados?.lojas || [];
  const variasLojas = lojas.length > 1;
  const noEscopo = useMemo(() => {
    const termo = busca.trim().toLocaleLowerCase('pt-BR');
    return lojas.filter((loja) => segmentoInclui(loja.loja, segmento) && (!termo
      || String(loja.loja).includes(termo)
      || loja.secoes.some((secao) => `${secao.codSecao} ${secao.secao}`.toLocaleLowerCase('pt-BR').includes(termo))));
  }, [lojas, busca, segmento]);

  const contagem = useMemo(() => Object.fromEntries(etapas.map((item) => [item.key,
    noEscopo.filter((loja) => loja.etapa === item.key).length])) as Record<Etapa, number>, [noEscopo]);
  const totais = useMemo(() => noEscopo.reduce((acc, loja) => ({
    secoes: acc.secoes + loja.totalSecoes,
    preenchidas: acc.preenchidas + loja.secoesPreenchidas,
    oficializadas: acc.oficializadas + loja.secoesOficializadas,
  }), { secoes: 0, preenchidas: 0, oficializadas: 0 }), [noEscopo]);

  const visiveis = useMemo(() => noEscopo
    .filter((loja) => filtroEtapa === 'all' || loja.etapa === filtroEtapa)
    .sort((a, b) => a.loja - b.loja), [noEscopo, filtroEtapa]);

  function alternar(loja: number) {
    setAbertas((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(loja)) proximo.delete(loja); else proximo.add(loja);
      return proximo;
    });
  }

  const percentualGeral = totais.secoes ? Math.round(1000 * totais.preenchidas / totais.secoes) / 10 : 0;

  return <section className="acomp-panel" aria-label="Acompanhamento das escalas">
    <div className="page-heading acomp-heading">
      <div><h1>Acompanhamento das escalas</h1>
        <p>Competência {mesLabel(mes)}{dados?.periodo && dados.mes === mes
          ? ` · período de ${dataCurta(dados.periodo.inicio)} a ${dataCurta(dados.periodo.fim)}` : ''}</p></div>
      <div className="heading-actions">
        <button className="button secondary" type="button" onClick={() => setRecarregar((valor) => valor + 1)}><RefreshCw size={16} /> Atualizar</button>
        <button className="button secondary" type="button" disabled={carregando || !visiveis.length} onClick={() => exportarCsv(visiveis, mes)}><Download size={16} /> Exportar CSV</button>
      </div>
    </div>

    <div className="acomp-filters">
      <label>Competência<input type="month" value={mes} onChange={(event) => { setMes(event.target.value); setFiltroEtapa('all'); }} /></label>
      {variasLojas && <label>Segmento<select value={segmento} onChange={(event) => setSegmento(event.target.value)}>
        <option value="all">Todas as lojas</option><option value="1-99">Lojas 1–99</option><option value="300-399">Atacarejo 300–399</option>
        <option value="400-499">Práticos 400–499</option><option value="700-799">Postos 700–799</option><option value="900+">Corporativo 900+</option>
      </select></label>}
      <label className="grow">Buscar<input type="search" value={busca} onChange={(event) => setBusca(event.target.value)} placeholder={variasLojas ? 'Loja ou seção' : 'Seção'} /></label>
    </div>

    {erro && <div className="notice error" role="alert">{erro} <button type="button" onClick={() => setRecarregar((valor) => valor + 1)}>Tentar novamente</button></div>}

    {!erro && <div className="acomp-summary">
      <div className="acomp-headline">
        <span>Seções com escala preenchida</span>
        <strong>{carregando ? '—' : `${totais.preenchidas} de ${totais.secoes}`}</strong>
        <em>{carregando ? '' : `${percentualGeral}% · ${totais.oficializadas} oficializada(s)`}</em>
        <div className="acomp-bar big" role="img" aria-label={`${percentualGeral}% das seções preenchidas`}>
          <span className="OFICIALIZADA" style={{ width: `${totais.secoes ? 100 * totais.oficializadas / totais.secoes : 0}%` }} />
          <span className="PREENCHIDA" style={{ width: `${totais.secoes ? 100 * (totais.preenchidas - totais.oficializadas) / totais.secoes : 0}%` }} />
        </div>
      </div>
      {variasLojas && <div className="acomp-chips" aria-label="Lojas por momento da escala">
        {etapas.map((item) => <button type="button" key={item.key} title={item.help}
          className={`acomp-chip ${item.key} ${filtroEtapa === item.key ? 'active' : ''}`} aria-pressed={filtroEtapa === item.key}
          onClick={() => setFiltroEtapa(filtroEtapa === item.key ? 'all' : item.key)}>
          <span>{item.label}</span><strong>{carregando ? '—' : contagem[item.key]}</strong><small>loja(s)</small>
        </button>)}
      </div>}
    </div>}

    <details className="acomp-legend"><summary>Como cada momento é calculado</summary>
      <ul>{etapas.map((item) => <li key={item.key}><Badge etapa={item.key} /> {item.help}</li>)}</ul>
      <p>O percentual da seção considera os dias do período operacional de cada colaborador (da admissão à demissão). Férias e afastamentos já lançados contam como preenchidos. A loja está preenchida quando todas as suas seções estão.</p>
    </details>

    {carregando && <div className="acomp-meta">Carregando acompanhamento...</div>}
    {!carregando && !erro && !visiveis.length && <div className="empty-state">Nenhuma loja encontrada para os filtros.</div>}

    {!carregando && !erro && !!visiveis.length && <div className="acomp-table-wrap"><table className="acomp-table">
      <colgroup><col className="c-toggle" /><col className="c-nome" /><col className="c-etapa" /><col className="c-progresso" /><col className="c-num" /><col className="c-num" /><col className="c-acao" /></colgroup>
      <thead><tr><th aria-label="Expandir" /><th>Loja / seção</th><th>Momento</th><th>Preenchimento</th><th className="num">Com escala</th><th className="num">Oficializados</th><th aria-label="Ações" /></tr></thead>
      <tbody>{visiveis.map((loja) => {
        const aberta = abertas.has(loja.loja);
        const comEscala = loja.secoes.reduce((total, secao) => total + secao.funcionariosComEscala, 0);
        return <Fragment key={loja.loja}>
          <tr className={`acomp-store ${aberta ? 'open' : ''}`} onClick={() => alternar(loja.loja)}>
            <td><button type="button" className="acomp-toggle" aria-expanded={aberta} aria-label={`${aberta ? 'Recolher' : 'Expandir'} loja ${loja.loja}`}
              onClick={(event) => { event.stopPropagation(); alternar(loja.loja); }}>{aberta ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button></td>
            <th scope="row">Loja {loja.loja}</th>
            <td><Badge etapa={loja.etapa} /></td>
            <td><div className="acomp-progress"><div className="acomp-progress-text"><strong>{loja.secoesPreenchidas} de {loja.totalSecoes} seções</strong><span>{loja.percentualSecoes}%</span></div><BarraSecoes loja={loja} /></div></td>
            <td className="num">{comEscala} / {loja.funcionarios}</td>
            <td className="num">{loja.funcionariosOficializados} / {loja.funcionarios}</td>
            <td className="acao"><Link className="open-link" to={`/escalas/${loja.loja}/${mes}-01`} onClick={(event) => event.stopPropagation()}><ArrowUpRight size={15} /> Abrir</Link></td>
          </tr>
          {aberta && (loja.secoes.length ? loja.secoes.slice().sort((a, b) => etapaOrdem[a.etapa] - etapaOrdem[b.etapa]
            || a.percentualPreenchimento - b.percentualPreenchimento || a.codSecao.localeCompare(b.codSecao)).map((secao) =>
            <tr className="acomp-section" key={secao.chave}>
              <td />
              <th scope="row"><span className="acomp-code">{secao.codSecao}</span> {secao.secao}</th>
              <td><Badge etapa={secao.etapa} /></td>
              <td><div className="acomp-progress"><div className="acomp-progress-text"><span /><span>{secao.percentualPreenchimento}%</span></div><Barra percentual={secao.percentualPreenchimento} etapa={secao.etapa} label={`${secao.percentualPreenchimento}% preenchido`} /></div></td>
              <td className="num">{secao.funcionariosComEscala} / {secao.funcionarios}</td>
              <td className="num">{secao.funcionariosOficializados} / {secao.funcionarios}</td>
              <td className="acao"><Link className="open-link" to={`/escalas/${loja.loja}/${mes}-01?secao=${secao.escsecaoId}`}><ArrowUpRight size={15} /> Abrir</Link></td>
            </tr>)
            : <tr className="acomp-section"><td /><td colSpan={6} className="acomp-empty">Nenhuma seção com colaboradores nesta competência.</td></tr>)}
        </Fragment>;
      })}</tbody>
    </table></div>}
  </section>;
}
