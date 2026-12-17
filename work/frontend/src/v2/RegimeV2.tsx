import { useEffect, useMemo, useState } from 'react';
import { validate12x36Shift } from '../../../shared/rules/shiftValidation';
import { isDutyDay12x36 } from '../workRegime';
import { aplicarRegimeV2, previaRegimeV2, type PedidoRegimeV2, type PreviaRegime } from './api';

// Troca de regime em lote (escopo v2, secao 2.5, etapa 2b). Vale a partir desta competencia e nao reescreve
// revisao: o rascunho so muda se o usuario pedir a regeracao, que refaz os dias de hoje em diante.

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function somarDias(data: string, dias: number) {
  const valor = new Date(`${data}T12:00:00Z`);
  valor.setUTCDate(valor.getUTCDate() + dias);
  return valor.toISOString().slice(0, 10);
}

// Proximos 14 dias da alternancia, a partir do inicio do periodo ou da ancora (o que vier depois).
export function alternancia(ancora: string, inicioPeriodo: string, dias = 14) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ancora)) return [];
  const inicio = ancora > inicioPeriodo ? ancora : inicioPeriodo;
  return Array.from({ length: dias }, (_, indice) => {
    const data = somarDias(inicio, indice);
    return { data, plantao: isDutyDay12x36(ancora, data) };
  });
}

type Props = {
  lojaId: string; mesRef: string; escsecaoId: number; inicioPeriodo: string; selecionados: number[];
  onAplicado: (mensagem: string) => void;
};

export default function RegimeV2({ lojaId, mesRef, escsecaoId, inicioPeriodo, selecionados, onAplicado }: Props) {
  const [regime, setRegime] = useState<'5X2' | '12X36'>('12X36');
  const [ancora, setAncora] = useState(inicioPeriodo);
  const [horas, setHoras] = useState({ hrEnt1: '07:00', hrSai1: '13:00', hrEnt2: '14:00', hrSai2: '19:00' });
  const [regerar, setRegerar] = useState(false);
  const [previa, setPrevia] = useState<PreviaRegime | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const chaveSelecao = selecionados.join(',');

  useEffect(() => { setPrevia(null); setErro(''); }, [chaveSelecao, regime, ancora, horas]);

  const errosHorario = useMemo(() => (regime === '12X36'
    ? validate12x36Shift({ HR_ENT1: horas.hrEnt1, HR_SAI1: horas.hrSai1, HR_ENT2: horas.hrEnt2, HR_SAI2: horas.hrSai2 }) : []),
  [regime, horas]);
  const dias = regime === '12X36' ? alternancia(ancora, inicioPeriodo) : [];
  const valido = regime === '5X2' || (Boolean(ancora) && !errosHorario.length);

  const pedido = (): PedidoRegimeV2 => ({ lojaId: Number(lojaId), mesRef, escsecaoId, escfuncIds: selecionados, regime,
    dtAncora: regime === '12X36' ? ancora : null, horario: regime === '12X36' ? horas : null });

  async function verPrevia() {
    setOcupado(true);
    setErro('');
    try {
      setPrevia(await previaRegimeV2(pedido()));
    } catch (reason) {
      setErro(reason instanceof Error ? reason.message : 'Não foi possível calcular a prévia.');
    } finally {
      setOcupado(false);
    }
  }

  async function aplicar() {
    setOcupado(true);
    setErro('');
    try {
      const resultado = await aplicarRegimeV2({ ...pedido(), regerar });
      const partes = [`Regime ${regime === '12X36' ? '12x36' : '5x2'} gravado para ${resultado.totais.afetados} funcionário(s) a partir de ${mesRef.slice(5, 7)}/${mesRef.slice(0, 4)}.`];
      if (resultado.regeracao) {
        partes.push(resultado.regeracao.ok ? `Rascunho regerado para ${resultado.regeracao.funcionarios} funcionário(s).`
          : `O rascunho não foi regerado: ${resultado.regeracao.motivo || 'erro'}`);
      } else if (resultado.totais.comRascunho) {
        partes.push(`${resultado.totais.comRascunho} já tinham rascunho: regere a escala deles para seguir o novo regime.`);
      }
      setPrevia(null);
      onAplicado(partes.join(' '));
    } catch (reason) {
      setErro(reason instanceof Error ? reason.message : 'Não foi possível gravar o regime.');
    } finally {
      setOcupado(false);
    }
  }

  return <>
    <fieldset>
      <legend>Regime a partir de {mesRef.slice(5, 7)}/{mesRef.slice(0, 4)}</legend>
      <label className="v2-check"><input type="radio" name="v2-regime" checked={regime === '5X2'} onChange={() => setRegime('5X2')} /> 5x2</label>
      <label className="v2-check"><input type="radio" name="v2-regime" checked={regime === '12X36'} onChange={() => setRegime('12X36')} /> 12x36</label>
    </fieldset>
    {regime === '12X36' && <div className="v2-funcs-livre">
      <label>Primeiro plantão<input type="date" value={ancora} onChange={(event) => setAncora(event.target.value)} /></label>
      {(['hrEnt1', 'hrSai1', 'hrEnt2', 'hrSai2'] as const).map((campo, indice) => <label key={campo}>
        {['Entrada', 'Saída', 'Volta', 'Saída final'][indice]}
        <input type="time" value={horas[campo]} onChange={(event) => setHoras({ ...horas, [campo]: event.target.value })} />
      </label>)}
    </div>}
    <button type="button" className="button primary" disabled={!valido || ocupado || !selecionados.length} onClick={() => void verPrevia()}>
      {ocupado && !previa ? 'Calculando...' : 'Ver prévia'}</button>
    {regime === '12X36' && errosHorario.length > 0 && <p className="v2-funcs-aviso" role="alert">{errosHorario[0]}</p>}
    {dias.length > 0 && <ol className="v2-alternancia" aria-label="Alternância a partir do primeiro plantão">
      {dias.map((dia) => <li key={dia.data} className={dia.plantao ? 'plantao' : 'descanso'}
        title={dia.plantao ? 'Plantão' : 'Descanso (vai ao RM como folga)'}>
        <small>{DIAS[new Date(`${dia.data}T12:00:00Z`).getUTCDay()]} {dia.data.slice(8, 10)}/{dia.data.slice(5, 7)}</small>
        {dia.plantao ? 'P' : 'F'}</li>)}
    </ol>}
    {erro && <div className="notice error" role="alert">{erro}</div>}
    {previa && <div className="v2-funcs-preview" role="region" aria-label="Prévia da troca de regime" aria-live="polite">
      <h3>Prévia</h3>
      <ul className="v2-funcs-totais">
        <li><strong>{previa.totais.afetados}</strong> funcionário(s) mudam de regime</li>
        <li><strong>{previa.totais.comRascunho}</strong> já têm rascunho nesta competência</li>
        <li><strong>{previa.totais.semMudanca}</strong> já neste regime</li>
        <li><strong>{previa.totais.bloqueados}</strong> bloqueado(s)</li>
      </ul>
      <p className="v2-muted">A troca vale para o que for gerado ou regerado a partir desta competência; revisões gravadas não são reescritas. No 12x36, os dias sem plantão vão ao RM como folga; FDO e FDX nunca vão como folga.</p>
      {previa.itens.some((item) => item.situacao === 'BLOQUEADO') && <ul className="v2-crit-list">
        {previa.itens.filter((item) => item.situacao === 'BLOQUEADO').map((item) =>
          <li key={item.escfuncId}>{item.nome || item.chapa || item.escfuncId}: {item.motivo}</li>)}
      </ul>}
      {previa.totais.comRascunho > 0 && <label className="v2-check">
        <input type="checkbox" checked={regerar} onChange={(event) => setRegerar(event.target.checked)} />
        Regerar o rascunho desses {previa.totais.comRascunho} funcionário(s) de hoje em diante (dias passados e fixos ficam; as alterações futuras feitas à mão neles se perdem)
      </label>}
      <div className="confirm-actions">
        <button type="button" className="button secondary" onClick={() => setPrevia(null)}>Cancelar</button>
        <button type="button" className="button primary" disabled={!previa.totais.afetados || ocupado} onClick={() => void aplicar()}>
          {ocupado ? 'Gravando...' : `Gravar regime de ${previa.totais.afetados} funcionário(s)`}</button>
      </div>
    </div>}
  </>;
}
