import { useState } from 'react';
import { patchJson, postJson, type DiaEscala, type Funcionario } from '../api';
import { applyShiftProfile, autofillStandardHours } from '../shiftAutofill';
import { inferStandardProfile, validateStandardHours } from '../shiftValidation';
import { ShiftProfileSelect } from '../ShiftProfileSelect';
import { apprenticeHoursFromStart, apprenticeProfileFromHours, autofillApprenticeHours, normalizeApprenticeHours, usesImplicitApprenticeBreak, validateApprenticeHours } from '../apprenticeHours';
import { jornadaPadraoMinutos } from '../parametros';

type Impact = { diasAlterados: number; diasFixos: number; possuiEscala: boolean; mesesImpactados: string[]; mesesParaReoficializar: string[] };

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function EditarHorarioBase({ employee, lojaId, initialMonth, currentDay, allowRetroactive = false, onClose, onSaved }: {
  employee: Funcionario;
  lojaId: string;
  initialMonth: string;
  currentDay?: DiaEscala;
  allowRetroactive?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const minimumMonth = currentMonth();
  const [month, setMonth] = useState(initialMonth < minimumMonth && !allowRetroactive ? minimumMonth : initialMonth);
  const apprentice = /APRENDIZ/i.test(employee.FUNCAO_DESCR || '');
  const apprenticeProfile = apprentice ? apprenticeProfileFromHours(employee) : null;
  const standardHours = {
    HR_ENT1: employee.HR_ENT1 || currentDay?.HR_ENT1 || '', HR_SAI1: employee.HR_SAI1 || currentDay?.HR_SAI1 || '',
    HR_ENT2: employee.HR_ENT2 || currentDay?.HR_ENT2 || '', HR_SAI2: employee.HR_SAI2 || currentDay?.HR_SAI2 || '',
  };
  const [profile, setProfile] = useState(() => {
    const fallback = { work: apprentice ? apprenticeProfile?.work || 300
      : Number(currentDay?.JORNADA_MINUTOS) || jornadaPadraoMinutos(initialMonth),
    interval: apprentice ? apprenticeProfile?.interval ?? 15
      : Number(currentDay?.INTERVALO_MINUTOS ?? 70) };
    return apprentice ? fallback : inferStandardProfile(standardHours, fallback);
  });
  const [hours, setHours] = useState(() => apprentice
    ? (employee.HR_ENT1 && employee.HR_SAI1
      ? normalizeApprenticeHours(employee)
      : apprenticeHoursFromStart(currentDay?.HR_ENT1 || '08:00', profile.work, profile.interval)
        || apprenticeHoursFromStart('08:00', profile.work, profile.interval)!)
    : standardHours);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const payload = () => ({ lojaId: Number(lojaId), escfuncId: Number(employee.ESCFUNC_ID),
    mesRef: `${month}-01`, aplicarNaEscala: true, ...hours,
    jornadaMinutos: profile.work, intervaloMinutos: profile.interval,
    HR_ENT2: hours.HR_ENT2 || null, HR_SAI2: hours.HR_SAI2 || null });

  async function preview() {
    if (month < currentMonth() && !allowRetroactive) { setError('Horários de meses anteriores não podem ser alterados.'); return; }
    const invalid = apprentice ? validateApprenticeHours(hours, profile.work, profile.interval) : validateStandardHours(hours, profile.work, profile.interval);
    if (invalid) { setError(invalid); return; }
    setBusy(true); setError('');
    try {
      const result = await postJson<{ impacto: Impact }>('/api/escalas/funcionario/horario/preview', payload());
      setImpact(result.impacto);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível validar o horário.'); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!impact) return;
    if (month < currentMonth() && !allowRetroactive) { setError('Horários de meses anteriores não podem ser alterados.'); return; }
    setBusy(true); setError('');
    try {
      const result = await patchJson<{ diasAlterados: number; mesesAtualizados: string[]; mesesParaReoficializar: string[] }>(
        '/api/escalas/funcionario/horario', payload());
      onSaved(`Horário-base de ${employee.NOME} atualizado para ${month}${result.diasAlterados ? ` · ${result.diasAlterados} dia(s) ajustado(s)` : ''}.${result.mesesParaReoficializar?.length ? ` Reoficialize em ${result.mesesParaReoficializar.join(', ')} para envio ao RM.` : ''}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível salvar o horário.'); setImpact(null); }
    finally { setBusy(false); }
  }

  return <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => { if (event.key === 'Escape' && !busy) onClose(); }}>
    <div className="confirm-dialog shift-dialog" role="dialog" aria-modal="true" aria-labelledby="shift-title">
      <h2 id="shift-title">Editar horário · {employee.NOME}</h2>
      <p>{employee.CHAPA} · {employee.FUNCAO_DESCR || 'Cargo não informado'}</p>
      {currentDay && <p>Na escala: {[currentDay.HR_ENT1, currentDay.HR_SAI1, currentDay.HR_ENT2, currentDay.HR_SAI2].filter(Boolean).join(' · ')}</p>}
      <ShiftProfileSelect value={profile} apprentice={apprentice} lojaId={lojaId} onSelect={(item) => {
        const next = apprentice ? apprenticeHoursFromStart(hours.HR_ENT1, item.JORNADA_MINUTOS, item.INTERVALO_MINUTOS)
          : applyShiftProfile(hours, item.JORNADA_MINUTOS, item.INTERVALO_MINUTOS);
        if (!next) { setError('Não foi possível aplicar esta jornada à entrada atual.'); return; }
        setProfile({ work: item.JORNADA_MINUTOS, interval: item.INTERVALO_MINUTOS });
        setHours(next);
        setImpact(null); setError('');
      }} />
      <div className="shift-fields">{(apprentice && (profile.interval === 0 || usesImplicitApprenticeBreak(profile.work, profile.interval)) ? ['HR_ENT1', 'HR_SAI1'] as const : ['HR_ENT1', 'HR_SAI1', 'HR_ENT2', 'HR_SAI2'] as const).map((field, index) =>
        <label key={field}>{apprentice && (profile.interval === 0 || usesImplicitApprenticeBreak(profile.work, profile.interval)) ? ['Entrada', 'Saída'][index] : ['Entrada', 'Saída intervalo', 'Retorno', 'Última saída'][index]}
          <input type="time" value={hours[field]} onChange={(event) => {
            const next = apprentice ? autofillApprenticeHours(field, event.target.value, profile.work, profile.interval, hours)
              : autofillStandardHours(hours, field, event.target.value, profile.work, profile.interval);
            if (next) { setHours(next); setError(''); }
            else setError('Não foi possível manter a jornada e o intervalo selecionados.');
            setImpact(null);
          }} required />
        </label>)}</div>
      <div className="shift-options"><label>Mês de referência<input type="month" min={allowRetroactive ? undefined : minimumMonth} value={month} onChange={(event) => { setMonth(event.target.value); setImpact(null); }} required /></label></div>
      {initialMonth < minimumMonth && !allowRetroactive && <p>A escala aberta é de um mês anterior. A alteração começará no mês vigente.</p>}
      {impact && <div className="shift-impact"><strong>Prévia · {month}</strong><span>{impact.possuiEscala ? `${impact.diasAlterados} dia(s) ajustado(s) nesta escala.` : 'Horário-base salvo para este mês; será usado na geração.'}</span><span>{impact.diasFixos} dia(s) fixo(s) preservado(s).</span>{impact.mesesParaReoficializar?.length > 0 && <span>Reoficialização necessária em {impact.mesesParaReoficializar.join(', ')}.</span>}</div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="confirm-actions"><button className="button secondary" type="button" disabled={busy} onClick={onClose}>Cancelar</button><button className="button primary" type="button" disabled={busy || !month} onClick={impact ? save : preview}>{busy ? 'Aguarde...' : impact ? 'Salvar horário' : 'Ver prévia'}</button></div>
    </div>
  </div>;
}
