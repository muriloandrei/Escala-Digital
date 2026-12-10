import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, AlertTriangle, XCircle, RefreshCw } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { PilotoLoja } from '../v2/PilotoLoja';
import '../v2/cobertura.css';
import { getJson, putJson, type Loja } from '../api';

type LojaPainel = Loja & {
  OFICIALIZACAO_HABILITADA: number; TODAS_SECOES_HABILITADAS: number; DOMINGO_1X1_HABILITADO: number;
  REGIME_12X36: boolean; APRENDIZ_GERENCIA: boolean;
};
type Secao = { ESCSECAO_ID: number; COD_SECAO: string; DESCR: string; STATUS: string; ATIVA_EFETIVA: number; FUNCIONARIOS_ATIVOS: number; MOTIVO: string };
type Horario = { ESCHORPAD_ID: number; DESCR: string; JORNADA_MINUTOS: number; INTERVALO_MINUTOS: number; LIBERAR_HORARIO_APRENDIZ: boolean; STATUS: string; TOTAL_LOJAS: number; HABILITADO: boolean };
type Usuario = { USUARIO_ID: number; LOGIN: string; NOME: string; PERFIL: string; STATUS: string; SECOES: string[]; REGIONAL?: string | null };
type Item = { chave: string; ok: boolean; alerta?: boolean; texto: string };
type Painel = { loja: LojaPainel; secoes: Secao[]; horarios: Horario[]; usuarios: Usuario[]; usuariosGlobais: number; funcionariosAtivos: number; prontidao: Item[] };
type Aba = 'prontidao' | 'geral' | 'secoes' | 'horarios' | 'usuarios' | 'v2';
type Opcao = 'oficializacao' | 'secoes' | 'domingo1x1';

const ABAS: Array<{ key: Aba; label: string }> = [
  { key: 'prontidao', label: 'Prontidão' }, { key: 'geral', label: 'Geral' }, { key: 'secoes', label: 'Seções' },
  { key: 'horarios', label: 'Horários' }, { key: 'usuarios', label: 'Usuários' }, { key: 'v2', label: 'Nova escala (v2)' },
];
const OPCOES: Record<Opcao, { campo: keyof LojaPainel; rota: string; titulo: string; texto: string }> = {
  oficializacao: { campo: 'OFICIALIZACAO_HABILITADA', rota: '/api/escalas/oficializacao-loja', titulo: 'Oficialização',
    texto: 'Permite oficializar as escalas desta loja e enviar as folgas ao RM.' },
  secoes: { campo: 'TODAS_SECOES_HABILITADAS', rota: '/api/escalas/escopo-secoes-loja', titulo: 'Todas as seções',
    texto: 'Inclui na escala seções inativas no RM que tenham funcionários ativos (exceto Portaria 02.012 e Gerência).' },
  domingo1x1: { campo: 'DOMINGO_1X1_HABILITADO', rota: '/api/escalas/domingo-1x1-loja', titulo: 'Domingo 1x1',
    texto: 'Aplica a regra de alternância de domingos trabalhados.' },
};

function horas(minutos: number) {
  return `${Math.floor(minutos / 60)}h${String(minutos % 60).padStart(2, '0')}`;
}

export function LojaConfiguracao() {
  const { lojaId } = useParams();
  const [painel, setPainel] = useState<Painel | null>(null);
  const [aba, setAba] = useState<Aba>('prontidao');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [opcaoPendente, setOpcaoPendente] = useState<Opcao | null>(null);
  const [soForaDaEscala, setSoForaDaEscala] = useState(false);
  const [selecionados, setSelecionados] = useState<number[]>([]);
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaModelo, setLojaModelo] = useState('');
  const [confirmarHorarios, setConfirmarHorarios] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getJson<Painel>(`/api/lojas-config/${encodeURIComponent(lojaId || '')}`, controller.signal)
      .then((data) => {
        setPainel(data);
        setSelecionados(data.horarios.filter((item) => item.HABILITADO).map((item) => item.ESCHORPAD_ID));
        setLoading(false);
      })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId, reload]);

  useEffect(() => {
    const controller = new AbortController();
    getJson<{ lojas: Loja[] }>('/api/catalog/lojas', controller.signal)
      .then((data) => setLojas(data.lojas || []))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const originais = useMemo(() => new Set((painel?.horarios || []).filter((item) => item.HABILITADO).map((item) => item.ESCHORPAD_ID)), [painel]);
  const incluir = selecionados.filter((id) => !originais.has(id));
  const remover = [...originais].filter((id) => !selecionados.includes(id));
  const alterado = incluir.length > 0 || remover.length > 0;
  const secoesVisiveis = (painel?.secoes || []).filter((secao) => !soForaDaEscala || secao.ATIVA_EFETIVA !== 1);
  const pendencias = (painel?.prontidao || []).filter((item) => !item.ok);

  async function alternarOpcao(opcao: Opcao) {
    if (!painel || busy) return;
    const config = OPCOES[opcao];
    const habilitada = Number(painel.loja[config.campo]) !== 1;
    setBusy(true);
    setError('');
    try {
      await putJson(config.rota, { lojaId: Number(painel.loja.LOJA), habilitada });
      setMessage(`${config.titulo} ${habilitada ? 'ligada' : 'desligada'} na loja ${painel.loja.LOJA}.`);
      setOpcaoPendente(null);
      setReload((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível alterar a opção.');
    } finally { setBusy(false); }
  }

  async function copiarHorarios() {
    if (!lojaModelo) return;
    setBusy(true);
    setError('');
    try {
      const modelo = await getJson<Painel>(`/api/lojas-config/${encodeURIComponent(lojaModelo)}`);
      setSelecionados(modelo.horarios.filter((item) => item.HABILITADO).map((item) => item.ESCHORPAD_ID));
      setMessage(`Seleção copiada da loja ${lojaModelo}. Revise e salve para aplicar.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível ler a loja modelo.');
    } finally { setBusy(false); }
  }

  async function salvarHorarios() {
    if (!painel || busy) return;
    setBusy(true);
    setError('');
    try {
      const resultado = await putJson<{ incluidos: number[]; removidos: number[] }>(
        `/api/lojas-config/${painel.loja.LOJA}/horarios`, { horarios: selecionados });
      setMessage(`Horários da loja ${painel.loja.LOJA} atualizados: ${resultado.incluidos.length} incluído(s), ${resultado.removidos.length} removido(s).`);
      setConfirmarHorarios(false);
      setReload((value) => value + 1);
    } catch (reason) {
      setConfirmarHorarios(false);
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar os horários.');
    } finally { setBusy(false); }
  }

  const titulo = painel ? `Loja ${painel.loja.LOJA}${painel.loja.NOME ? ` · ${painel.loja.NOME}` : ''}` : `Loja ${lojaId}`;

  return <main className="content directory-page loja-config">
    <div className="page-heading"><div>
      <Link className="loja-config-back" to="/oficializacao-lojas"><ArrowLeft size={15} /> Lojas</Link>
      <h1>{titulo}</h1><p>Configuração da loja na escala: opções, seções, horários e acessos.</p></div>
      <button className="button secondary" type="button" disabled={busy || alterado} onClick={() => setReload((value) => value + 1)}><RefreshCw size={16} /> Atualizar</button>
    </div>
    {message && <div className="notice success" role="status">{message}</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {loading && !painel ? <div className="empty-state" role="status">Carregando configuração...</div> : !painel ? null : <>
      <div className="scope-tabs" role="tablist" aria-label="Configuração da loja">
        {ABAS.map((item) => <button key={item.key} type="button" role="tab" aria-selected={aba === item.key}
          className={aba === item.key ? 'selected' : ''} onClick={() => setAba(item.key)}>
          {item.label}{item.key === 'prontidao' && pendencias.length ? ` (${pendencias.length})` : ''}
        </button>)}
      </div>

      {aba === 'prontidao' && <section className="list-surface" aria-label="Prontidão da loja">
        <ul className="loja-config-checklist">{painel.prontidao.map((item) => <li key={item.chave} className={item.ok ? 'ok' : item.alerta ? 'alerta' : 'falha'}>
          {item.ok ? <CheckCircle2 size={17} aria-hidden="true" /> : item.alerta ? <AlertTriangle size={17} aria-hidden="true" /> : <XCircle size={17} aria-hidden="true" />}
          <span><span className="sr-only">{item.ok ? 'OK: ' : item.alerta ? 'Atenção: ' : 'Pendente: '}</span>{item.texto}</span>
        </li>)}</ul>
      </section>}

      {aba === 'geral' && <section className="list-surface" aria-label="Opções da loja">
        <div className="loja-config-options">
          {(Object.keys(OPCOES) as Opcao[]).map((opcao) => {
            const config = OPCOES[opcao];
            const ligada = Number(painel.loja[config.campo]) === 1;
            return <div key={opcao} className="loja-config-option">
              <div><strong>{config.titulo}</strong><small>{config.texto}</small></div>
              <label className="store-toggle"><input type="checkbox" checked={ligada} disabled={busy}
                onChange={() => setOpcaoPendente(opcao)} /> {ligada ? 'Ligada' : 'Desligada'}</label>
            </div>;
          })}
          <div className="loja-config-option">
            <div><strong>Regime 12x36</strong><small>Hoje definido pela faixa da loja (700–799); ainda não é configurável.</small></div>
            <span>{painel.loja.REGIME_12X36 ? 'Sim' : 'Não'}</span>
          </div>
          <div className="loja-config-option">
            <div><strong>Aprendiz na Gerência (01.001)</strong><small>Definido pelas faixas de loja do parâmetro GERENCIA_APRENDIZ_LOJAS (tabela de vigências).</small></div>
            <span>{painel.loja.APRENDIZ_GERENCIA ? 'Sim' : 'Não'}</span>
          </div>
        </div>
      </section>}

      {aba === 'secoes' && <section className="list-surface" aria-label="Seções da loja">
        <div className="filters"><label className="store-toggle"><input type="checkbox" checked={soForaDaEscala} onChange={(event) => setSoForaDaEscala(event.target.checked)} /> Mostrar só seções fora da escala</label></div>
        <div className="event-summary"><span><strong>{painel.secoes.filter((secao) => secao.ATIVA_EFETIVA === 1).length}</strong> de {painel.secoes.length} seção(ões) na escala</span></div>
        {!secoesVisiveis.length ? <div className="empty-state">Nenhuma seção para mostrar.</div> : <div className="table-scroll"><table><thead><tr>
          <th>Seção</th><th>Funcionários ativos</th><th>RM</th><th>Na escala</th><th>Motivo</th></tr></thead><tbody>
          {secoesVisiveis.map((secao) => <tr key={secao.ESCSECAO_ID}>
            <td><strong>{secao.COD_SECAO}</strong><small className="table-subline">{secao.DESCR}</small></td>
            <td>{secao.FUNCIONARIOS_ATIVOS}</td><td>{secao.STATUS === 'A' ? 'Ativa' : 'Inativa'}</td>
            <td className={secao.ATIVA_EFETIVA === 1 ? 'loja-config-sim' : 'loja-config-nao'}>{secao.ATIVA_EFETIVA === 1 ? 'Sim' : 'Não'}</td>
            <td>{secao.MOTIVO}</td>
          </tr>)}</tbody></table></div>}
      </section>}

      {aba === 'horarios' && <section className="list-surface" aria-label="Horários padrão da loja">
        <div className="filters">
          <button className="button secondary" type="button" disabled={busy} onClick={() => setSelecionados(painel.horarios.filter((item) => item.STATUS === 'A').map((item) => item.ESCHORPAD_ID))}>Marcar todos os ativos</button>
          <label>Copiar de outra loja<select value={lojaModelo} disabled={busy} onChange={(event) => setLojaModelo(event.target.value)}>
            <option value="">Selecione</option>{lojas.filter((item) => Number(item.LOJA) !== Number(painel.loja.LOJA)).map((item) => <option key={item.LOJA} value={item.LOJA}>Loja {item.LOJA}{item.NOME ? ` · ${item.NOME}` : ''}</option>)}
          </select></label>
          <button className="button secondary" type="button" disabled={busy || !lojaModelo} onClick={() => void copiarHorarios()}>Copiar seleção</button>
        </div>
        <div className="event-summary"><span><strong>{selecionados.length}</strong> horário(s) selecionado(s)</span>{alterado && <span>{incluir.length} inclusão(ões) · {remover.length} remoção(ões) não salvas</span>}</div>
        <div className="table-scroll"><table><thead><tr><th>Usar</th><th>Horário</th><th>Jornada</th><th>Intervalo</th><th>Aprendiz</th><th>Status</th><th>Lojas que usam</th></tr></thead><tbody>
          {painel.horarios.map((item) => <tr key={item.ESCHORPAD_ID}>
            <td><input type="checkbox" aria-label={`Usar ${item.DESCR}`} disabled={busy} checked={selecionados.includes(item.ESCHORPAD_ID)}
              onChange={(event) => setSelecionados(event.target.checked ? [...selecionados, item.ESCHORPAD_ID] : selecionados.filter((id) => id !== item.ESCHORPAD_ID))} /></td>
            <td>{item.DESCR}</td><td>{horas(item.JORNADA_MINUTOS)}</td><td>{item.INTERVALO_MINUTOS} min</td>
            <td>{item.LIBERAR_HORARIO_APRENDIZ ? 'Sim' : '–'}</td><td>{item.STATUS === 'A' ? 'Ativo' : 'Inativo'}</td><td>{item.TOTAL_LOJAS}</td>
          </tr>)}</tbody></table></div>
        <div className="access-save-bar">
          {alterado && <button className="button secondary" type="button" disabled={busy} onClick={() => setSelecionados([...originais])}>Descartar</button>}
          <button className="button primary" type="button" disabled={busy || !alterado} onClick={() => setConfirmarHorarios(true)}>Salvar horários</button>
        </div>
      </section>}

      {aba === 'usuarios' && <section className="list-surface" aria-label="Usuários com acesso à loja">
        <div className="event-summary"><span><strong>{painel.usuarios.length}</strong> usuário(s) vinculado(s) · além de {painel.usuariosGlobais} com acesso a todas as lojas (Admin/Controladoria)</span>
          <span><Link to={`/acessos?loja=${painel.loja.LOJA}`}>Usuários e acessos</Link> · <Link to="/acessos/regionais">Regionais</Link> · <Link to="/liberacao-secoes">Liberação de seções</Link></span></div>
        {!painel.usuarios.length ? <div className="empty-state">Nenhum usuário vinculado a esta loja.</div> : <div className="table-scroll"><table><thead><tr>
          <th>Usuário</th><th>Perfil</th><th>Acesso</th><th>Status</th><th>Seções liberadas</th></tr></thead><tbody>
          {painel.usuarios.map((usuario) => <tr key={usuario.USUARIO_ID}>
            <td><Link to={`/acessos/usuarios/${usuario.USUARIO_ID}`}><strong>{usuario.NOME}</strong></Link><small className="table-subline">{usuario.LOGIN}</small></td>
            <td>{usuario.PERFIL}</td><td>{usuario.REGIONAL ? `Regional ${usuario.REGIONAL}` : 'Direto'}</td><td>{usuario.STATUS === 'A' ? 'Ativo' : 'Inativo'}</td>
            <td>{usuario.PERFIL !== 'LIDER' ? 'Todas (por perfil)' : usuario.SECOES.length ? usuario.SECOES.join('; ') : <span className="loja-config-nao">Nenhuma</span>}</td>
          </tr>)}</tbody></table></div>}
      </section>}
      {aba === 'v2' && <PilotoLoja lojaId={Number(painel.loja.LOJA)} usuarios={painel.usuarios} />}
    </>}

    {opcaoPendente && painel && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) setOpcaoPendente(null); }}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="opcao-loja-title">
        <h2 id="opcao-loja-title">{Number(painel.loja[OPCOES[opcaoPendente].campo]) === 1 ? 'Desligar' : 'Ligar'} {OPCOES[opcaoPendente].titulo} na loja {painel.loja.LOJA}?</h2>
        <p>{OPCOES[opcaoPendente].texto} A mudança vale para todos os usuários da loja.</p>
        <div className="confirm-actions"><button className="button secondary" type="button" autoFocus disabled={busy} onClick={() => setOpcaoPendente(null)}>Cancelar</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void alternarOpcao(opcaoPendente)}>{busy ? 'Salvando...' : 'Confirmar'}</button></div>
      </div></div>}

    {confirmarHorarios && painel && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) setConfirmarHorarios(false); }}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="horarios-loja-title">
        <h2 id="horarios-loja-title">Atualizar horários da loja {painel.loja.LOJA}?</h2>
        <p>{incluir.length} inclusão(ões) e {remover.length} remoção(ões). Horários removidos deixam de aparecer para escolha nas escalas desta loja; as outras lojas não mudam.</p>
        <div className="confirm-actions"><button className="button secondary" type="button" autoFocus disabled={busy} onClick={() => setConfirmarHorarios(false)}>Cancelar</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void salvarHorarios()}>{busy ? 'Salvando...' : 'Confirmar'}</button></div>
      </div></div>}
  </main>;
}
