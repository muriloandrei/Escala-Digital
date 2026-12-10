import { useEffect, useState, type FormEvent } from 'react';
import { getPiloto, salvarPiloto, salvarRegimeMisto, type PilotoLinha } from './api';

const RECURSOS: Array<{ key: string; label: string; texto: string }> = [
  { key: 'VISUALIZAR', label: 'Visualizar', texto: 'Tela Cobertura e escala v2 em modo visualização (etapa 1).' },
  { key: 'EDITAR', label: 'Editar', texto: 'Edição pela v2 (etapa 2; inclui visualizar).' },
  { key: 'VENDAS', label: 'Vendas', texto: 'Movimento de vendas na grade (etapa 4).' },
  { key: 'AUTO_OFICIALIZAR', label: 'Auto-oficializar', texto: 'Oficialização automática no dia 1 (etapa 5).' },
];

type UsuarioLoja = { USUARIO_ID: number; LOGIN: string; NOME: string };

const hoje = () => new Date().toLocaleDateString('sv-SE');

// Aba "Nova escala (v2)" do painel da loja: quem participa do piloto e com quais recursos.
export function PilotoLoja({ lojaId, usuarios }: { lojaId: number; usuarios: UsuarioLoja[] }) {
  const [linhas, setLinhas] = useState<PilotoLinha[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [regimeMisto, setRegimeMisto] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [usuarioId, setUsuarioId] = useState('');
  const [recurso, setRecurso] = useState('VISUALIZAR');
  const [dtIni, setDtIni] = useState(hoje);
  const [dtFim, setDtFim] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    getPiloto(String(lojaId), controller.signal)
      .then((resposta) => { setLinhas(resposta.piloto); setEnabled(resposta.enabled); setRegimeMisto(Boolean(resposta.regimeMisto)); setLoading(false); })
      .catch((reason) => { if (reason.name !== 'AbortError') { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [lojaId]);

  async function gravar(payload: Parameters<typeof salvarPiloto>[1]) {
    setBusy(true);
    setError('');
    try {
      const resposta = await salvarPiloto(String(lojaId), payload);
      setLinhas(resposta.piloto);
      setEnabled(resposta.enabled);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar o piloto.');
    } finally {
      setBusy(false);
    }
  }

  async function alternarRegimeMisto(habilitado: boolean) {
    setBusy(true);
    setError('');
    try {
      setRegimeMisto((await salvarRegimeMisto(String(lojaId), habilitado)).regimeMisto);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível alterar o regime misto.');
    } finally {
      setBusy(false);
    }
  }

  function incluir(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    void gravar({ usuarioId: usuarioId ? Number(usuarioId) : null, recurso, dtIni, dtFim: dtFim || null, ativo: true });
  }

  return <section className="list-surface" aria-label="Piloto da nova escala">
    {!enabled && <div className="notice warning">A nova escala está desligada neste servidor (ESCALA_V2_ENABLED). O piloto pode ser preparado, mas ninguém acessa até ligar.</div>}
    <p>Além do piloto, o perfil do usuário precisa das páginas "Nova Escala (v2, piloto)" e "Cobertura (v2, piloto)" em Perfis de acesso.</p>
    {error && <div className="notice error" role="alert">{error}</div>}
    <label className="v2-check cov-regime-misto"><input type="checkbox" checked={regimeMisto} disabled={busy || loading}
      onChange={(event) => void alternarRegimeMisto(event.target.checked)} /> Regime misto: 5x2 e 12x36 na mesma escala, por funcionário</label>
    <p className="table-subline">Ligado, a aba Funcionários da nova escala permite trocar o regime (com data do primeiro plantão). Configurações antigas, anteriores a 11/11/2026, não voltam. Desligar faz a escala tratar todos como 5x2 no que for gerado ou validado depois.</p>
    <form className="cov-pilot-form" onSubmit={incluir}>
      <label>Usuário<select value={usuarioId} onChange={(event) => setUsuarioId(event.target.value)}>
        <option value="">Todos da loja</option>
        {usuarios.map((usuario) => <option key={usuario.USUARIO_ID} value={usuario.USUARIO_ID}>{usuario.NOME} ({usuario.LOGIN})</option>)}
      </select></label>
      <label>Recurso<select value={recurso} onChange={(event) => setRecurso(event.target.value)}>
        {RECURSOS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <label>Início<input type="date" value={dtIni} required onChange={(event) => setDtIni(event.target.value)} /></label>
      <label>Fim (opcional)<input type="date" value={dtFim} min={dtIni} onChange={(event) => setDtFim(event.target.value)} /></label>
      <button className="button primary" type="submit" disabled={busy || !dtIni}>{busy ? 'Salvando...' : 'Incluir no piloto'}</button>
    </form>
    <p className="table-subline">{RECURSOS.find((item) => item.key === recurso)?.texto}</p>
    {loading ? <div className="empty-state" role="status">Carregando piloto...</div> : !linhas.length
      ? <div className="empty-state">Loja fora do piloto.</div>
      : <div className="table-scroll"><table className="officialization-table"><thead><tr><th>Usuário</th><th>Recurso</th><th>Vigência</th><th>Situação</th><th>Alterado</th></tr></thead>
        <tbody>{linhas.map((linha) => <tr key={linha.PILOTO_ID}>
          <td>{linha.USUARIO_ID ? `${linha.NOME || ''} (${linha.LOGIN || linha.USUARIO_ID})` : 'Todos da loja'}</td>
          <td>{RECURSOS.find((item) => item.key === linha.RECURSO)?.label || linha.RECURSO}</td>
          <td>{linha.DT_INI}{linha.DT_FIM ? ` a ${linha.DT_FIM}` : ' em diante'}</td>
          <td><label className="store-toggle"><input type="checkbox" checked={Number(linha.ATIVO) === 1} disabled={busy}
            onChange={() => void gravar({ usuarioId: linha.USUARIO_ID, recurso: linha.RECURSO, dtIni: linha.DT_INI,
              dtFim: linha.DT_FIM, ativo: Number(linha.ATIVO) !== 1 })} /> {Number(linha.ATIVO) === 1 ? 'Ativo' : 'Inativo'}</label></td>
          <td>{linha.USUARIO_ALTER || '–'}{linha.ALTERADO_EM ? ` · ${linha.ALTERADO_EM.replace('T', ' ').slice(0, 16)}` : ''}</td>
        </tr>)}</tbody></table></div>}
  </section>;
}
