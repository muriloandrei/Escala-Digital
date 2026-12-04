import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, RefreshCw, Search } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { getJson, patchJson, putJson, type Loja, type User } from '../api';
import { StorePicker, type RegionalResumo } from '../StorePicker';

type Origem = 'SYNC' | 'MANUAL' | 'LEGADO';
type Permissao = { PAGINA: string; LABEL: string; PODE_VISUALIZAR: number; PODE_CRIAR: number; PODE_EDITAR: number; PODE_OFICIALIZAR: number; PODE_REPROCESSAR: number; PODE_EXCLUIR: number; PODE_ADMINISTRAR: number };
type Painel = {
  recursos: { regionais: boolean; regras: boolean; origem: boolean; perfilManual: boolean };
  usuario: { USUARIO_ID: number; LOGIN: string; NOME: string; PERFIL: string; STATUS: 'A' | 'I'; PERFIL_MANUAL: number };
  lojasDiretas: Array<{ LOJA: number; ORIGEM: Origem }>;
  regionais: RegionalResumo[];
  lojasEfetivas: number[];
  regrasSecao: Array<{ COD_SECAO_BASE: string; DESCR: string }>;
  secoesExplicitas: Array<{ LOJA: number; ESCSECAO_ID: number; COD_SECAO: string; DESCR: string; ORIGEM: Origem }>;
  secoesAplicaveis: boolean;
  permissoes: Permissao[];
  acessoGlobal: boolean;
};
type Perfil = { PERFIL_ID: number; NOME: string; STATUS: 'A' | 'I' };
type Codigo = { COD_SECAO_BASE: string; DESCR: string; LOJAS: number };
type Aba = 'perfil' | 'lojas' | 'secoes' | 'permissoes';
type Confirmacao = { titulo: string; texto: string; executar: () => Promise<string> };

const ABAS: Array<{ key: Aba; label: string }> = [
  { key: 'perfil', label: 'Perfil e status' }, { key: 'lojas', label: 'Lojas' },
  { key: 'secoes', label: 'Seções' }, { key: 'permissoes', label: 'Permissões efetivas' },
];
const ORIGEM_TEXTO: Record<Origem, string> = { SYNC: 'Do login (sincronização)', MANUAL: 'Definida na tela', LEGADO: 'Anterior ao controle de origem' };
const ACOES: Array<[keyof Permissao, string]> = [['PODE_VISUALIZAR', 'Ver'], ['PODE_CRIAR', 'Criar'], ['PODE_EDITAR', 'Editar'],
  ['PODE_OFICIALIZAR', 'Oficializar'], ['PODE_REPROCESSAR', 'Reprocessar'], ['PODE_EXCLUIR', 'Excluir']];

function mesmos<T>(a: T[], b: T[]) {
  return [...a].map(String).sort().join(',') === [...b].map(String).sort().join(',');
}

export function UsuarioPainel({ user }: { user: User }) {
  const { usuarioId } = useParams();
  const [painel, setPainel] = useState<Painel | null>(null);
  const [aba, setAba] = useState<Aba>('perfil');
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [perfis, setPerfis] = useState<Perfil[]>([]);
  const [todasRegionais, setTodasRegionais] = useState<RegionalResumo[]>([]);
  const [codigos, setCodigos] = useState<Codigo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmacao, setConfirmacao] = useState<Confirmacao | null>(null);
  const [form, setForm] = useState({ NOME: '', PERFIL: '', STATUS: 'A' as 'A' | 'I', PERFIL_MANUAL: 0 });
  const [lojasDiretas, setLojasDiretas] = useState<number[]>([]);
  const [regionaisSel, setRegionaisSel] = useState<number[]>([]);
  const [regras, setRegras] = useState<string[]>([]);
  const [buscaCodigo, setBuscaCodigo] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      getJson<{ lojas: Loja[] }>('/api/catalog/lojas', controller.signal),
      getJson<{ perfis: Perfil[] }>('/api/acessos/perfis', controller.signal),
      getJson<{ disponivel: boolean; regionais: RegionalResumo[] }>('/api/acessos/regionais', controller.signal),
      getJson<{ codigos: Codigo[] }>('/api/acessos/codigos-secao', controller.signal),
    ]).then(([catalogo, perfisData, regionaisData, codigosData]) => {
      setLojas(catalogo.lojas || []);
      setPerfis(perfisData.perfis || []);
      setTodasRegionais(regionaisData.regionais || []);
      setCodigos(codigosData.codigos || []);
    }).catch((reason) => { if (reason.name !== 'AbortError') setError(reason.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getJson<Painel>(`/api/acessos/usuarios/${encodeURIComponent(usuarioId || '')}/painel`, controller.signal)
      .then((data) => {
        setPainel(data);
        setForm({ NOME: data.usuario.NOME, PERFIL: data.usuario.PERFIL, STATUS: data.usuario.STATUS, PERFIL_MANUAL: data.usuario.PERFIL_MANUAL });
        setLojasDiretas(data.lojasDiretas.map((item) => item.LOJA));
        setRegionaisSel(data.regionais.map((item) => item.GRUPO_ID));
        setRegras(data.regrasSecao.map((item) => item.COD_SECAO_BASE));
        setLoading(false);
      })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [usuarioId, reload]);

  const proprio = painel && String(painel.usuario.USUARIO_ID) === String(user.sub);
  const perfilAlterado = !!painel && (form.NOME.trim() !== painel.usuario.NOME || form.PERFIL !== painel.usuario.PERFIL
    || form.STATUS !== painel.usuario.STATUS || form.PERFIL_MANUAL !== painel.usuario.PERFIL_MANUAL);
  const lojasAlteradas = !!painel && !mesmos(lojasDiretas, painel.lojasDiretas.map((item) => item.LOJA));
  const regionaisAlteradas = !!painel && !mesmos(regionaisSel, painel.regionais.map((item) => item.GRUPO_ID));
  const regrasAlteradas = !!painel && !mesmos(regras, painel.regrasSecao.map((item) => item.COD_SECAO_BASE));
  const alterado = perfilAlterado || lojasAlteradas || regionaisAlteradas || regrasAlteradas;

  const lojasPrevistas = useMemo(() => {
    const viaRegional = todasRegionais.filter((item) => regionaisSel.includes(item.GRUPO_ID) && item.STATUS === 'A').flatMap((item) => item.LOJAS);
    return [...new Set([...lojasDiretas, ...viaRegional])].sort((a, b) => a - b);
  }, [lojasDiretas, regionaisSel, todasRegionais]);
  const codigosVisiveis = useMemo(() => {
    const termo = buscaCodigo.trim().toLocaleLowerCase('pt-BR');
    return codigos.filter((codigo) => !termo || `${codigo.COD_SECAO_BASE} ${codigo.DESCR}`.toLocaleLowerCase('pt-BR').includes(termo));
  }, [codigos, buscaCodigo]);

  async function executar() {
    if (!confirmacao || busy) return;
    setBusy(true);
    setError('');
    try {
      setMessage(await confirmacao.executar());
      setReload((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar.');
      setReload((value) => value + 1);
    } finally { setBusy(false); setConfirmacao(null); }
  }

  function confirmarPerfil() {
    if (!painel) return;
    const nome = form.NOME.trim();
    if (!nome || nome.length > 100) { setError('Informe um nome de até 100 caracteres.'); return; }
    if (proprio && (form.PERFIL !== painel.usuario.PERFIL || form.STATUS !== painel.usuario.STATUS)) { setError('Não altere o próprio perfil ou status.'); return; }
    const mudancas = {
      ...(nome !== painel.usuario.NOME ? { NOME: nome } : {}),
      ...(form.PERFIL !== painel.usuario.PERFIL ? { PERFIL: form.PERFIL } : {}),
      ...(form.STATUS !== painel.usuario.STATUS ? { STATUS: form.STATUS } : {}),
      ...(painel.recursos.perfilManual && (form.PERFIL_MANUAL !== painel.usuario.PERFIL_MANUAL || form.PERFIL !== painel.usuario.PERFIL)
        ? { PERFIL_MANUAL: form.PERFIL !== painel.usuario.PERFIL ? 1 : form.PERFIL_MANUAL } : {}),
    };
    const partes = [
      mudancas.PERFIL ? `perfil ${painel.usuario.PERFIL} → ${mudancas.PERFIL}` : '',
      mudancas.STATUS ? (mudancas.STATUS === 'A' ? 'reativar o usuário' : 'inativar o usuário (perde o acesso imediatamente)') : '',
      mudancas.NOME ? 'nome' : '',
      'PERFIL_MANUAL' in mudancas && !mudancas.PERFIL ? (mudancas.PERFIL_MANUAL ? 'proteger o perfil da sincronização' : 'voltar a seguir o perfil do login') : '',
    ].filter(Boolean);
    setConfirmacao({ titulo: `Salvar ${painel.usuario.LOGIN}?`, texto: `Alterações: ${partes.join('; ')}.`, executar: async () => {
      await patchJson(`/api/acessos/usuarios/${painel.usuario.USUARIO_ID}`, mudancas);
      return `Cadastro de ${painel.usuario.LOGIN} atualizado.`;
    } });
  }

  function confirmarLojas() {
    if (!painel) return;
    const incluidas = lojasDiretas.filter((loja) => !painel.lojasDiretas.some((item) => item.LOJA === loja));
    const removidas = painel.lojasDiretas.filter((item) => !lojasDiretas.includes(item.LOJA));
    const removidasDoLogin = removidas.filter((item) => item.ORIGEM !== 'MANUAL').map((item) => item.LOJA);
    setConfirmacao({
      titulo: `Salvar lojas de ${painel.usuario.LOGIN}?`,
      texto: [
        lojasAlteradas ? `Lojas diretas: ${incluidas.length} inclusão(ões), ${removidas.length} remoção(ões).` : '',
        regionaisAlteradas ? `Regionais: ${regionaisSel.length} selecionada(s).` : '',
        `Acesso final: ${lojasPrevistas.length} loja(s).`,
        removidasDoLogin.length ? `Se a loja ${removidasDoLogin.join(', ')} for a do login, ela volta na próxima sincronização.` : '',
      ].filter(Boolean).join(' '),
      executar: async () => {
        if (lojasAlteradas) await patchJson(`/api/acessos/usuarios/${painel.usuario.USUARIO_ID}`, { LOJAS: lojasDiretas });
        if (regionaisAlteradas) await putJson(`/api/acessos/usuarios/${painel.usuario.USUARIO_ID}/vinculos`, { regionais: regionaisSel });
        return `Lojas de ${painel.usuario.LOGIN} atualizadas.`;
      },
    });
  }

  function confirmarRegras() {
    if (!painel) return;
    const incluidas = regras.filter((codigo) => !painel.regrasSecao.some((item) => item.COD_SECAO_BASE === codigo));
    const removidas = painel.regrasSecao.filter((item) => !regras.includes(item.COD_SECAO_BASE)).map((item) => item.COD_SECAO_BASE);
    setConfirmacao({
      titulo: `Salvar seções de ${painel.usuario.LOGIN}?`,
      texto: `${incluidas.length ? `Liberar ${incluidas.join(', ')}` : ''}${incluidas.length && removidas.length ? '; ' : ''}${removidas.length ? `retirar ${removidas.join(', ')}` : ''} em todas as lojas do usuário (${painel.lojasEfetivas.length}), inclusive lojas que ele receber depois.`,
      executar: async () => {
        await putJson(`/api/acessos/usuarios/${painel.usuario.USUARIO_ID}/vinculos`, { regrasSecao: regras });
        return `Seções de ${painel.usuario.LOGIN} atualizadas.`;
      },
    });
  }

  const nomeLoja = (loja: number) => lojas.find((item) => Number(item.LOJA) === loja)?.NOME;
  const semMigration = painel && (!painel.recursos.regionais || !painel.recursos.regras);

  return <main className="content directory-page loja-config">
    <div className="page-heading"><div>
      <Link className="loja-config-back" to="/acessos"><ArrowLeft size={15} /> Usuários e acessos</Link>
      <h1>{painel ? `${painel.usuario.NOME}` : 'Usuário'}</h1>
      <p>{painel ? `${painel.usuario.LOGIN} · ${painel.usuario.PERFIL} · ${painel.usuario.STATUS === 'A' ? 'Ativo' : 'Inativo'}` : 'Perfil, lojas, seções e permissões num só lugar.'}</p></div>
      <button className="button secondary" type="button" disabled={busy || alterado} onClick={() => setReload((value) => value + 1)}><RefreshCw size={16} /> Atualizar</button>
    </div>
    {message && <div className="notice success" role="status">{message}</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {semMigration && <div className="notice warning" role="status">Regionais e seções por código ainda não estão disponíveis neste banco: falta aplicar a migration 20261204_regionais_regras_secao_usuario.sql.</div>}
    {loading && !painel ? <div className="empty-state" role="status">Carregando usuário...</div> : !painel ? null : <>
      <div className="scope-tabs" role="tablist" aria-label="Painel do usuário">
        {ABAS.map((item) => <button key={item.key} type="button" role="tab" aria-selected={aba === item.key}
          className={aba === item.key ? 'selected' : ''} onClick={() => setAba(item.key)}>{item.label}</button>)}
      </div>

      {aba === 'perfil' && <section className="list-surface usuario-painel-section" aria-label="Perfil e status">
        <div className="access-form-grid"><label>Nome<input maxLength={100} value={form.NOME} disabled={busy} onChange={(event) => setForm({ ...form, NOME: event.target.value })} /></label>
          <label>Perfil<select value={form.PERFIL} disabled={busy || !!proprio} onChange={(event) => setForm({ ...form, PERFIL: event.target.value })}>
            {!perfis.some((perfil) => perfil.NOME === painel.usuario.PERFIL) && <option value={painel.usuario.PERFIL}>{painel.usuario.PERFIL} · perfil legado</option>}
            {perfis.filter((perfil) => perfil.STATUS === 'A' || perfil.NOME === painel.usuario.PERFIL).map((perfil) => <option key={perfil.PERFIL_ID} value={perfil.NOME}>{perfil.NOME}</option>)}
          </select></label></div>
        <label className="access-status"><input type="checkbox" checked={form.STATUS === 'A'} disabled={busy || !!proprio} onChange={(event) => setForm({ ...form, STATUS: event.target.checked ? 'A' : 'I' })} /> Usuário ativo</label>
        {painel.recursos.perfilManual && <label className="access-status"><input type="checkbox" checked={form.PERFIL_MANUAL === 1 || form.PERFIL !== painel.usuario.PERFIL} disabled={busy || form.PERFIL !== painel.usuario.PERFIL}
          onChange={(event) => setForm({ ...form, PERFIL_MANUAL: event.target.checked ? 1 : 0 })} /> Manter este perfil mesmo que o login indique outro (a sincronização não troca)</label>}
        {proprio && <p className="usuario-painel-nota">Você não pode alterar o próprio perfil ou status.</p>}
        <div className="access-save-bar">
          {perfilAlterado && <button className="button secondary" type="button" disabled={busy} onClick={() => setForm({ NOME: painel.usuario.NOME, PERFIL: painel.usuario.PERFIL, STATUS: painel.usuario.STATUS, PERFIL_MANUAL: painel.usuario.PERFIL_MANUAL })}>Descartar</button>}
          <button className="button primary" type="button" disabled={busy || !perfilAlterado} onClick={confirmarPerfil}>Salvar perfil e status</button></div>
      </section>}

      {aba === 'lojas' && <section className="list-surface usuario-painel-section" aria-label="Lojas do usuário">
        {painel.acessoGlobal && <div className="notice info" role="status">O perfil {painel.usuario.PERFIL} vê todas as lojas; os vínculos abaixo não limitam o acesso.</div>}
        <div className="event-summary"><span><strong>{lojasPrevistas.length}</strong> loja(s) com acesso{alterado ? ' depois de salvar' : ''}</span>
          <span>{lojasPrevistas.slice(0, 20).join(', ')}{lojasPrevistas.length > 20 ? '…' : ''}</span></div>
        {painel.recursos.regionais && <fieldset className="access-stores"><legend>Regionais · {regionaisSel.length} selecionada(s)</legend><div>
          {!todasRegionais.length ? <span className="store-picker-empty">Nenhuma regional cadastrada. <Link to="/acessos/regionais">Cadastrar regionais</Link></span>
            : todasRegionais.map((regional) => <label key={regional.GRUPO_ID}><input type="checkbox" disabled={busy} checked={regionaisSel.includes(regional.GRUPO_ID)}
              onChange={(event) => setRegionaisSel(event.target.checked ? [...regionaisSel, regional.GRUPO_ID] : regionaisSel.filter((id) => id !== regional.GRUPO_ID))} />
              {regional.NOME} ({regional.LOJAS.length} lojas){regional.STATUS !== 'A' ? ' · inativa' : ''}</label>)}
        </div></fieldset>}
        <StorePicker legend="Lojas diretas" lojas={lojas} selected={lojasDiretas} disabled={busy} regionais={todasRegionais.filter((item) => item.STATUS === 'A')} onChange={setLojasDiretas} />
        {painel.lojasDiretas.length > 0 && <details className="usuario-painel-origens"><summary>Origem das lojas diretas</summary><ul>
          {painel.lojasDiretas.map((item) => <li key={item.LOJA}>Loja {item.LOJA}{nomeLoja(item.LOJA) ? ` · ${nomeLoja(item.LOJA)}` : ''}: {ORIGEM_TEXTO[item.ORIGEM] || item.ORIGEM}</li>)}
        </ul></details>}
        <div className="access-save-bar">
          {(lojasAlteradas || regionaisAlteradas) && <button className="button secondary" type="button" disabled={busy} onClick={() => { setLojasDiretas(painel.lojasDiretas.map((item) => item.LOJA)); setRegionaisSel(painel.regionais.map((item) => item.GRUPO_ID)); }}>Descartar</button>}
          <button className="button primary" type="button" disabled={busy || !(lojasAlteradas || regionaisAlteradas)} onClick={confirmarLojas}>Salvar lojas</button></div>
      </section>}

      {aba === 'secoes' && <section className="list-surface usuario-painel-section" aria-label="Seções do usuário">
        {!painel.secoesAplicaveis && <div className="notice info" role="status">O perfil {painel.usuario.PERFIL} vê todas as seções das lojas que acessa. Seções liberadas só limitam o perfil Líder.</div>}
        {painel.recursos.regras && <>
          <p className="usuario-painel-nota">Marque a seção pelo código para liberar em <strong>todas as lojas do usuário</strong>, inclusive lojas que ele receber depois.</p>
          <div className="filters"><label className="search-field"><Search size={15} /><span className="sr-only">Buscar seção</span>
            <input value={buscaCodigo} onChange={(event) => setBuscaCodigo(event.target.value)} placeholder="Código ou nome da seção" /></label></div>
          <div className="section-access-list">{codigosVisiveis.map((codigo) => <label key={codigo.COD_SECAO_BASE}>
            <input type="checkbox" disabled={busy} checked={regras.includes(codigo.COD_SECAO_BASE)}
              onChange={(event) => setRegras(event.target.checked ? [...regras, codigo.COD_SECAO_BASE] : regras.filter((item) => item !== codigo.COD_SECAO_BASE))} />
            <span><strong>{codigo.COD_SECAO_BASE} · {codigo.DESCR}</strong><small>Existe em {codigo.LOJAS} loja(s)</small></span>
          </label>)}</div>
          <div className="access-save-bar">
            {regrasAlteradas && <button className="button secondary" type="button" disabled={busy} onClick={() => setRegras(painel.regrasSecao.map((item) => item.COD_SECAO_BASE))}>Descartar</button>}
            <button className="button primary" type="button" disabled={busy || !regrasAlteradas} onClick={confirmarRegras}>Salvar seções</button></div>
        </>}
        <h2 className="usuario-painel-subtitulo">Liberações por loja (exceções)</h2>
        {!painel.secoesExplicitas.length ? <div className="empty-state">Nenhuma seção liberada loja a loja.</div> : <div className="table-scroll"><table><thead><tr><th>Loja</th><th>Seção</th><th>Origem</th></tr></thead><tbody>
          {painel.secoesExplicitas.map((secao) => <tr key={secao.ESCSECAO_ID}><td>Loja {secao.LOJA}</td><td>{secao.COD_SECAO} · {secao.DESCR}</td><td>{ORIGEM_TEXTO[secao.ORIGEM] || secao.ORIGEM}</td></tr>)}
        </tbody></table></div>}
        <p className="usuario-painel-nota">Para liberar uma seção numa loja específica, use <Link to="/liberacao-secoes">Liberação de seções</Link>.</p>
      </section>}

      {aba === 'permissoes' && <section className="list-surface usuario-painel-section" aria-label="Permissões efetivas">
        <p className="usuario-painel-nota">Vêm do perfil {painel.usuario.PERFIL} (tela <Link to="/perfis">Perfis de acesso</Link>). {painel.acessoGlobal ? 'Acesso a todas as lojas.' : `Acesso a ${painel.lojasEfetivas.length} loja(s).`} {painel.secoesAplicaveis ? `Seções: ${painel.regrasSecao.length} por código + ${painel.secoesExplicitas.length} loja a loja.` : 'Todas as seções das lojas.'}</p>
        <div className="table-scroll"><table><thead><tr><th>Página</th>{ACOES.map(([, label]) => <th key={label}>{label}</th>)}</tr></thead><tbody>
          {painel.permissoes.map((permissao) => <tr key={permissao.PAGINA}><td>{permissao.LABEL}</td>
            {ACOES.map(([campo, label]) => <td key={label} className={Number(permissao[campo]) === 1 ? 'loja-config-sim' : ''}>{Number(permissao[campo]) === 1 ? 'Sim' : '–'}</td>)}</tr>)}
        </tbody></table></div>
        <p className="usuario-painel-nota">Algumas telas são exclusivas do perfil ADMIN independentemente desta tabela (Usuários e acessos, Perfis, Lojas e oficialização, Reenvio ao RM, Histórico).</p>
      </section>}
    </>}

    {confirmacao && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) setConfirmacao(null); }}>
      <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="usuario-confirm-title">
        <h2 id="usuario-confirm-title">{confirmacao.titulo}</h2><p>{confirmacao.texto} A mudança vale na próxima ação do usuário no sistema.</p>
        <div className="confirm-actions"><button className="button secondary" type="button" autoFocus disabled={busy} onClick={() => setConfirmacao(null)}>Cancelar</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void executar()}>{busy ? 'Salvando...' : 'Confirmar'}</button></div>
      </div></div>}
  </main>;
}
