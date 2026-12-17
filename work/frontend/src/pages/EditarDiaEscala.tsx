import { useState } from 'react';
import { ApiError, getJson, postJson, type DiaEscala, type Funcionario } from '../api';
import { createOperationId } from '../operationId';
import { applyShiftProfile, autofillStandardHours } from '../shiftAutofill';
import { inferStandardProfile, validate12x36Hours, validateStandardHours } from '../shiftValidation';
import { isDutyDay12x36 } from '../workRegime';
import { ShiftProfileSelect } from '../ShiftProfileSelect';
import { apprenticeHoursFromStart, apprenticeProfileFromHours, autofillApprenticeHours, normalizeApprenticeHours, usesImplicitApprenticeBreak, validateApprenticeHours } from '../apprenticeHours';
import { toPayloadDay, type PayloadDay } from '../scheduleReadback';
import { quickShift, quickShiftProfile } from '../quickShift';
import { jornadaPadraoMinutos } from '../parametros';

export { toPayloadDay } from '../scheduleReadback';
export type { PayloadDay } from '../scheduleReadback';

type Shift = { hrEnt1: string; hrSai1: string; hrEnt2: string; hrSai2: string };

function dateOnly(value: string) {
  return String(value || '').slice(0, 10);
}

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function isRest(day: DiaEscala) {
  return String(day.PROGRAMACAO || 'TRB').toUpperCase() !== 'TRB';
}

export function EditarDiaEscala({
  lojaId,
  mesRef,
  employee,
  day,
  days,
  holidayName,
  domingo6hHabilitado = false,
  allowRetroactive = false,
  hoursOnly = false,
  hoursOnlyMessage = '',
  onClose,
  onSaved,
}: {
  lojaId: string;
  mesRef: string;
  employee: Funcionario;
  day: DiaEscala;
  days: DiaEscala[];
  holidayName?: string;
  domingo6hHabilitado?: boolean;
  allowRetroactive?: boolean;
  // Escala ja oficializada sem perfil RH/ADMIN: so o horario do dia de trabalho muda.
  hoursOnly?: boolean;
  hoursOnlyMessage?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const apprentice = /APRENDIZ/i.test(employee.FUNCAO_DESCR || '');
  const plantao12x36 = employee.REGIME_ESCALA === '12X36';
  const diaPlantao = plantao12x36 && isDutyDay12x36(employee.DT_ANCORA_12X36 || '', dateOnly(day.DT));
  const reference = days.find((item) => !isRest(item) && item.HR_ENT1) || day;
  const restBase = quickShift(employee, reference);
  const [mode, setMode] = useState<'TRB' | 'F' | 'FDO' | 'FDX'>(() => {
    const code = String(day.PROGRAMACAO || '').toUpperCase();
    return code === 'FDO' || code === 'FDX' ? code : isRest(day) ? 'F' : 'TRB';
  });
  const domingo6h = !plantao12x36 && domingo6hHabilitado && new Date(`${dateOnly(day.DT)}T12:00:00`).getDay() === 0 && !apprentice;
  const apprenticeProfile = apprentice ? apprenticeProfileFromHours(isRest(day) ? reference : day) : null;
  const [profile, setProfile] = useState(() => {
    const fallback = { work: apprentice ? apprenticeProfile?.work || 300
      : isRest(day) ? quickShiftProfile(restBase).work
        : Number(day.JORNADA_MINUTOS || reference.JORNADA_MINUTOS) || (plantao12x36 ? 660 : domingo6h ? 360 : jornadaPadraoMinutos(mesRef)),
    interval: apprentice ? apprenticeProfile?.interval ?? 15
      : isRest(day) ? quickShiftProfile(restBase).interval
        : Number(day.INTERVALO_MINUTOS ?? reference.INTERVALO_MINUTOS ?? (plantao12x36 ? 60 : 70)) };
    const source = isRest(day) ? restBase : day;
    return apprentice || plantao12x36 || domingo6h ? fallback : inferStandardProfile({
      HR_ENT1: source.HR_ENT1 || '', HR_SAI1: source.HR_SAI1 || '',
      HR_ENT2: source.HR_ENT2 || '', HR_SAI2: source.HR_SAI2 || '',
    }, fallback);
  });
  const [shift, setShift] = useState<Shift>(() => {
    if (apprentice) {
      const source = isRest(day) ? reference : day;
      if (source.HR_ENT1 && source.HR_SAI1 && source.PROGRAMACAO === 'TRB') {
        const normalized = normalizeApprenticeHours(source);
        return { hrEnt1: normalized.HR_ENT1, hrSai1: normalized.HR_SAI1,
          hrEnt2: normalized.HR_ENT2, hrSai2: normalized.HR_SAI2 };
      }
      const hours = apprenticeHoursFromStart(source.HR_ENT1 || employee.HR_ENT1 || '08:00', profile.work, profile.interval)
        || apprenticeHoursFromStart('08:00', profile.work, profile.interval)!;
      return { hrEnt1: hours.HR_ENT1, hrSai1: hours.HR_SAI1, hrEnt2: hours.HR_ENT2, hrSai2: hours.HR_SAI2 };
    }
    const base = {
      hrEnt1: (isRest(day) ? restBase.HR_ENT1 : day.HR_ENT1) || (plantao12x36 ? '07:00' : '08:00'),
      hrSai1: (isRest(day) ? restBase.HR_SAI1 : day.HR_SAI1) || (plantao12x36 ? '12:30' : '12:00'),
      hrEnt2: isRest(day) ? restBase.HR_ENT2 || (plantao12x36 ? '13:30' : '') : day.HR_ENT2 || '',
      hrSai2: isRest(day) ? restBase.HR_SAI2 || (plantao12x36 ? '19:00' : '') : day.HR_SAI2 || '',
    };
    if (!domingo6h) return base;
    const next = autofillStandardHours({ HR_ENT1: base.hrEnt1, HR_SAI1: base.hrSai1,
      HR_ENT2: base.hrEnt2, HR_SAI2: base.hrSai2 }, 'HR_ENT1', base.hrEnt1, 360);
    return next ? { hrEnt1: next.HR_ENT1, hrSai1: next.HR_SAI1,
      hrEnt2: next.HR_ENT2, hrSai2: next.HR_SAI2 } : base;
  });
  const [justification, setJustification] = useState(day.JUSTIFICATIVA_ALTERACAO || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);

  const date = dateOnly(day.DT);
  const protectedDay = Boolean(
    day.AUSENCIA_OBRIGATORIA ||
      day.FIXO_ESCALA ||
      ['FER', 'AFA'].includes(String(day.PROGRAMACAO || '').toUpperCase()),
  );
  const editable = (allowRetroactive || date >= localToday()) && !protectedDay && Number.isInteger(Number(day.REVISAO))
    && (!hoursOnly || String(day.PROGRAMACAO || '').toUpperCase() === 'TRB');

  function setHour(key: keyof Shift, value: string) {
    const field = ({ hrEnt1: 'HR_ENT1', hrSai1: 'HR_SAI1', hrEnt2: 'HR_ENT2', hrSai2: 'HR_SAI2' } as const)[key];
    const current = { HR_ENT1: shift.hrEnt1, HR_SAI1: shift.hrSai1, HR_ENT2: shift.hrEnt2, HR_SAI2: shift.hrSai2 };
    const next = apprentice ? autofillApprenticeHours(field, value, profile.work, profile.interval, current)
      : autofillStandardHours({ HR_ENT1: shift.hrEnt1, HR_SAI1: shift.hrSai1,
        HR_ENT2: shift.hrEnt2, HR_SAI2: shift.hrSai2 }, field, value, profile.work, profile.interval);
    if (!next) { setError('Não foi possível manter a jornada e o intervalo selecionados.'); return; }
    setShift({ hrEnt1: next.HR_ENT1, hrSai1: next.HR_SAI1, hrEnt2: next.HR_ENT2, hrSai2: next.HR_SAI2 });
    setError('');
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || uncertain) return;
    if (mode === 'TRB') {
      const hours = { HR_ENT1: shift.hrEnt1, HR_SAI1: shift.hrSai1, HR_ENT2: shift.hrEnt2, HR_SAI2: shift.hrSai2 };
      const invalid = apprentice ? validateApprenticeHours(hours, profile.work, profile.interval) : plantao12x36
        ? validate12x36Hours(hours) : validateStandardHours(hours, profile.work, profile.interval);
      if (invalid) { setError(invalid); return; }
    }
    const form = new FormData(event.currentTarget);
    const submitted = (key: keyof Shift) => (apprentice ? shift[key] : String(form.get(key) || ''));
    const changed: PayloadDay = {
      data: date,
      jornadaMinutos: mode === 'TRB' && !plantao12x36 ? profile.work : null,
      intervaloMinutos: mode === 'TRB' && !plantao12x36 ? profile.interval : null,
      hrEnt1: mode !== 'TRB' ? null : submitted('hrEnt1') || null,
      hrSai1: mode !== 'TRB' ? null : submitted('hrSai1') || null,
      hrEnt2: mode !== 'TRB' ? null : submitted('hrEnt2') || null,
      hrSai2: mode !== 'TRB' ? null : submitted('hrSai2') || null,
      programacao: mode,
      justificativa: String(form.get('justificativa') || '').trim() || null,
    };
    if (JSON.stringify(changed) === JSON.stringify(toPayloadDay(day))) {
      setError('Nenhuma alteração neste dia.');
      return;
    }
    let operacaoId: string;
    try { operacaoId = createOperationId(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Identificador indisponível.'); return; }
    setBusy(true);
    setError('');
    const payload = {
      lojaId: Number(lojaId),
      mesRef,
      operacaoId,
      edicaoPontual: true,
      funcionarios: [
        {
          escfuncId: Number(employee.ESCFUNC_ID),
          revisaoBase: Number(day.REVISAO),
          chapa: employee.CHAPA,
          nome: employee.NOME,
          funcao: employee.FUNCAO_DESCR || null,
          dtAdmiss: employee.DT_ADMISS,
          dtHrIncl: employee.DT_HR_INCL,
          dtTransferencia: employee.DT_TRANSFERENCIA,
          escsecaoId: employee.ESCSECAO_ID,
          escfuncaoId: employee.ESCFUNCAO_ID,
          aprendiz: apprentice,
          dias: [changed],
        },
      ],
      oficializada: 0,
    };
    try {
      let saved: { saved: { revisao: number }[] };
      try {
        saved = await postJson('/api/escalas/funcionarios/revisao', payload);
      } catch (reason) {
        if (!(reason instanceof ApiError) || reason.status >= 500) {
          const confirmation = await getJson<{ confirmada: boolean }>(
            `/api/escalas/operacoes/${payload.operacaoId}?${new URLSearchParams({ lojaId, mesRef })}`,
          ).catch(() => null);
          if (confirmation?.confirmada) {
            onSaved();
            return;
          }
          setUncertain(true);
          setError(
            'Não foi possível confirmar se o rascunho foi gravado. Recarregue a escala antes de tentar novamente.',
          );
          return;
        }
        throw reason;
      }
      if (saved.saved?.length !== 1) {
        setUncertain(true);
        throw new Error('O banco não confirmou a revisão. Recarregue a escala antes de editar novamente.');
      }
      try {
        const readback = await getJson<{ escala: { dias: DiaEscala[] } }>(
          `/api/escalas/mensal?${new URLSearchParams({ lojaId, mesRef })}`,
        );
        const recorded = readback.escala.dias.find(
          (item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID) && dateOnly(item.DT) === date,
        );
        const actual = recorded ? toPayloadDay(recorded) : null;
        const fields: (keyof PayloadDay)[] = ['data', 'programacao', 'hrEnt1', 'hrSai1', 'hrEnt2', 'hrSai2', 'jornadaMinutos', 'intervaloMinutos'];
        if (
          Number(recorded?.REVISAO) !== Number(saved.saved[0].revisao) ||
          !actual ||
          fields.some((field) => actual[field] !== changed[field])
        ) {
          throw new Error('A leitura de volta não confirmou a revisão gravada.');
        }
      } catch {
        setUncertain(true);
        throw new Error(
          'A leitura de volta não confirmou a revisão gravada. Recarregue a escala antes de editar novamente.',
        );
      }
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a edição.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="confirm-backdrop"
      role="presentation"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onClose();
      }}
    >
      <form
        className="confirm-dialog day-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="day-editor-title"
        onSubmit={save}
      >
        <h2 id="day-editor-title">
          Editar {new Date(`${date}T00:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
        </h2>
        <p>
          <strong>{employee.NOME}</strong> · {employee.CHAPA}
        </p>
        {holidayName && <div className="notice warning" role="status">Feriado nacional: {holidayName}.</div>}
        {plantao12x36 && <div className="notice" role="status">{diaPlantao ? 'Dia de plantão 12x36.' : 'Dia de descanso 12x36.'}</div>}
        {!editable ? (
          <div className="notice error" role="alert">
            Este dia é anterior a hoje, protegido ou não tem revisão disponível para edição.
          </div>
        ) : (
          <>
            {hoursOnly && <div className="notice warning" role="status">{hoursOnlyMessage} Aqui você pode ajustar somente o horário.</div>}
            <div className="segmented day-editor-mode" role="group" aria-label="Programação do dia">
              <button
                type="button"
                className={mode === 'TRB' ? 'selected' : ''}
                disabled={plantao12x36 && !diaPlantao}
                onClick={() => {
                  setMode('TRB');
                }}
              >
                Trabalho
              </button>
              <button
                type="button"
                className={mode === 'F' ? 'selected' : ''}
                disabled={hoursOnly || (plantao12x36 && diaPlantao)}
                onClick={() => {
                  setMode('F');
                }}
              >
                Folga
              </button>
              <button type="button" className={mode === 'FDO' ? 'selected' : ''} disabled={hoursOnly} onClick={() => setMode('FDO')} title="FDO: não conta como folga semanal e vai ao RM como dia trabalhado">Folga Feriado</button>
              <button type="button" className={mode === 'FDX' ? 'selected' : ''} disabled={hoursOnly} onClick={() => setMode('FDX')} title="FDX: não conta como folga semanal e vai ao RM como dia trabalhado">Folga Memorar</button>
            </div>
            {mode === 'TRB' && (
              <><div className="day-editor-times">
              {!plantao12x36 && <ShiftProfileSelect value={profile} sundayOnly={domingo6h} apprentice={apprentice} lojaId={lojaId} onSelect={(item) => {
                  const next = apprentice
                    ? apprenticeHoursFromStart(shift.hrEnt1, item.JORNADA_MINUTOS, item.INTERVALO_MINUTOS)
                    : applyShiftProfile({ HR_ENT1: shift.hrEnt1, HR_SAI1: shift.hrSai1,
                      HR_ENT2: shift.hrEnt2, HR_SAI2: shift.hrSai2 }, item.JORNADA_MINUTOS, item.INTERVALO_MINUTOS);
                  if (!next) { setError('Não foi possível aplicar esta jornada à entrada atual.'); return; }
                  setProfile({ work: item.JORNADA_MINUTOS, interval: item.INTERVALO_MINUTOS });
                  setShift({ hrEnt1: next.HR_ENT1, hrSai1: next.HR_SAI1, hrEnt2: next.HR_ENT2, hrSai2: next.HR_SAI2 });
                  setError('');
                }} />}
                {(
                  (apprentice && (profile.interval === 0 || usesImplicitApprenticeBreak(profile.work, profile.interval)) ? [
                    ['hrEnt1', 'Entrada'],
                    ['hrSai1', 'Saída'],
                  ] : [
                    ['hrEnt1', 'Entrada'],
                    ['hrSai1', 'Saída intervalo'],
                    ['hrEnt2', 'Retorno'],
                    ['hrSai2', 'Saída'],
                  ]) as readonly (readonly [keyof Shift, string])[]
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="time"
                      name={key}
                      value={shift[key]}
                      onInput={(event) => setHour(key, event.currentTarget.value)}
                      onChange={(event) => setHour(key, event.target.value)}
                      required
                    />
                  </label>
                ))}
              </div></>
            )}
            <label className="day-editor-justification">
              Justificativa
              <input
                name="justificativa"
                value={justification}
                maxLength={500}
                onInput={(event) => setJustification(event.currentTarget.value)}
                onChange={(event) => setJustification(event.target.value)}
                placeholder="Opcional"
              />
            </label>
          </>
        )}
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <div className="confirm-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button className="button primary" type="submit" disabled={!editable || busy || uncertain}>
            {busy ? 'Salvando...' : 'Salvar rascunho'}
          </button>
        </div>
      </form>
    </div>
  );
}
