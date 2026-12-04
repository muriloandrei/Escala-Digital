import { useEffect, useState } from 'react';
import { getJson, postJson, type Loja } from '../api';
import { StorePicker, type RegionalResumo } from '../StorePicker';

type Tipo = 'ADICIONAR_LOJAS' | 'REMOVER_LOJAS' | 'ADICIONAR_REGIONAL' | 'REMOVER_REGIONAL'
  | 'ADICIONAR_REGRA_SECAO' | 'REMOVER_REGRA_SECAO' | 'DEFINIR_PERFIL' | 'DEFINIR_STATUS';
type Plano = { USUARIO_ID: number; LOGIN: string; PERFIL: string; mudancas: string[]; ignorado: string | null };
type Resultado = { aplicado: boolean; resumo: { usuarios: number; comAlteracao: number; alteracoes: number; ignorados: number; naoEncontrados: number[] }; plano: Plano[] };
type Codigo = { COD_SECAO_BASE: string; DESCR: string };
type Perfil = { PERFIL_ID: number; NOME: string; STATUS: 'A' | 'I' };

const TIPOS: Array<{ key: Tipo; label: string; regionais?: boolean; regras?: boolean }> = [
  { key: 'ADICIONAR_LOJAS', label: 'Incluir lojas diretas' },
  { key: 'REMOVER_LOJAS', label: 'Retirar lojas diretas' },
  { key: 'ADICIONAR_REGIONAL', label: 'Incluir na regional', regionais: true },
  { key: 'REMOVER_REGIONAL', label: 'Retirar da regional', regionais: true },
  { key: 'ADICIONAR_REGRA_SECAO', label: 'Liberar seção por código (todas as lojas)', regras: true },
  { key: 'REMOVER_REGRA_SECAO', label: 'Retirar seção por código', regras: true },
  { key: 'DEFINIR_PERFIL', label: 'Definir perfil' },
  { key: 'DEFINIR_STATUS', label: 'Ativar ou inativar' },
];

type Props = {
  usuarios: Array<{ USUARIO_ID: number; LOGIN: string }>;
  lojas: Loja[];
  perfis: Perfil[];
  onClose: () => void;
  onApplied: (mensagem: string) => void;
};

export function AcessosLote({ usuarios, lojas, perfis, onClose, onApplied }: Props) {
  const [tipo, setTipo] = useState<Tipo>('ADICIONAR_LOJAS');
  const [lojasSel, setLojasSel] = useState<number[]>([]);
  const [regionais, setRegionais] = useState<RegionalResumo[]>([]);
  const [regionaisDisponivel, setRegionaisDisponivel] = useState(false);
  const [regionalSel, setRegionalSel] = useState<number[]>([]);
  const [codigos, setCodigos] = useState<Codigo[]>([]);
  const [codigoSel, setCodigoSel] = useState('');
  const [perfil, setPerfil] = useState('');
  const [status, setStatus] = useState<'A' | 'I'>('A');
  const [previa, setPrevia] = useState<Resultado | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      getJson<{ disponivel: boolean; regionais: RegionalResumo[] }>('/api/acessos/regionais', controller.signal),
      getJson<{ codigos: Codigo[] }>('/api/acessos/codigos-secao', controller.signal),
    ]).then(([regionaisData, codigosData]) => {
      setRegionaisDisponivel(regionaisData.disponivel);
      setRegionais(regionaisData.regionais || []);
      setCodigos(codigosData.codigos || []);
    }).catch((reason) => { if (reason.name !== 'AbortError') setError(reason.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => { setPrevia(null); setError(''); }, [tipo, lojasSel, regionalSel, codigoSel, perfil, status]);

  function payload(aplicar: boolean) {
    const base = { tipo, usuarios: usuarios.map((item) => item.USUARIO_ID), aplicar };
    if (tipo.includes('LOJAS')) return { ...base, valores: lojasSel };
    if (tipo.includes('REGIONAL')) return { ...base, valores: regionalSel };
    if (tipo.includes('REGRA_SECAO')) return { ...base, valores: codigoSel ? [codigoSel] : [] };
    if (tipo === 'DEFINIR_PERFIL') return { ...base, perfil };
    return { ...base, status };
  }

  const preenchido = tipo.includes('LOJAS') ? lojasSel.length > 0 : tipo.includes('REGIONAL') ? regionalSel.length > 0
    : tipo.includes('REGRA_SECAO') ? !!codigoSel : tipo === 'DEFINIR_PERFIL' ? !!perfil : true;

  async function enviar(aplicar: boolean) {
    if (busy || !preenchido) return;
    setBusy(true);
    setError('');
    try {
      const resultado = await postJson<Resultado>('/api/acessos/usuarios/lote', payload(aplicar));
      if (aplicar) {
        onApplied(`Ação em lote aplicada: ${resultado.resumo.alteracoes} alteração(ões) em ${resultado.resumo.comAlteracao} usuário(s).`);
      } else setPrevia(resultado);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível executar a ação em lote.');
    } finally { setBusy(false); }
  }

  const tiposDisponiveis = TIPOS.filter((item) => (!item.regionais || regionaisDisponivel) && (!item.regras || codigos.length > 0 || item.key === 'REMOVER_REGRA_SECAO'));

  return <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) onClose(); }}>
    <div className="confirm-dialog access-dialog" role="dialog" aria-modal="true" aria-labelledby="lote-title">
      <h2 id="lote-title">Ação em lote · {usuarios.length} usuário(s)</h2>
      <p className="usuario-painel-nota">{usuarios.slice(0, 8).map((item) => item.LOGIN).join(', ')}{usuarios.length > 8 ? ` e mais ${usuarios.length - 8}` : ''}</p>
      <div className="access-form-grid"><label>Ação<select value={tipo} disabled={busy} onChange={(event) => setTipo(event.target.value as Tipo)}>
        {tiposDisponiveis.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
        {tipo === 'DEFINIR_PERFIL' && <label>Perfil<select value={perfil} disabled={busy} onChange={(event) => setPerfil(event.target.value)}>
          <option value="">Selecione</option>{perfis.filter((item) => item.STATUS === 'A').map((item) => <option key={item.PERFIL_ID} value={item.NOME}>{item.NOME}</option>)}</select></label>}
        {tipo === 'DEFINIR_STATUS' && <label>Status<select value={status} disabled={busy} onChange={(event) => setStatus(event.target.value as 'A' | 'I')}>
          <option value="A">Ativo</option><option value="I">Inativo</option></select></label>}
        {tipo.includes('REGRA_SECAO') && <label>Seção<select value={codigoSel} disabled={busy} onChange={(event) => setCodigoSel(event.target.value)}>
          <option value="">Selecione</option>{codigos.map((item) => <option key={item.COD_SECAO_BASE} value={item.COD_SECAO_BASE}>{item.COD_SECAO_BASE} · {item.DESCR}</option>)}</select></label>}
      </div>
      {tipo.includes('LOJAS') && <StorePicker legend="Lojas" lojas={lojas} selected={lojasSel} disabled={busy} regionais={regionais.filter((item) => item.STATUS === 'A')} onChange={setLojasSel} />}
      {tipo.includes('REGIONAL') && <fieldset className="access-stores"><legend>Regionais</legend><div>
        {regionais.map((item) => <label key={item.GRUPO_ID}><input type="checkbox" disabled={busy} checked={regionalSel.includes(item.GRUPO_ID)}
          onChange={(event) => setRegionalSel(event.target.checked ? [...regionalSel, item.GRUPO_ID] : regionalSel.filter((id) => id !== item.GRUPO_ID))} /> {item.NOME} ({item.LOJAS.length} lojas)</label>)}
      </div></fieldset>}
      {tipo === 'DEFINIR_PERFIL' && <p className="usuario-painel-nota">O perfil definido aqui fica protegido da sincronização pelo login.</p>}

      {previa && <div className="lote-previa" role="status">
        <p><strong>{previa.resumo.alteracoes}</strong> alteração(ões) em <strong>{previa.resumo.comAlteracao}</strong> de {previa.resumo.usuarios} usuário(s).
          {previa.resumo.ignorados ? ` ${previa.resumo.ignorados} ignorado(s).` : ''}{previa.resumo.naoEncontrados.length ? ` Não encontrados: ${previa.resumo.naoEncontrados.join(', ')}.` : ''}</p>
        <ul>{previa.plano.filter((item) => item.mudancas.length || item.ignorado).slice(0, 50).map((item) => <li key={item.USUARIO_ID}>
          <strong>{item.LOGIN}</strong>: {item.ignorado || item.mudancas.join(', ')}</li>)}</ul>
        {previa.plano.filter((item) => item.mudancas.length).length > 50 && <p>… e mais usuários.</p>}
      </div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="confirm-actions"><button className="button secondary" type="button" disabled={busy} onClick={onClose}>Cancelar</button>
        {!previa ? <button className="button primary" type="button" disabled={busy || !preenchido} onClick={() => void enviar(false)}>{busy ? 'Calculando...' : 'Ver prévia'}</button>
          : <button className="button primary" type="button" disabled={busy || !previa.resumo.alteracoes} onClick={() => void enviar(true)}>{busy ? 'Aplicando...' : `Aplicar ${previa.resumo.alteracoes} alteração(ões)`}</button>}</div>
    </div></div>;
}
