import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../api';

export type PendenciaOficializacao = {
  execucaoId: number;
  lojaId: number;
  mesRef: string;
  escsecaoId: number;
  secao: string | null;
  status: 'PENDENTE_CRITICA' | 'ERRO';
  motivo: string | null;
  erros: string[];
  dtIni: string;
};

export async function carregarPendenciasOficializacao(signal?: AbortSignal) {
  const resposta = await getJson<{ pendentes: PendenciaOficializacao[] }>('/api/escalas/oficializacao-pendente', signal);
  return resposta.pendentes || [];
}

function competencia(mesRef: string) {
  const [ano, mes] = mesRef.split('-');
  return `${mes}/${ano}`;
}

// Secoes que o fechamento do dia 1 nao oficializou: incompletas, com critica bloqueante ou pendencia RM.
// Somem da lista quando alguem oficializa a secao.
export function OficializacaoPendente() {
  const [pendentes, setPendentes] = useState<PendenciaOficializacao[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    carregarPendenciasOficializacao(controller.signal)
      .then((lista) => { setPendentes(lista); setLoading(false); })
      .catch((reason) => {
        if (reason.name === 'AbortError') return;
        setError(reason instanceof Error ? reason.message : 'Não foi possível carregar as pendências.');
        setLoading(false);
      });
    return () => controller.abort();
  }, []);

  return <main className="content">
    <section className="page-heading">
      <div>
        <h1>Oficialização pendente</h1>
        <p className="table-subline">Seções que a oficialização automática do dia 1 não oficializou. Resolva o motivo e oficialize pela escala da loja; a seção sai desta lista.</p>
      </div>
    </section>
    {error && <div className="notice error" role="alert">{error}</div>}
    {loading ? <div className="empty-state" role="status">Carregando...</div> : !pendentes.length
      ? <div className="empty-state">Nenhuma seção pendente.</div>
      : <div className="table-scroll"><table className="officialization-table">
        <thead><tr><th>Loja</th><th>Competência</th><th>Seção</th><th>Motivo</th><th /></tr></thead>
        <tbody>{pendentes.map((item) => <tr key={item.execucaoId}>
          <td>{item.lojaId}</td>
          <td>{competencia(item.mesRef)}</td>
          <td>{item.secao || item.escsecaoId}</td>
          <td>
            {item.status === 'ERRO' ? 'Falha ao oficializar. ' : ''}{item.motivo || 'Sem detalhe.'}
            {item.erros.length > 0 && <details><summary>{item.erros.length} detalhe(s)</summary>
              <ul>{item.erros.map((erro, index) => <li key={index}>{erro}</li>)}</ul></details>}
          </td>
          <td><Link className="button secondary" to={`/escalas/${encodeURIComponent(item.lojaId)}/${encodeURIComponent(item.mesRef)}?progresso=1`}>Abrir escala</Link></td>
        </tr>)}</tbody>
      </table></div>}
  </main>;
}

export function OficializacaoPendenteBadge({ count }: { count: number }) {
  return count ? <span className="rh-sidebar-badge" aria-label={`${count} seções com oficialização pendente`}>{count}</span> : null;
}
