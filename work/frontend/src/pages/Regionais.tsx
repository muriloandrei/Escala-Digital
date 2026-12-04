import { useEffect, useState } from 'react';
import { ArrowLeft, Pencil, Plus, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getJson, postJson, putJson, type Loja } from '../api';
import { StorePicker } from '../StorePicker';

type Regional = { GRUPO_ID: number; NOME: string; STATUS: 'A' | 'I'; USUARIOS: number; LOJAS: number[] };
type Form = { GRUPO_ID?: number; nome: string; status: 'A' | 'I'; lojas: number[] };

function mesmasLojas(a: number[], b: number[]) {
  return [...a].sort((x, y) => x - y).join(',') === [...b].sort((x, y) => x - y).join(',');
}

export function Regionais() {
  const [regionais, setRegionais] = useState<Regional[]>([]);
  const [disponivel, setDisponivel] = useState(true);
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    Promise.all([
      getJson<{ disponivel: boolean; regionais: Regional[] }>('/api/acessos/regionais', controller.signal),
      getJson<{ lojas: Loja[] }>('/api/catalog/lojas', controller.signal),
    ]).then(([dados, catalogo]) => {
      setDisponivel(dados.disponivel);
      setRegionais(dados.regionais || []);
      setLojas(catalogo.lojas || []);
      setLoading(false);
    }).catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [reload]);

  const original = form?.GRUPO_ID ? regionais.find((item) => item.GRUPO_ID === form.GRUPO_ID) : undefined;
  const incluidas = form ? form.lojas.filter((loja) => !original?.LOJAS.includes(loja)) : [];
  const removidas = form && original ? original.LOJAS.filter((loja) => !form.lojas.includes(loja)) : [];

  function abrir(regional?: Regional) {
    setActionError('');
    setForm(regional ? { GRUPO_ID: regional.GRUPO_ID, nome: regional.NOME, status: regional.STATUS, lojas: [...regional.LOJAS] }
      : { nome: '', status: 'A', lojas: [] });
  }

  function preparar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || busy) return;
    const nome = form.nome.trim();
    if (nome.length < 2 || nome.length > 60) { setActionError('Informe um nome de 2 a 60 caracteres.'); return; }
    if (!form.lojas.length) { setActionError('Inclua ao menos uma loja.'); return; }
    if (original && nome === original.NOME && form.status === original.STATUS && mesmasLojas(form.lojas, original.LOJAS)) { setForm(null); return; }
    setActionError('');
    setConfirmando(true);
  }

  async function salvar() {
    if (!form || busy) return;
    setBusy(true);
    setActionError('');
    try {
      const payload = { nome: form.nome.trim(), status: form.status, lojas: form.lojas };
      if (form.GRUPO_ID) await putJson(`/api/acessos/regionais/${form.GRUPO_ID}`, payload);
      else await postJson('/api/acessos/regionais', payload);
      setMessage(`Regional ${payload.nome} salva. Quem está nela passa a ver as lojas na próxima ação no sistema.`);
      setForm(null);
      setReload((value) => value + 1);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Não foi possível salvar a regional.');
    } finally { setBusy(false); setConfirmando(false); }
  }

  return <main className="content directory-page">
    <div className="page-heading"><div>
      <Link className="loja-config-back" to="/acessos"><ArrowLeft size={15} /> Usuários e acessos</Link>
      <h1>Regionais</h1><p>Grupos de lojas. Quem está numa regional vê todas as lojas dela, inclusive as que forem incluídas depois.</p></div>
      <div className="heading-actions"><button className="button secondary" type="button" onClick={() => setReload((value) => value + 1)}><RefreshCw size={16} /> Atualizar</button>
        <button className="button primary" type="button" disabled={!disponivel} onClick={() => abrir()}><Plus size={16} /> Nova regional</button></div></div>
    {message && <div className="notice success" role="status">{message}</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {!loading && !disponivel && <div className="notice warning" role="status">Regionais ainda não estão disponíveis neste banco: falta aplicar a migration 20261204_regionais_regras_secao_usuario.sql.</div>}
    <section className="list-surface" aria-label="Regionais">
      {loading ? <div className="empty-state" role="status">Carregando regionais...</div> : !regionais.length ? <div className="empty-state">Nenhuma regional cadastrada.</div> :
        <div className="table-scroll"><table><thead><tr><th>Regional</th><th>Lojas</th><th>Usuários</th><th>Status</th><th>Ações</th></tr></thead><tbody>
          {regionais.map((regional) => <tr key={regional.GRUPO_ID}>
            <td><strong>{regional.NOME}</strong></td>
            <td>{regional.LOJAS.length}<small className="table-subline">{regional.LOJAS.slice(0, 12).join(', ')}{regional.LOJAS.length > 12 ? '…' : ''}</small></td>
            <td>{regional.USUARIOS}</td><td>{regional.STATUS === 'A' ? 'Ativa' : 'Inativa'}</td>
            <td><button type="button" className="icon-action" title={`Editar ${regional.NOME}`} aria-label={`Editar ${regional.NOME}`} onClick={() => abrir(regional)}><Pencil size={16} /></button></td>
          </tr>)}</tbody></table></div>}
    </section>

    {form && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) setForm(null); }}>
      <form className="confirm-dialog access-dialog" role="dialog" aria-modal="true" aria-labelledby="regional-title" onSubmit={preparar}>
        <h2 id="regional-title">{form.GRUPO_ID ? `Editar ${original?.NOME}` : 'Nova regional'}</h2>
        <div className="access-form-grid"><label>Nome<input required maxLength={60} value={form.nome} disabled={busy} onChange={(event) => setForm({ ...form, nome: event.target.value })} /></label>
          {form.GRUPO_ID && <label>Status<select value={form.status} disabled={busy} onChange={(event) => setForm({ ...form, status: event.target.value as 'A' | 'I' })}>
            <option value="A">Ativa</option><option value="I">Inativa (usuários deixam de ver as lojas pela regional)</option></select></label>}</div>
        <StorePicker legend="Lojas da regional" lojas={lojas} selected={form.lojas} disabled={busy} onChange={(lojasSelecionadas) => setForm({ ...form, lojas: lojasSelecionadas })} />
        {actionError && <div className="notice error" role="alert">{actionError}</div>}
        <div className="confirm-actions"><button className="button secondary" type="button" disabled={busy} onClick={() => setForm(null)}>Cancelar</button>
          <button className="button primary" type="submit" disabled={busy}>Revisar e salvar</button></div>
      </form></div>}

    {confirmando && form && <div className="confirm-backdrop" role="presentation"><div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="regional-confirm-title">
      <h2 id="regional-confirm-title">Salvar a regional {form.nome.trim()}?</h2>
      <p>{form.GRUPO_ID
        ? `${incluidas.length} loja(s) incluída(s) e ${removidas.length} removida(s). Isso muda o acesso de ${original?.USUARIOS || 0} usuário(s) da regional.`
        : `${form.lojas.length} loja(s). Depois, vincule usuários à regional pelo painel do usuário ou pela ação em lote.`}
        {form.status === 'I' && original?.STATUS === 'A' ? ' A regional ficará inativa: seus usuários deixam de ver essas lojas, exceto as vinculadas diretamente.' : ''}</p>
      <div className="confirm-actions"><button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmando(false)}>Voltar</button>
        <button className="button primary" type="button" disabled={busy} onClick={() => void salvar()}>{busy ? 'Salvando...' : 'Confirmar'}</button></div>
    </div></div>}
  </main>;
}
