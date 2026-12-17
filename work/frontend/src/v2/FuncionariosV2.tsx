import { useMemo, useState, type MouseEvent } from 'react';
import RegimeV2 from './RegimeV2';
import { aplicarHorarioV2, previaHorarioV2, type FuncionarioV2, type HorarioBaseV2, type HorarioPadrao, type PreviaHorario } from './api';

// Aba Funcionarios (escopo v2, secao 2.5, etapa 2 parte 2): horario-base e jornada de varios funcionarios
// de uma vez, sempre com previa. Com o regime misto da loja ligado, tambem o regime 5x2/12x36 (etapa 2b).
// A situacao vem do RM.

const minutos = (hora?: string | null) => (hora && /^\d{2}:\d{2}$/.test(hora) ? Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) : null);
export const duracaoTexto = (total: number | null) => (total === null ? '–' : `${Math.floor(total / 60)}h${String(total % 60).padStart(2, '0')}`);

// Jornada e intervalo deduzidos do horario (o cadastro do mes guarda so as horas).
export function jornadaDoHorario(ent1?: string | null, sai1?: string | null, ent2?: string | null, sai2?: string | null) {
  const [a, b, c, d] = [minutos(ent1), minutos(sai1), minutos(ent2), minutos(sai2)];
  if (a === null || b === null) return { jornada: null, intervalo: null };
  const trecho = (ini: number, fim: number) => (fim >= ini ? fim - ini : fim + 1440 - ini);
  if (c === null || d === null) return { jornada: trecho(a, b), intervalo: 0 };
  return { jornada: trecho(a, b) + trecho(c, d), intervalo: trecho(b, c) };
}

type Modo = 'PADRAO' | 'LIVRE';
type Props = {
  lojaId: string; mesRef: string; escsecaoId: number; oficializada: boolean;
  funcionarios: FuncionarioV2[]; horarios: HorarioPadrao[]; onAplicado: (mensagem: string) => void;
  podeRegime: boolean; inicioPeriodo: string;
};

export default function FuncionariosV2({ lojaId, mesRef, escsecaoId, oficializada, funcionarios, horarios, onAplicado, podeRegime, inicioPeriodo }: Props) {
  const [acao, setAcao] = useState<'HORARIO' | 'REGIME'>('HORARIO');
  const [selecionados, setSelecionados] = useState<Set<number>>(new Set());
  const [ultimo, setUltimo] = useState<number | null>(null);
  const [modo, setModo] = useState<Modo>('PADRAO');
  const [padraoId, setPadraoId] = useState('');
  const [livre, setLivre] = useState({ hrEnt1: '', hrSai1: '', hrEnt2: '', hrSai2: '', perfil: '' });
  const [previa, setPrevia] = useState<PreviaHorario | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');

  const perfis = useMemo(() => [...new Map(horarios.filter((item) => item.JORNADA_MINUTOS)
    .map((item) => [`${item.JORNADA_MINUTOS}:${item.INTERVALO_MINUTOS ?? 0}`, item])).values()]
    .sort((a, b) => Number(b.JORNADA_MINUTOS) - Number(a.JORNADA_MINUTOS)), [horarios]);
  const editaveis = funcionarios.filter((item) => !item.SEM_CADASTRO);

  const horario: HorarioBaseV2 | null = useMemo(() => {
    if (modo === 'PADRAO') {
      const escolhido = horarios.find((item) => String(item.ESCHORPAD_ID) === padraoId);
      if (!escolhido?.HR_ENT1 || !escolhido.HR_SAI1) return null;
      return { hrEnt1: escolhido.HR_ENT1, hrSai1: escolhido.HR_SAI1, hrEnt2: escolhido.HR_ENT2 || null, hrSai2: escolhido.HR_SAI2 || null,
        jornadaMinutos: escolhido.JORNADA_MINUTOS, intervaloMinutos: escolhido.INTERVALO_MINUTOS };
    }
    if (!livre.hrEnt1 || !livre.hrSai1 || Boolean(livre.hrEnt2) !== Boolean(livre.hrSai2)) return null;
    const [jornada, intervalo] = livre.perfil ? livre.perfil.split(':').map(Number) : [null, null];
    return { hrEnt1: livre.hrEnt1, hrSai1: livre.hrSai1, hrEnt2: livre.hrEnt2 || null, hrSai2: livre.hrSai2 || null,
      jornadaMinutos: jornada, intervaloMinutos: intervalo };
  }, [modo, padraoId, livre, horarios]);

  function mudou<T>(setter: (valor: T) => void) {
    return (valor: T) => { setter(valor); setPrevia(null); setErro(''); };
  }
  const trocarSelecao = mudou<Set<number>>(setSelecionados);

  function marcar(indice: number, event: MouseEvent<HTMLInputElement>) {
    const pessoa = editaveis[indice];
    const novo = new Set(selecionados);
    const ligar = !novo.has(pessoa.ESCFUNC_ID);
    const [ini, fim] = event.shiftKey && ultimo !== null ? [Math.min(ultimo, indice), Math.max(ultimo, indice)] : [indice, indice];
    for (let i = ini; i <= fim; i += 1) {
      if (ligar) novo.add(editaveis[i].ESCFUNC_ID); else novo.delete(editaveis[i].ESCFUNC_ID);
    }
    setUltimo(indice);
    trocarSelecao(novo);
  }

  const pedido = () => ({ lojaId: Number(lojaId), mesRef, escsecaoId, escfuncIds: [...selecionados], horario: horario! });

  async function verPrevia() {
    if (!horario || !selecionados.size) return;
    setOcupado(true);
    setErro('');
    try {
      setPrevia(await previaHorarioV2(pedido()));
    } catch (reason) {
      setErro(reason instanceof Error ? reason.message : 'Não foi possível calcular a prévia.');
    } finally {
      setOcupado(false);
    }
  }

  async function aplicar() {
    if (!horario || !previa?.totais.afetados) return;
    setOcupado(true);
    setErro('');
    try {
      const resultado = await aplicarHorarioV2(pedido());
      setPrevia(null);
      setSelecionados(new Set());
      const bloqueados = resultado.totais.bloqueados ? ` ${resultado.totais.bloqueados} ficaram de fora (bloqueados).` : '';
      onAplicado(`Horário aplicado a ${resultado.totais.afetados} funcionário(s); ${resultado.totais.diasAlterados} dia(s) em rascunho atualizados.${bloqueados}`);
    } catch (reason) {
      setErro(reason instanceof Error ? reason.message : 'Não foi possível aplicar o horário.');
    } finally {
      setOcupado(false);
    }
  }

  const todosMarcados = editaveis.length > 0 && editaveis.every((item) => selecionados.has(item.ESCFUNC_ID));

  return <section className="list-surface v2-funcs" aria-label="Funcionários da seção">
    {oficializada && <div className="notice info">Seção oficializada: troque o horário dos dias pelo Modo Edição (retificação), que oficializa de novo ao concluir.</div>}
    <div className="v2-funcs-bar">
      <strong>{selecionados.size} selecionado(s)</strong>
      <button type="button" className="button secondary" disabled={!editaveis.length} onClick={() => trocarSelecao(todosMarcados ? new Set() : new Set(editaveis.map((item) => item.ESCFUNC_ID)))}>
        {todosMarcados ? 'Limpar seleção' : `Selecionar todos do filtro (${editaveis.length})`}</button>
      <span className="v2-muted">Shift+clique na caixa marca o intervalo. O filtro de subseção e turno vale aqui também.</span>
    </div>

    {selecionados.size > 0 && !oficializada && <div className="v2-funcs-action" role="group" aria-label="Alterar funcionários selecionados">
      {podeRegime && <label>Alterar<select value={acao} onChange={(event) => { setAcao(event.target.value as 'HORARIO' | 'REGIME'); setPrevia(null); }}>
        <option value="HORARIO">Horário-base e jornada</option><option value="REGIME">Regime (5x2 / 12x36)</option>
      </select></label>}
      {acao === 'REGIME' && podeRegime ? <RegimeV2 lojaId={lojaId} mesRef={mesRef} escsecaoId={escsecaoId} inicioPeriodo={inicioPeriodo}
        selecionados={[...selecionados].sort((a, b) => a - b)}
        onAplicado={(mensagem) => { setSelecionados(new Set()); onAplicado(mensagem); }} /> : <>
      <fieldset>
        <legend>Novo horário-base para {mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</legend>
        <label className="v2-check"><input type="radio" name="v2-modo" checked={modo === 'PADRAO'} onChange={() => mudou<Modo>(setModo)('PADRAO')} /> Horário padrão da loja</label>
        <label className="v2-check"><input type="radio" name="v2-modo" checked={modo === 'LIVRE'} onChange={() => mudou<Modo>(setModo)('LIVRE')} /> Horário livre</label>
      </fieldset>
      {modo === 'PADRAO' ? <label>Horário<select value={padraoId} onChange={(event) => mudou<string>(setPadraoId)(event.target.value)}>
        <option value="">Escolha...</option>
        {horarios.map((item) => <option key={item.ESCHORPAD_ID} value={item.ESCHORPAD_ID}>
          {item.HR_ENT1}–{item.HR_SAI1}{item.HR_ENT2 ? ` / ${item.HR_ENT2}–${item.HR_SAI2}` : ''} · {duracaoTexto(item.JORNADA_MINUTOS)}{item.DESCR ? ` · ${item.DESCR}` : ''}{item.LIBERAR_HORARIO_APRENDIZ ? ' · aprendiz' : ''}</option>)}
      </select></label> : <div className="v2-funcs-livre">
        {(['hrEnt1', 'hrSai1', 'hrEnt2', 'hrSai2'] as const).map((campo, indice) => <label key={campo}>
          {['Entrada', 'Saída', 'Volta', 'Saída final'][indice]}
          <input type="time" value={livre[campo]} onChange={(event) => mudou<typeof livre>(setLivre)({ ...livre, [campo]: event.target.value })} />
        </label>)}
        <label>Jornada<select value={livre.perfil} onChange={(event) => mudou<typeof livre>(setLivre)({ ...livre, perfil: event.target.value })}>
          <option value="">Padrão da regra</option>
          {perfis.map((item) => <option key={`${item.JORNADA_MINUTOS}:${item.INTERVALO_MINUTOS ?? 0}`} value={`${item.JORNADA_MINUTOS}:${item.INTERVALO_MINUTOS ?? 0}`}>
            {duracaoTexto(item.JORNADA_MINUTOS)} · intervalo {duracaoTexto(item.INTERVALO_MINUTOS ?? 0)}</option>)}
        </select></label>
      </div>}
      <button type="button" className="button primary" disabled={!horario || ocupado} onClick={() => void verPrevia()}>{ocupado && !previa ? 'Calculando...' : 'Ver prévia'}</button>
      </>}
    </div>}
    {erro && <div className="notice error" role="alert">{erro}</div>}

    {previa && <div className="v2-funcs-preview" role="region" aria-label="Prévia da alteração" aria-live="polite">
      <h3>Prévia</h3>
      <ul className="v2-funcs-totais">
        <li><strong>{previa.totais.afetados}</strong> funcionário(s) mudam</li>
        <li><strong>{previa.totais.diasAlterados}</strong> dia(s) em rascunho mudam de horário</li>
        <li><strong>{previa.totais.diasFixosPreservados}</strong> dia(s) fixos preservados</li>
        <li><strong>{previa.totais.semMudanca}</strong> já com este horário</li>
        <li><strong>{previa.totais.bloqueados}</strong> bloqueado(s)</li>
      </ul>
      <p className="v2-muted">Folgas, FDO, FDX, dias passados e fixos ficam como estão. A mudança vale para esta competência; revisões antigas não são reescritas.</p>
      {previa.itens.some((item) => item.situacao === 'BLOQUEADO') && <ul className="v2-crit-list">
        {previa.itens.filter((item) => item.situacao === 'BLOQUEADO').map((item) =>
          <li key={item.escfuncId}>{item.nome || item.chapa || item.escfuncId}: {item.motivo}</li>)}
      </ul>}
      <div className="confirm-actions">
        <button type="button" className="button secondary" onClick={() => setPrevia(null)}>Cancelar</button>
        <button type="button" className="button primary" disabled={!previa.totais.afetados || ocupado} onClick={() => void aplicar()}>
          {ocupado ? 'Aplicando...' : `Aplicar a ${previa.totais.afetados} funcionário(s)`}</button>
      </div>
    </div>}

    <div className="table-scroll"><table className="v2-funcs-table">
      <thead><tr>
        <th scope="col"><span className="sr-only">Selecionar</span></th><th scope="col">Funcionário</th><th scope="col">Função</th>
        <th scope="col">Subseção</th><th scope="col">Regime</th><th scope="col">Horário-base</th><th scope="col">Jornada</th><th scope="col">Situação</th>
      </tr></thead>
      <tbody>{funcionarios.map((pessoa) => {
        const indice = editaveis.indexOf(pessoa);
        const { jornada, intervalo } = jornadaDoHorario(pessoa.HR_ENT1, pessoa.HR_SAI1, pessoa.HR_ENT2, pessoa.HR_SAI2);
        const aprendiz = /APRENDIZ/i.test(pessoa.FUNCAO_DESCR || '');
        const nome = pessoa.SEM_CADASTRO ? `Sem cadastro (${pessoa.CHAPA || pessoa.ESCFUNC_ID})` : pessoa.NOME;
        return <tr key={pessoa.ESCFUNC_ID} className={selecionados.has(pessoa.ESCFUNC_ID) ? 'selecionado' : ''}>
          <td>{indice >= 0 && <input type="checkbox" aria-label={`Selecionar ${nome}`} checked={selecionados.has(pessoa.ESCFUNC_ID)}
            disabled={oficializada} onClick={(event) => marcar(indice, event)} readOnly />}</td>
          <th scope="row">{nome}<small>{pessoa.CHAPA}</small></th>
          <td>{pessoa.FUNCAO_DESCR || '–'}</td>
          <td>{pessoa.SUBSECAO_DESCR || '–'}</td>
          <td><span className={`v2-regime r${pessoa.REGIME_ESCALA === '12X36' ? '12' : '5'}`}>{pessoa.REGIME_ESCALA === '12X36' ? '12x36' : '5x2'}</span>
            {pessoa.REGIME_ESCALA === '12X36' && pessoa.DT_ANCORA_12X36 && <small className="v2-muted"> 1º plantão {pessoa.DT_ANCORA_12X36.slice(8, 10)}/{pessoa.DT_ANCORA_12X36.slice(5, 7)}</small>}</td>
          <td>{pessoa.HR_ENT1 ? `${pessoa.HR_ENT1}–${pessoa.HR_SAI1}${pessoa.HR_ENT2 ? ` / ${pessoa.HR_ENT2}–${pessoa.HR_SAI2}` : ''}` : '–'}</td>
          <td>{duracaoTexto(jornada)}{intervalo ? ` · int. ${duracaoTexto(intervalo)}` : ''}</td>
          <td>{[pessoa.STATUS ? `Status ${pessoa.STATUS}` : null, pessoa.DT_ADMISS ? `adm. ${pessoa.DT_ADMISS.slice(8, 10)}/${pessoa.DT_ADMISS.slice(5, 7)}/${pessoa.DT_ADMISS.slice(0, 4)}` : null,
            aprendiz ? 'aprendiz' : null, pessoa.DT_DEMISS ? `desl. ${pessoa.DT_DEMISS.slice(8, 10)}/${pessoa.DT_DEMISS.slice(5, 7)}` : null].filter(Boolean).join(' · ')}</td>
        </tr>;
      })}
      {!funcionarios.length && <tr><td colSpan={8} className="empty-state">Nenhum funcionário no filtro.</td></tr>}
      </tbody>
    </table></div>
  </section>;
}
