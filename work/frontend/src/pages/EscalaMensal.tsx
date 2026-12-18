import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, MoreVertical, Pencil, Play, Printer, RefreshCw, RotateCcw, Search, ShieldCheck, Eraser, Users, Eye } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  canEdit,
  canOfficialize,
  ApiError,
  getJson,
  postJson,
  type DiaEscala,
  type EscalaMensal,
  type Funcionario,
  type PeriodoOperacional,
  type Secao,
  type Subsecao,
  type User,
} from '../api';
import { EditarDiaEscala } from './EditarDiaEscala';
import { TransferirSubsecao } from './TransferirSubsecao';
import { EditarFixoEscala } from './EditarFixoEscala';
import { ShiftTimeline } from '../ShiftTimeline';
import { EditarDiasEmMassa } from './EditarDiasEmMassa';
import { EditarHorarioBase } from './EditarHorarioBase';
import { createOperationId } from '../operationId';
import { getAcessoV2, podeVerCobertura, podeVerEscalaV2, type AcessoV2 } from '../v2/api';
import { quickShift, quickShiftProfile } from '../quickShift';
import { nextFixedState } from '../quickFixedCycle';
import { compareEmployeesByShift } from '../scheduleOrder';
import { groupScheduleSections } from '../scheduleSections';
import { isWeekStart } from '../scheduleWeeks';
import { Simulacao12x36 } from './Simulacao12x36';
import { permiteEscala } from '../employeeStatus';
import { combinarResultadosRm, descreverEnvioRm, type RmAviso, type RmResultado } from '../rmStatus';
import { ProgressoEscalaModal } from './ProgressoEscala';
import { criticasDiasPendentes, type DiaPendente } from '../../../shared/rules/escalaRules';

function iso(value: string | null | undefined) {
  return String(value || '').slice(0, 10);
}

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// Antes da admissao registrada no RM o dia nao entra na distribuicao da escala.
function isBeforeAdmission(employee: { DT_ADMISS?: string | null }, date: string) {
  return Boolean(employee.DT_ADMISS && date < String(employee.DT_ADMISS).slice(0, 10));
}

function formatDate(value: string) {
  const date = new Date(`${iso(value)}T00:00:00Z`);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(date);
}

function formatDayMonth(value: string) {
  const [, month, day] = iso(value).split('-');
  return day && month ? `${day}/${month}` : value;
}

// Competência anterior (AAAA-MM-01) à informada; o dia de referência anterior pertence a ela.
function previousMonthRef(mesRef: string) {
  const [year, month] = mesRef.slice(0, 7).split('-').map(Number);
  if (!year || !month) return mesRef;
  const previous = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return `${previous.year}-${String(previous.month).padStart(2, '0')}-01`;
}

function datesBetween(periodo: PeriodoOperacional) {
  const dates: string[] = [];
  const current = new Date(`${periodo.inicio}T00:00:00Z`);
  const end = new Date(`${periodo.fim}T00:00:00Z`);
  while (current <= end && dates.length < 42) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

function weekday(value: string) {
  return new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`))
    .replace('.', '');
}

function kind(dia?: DiaEscala) {
  if (!dia) return 'empty';
  const code = String(dia.PROGRAMACAO || '').toUpperCase();
  if (dia.AUSENCIA_OBRIGATORIA || code === 'FER' || code === 'AFA') return 'absence';
  if (dia.FIXO_ESCALA) return 'fixed';
  if (code && code !== 'TRB') return 'rest';
  return 'work';
}

function hasShift(dia?: DiaEscala) {
  return (
    !!dia && ['work', 'fixed'].includes(kind(dia)) && String(dia.PROGRAMACAO || 'TRB').toUpperCase() === 'TRB'
  );
}

function cellText(dia?: DiaEscala) {
  if (!dia) return '–';
  const code = String(dia.PROGRAMACAO || 'F').toUpperCase();
  return hasShift(dia) ? dia.HR_ENT1 || 'TRB' : code === 'FXF' ? 'F' : code;
}

const PROGRAMACAO_LABEL: Record<string, string> = { FXF: 'Folga fixa', FDO: 'Folga Feriado (FDO)', FDX: 'Folga Memorar (FDX)' };

function shiftLabel(dia?: DiaEscala) {
  if (!dia) return 'Sem programação';
  if (!hasShift(dia)) return dia.MOTIVO_AUSENCIA || PROGRAMACAO_LABEL[String(dia.PROGRAMACAO || '').toUpperCase()] || dia.PROGRAMACAO || 'Folga';
  return [dia.HR_ENT1, dia.HR_SAI1, dia.HR_ENT2, dia.HR_SAI2].filter(Boolean).join(' · ');
}

function sectionLabel(section: Secao) {
  return [section.COD_SECAO, section.DESCR].filter(Boolean).join(' · ');
}

type CritiqueGroup = {
  escsecaoId: number;
  escsubsecaoId: number | null;
  secao: string;
  subsecao: string;
  criticas: string[];
  marcadores: { escfuncId: number; datas: string[]; mensagem: string }[];
};

type SectionProgress = { escsecaoId: number; completa: boolean; oficializada: boolean; podeOficializar: boolean; criticas: number; criticasBloqueantes: number; diasPendentes?: DiaPendente[] };
type ScheduleProgress = { habilitada: boolean; secoes: SectionProgress[]; oficializada: boolean };
type DomingoAnterior = { data: string; dias: DiaEscala[] };

export function EscalaMensal({ user }: { user: User }) {
  const canEditHistorical = user.perfil === 'ADMIN';
  const canRectifyHistorical = canEditHistorical || user.perfil === 'RH';
  const { lojaId, mesRef } = useParams();
  const [params, setParams] = useSearchParams();
  const [escala, setEscala] = useState<EscalaMensal | null>(null);
  const [periodo, setPeriodo] = useState<PeriodoOperacional | null>(null);
  // Escala oficializada de mes passado ou vigente: somente RH e ADMIN retificam.
  // Competencia futura (periodo ainda nao iniciado) segue editavel. O backend tambem bloqueia.
  const isFutureCompetence = Boolean(periodo && periodo.inicio > localToday());
  // Liberacao operacional (dezembro/2026, ate 03/01/2027): o Lider tambem altera a competencia
  // vigente oficializada. Mesma data de LIBERACAO_LIDER_ATE no backend.
  const isCurrentCompetence = Boolean(periodo && periodo.inicio <= localToday() && localToday() <= periodo.fim
    && localToday() <= '2027-01-03');
  const canRectifyOfficial = canRectifyHistorical || isFutureCompetence
    || (user.perfil === 'LIDER' && isCurrentCompetence);
  const officialLockMessage = 'Escala em vigência, para fazer alterações procure o RH da sua loja.';
  const [diaAnterior, setDiaAnterior] = useState<DomingoAnterior | null>(null);
  const [acessoV2, setAcessoV2] = useState<AcessoV2 | null>(null);
  useEffect(() => {
    let ativo = true;
    if (lojaId) getAcessoV2(lojaId).then((acesso) => { if (ativo) setAcessoV2(acesso); });
    return () => { ativo = false; };
  }, [lojaId]);
  const [domingo6hHabilitado, setDomingo6hHabilitado] = useState(false);
  const [holidays, setHolidays] = useState<Record<string, string>>({});
  const [catalogSections, setCatalogSections] = useState<Secao[]>([]);
  const [progress, setProgress] = useState<ScheduleProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState('');
  const [pendingAction, setPendingAction] = useState<'gerar' | 'resetar' | 'oficializar' | null>(null);
  const [clearFixedOpen, setClearFixedOpen] = useState(false);
  const [individualTarget, setIndividualTarget] = useState<Funcionario | null>(null);
  const [transferTarget, setTransferTarget] = useState<Funcionario | null>(null);
  const [shiftTarget, setShiftTarget] = useState<Funcionario | null>(null);
  const [personMenu, setPersonMenu] = useState<{ employee: Funcionario; left: number; top: number } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [rmNotice, setRmNotice] = useState<RmAviso | null>(null);
  const [critiqueGroups, setCritiqueGroups] = useState<CritiqueGroup[]>([]);
  const [scopeCritiquesError, setScopeCritiquesError] = useState('');
  const [selectedCell, setSelectedCell] = useState<{
    employee: Funcionario;
    date: string;
    day?: DiaEscala;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{ employee: Funcionario; day: DiaEscala } | null>(null);
  const [fixedCell, setFixedCell] = useState<{ employee: Funcionario; date: string } | null>(null);
  const [bulkEditing, setBulkEditing] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const quickBusyRef = useRef(false);
  const clickTimer = useRef<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const gridPosition = useRef({ left: 0, top: 0 });

  useEffect(() => () => { if (clickTimer.current !== null) window.clearTimeout(clickTimer.current); }, []);

  useEffect(() => {
    if (!lojaId || !mesRef) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setProgress(null);
    setDiaAnterior(null);
    setSelectedCell(null);
    const monthQuery = new URLSearchParams({ lojaId, mesRef });
    Promise.all([
      getJson<{ escala: EscalaMensal; periodo: PeriodoOperacional; progresso: ScheduleProgress; diaAnterior: DomingoAnterior | null; domingo6hHabilitado: boolean }>(
        `/api/escalas/mensal?${monthQuery}`,
        controller.signal,
      ),
      getJson<{ secoes: Secao[] }>(
        `/api/catalog/lojas/${encodeURIComponent(lojaId)}/secoes`,
        controller.signal,
      ),
    ])
      .then(([month, catalog]) => {
        setEscala(month.escala);
        setPeriodo(month.periodo);
        setDiaAnterior(month.diaAnterior);
        setDomingo6hHabilitado(false);
        setProgress(month.progresso);
        setCatalogSections(catalog.secoes || []);
        setLoading(false);
      })
      .catch((reason) => {
        if (reason.name !== 'AbortError') {
          setError(reason.message);
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [lojaId, mesRef, reload]);

  useEffect(() => {
    if (!periodo) return;
    const controller = new AbortController();
    getJson<{ feriados: { data: string; nome: string }[] }>(`/api/escalas/feriados?${new URLSearchParams({ inicio: periodo.inicio, fim: periodo.fim })}`, controller.signal)
      .then(({ feriados }) => setHolidays(Object.fromEntries(feriados.map((item) => [item.data, item.nome]))))
      .catch((reason) => { if (reason.name !== 'AbortError') setHolidays({}); });
    return () => controller.abort();
  }, [periodo]);

  const sections = useMemo(
    () =>
      (escala?.secoes || []).slice().sort((a, b) => sectionLabel(a).localeCompare(sectionLabel(b), 'pt-BR')),
    [escala],
  );
  const sectionGroups = useMemo(() => groupScheduleSections(sections), [sections]);
  const sectionId =
    sections.find((item) => String(item.ESCSECAO_ID) === params.get('secao'))?.ESCSECAO_ID ||
    sections[0]?.ESCSECAO_ID;
  const section = sections.find((item) => item.ESCSECAO_ID === sectionId);
  const selectedTopLevelId = sectionGroups.portaria.some((item) => item.ESCSECAO_ID === sectionId)
    ? sectionGroups.front?.ESCSECAO_ID : sectionId;
  const isPortariaView = sectionGroups.portaria.some((item) => item.ESCSECAO_ID === sectionId);
  const sectionCatalog = catalogSections.find((item) => Number(item.ESCSECAO_ID) === Number(sectionId));
  const employees = useMemo(
    () => (escala?.funcionarios || []).filter((item) => Number(item.ESCSECAO_ID) === Number(sectionId)),
    [escala, sectionId],
  );
  const subsections = useMemo(() => {
    return (sectionCatalog?.SUBSECOES || [])
      .filter((item: Subsecao) => escala?.status === 'FINALIZADA'
        || Number(sectionId) !== Number(sectionGroups.front?.ESCSECAO_ID)
        || !/portaria/i.test(item.DESCR)
        || employees.some((person) => Number(person.ESCSUBSECAO_ID) === Number(item.ESCSUBSECAO_ID)))
      .map((item: Subsecao) => [String(item.ESCSUBSECAO_ID), item.STATUS === 'I' ? `${item.DESCR} (inativa)` : item.DESCR] as const)
      .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  }, [sectionCatalog, escala?.status, sectionId, sectionGroups.front, employees]);
  const frontSubsections = catalogSections.find((item) => Number(item.ESCSECAO_ID) === Number(sectionGroups.front?.ESCSECAO_ID))?.SUBSECOES || [];
  const frontEmployees = (escala?.funcionarios || []).filter((item) => Number(item.ESCSECAO_ID) === Number(sectionGroups.front?.ESCSECAO_ID));
  const showFrontSubsections = !!sectionGroups.front && Number(selectedTopLevelId) === Number(sectionGroups.front.ESCSECAO_ID);
  const navigationSubsections = showFrontSubsections
    ? frontSubsections.filter((item) => !/portaria/i.test(item.DESCR)
      || frontEmployees.some((person) => Number(person.ESCSUBSECAO_ID) === Number(item.ESCSUBSECAO_ID)))
      .map((item) => [String(item.ESCSUBSECAO_ID), item.STATUS === 'I' ? `${item.DESCR} (inativa)` : item.DESCR] as const)
      .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
    : subsections;
  const navigationEmployees = showFrontSubsections ? frontEmployees : employees;
  const navigationSubsectionIds = new Set(navigationSubsections.map(([id]) => id));
  const subsectionIds = useMemo(() => new Set(subsections.map(([id]) => id)), [subsections]);
  const personSubKey = (person: Funcionario) => {
    const id = String(person.ESCSUBSECAO_ID || '');
    return subsectionIds.has(id) ? id : 'sem';
  };
  const personFilter = params.get('funcionario');
  const selectedPerson = employees.find((item) => String(item.ESCFUNC_ID) === personFilter);
  const defaultSubsection = isPortariaView ? 'all' : selectedPerson
    ? personSubKey(selectedPerson)
    : subsections.find(([id]) => employees.some((item) => String(item.ESCSUBSECAO_ID) === id))?.[0]
      || (employees.some((item) => personSubKey(item) === 'sem') ? 'sem' : subsections[0]?.[0] || 'all');
  const requestedSubsection = params.get('subsecao');
  const subsection = !isPortariaView && requestedSubsection && (subsectionIds.has(requestedSubsection) || requestedSubsection === 'sem')
    ? requestedSubsection : defaultSubsection;
  const scopeName =
    personFilter
      ? employees.find((item) => String(item.ESCFUNC_ID) === personFilter)?.NOME || 'Funcionário'
      : subsection === 'all'
      ? section?.DESCR || 'Seção'
      : subsection === 'sem'
        ? 'Sem subseção'
        : subsections.find(([id]) => id === subsection)?.[1] || 'Subseção';
  const dates = useMemo(() => (periodo ? datesBetween(periodo) : []), [periodo]);
  const diaAnteriorPorFuncionario = useMemo(() => new Map(
    (diaAnterior?.dias || []).map((day) => [Number(day.ESCFUNC_ID), day]),
  ), [diaAnterior]);
  const periodHolidays = useMemo(() => dates.filter((date) => holidays[date]).map((date) => ({ date, name: holidays[date] })), [dates, holidays]);
  // Dias exigidos pela oficializacao sem escala gravada (ex.: volta de afastamento) tambem viram critica:
  // sao eles que deixam Oficializar e Imprimir desabilitados.
  const sectionPendingDays = useMemo(
    () => progress?.secoes.find((item) => item.escsecaoId === Number(sectionId))?.diasPendentes || [],
    [progress, sectionId],
  );
  const allCritiqueGroups = useMemo(() => {
    const pendentes = criticasDiasPendentes(sectionPendingDays);
    if (!pendentes.length) return critiqueGroups;
    const groups = critiqueGroups.map((group) => ({ ...group, criticas: [...group.criticas], marcadores: [...(group.marcadores || [])] }));
    for (const item of pendentes) {
      const person = (escala?.funcionarios || []).find((employee) => Number(employee.ESCFUNC_ID) === item.escfuncId);
      const escsubsecaoId = Number(person?.ESCSUBSECAO_ID) || null;
      let group = groups.find((entry) => Number(entry.escsecaoId) === Number(sectionId) && (Number(entry.escsubsecaoId) || null) === escsubsecaoId);
      if (!group) {
        group = { escsecaoId: Number(sectionId), escsubsecaoId, secao: sectionCatalog?.DESCR || 'Seção',
          subsecao: person?.SUBSECAO_DESCR || (escsubsecaoId ? `Subseção ${escsubsecaoId}` : 'Sem subseção'), criticas: [], marcadores: [] };
        groups.push(group);
      }
      group.criticas.unshift(item.mensagem);
      group.marcadores.push(item);
    }
    return groups;
  }, [critiqueGroups, sectionPendingDays, escala, sectionId, sectionCatalog]);
  const critiqueMarkers = useMemo(() => {
    const byEmployee = new Map<number, { row: string[]; dates: Map<string, string[]> }>();
    for (const group of allCritiqueGroups) {
      for (const marker of group.marcadores || []) {
        if (!byEmployee.has(marker.escfuncId)) byEmployee.set(marker.escfuncId, { row: [], dates: new Map() });
        const entry = byEmployee.get(marker.escfuncId)!;
        if (!marker.datas.length) entry.row.push(marker.mensagem);
        for (const date of marker.datas) {
          if (!entry.dates.has(date)) entry.dates.set(date, []);
          entry.dates.get(date)!.push(marker.mensagem);
        }
      }
    }
    return byEmployee;
  }, [allCritiqueGroups]);
  const view = params.get('visao') === 'diaria' ? 'diaria' : 'mensal';
  const selectedDate = dates.includes(params.get('dia') || '') ? params.get('dia')! : dates[0];
  const daysByEmployee = useMemo(() => {
    const map = new Map<string, Map<string, DiaEscala>>();
    (escala?.dias || []).forEach((day) => {
      const key = String(day.ESCFUNC_ID);
      if (!map.has(key)) map.set(key, new Map());
      map.get(key)!.set(iso(day.DT), day);
    });
    return map;
  }, [escala]);
  // Escala ja oficializada (mesmo aguardando reoficializacao): fora de RH/ADMIN,
  // so o horario de dias de trabalho pode mudar; folga e trabalho nao se trocam.
  const isOfficialLocked = (employee: Funcionario) => !canRectifyOfficial
    && Array.from(daysByEmployee.get(String(employee.ESCFUNC_ID))?.values() || []).some((day) =>
      Number(day.OFICIALIZADA) === 1 || Number(day.JA_OFICIALIZADA) === 1);
  const isWorkDayForHoursOnly = (day?: DiaEscala) => Boolean(day && !day.FIXO_ESCALA && !day.AUSENCIA_OBRIGATORIA
    && String(day.PROGRAMACAO || '').toUpperCase() === 'TRB');
  // Dia ja passado no mes vigente: fora de RH/ADMIN, so o horario do dia de trabalho pode ser corrigido.
  const isPastHoursOnly = (date: string) => !canRectifyHistorical && date < localToday() && escala?.status !== 'FINALIZADA';
  const pastHoursMessage = 'Dia já passado.';
  const fullAbsenceIds = useMemo(() => new Set(employees
    .filter((person) => dates.length > 0 && dates.every((date) =>
      daysByEmployee.get(String(person.ESCFUNC_ID))?.get(date)?.AUSENCIA_OBRIGATORIA))
    .map((person) => Number(person.ESCFUNC_ID))), [employees, dates, daysByEmployee]);
  const daySubKey = (day: DiaEscala) => {
    const id = String(day.ESCSUBSECAO_ID || '');
    return subsectionIds.has(id) ? id : 'sem';
  };
  const memberOfSubsection = (person: Funcionario, target: string, date?: string) => {
    if (target === 'all') return true;
    const personDays = daysByEmployee.get(String(person.ESCFUNC_ID));
    if (!personDays?.size) return personSubKey(person) === target;
    if (date) {
      const day = personDays.get(date);
      return day ? daySubKey(day) === target : false;
    }
    return [...personDays.values()].some((day) => daySubKey(day) === target);
  };
  const scopePeople = employees.filter((item) =>
    memberOfSubsection(item, subsection) &&
    (!personFilter || String(item.ESCFUNC_ID) === personFilter));
  const fixedCount = (escala?.fixos || []).filter((item) => Number(item.ESCSECAO_ID) === Number(sectionId)
    && ['TRB', 'FXF'].includes(item.PROGRAMACAO)).length;
  const scopeFullyAbsent = scopePeople.length > 0 && scopePeople.every((person) => fullAbsenceIds.has(Number(person.ESCFUNC_ID)));
  const isPosto = Number(lojaId) >= 700 && Number(lojaId) <= 799;
  useEffect(() => setCritiqueGroups([]), [lojaId, mesRef]);
  useEffect(() => {
    if (!lojaId || !mesRef || !sectionId || !escala) {
      setCritiqueGroups([]);
      setScopeCritiquesError('');
      return;
    }
    const controller = new AbortController();
    setScopeCritiquesError('');
    getJson<{ criticas: string[]; grupos: CritiqueGroup[] }>(`/api/escalas/criticas?${new URLSearchParams({
      lojaId, mesRef, escsecaoId: String(sectionId),
    })}`, controller.signal)
      .then(({ grupos }) => {
        setCritiqueGroups(grupos || []);
      })
      .catch((reason) => {
        if (reason.name === 'AbortError') return;
        setCritiqueGroups([]);
        setScopeCritiquesError(reason instanceof Error ? reason.message : 'Não foi possível verificar as críticas.');
      });
    return () => controller.abort();
  }, [lojaId, mesRef, sectionId, escala]);
  const mixedSubsectionScope = subsection !== 'all' && scopePeople.some((person) => {
    const personDays = daysByEmployee.get(String(person.ESCFUNC_ID));
    return personDays && [...personDays.values()].some((day) => daySubKey(day) !== subsection);
  });
  const visibleEmployees = useMemo(
    () =>
      employees
        .filter((item) => {
          return (
            memberOfSubsection(item, subsection, view === 'diaria' ? selectedDate : undefined) &&
            (view !== 'diaria' || !item.DT_DEMISS || selectedDate <= iso(item.DT_DEMISS)) &&
            (!personFilter || String(item.ESCFUNC_ID) === personFilter) &&
            `${item.CHAPA} ${item.NOME} ${item.FUNCAO_DESCR || ''}`
              .toLocaleLowerCase('pt-BR')
              .includes(search.toLocaleLowerCase('pt-BR').trim())
          );
        })
        .sort((a, b) => compareEmployeesByShift(a, b, daysByEmployee, view === 'diaria' ? [selectedDate] : dates)),
    [employees, subsection, personFilter, search, daysByEmployee, dates, selectedDate, view, subsectionIds],
  );
  const coverage = useMemo(() => dates.map((date) => {
    let working = 0;
    let rests = 0;
    for (const person of visibleEmployees) {
      const day = daysByEmployee.get(String(person.ESCFUNC_ID))?.get(date);
      if (day && (subsection === 'all' || daySubKey(day) === subsection)) {
        if (hasShift(day)) working += 1;
        else if (kind(day) === 'rest' || kind(day) === 'fixed') rests += 1;
      } else if (!day) {
        const fixed = escala?.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(person.ESCFUNC_ID) && iso(item.DT) === date);
        if (fixed?.PROGRAMACAO === 'TRB') working += 1;
        else if (fixed) rests += 1;
      }
    }
    return { working, rests, quality: visibleEmployees.length ? Math.round(working / visibleEmployees.length * 100) : null };
  }), [dates, visibleEmployees, daysByEmployee, subsection, subsectionIds, escala]);

  useLayoutEffect(() => {
    if (!loading && view === 'mensal' && gridRef.current) {
      gridRef.current.scrollLeft = gridPosition.current.left;
      gridRef.current.scrollTop = gridPosition.current.top;
    }
  }, [loading, view, sectionId]);

  function updateFilter(key: string, value: string, resetSubsection = false) {
    if (key === 'secao' || key === 'visao') gridPosition.current = { left: 0, top: 0 };
    const next = new URLSearchParams(params);
    if (value === 'all' || !value) next.delete(key);
    else next.set(key, value);
    if (resetSubsection) next.delete('subsecao');
    if (key === 'secao' || key === 'subsecao') next.delete('funcionario');
    setParams(next);
    setSelectedCell(null);
    setActionMessage('');
    setActionError('');
    setRmNotice(null);
  }

  function selectSubsectionInFront(id: string) {
    const next = new URLSearchParams(params);
    next.set('secao', String(sectionGroups.front?.ESCSECAO_ID));
    next.set('subsecao', id);
    next.delete('funcionario');
    setParams(next);
    setSelectedCell(null);
    setActionMessage('');
    setActionError('');
    setRmNotice(null);
  }

  async function confirmOperation() {
    if (!pendingAction || !lojaId || !mesRef || !sectionId || (pendingAction !== 'oficializar' && !scopePeople.length)) return;
    if (pendingAction !== 'oficializar' && mixedSubsectionScope) {
      setActionError('Esta subseção possui funcionário transferido durante o mês. Revise a programação desse funcionário individualmente.');
      return;
    }
    const action = pendingAction;
    setActionBusy(true);
    setActionError('');
    setRmNotice(null);
    try {
      const payload = {
        lojaId: Number(lojaId),
        mesRef,
        escsecaoId: Number(sectionId),
        escfuncIds: scopePeople.map((person) => Number(person.ESCFUNC_ID)),
      };
      if (action === 'oficializar') {
        const response = await postJson<{ affectedRows: number; rm?: RmResultado; relacionadas: Array<{
          secao: string; status: 'OFICIALIZADA' | 'IGNORADA'; motivo?: string; rm?: RmResultado;
        }> }>(
          '/api/escalas/oficializar', { lojaId: payload.lojaId, mesRef: payload.mesRef, escsecaoId: payload.escsecaoId },
        );
        const adicionais = response.relacionadas || [];
        const oficializadas = adicionais.filter((item) => item.status === 'OFICIALIZADA');
        const pendentes = adicionais.filter((item) => item.status === 'IGNORADA');
        // Oficializacao, envio ao RM e secoes nao oficializadas sao avisos independentes.
        setActionMessage([
          `${section?.DESCR || 'Seção'} oficializada · ${response.affectedRows} funcionário(s).`,
          oficializadas.length ? `Também oficializadas: ${oficializadas.map((item) => item.secao).join(', ')}.` : '',
        ].filter(Boolean).join(' '));
        setRmNotice(descreverEnvioRm(combinarResultadosRm([response.rm, ...oficializadas.map((item) => item.rm)])));
        if (pendentes.length) setActionError(`Não oficializadas: ${pendentes.map((item) =>
          `${item.secao} (${item.motivo || 'verifique o progresso'})`).join(', ')}.`);
      } else {
        const response = await postJson<{
          resultado: { criada?: boolean; resetada?: boolean; funcionarios?: number; criticas?: unknown[] };
        }>(`/api/escalas/${action === 'gerar' ? 'gerar-secao' : 'resetar-secao'}`, payload);
        const count = response.resultado?.funcionarios;
        const critiques = response.resultado?.criticas?.length || 0;
        setActionMessage(
          `${action === 'gerar' ? 'Escala gerada' : 'Escala resetada'} para ${scopeName}${count ? ` · ${count} funcionário(s)` : ''}${critiques ? ` · ${critiques} crítica(s) a revisar` : ''}.`,
        );
      }
      setPendingAction(null);
      setReload((value) => value + 1);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Não foi possível concluir a operação.');
    } finally {
      setActionBusy(false);
    }
  }

  async function clearFixedHours() {
    if (!lojaId || !mesRef || !sectionId || actionBusy) return;
    setActionBusy(true);
    setActionError('');
    try {
      const { resultado } = await postJson<{ resultado: { fixos: number; revisoes: number; semEscala: number } }>(
        '/api/escalas/fixos/limpar-horarios-secao',
        { lojaId: Number(lojaId), mesRef, escsecaoId: Number(sectionId) },
      );
      setClearFixedOpen(false);
      setActionMessage(`${resultado.fixos} horário(s) e folga(s) fixa(s) resetado(s).${resultado.semEscala ? ` ${resultado.semEscala} registro(s) sem revisão ativa nesta seção tiveram apenas o vínculo fixo removido.` : ''}${resultado.revisoes ? ` ${resultado.revisoes} nova(s) revisão(ões) pendente(s) de oficialização.` : ''}`);
      setReload((value) => value + 1);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Não foi possível limpar os horários fixos.');
    } finally {
      setActionBusy(false);
    }
  }

  async function generateIndividual() {
    if (!individualTarget || !lojaId || !mesRef) return;
    setActionBusy(true);
    setActionError('');
    try {
      const response = await postJson<{ resultado: { criticas?: unknown[] } }>(
        '/api/escalas/gerar-secao', {
          lojaId: Number(lojaId), mesRef,
          escsecaoId: Number(individualTarget.ESCSECAO_ID),
          escfuncIds: [Number(individualTarget.ESCFUNC_ID)],
        },
      );
      setActionMessage(`Escala de ${individualTarget.NOME} gerada${response.resultado?.criticas?.length ? ` · ${response.resultado.criticas.length} crítica(s) a revisar` : ''}.`);
      setIndividualTarget(null);
      setReload((value) => value + 1);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Não foi possível gerar a escala individual.');
    } finally {
      setActionBusy(false);
    }
  }

  function openPersonMenu(event: React.MouseEvent<HTMLButtonElement>, employee: Funcionario) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPersonMenu({
      employee,
      left: Math.max(8, Math.min(rect.right - 8, window.innerWidth - 225)),
      top: rect.bottom + 154 > window.innerHeight ? Math.max(8, rect.top - 154) : rect.bottom + 4,
    });
  }

  async function quickToggle(employee: Funcionario, date: string, day?: DiaEscala) {
    if (!lojaId || !mesRef || quickBusyRef.current || !canEdit(user, 'escalas') || !canEdit(user, 'escalas-funcionarios') || date < localToday() || escala?.status === 'FINALIZADA') return;
    if (!permiteEscala(employee.STATUS) || (employee.DT_DEMISS && date > iso(employee.DT_DEMISS)) || isBeforeAdmission(employee, date)) return;
    if (isOfficialLocked(employee)) { setSelectedCell({ employee, date, day }); return; }
    if (day?.AUSENCIA_OBRIGATORIA || ['FER', 'AFA'].includes(String(day?.PROGRAMACAO || '').toUpperCase())) return;
    const existingFixed = escala?.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID) && iso(item.DT) === date);
    if (day?.FIXO_ESCALA && day) {
      setFixedCell({ employee, date });
      return;
    }
    const nextFixed = day ? null : nextFixedState(existingFixed?.PROGRAMACAO);
    const nextRest = day ? hasShift(day) : nextFixed === 'FXF';
    quickBusyRef.current = true; setQuickBusy(true); setActionError('');
    try {
      if (!day) {
        const base = { lojaId: Number(lojaId), mesRef, escfuncId: Number(employee.ESCFUNC_ID), escsecaoId: Number(employee.ESCSECAO_ID), DT: date };
        if (nextFixed === 'TRB') {
          const hours = quickShift(employee, undefined,
            domingo6hHabilitado && new Date(`${date}T12:00:00`).getDay() === 0, mesRef);
          const apprentice = /APRENDIZ/i.test(employee.FUNCAO_DESCR || '');
          const profile = quickShiftProfile(hours);
          await postJson('/api/escalas/fixos', { ...base, PROGRAMACAO: 'TRB', ...hours,
            jornadaMinutos: apprentice ? null : profile.work, intervaloMinutos: apprentice ? null : profile.interval,
            JUSTIFICATIVA: 'Distribuição rápida na grade' });
        } else if (!nextFixed) {
          const result = await postJson<{ result: { removed: boolean } }>('/api/escalas/fixos/remover', base);
          if (!result.result?.removed) throw new Error('O fixo não foi encontrado. Atualize a escala.');
        } else await postJson('/api/escalas/fixos', { ...base, PROGRAMACAO: 'FXF', JUSTIFICATIVA: 'Distribuição rápida na grade' });
        const readback = await getJson<{ escala: EscalaMensal; progresso: ScheduleProgress }>(`/api/escalas/mensal?${new URLSearchParams({ lojaId, mesRef })}`).catch(() => null);
        const recorded = readback?.escala.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID) && iso(item.DT) === date);
        if (!readback || (nextFixed ? recorded?.PROGRAMACAO !== nextFixed : Boolean(recorded))) {
          throw new Error('A leitura de volta não confirmou o fixo. Atualize a escala antes de tentar novamente.');
        }
        // Ausencia projetada do RM nao e dia gravado: sem revisao ativa o fixo so entra na proxima geracao.
        if (nextFixed && (escala?.dias || []).some((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID)
          && !item.AUSENCIA_PROJETADA)
          && !readback.escala.dias.some((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID)
            && iso(item.DT) === date && String(item.PROGRAMACAO || '').toUpperCase() === nextFixed)) {
          throw new Error('O fixo foi salvo, mas o dia não entrou na revisão da escala. Atualize antes de oficializar.');
        }
        setEscala(readback.escala);
        setProgress(readback.progresso);
      } else {
        if (!Number.isInteger(Number(day.REVISAO))) throw new Error('Revisão do funcionário indisponível. Atualize a escala.');
        const personDays = (escala?.dias || []).filter((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID));
        const reference = personDays.find(hasShift);
        const apprentice = /APRENDIZ/i.test(employee.FUNCAO_DESCR || '');
        const hours = quickShift(employee, reference, domingo6hHabilitado && new Date(`${date}T12:00:00`).getDay() === 0, mesRef);
        const selectedProfile = quickShiftProfile(hours);
        const changed = { data: date, programacao: nextRest ? 'F' : 'TRB',
          jornadaMinutos: nextRest || apprentice ? null : selectedProfile.work,
          intervaloMinutos: nextRest || apprentice ? null : selectedProfile.interval,
          hrEnt1: nextRest ? null : hours.HR_ENT1, hrSai1: nextRest ? null : hours.HR_SAI1,
          hrEnt2: nextRest ? null : hours.HR_ENT2, hrSai2: nextRest ? null : hours.HR_SAI2,
          justificativa: 'Alteração rápida na grade' };
        const payload = { lojaId: Number(lojaId), mesRef, operacaoId: createOperationId(), oficializada: 0, edicaoRapida: true,
          funcionarios: [{ escfuncId: Number(employee.ESCFUNC_ID), revisaoBase: Number(day.REVISAO),
            chapa: employee.CHAPA, nome: employee.NOME, funcao: employee.FUNCAO_DESCR || null,
            dtAdmiss: employee.DT_ADMISS, dtHrIncl: employee.DT_HR_INCL,
            dtTransferencia: employee.DT_TRANSFERENCIA,
            escsecaoId: employee.ESCSECAO_ID, escfuncaoId: employee.ESCFUNCAO_ID,
            aprendiz: apprentice,
            dias: [changed] }] };
        let saved: { saved?: { revisao: number }[]; criticas?: string[] } | null = null;
        try { saved = await postJson('/api/escalas/funcionarios/revisao', payload); }
        catch (reason) {
          if (reason instanceof ApiError && reason.status < 500) throw reason;
          const confirmation = await getJson<{ confirmada: boolean }>(`/api/escalas/operacoes/${payload.operacaoId}?${new URLSearchParams({ lojaId, mesRef })}`).catch(() => null);
          if (!confirmation?.confirmada) throw new Error('Não foi possível confirmar a gravação. Atualize a escala antes de tentar novamente.');
        }
        if (saved && saved.saved?.length !== 1) throw new Error('A revisão não foi confirmada. Atualize a escala antes de tentar novamente.');
        const readback = await getJson<{ escala: EscalaMensal; progresso: ScheduleProgress }>(`/api/escalas/mensal?${new URLSearchParams({ lojaId, mesRef })}`).catch(() => null);
        const recorded = readback?.escala.dias.find((item) => Number(item.ESCFUNC_ID) === Number(employee.ESCFUNC_ID) && iso(item.DT) === date);
        if (!recorded || String(recorded.PROGRAMACAO || '').toUpperCase() !== changed.programacao || (saved && Number(recorded.REVISAO) !== Number(saved.saved?.[0]?.revisao))) {
          throw new Error('A leitura de volta não confirmou o dia. Atualize a escala antes de tentar novamente.');
        }
        setEscala(readback!.escala);
        setProgress(readback!.progresso);
      }
      setActionMessage(`${employee.NOME}: ${day ? nextRest ? 'folga' : 'trabalho' : nextFixed === 'FXF' ? 'folga fixa' : nextFixed === 'TRB' ? 'horário fixo' : 'dia vazio'} atualizado.${Number(day?.OFICIALIZADA) === 1 ? ' Reoficialização necessária.' : ''}`);
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : 'Não foi possível alterar o dia.'); }
    finally { quickBusyRef.current = false; setQuickBusy(false); }
  }

  function clickDay(employee: Funcionario, date: string, day?: DiaEscala) {
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      if ((!permiteEscala(employee.STATUS) && !(canEditHistorical && date < localToday()))
        || (employee.DT_DEMISS && date > iso(employee.DT_DEMISS)) || isBeforeAdmission(employee, date)) return;
      if (isOfficialLocked(employee)) { setSelectedCell({ employee, date, day }); return; }
      if (holidays[date]) {
        if (day && !day.FIXO_ESCALA && !day.AUSENCIA_OBRIGATORIA
          && !['FER', 'AFA'].includes(String(day.PROGRAMACAO || '').toUpperCase())
          && canEdit(user, 'escalas') && canEdit(user, 'escalas-funcionarios')
          && (canRectifyHistorical || (escala?.status !== 'FINALIZADA' && date >= localToday()))) {
          setEditingCell({ employee, day });
        } else setSelectedCell({ employee, date, day });
        return;
      }
      if (date >= localToday() && escala?.status !== 'FINALIZADA'
        && canEdit(user, 'escalas') && canEdit(user, 'escalas-funcionarios')) void quickToggle(employee, date, day);
      else setSelectedCell({ employee, date, day });
    }, 260);
  }

  function doubleClickDay(employee: Funcionario, date: string, day?: DiaEscala) {
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
    clickTimer.current = null;
    if ((!permiteEscala(employee.STATUS) && !(canEditHistorical && date < localToday()))
      || (employee.DT_DEMISS && date > iso(employee.DT_DEMISS)) || isBeforeAdmission(employee, date)) return;
    if ((isOfficialLocked(employee) || isPastHoursOnly(date)) && isWorkDayForHoursOnly(day)
      && canEdit(user, 'escalas') && canEdit(user, 'escalas-funcionarios') && escala?.status !== 'FINALIZADA') {
      setEditingCell({ employee, day: day! });
      return;
    }
    if (!canEdit(user, 'escalas') || !canEdit(user, 'escalas-funcionarios')
      || isOfficialLocked(employee)
      || (escala?.status === 'FINALIZADA' && !canRectifyHistorical)
      || (date < localToday() && !canRectifyHistorical)) { setSelectedCell({ employee, date, day }); return; }
    if (day && !day.FIXO_ESCALA && !day.AUSENCIA_OBRIGATORIA && !['FER', 'AFA'].includes(String(day.PROGRAMACAO || '').toUpperCase())) setEditingCell({ employee, day });
    else if (!day?.AUSENCIA_OBRIGATORIA && !['FER', 'AFA'].includes(String(day?.PROGRAMACAO || '').toUpperCase())) setFixedCell({ employee, date });
    else setSelectedCell({ employee, date, day });
  }

  const monthlyTitle = mesRef
    ? new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${mesRef}T00:00:00Z`),
      )
    : '';
  const scopeIds = new Set(scopePeople.map((person) => Number(person.ESCFUNC_ID)));
  const scopedDays = (escala?.dias || []).filter((day) =>
    scopeIds.has(Number(day.ESCFUNC_ID)) && (subsection === 'all' || daySubKey(day) === subsection));
  const scopeHasOfficial = scopedDays.some((day) => Number(day.OFICIALIZADA) === 1 || Number(day.JA_OFICIALIZADA) === 1);
  const sectionProgress = progress?.secoes.find((item) => item.escsecaoId === Number(sectionId));
  const canOfficializeSchedule = canOfficialize(user);
  const canSeeProgress = ['ADMIN', 'RH', 'GERENTE'].includes(user.perfil) || canOfficializeSchedule;

  return (
    <main className="content schedule-page">
      <div className="page-heading">
        <div>
          <Link className="back-link" to="/escalas-liberadas">
            <ArrowLeft size={15} /> Escalas liberadas
          </Link>
          <h1>Escala · Loja {lojaId}</h1>
          <p>
            {monthlyTitle}
            {periodo ? ` · ${formatDate(periodo.inicio)} a ${formatDate(periodo.fim)}` : ''}
            {progress?.oficializada ? ' · OFICIALIZADA' : escala?.status ? ` · ${escala.status}` : ''}
          </p>
        </div>
        <div className="heading-actions">
          {podeVerEscalaV2(acessoV2) && lojaId && mesRef && <Link className="button secondary" to={`/v2/escala/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}${sectionId ? `?secao=${sectionId}` : ''}`}>
            <Eye size={16} /> Abrir na nova escala (piloto)
          </Link>}
          {podeVerCobertura(acessoV2) && lojaId && mesRef && <Link className="button secondary" to={`/v2/cobertura/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}`}>
            <Users size={16} /> Cobertura (piloto)
          </Link>}
          {sectionProgress?.oficializada ? <Link className="button secondary"
            to={`/escalas/${encodeURIComponent(lojaId || '')}/${encodeURIComponent(mesRef || '')}/imprimir?secao=${sectionId || ''}`}>
            <Printer size={16} /> Imprimir
          </Link> : <button className="button secondary" type="button" disabled title={sectionPendingDays.length
            ? `Faltam ${sectionPendingDays.length} dia(s) sem escala nesta seção (veja as críticas). Gere esses dias e oficialize para imprimir.`
            : 'Oficialize a seção antes de imprimir'}>
            <Printer size={16} /> Imprimir
          </button>}
          {canOfficializeSchedule && !sectionProgress?.oficializada && <button className="button success" type="button"
            disabled={loading || actionBusy || !progress?.habilitada || !sectionProgress?.podeOficializar || (escala?.status === 'FINALIZADA' && !canEditHistorical)}
            title={!progress?.habilitada ? 'Oficialização desabilitada nesta loja' : !sectionProgress?.completa ? (sectionPendingDays.length ? `Faltam ${sectionPendingDays.length} dia(s) sem escala (veja as críticas)` : 'Gere todos os dias da seção') : sectionProgress?.criticasBloqueantes ? 'Resolva as críticas de hoje e dos próximos dias' : undefined}
            onClick={() => { setActionError(''); setPendingAction('oficializar'); }}><ShieldCheck size={16} /> Oficializar</button>}
          {canSeeProgress && <button className="button secondary" type="button" onClick={() => updateFilter('progresso', '1')}>Progresso da escala</button>}
          <button className="button secondary" type="button" onClick={() => setReload((value) => value + 1)}>
            <RefreshCw size={16} /> Atualizar
          </button>
        </div>
      </div>
      {loading && (
        <div className="empty-state" role="status">
          Carregando escala...
        </div>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}{' '}
          <button type="button" onClick={() => setReload((value) => value + 1)}>
            Tentar novamente
          </button>
        </div>
      )}
      {actionMessage && (
        <div className="notice success" role="status">
          {actionMessage}
        </div>
      )}
      {rmNotice && (
        <div className={`notice ${rmNotice.tom}`} role={rmNotice.tom === 'error' ? 'alert' : 'status'}>
          <strong>{rmNotice.rotulo}.</strong>{rmNotice.texto ? ` ${rmNotice.texto}` : ''}
        </div>
      )}
      {actionError && !pendingAction && (
        <div className="notice error" role="alert">
          {actionError}
        </div>
      )}
      {!loading && !error && !!escala?.pendenciasDesligamento?.dias && (
        <div className="notice warning" role="status">
          {escala.pendenciasDesligamento.dias} dia(s) gravado(s) após a data de demissão de {escala.pendenciasDesligamento.funcionarios} funcionário(s) não são exibidos.
          Esses registros exigem conferência administrativa; não gere novamente a seção para corrigi-los.
          {' '}Escalas oficializadas exigem conferência administrativa antes de novo envio ao RM.
        </div>
      )}
      {!loading && !error && !!escala?.ajustesDesligamento?.dias && (
        <div className="notice warning" role="status">
          A atualização do RM retirou automaticamente {escala.ajustesDesligamento.dias} dia(s) da escala de {escala.ajustesDesligamento.funcionarios} funcionário(s), preservando o histórico anterior.
          {!!escala.ajustesDesligamento.oficializadas && ` ${escala.ajustesDesligamento.oficializadas} programação(ões) perderam a oficialização e precisam de nova aprovação. Confira também as pendências de envio ao RM.`}
        </div>
      )}
      {scopeCritiquesError && <div className="notice error" role="alert">Não foi possível verificar as críticas: {scopeCritiquesError}</div>}
      {!loading && !error && allCritiqueGroups.map((group) => (
        <details className="notice error schedule-critiques" key={`${group.escsecaoId}-${group.escsubsecaoId ?? 'sem'}`}>
          <summary>
            <strong>Críticas da {group.secao} - {group.subsecao} · {group.criticas.length}</strong>
            <ChevronDown size={17} aria-hidden="true" />
          </summary>
          <ul>{group.criticas.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
        </details>
      ))}
      {!loading && !error && periodHolidays.length > 0 && (
        <div className="notice warning schedule-holidays" role="note">
          <strong>Feriados do período</strong>
          <ul>{periodHolidays.map(({ date, name }) => <li key={date}><time dateTime={date}>{weekday(date)} · {formatDate(date)}</time><span>{name}</span></li>)}</ul>
        </div>
      )}
      {!loading && !error && (
        <>
          <div className="schedule-summary">
            <span>
              <strong>{dates.length}</strong> dias
            </span>
            <span>
              <strong>{sections.length}</strong> seções
            </span>
            <span>
              <strong>{escala?.funcionarios?.length || 0}</strong> funcionários
            </span>
            <span>
              Revisão <strong>{escala?.revisao ?? '–'}</strong>
            </span>
          </div>
          {!sections.length ? (
            <div className="empty-state">Nenhuma seção disponível nesta escala.</div>
          ) : (
            <>
              <div className="scope-tabs" role="tablist" aria-label="Seções da escala">
                {sectionGroups.topLevel.map((item) => (
                  <button
                    key={item.ESCSECAO_ID}
                    role="tab"
                    aria-selected={Number(selectedTopLevelId) === Number(item.ESCSECAO_ID)}
                    className={Number(selectedTopLevelId) === Number(item.ESCSECAO_ID) ? 'selected' : ''}
                    onClick={() => updateFilter('secao', String(item.ESCSECAO_ID), true)}
                  >
                    {sectionLabel(item)} <small>{(item.FUNCIONARIOS ?? 0) +
                      (item.ESCSECAO_ID === sectionGroups.front?.ESCSECAO_ID
                        ? sectionGroups.portaria.reduce((total, portaria) => total + (portaria.FUNCIONARIOS ?? 0), 0)
                        : 0)}</small>
                  </button>
                ))}
              </div>
              <div className="scope-subtabs" aria-label="Subseções da seção">
                {navigationSubsections.map(([id, name]) => (
                  <button
                    key={id}
                    className={!isPortariaView && subsection === id ? 'selected' : ''}
                    onClick={() => isPortariaView ? selectSubsectionInFront(id) : updateFilter('subsecao', id)}
                  >
                    {name}{' '}
                    <small>{isPortariaView
                      ? navigationEmployees.filter((item) => String(item.ESCSUBSECAO_ID || '') === id).length
                      : employees.filter((item) => memberOfSubsection(item, id)).length}</small>
                  </button>
                ))}
                {showFrontSubsections && sectionGroups.portaria.map((item) => (
                  <button
                    key={`portaria-${item.ESCSECAO_ID}`}
                    className={Number(sectionId) === Number(item.ESCSECAO_ID) ? 'selected' : ''}
                    onClick={() => updateFilter('secao', String(item.ESCSECAO_ID), true)}
                  >
                    Portaria{sectionGroups.portaria.length > 1 ? ` · ${item.COD_SECAO || item.DESCR}` : ''}{' '}
                    <small>{item.FUNCIONARIOS ?? 0}</small>
                  </button>
                ))}
                {(isPortariaView
                  ? navigationEmployees.some((item) => !navigationSubsectionIds.has(String(item.ESCSUBSECAO_ID || '')))
                  : employees.some((item) => memberOfSubsection(item, 'sem'))) && (
                  <button
                    className={!isPortariaView && subsection === 'sem' ? 'selected' : ''}
                    onClick={() => isPortariaView ? selectSubsectionInFront('sem') : updateFilter('subsecao', 'sem')}
                  >
                    Sem subseção{' '}
                    <small>{isPortariaView
                      ? navigationEmployees.filter((item) => !navigationSubsectionIds.has(String(item.ESCSUBSECAO_ID || ''))).length
                      : employees.filter((item) => memberOfSubsection(item, 'sem')).length}</small>
                  </button>
                )}
              </div>
              <div className="schedule-toolbar">
                <div>
                  <strong>{sectionLabel(section!)}</strong>
                  <span>{visibleEmployees.length} funcionário(s) nesta visão</span>
                </div>
                {personFilter && <button className="button secondary" type="button" onClick={() => {
                  const next = new URLSearchParams(params);
                  next.delete('funcionario');
                  setParams(next);
                }}>Mostrar subseção</button>}
                <label className="search-field">
                  <Search size={16} />
                  <span className="sr-only">Buscar funcionário</span>
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Buscar funcionário"
                  />
                </label>
                <div className="segmented" aria-label="Visão da escala">
                  <button
                    className={view === 'mensal' ? 'selected' : ''}
                    onClick={() => updateFilter('visao', 'mensal')}
                  >
                    Mensal
                  </button>
                  <button
                    className={view === 'diaria' ? 'selected' : ''}
                    onClick={() => updateFilter('visao', 'diaria')}
                  >
                    Diária
                  </button>
                </div>
                {view === 'diaria' && (
                  <label className="day-picker">
                    Dia
                    <select
                      value={selectedDate}
                      onChange={(event) => updateFilter('dia', event.target.value)}
                    >
                      {dates.map((date) => (
                        <option key={date} value={date}>
                          {weekday(date)} {formatDate(date)}{holidays[date] ? ` · ${holidays[date]}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <section className="schedule-regime" aria-label={isPosto ? 'Escala 5x2' : undefined}>
              {isPosto && <div className="schedule-regime-heading"><strong>Escala 5x2</strong><span>Operacional · {visibleEmployees.length} funcionário(s)</span></div>}
              {canEdit(user, 'escalas') && (
                <div className="schedule-actions">
                  <span>
                    Escopo: <strong>{scopeName}</strong> · {scopePeople.length} funcionário(s)
                  </span>
                  {mixedSubsectionScope && <span title="Operações por subseção com transferência no mês exigem recorte por data.">Transferência no mês: operações em lote disponíveis na seção inteira</span>}
                  {canEdit(user, 'escalas-funcionarios') && <button className="button secondary" type="button" disabled={!scopePeople.length || loading || mixedSubsectionScope || (scopeHasOfficial && !canRectifyOfficial) || (escala?.status === 'FINALIZADA' && !canRectifyHistorical)} title={scopeHasOfficial && !canRectifyOfficial ? officialLockMessage : undefined} onClick={() => setBulkEditing(true)}><Pencil size={15} /> Editar vários</button>}
                  {canEdit(user, 'escalas') && canEdit(user, 'escalas-funcionarios') && !isPortariaView && <button className="button secondary" type="button"
                    disabled={!fixedCount || loading || (scopeHasOfficial && !canRectifyOfficial) || (escala?.status === 'FINALIZADA' && !canRectifyHistorical)}
                    title={scopeHasOfficial && !canRectifyOfficial ? officialLockMessage : 'Remove os vínculos de horários e folgas fixos desta seção'}
                    onClick={() => { setActionError(''); setClearFixedOpen(true); }}><Eraser size={15} /> Resetar horários fixos</button>}
                  <button
                    className="button secondary"
                    type="button"
                    disabled={!scopePeople.length || loading || mixedSubsectionScope || scopeHasOfficial || escala?.status === 'FINALIZADA'}
                    title={escala?.status === 'FINALIZADA' ? 'Escala finalizada não pode ser resetada.' : scopeHasOfficial ? 'Escopo com dias oficializados não pode ser resetado. Edite os dias e oficialize novamente.' : undefined}
                    onClick={() => {
                      setActionError('');
                      setPendingAction('resetar');
                    }}
                  >
                    <RotateCcw size={15} /> Resetar
                  </button>
                  <button
                    className="button primary"
                    type="button"
                    disabled={!scopePeople.length || scopeFullyAbsent || loading || mixedSubsectionScope || scopeHasOfficial || escala?.status === 'FINALIZADA'}
                    title={scopeFullyAbsent ? 'Todos os dias deste escopo estão cobertos por férias ou afastamento.' : escala?.status === 'FINALIZADA' ? 'Escala finalizada não pode ser gerada novamente.' : scopeHasOfficial ? 'Escopo com dias oficializados não pode ser gerado novamente. Edite os dias e oficialize novamente.' : undefined}
                    onClick={() => {
                      setActionError('');
                      setPendingAction('gerar');
                    }}
                  >
                    <Play size={15} /> Gerar escala
                  </button>
                  {sectionProgress?.oficializada && <span>Seção oficializada</span>}
                </div>
              )}
              {!visibleEmployees.length ? (
                <div className="empty-state">Nenhum funcionário encontrado neste filtro.</div>
              ) : view === 'mensal' ? (
                <div
                  ref={gridRef}
                  className="schedule-scroll"
                  role="region"
                  aria-label="Grade mensal"
                  tabIndex={0}
                  onScroll={(event) => {
                    gridPosition.current = {
                      left: event.currentTarget.scrollLeft,
                      top: event.currentTarget.scrollTop,
                    };
                  }}
                >
                  <table className="monthly-grid">
                    <thead>
                      <tr className="monthly-coverage-row"><th className="employee-col">Qualidade (%)</th>{diaAnterior && <th className="context-sunday" title={`${formatDayMonth(diaAnterior.data)} pertence à competência anterior. Clique no dia do funcionário para editar essa competência.`}>Ref.</th>}{coverage.map((item, index) => <th key={dates[index]} className={isWeekStart(dates[index], index) ? 'week-start' : ''} title={`${item.working} trabalhando, ${item.rests} em folga`}>{item.quality === null ? '–' : `${item.quality}%`}</th>)}</tr>
                      <tr className="monthly-count-row"><th className="employee-col">Folgas</th>{diaAnterior && <th className="context-sunday">–</th>}{coverage.map((item, index) => <th key={dates[index]} className={isWeekStart(dates[index], index) ? 'week-start' : ''}><span className="rest-count">{item.rests} F</span></th>)}</tr>
                      <tr className="monthly-count-row"><th className="employee-col">Trabalhando</th>{diaAnterior && <th className="context-sunday">–</th>}{coverage.map((item, index) => <th key={dates[index]} className={isWeekStart(dates[index], index) ? 'week-start' : ''}><span className="work-count">{item.working} T</span></th>)}</tr>
                      <tr>
                        <th rowSpan={2} className="employee-col">
                          Funcionário
                        </th>
                        {diaAnterior && <th className="context-sunday" title={`${formatDayMonth(diaAnterior.data)} da competência anterior`}>{weekday(diaAnterior.data)}</th>}
                        {dates.map((date, index) => (
                          <th key={date} className={`${isWeekStart(date, index) ? 'week-start' : ''} ${holidays[date] ? 'holiday-date' : ''}`} title={holidays[date] || undefined}>
                            {weekday(date)}
                          </th>
                        ))}
                      </tr>
                      <tr>
                        {diaAnterior && <th className="context-sunday" title={`${formatDayMonth(diaAnterior.data)} da competência anterior`}>{diaAnterior.data.slice(8)}/{diaAnterior.data.slice(5, 7)}</th>}
                        {dates.map((date, index) => (
                          <th key={date} className={`${isWeekStart(date, index) ? 'week-start' : ''} ${holidays[date] ? 'holiday-date' : ''}`} title={holidays[date] || undefined}>
                            {date.slice(8, 10)}
                            {date.slice(5, 7) !== mesRef?.slice(5, 7) ? `/${date.slice(5, 7)}` : ''}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEmployees.map((person) => (
                        <tr key={person.ESCFUNC_ID}>
                          <th className={`employee-col${critiqueMarkers.get(Number(person.ESCFUNC_ID))?.row.length ? ' critical' : ''}`} title={critiqueMarkers.get(Number(person.ESCFUNC_ID))?.row.join('\n') || undefined}>
                            <strong>
                              {person.CHAPA} · {person.NOME}
                            </strong>
                            <small>{person.FUNCAO_DESCR || 'Cargo não informado'}{person.DT_DEMISS ? ` · Desligado em ${formatDate(iso(person.DT_DEMISS))}` : !permiteEscala(person.STATUS) ? ' · Inativo no RM' : ''}</small>
                            <button type="button" className="person-menu-trigger" title={`Ações de ${person.NOME}`} aria-label={`Ações de ${person.NOME}`} onClick={(event) => openPersonMenu(event, person)}><MoreVertical size={16} /></button>
                          </th>
                          {diaAnterior && (() => {
                            const day = diaAnteriorPorFuncionario.get(Number(person.ESCFUNC_ID));
                            const previousParams = new URLSearchParams({ secao: String(person.ESCSECAO_ID), funcionario: String(person.ESCFUNC_ID), dia: diaAnterior.data });
                            return <td className="context-sunday"><Link to={`/escalas/${encodeURIComponent(lojaId || '')}/${previousMonthRef(mesRef || '')}?${previousParams}`} title={`${person.NOME} · ${formatDate(diaAnterior.data)} · ${shiftLabel(day)} · Abrir na competência anterior`} aria-label={`Abrir ${formatDayMonth(diaAnterior.data)} de ${person.NOME} na competência anterior`}>{day ? cellText(day) : '–'}</Link></td>;
                          })()}
                          {dates.map((date, index) => {
                            const aposDemissao = Boolean(person.DT_DEMISS && date > iso(person.DT_DEMISS));
                            const antesAdmissao = isBeforeAdmission(person, date);
                            const inativo = !permiteEscala(person.STATUS);
                            const dayCritiques = critiqueMarkers.get(Number(person.ESCFUNC_ID))?.dates.get(date) || [];
                            const scheduled = daysByEmployee.get(String(person.ESCFUNC_ID))?.get(date);
                            const day = scheduled && (subsection === 'all' || daySubKey(scheduled) === subsection)
                              ? scheduled : undefined;
                            const fixed = !day && escala?.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(person.ESCFUNC_ID) && iso(item.DT) === date);
                            return (
                              <td
                                key={date}
                                className={`${fixed ? 'fixed' : kind(day)} ${['FDO', 'FDX'].includes(String(day?.PROGRAMACAO || '').toUpperCase()) ? String(day?.PROGRAMACAO).toLowerCase() : ''} ${isWeekStart(date, index) ? 'week-start' : ''} ${dayCritiques.length ? 'critical' : ''}`}
                              >
                                <button
                                  type="button"
                                  title={`${person.NOME} · ${formatDate(date)}${antesAdmissao ? ' · Antes da admissão' : ''}${aposDemissao ? ' · Após desligamento' : ''}${inativo ? ' · Inativo no RM' : ''}${holidays[date] ? ` · Feriado: ${holidays[date]}` : ''} · ${fixed ? fixed.PROGRAMACAO === 'TRB' ? 'Trabalho fixo' : 'Folga fixa' : shiftLabel(day)}${day?.AUSENCIA_PROJETADA ? ' · Ausência do RM, ainda não gravada na escala' : ''}${dayCritiques.length ? `\nCríticas: ${dayCritiques.join('\n')}` : ''}`}
                                  aria-label={`${person.NOME}, ${formatDate(date)}, ${fixed ? fixed.PROGRAMACAO === 'TRB' ? 'Trabalho fixo' : 'Folga fixa' : shiftLabel(day)}${dayCritiques.length ? `, ${dayCritiques.length} crítica(s)` : ''}`}
                                  disabled={quickBusy || aposDemissao || antesAdmissao || (inativo && !(canEditHistorical && date < localToday())) || Boolean(scheduled && !day)}
                                  onClick={() => clickDay(person, date, day)}
                                  onDoubleClick={() => doubleClickDay(person, date, day)}
                                >
                                  {fixed ? fixed.PROGRAMACAO === 'TRB' ? fixed.HR_ENT1 || 'TRB' : 'F' : cellText(day)}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="table-scroll daily-schedule">
                  <div className="daily-summary"><strong>{weekday(selectedDate)} · {formatDate(selectedDate)}</strong><span>{coverage[dates.indexOf(selectedDate)]?.working || 0} trabalhando</span><span>{coverage[dates.indexOf(selectedDate)]?.rests || 0} em folga</span>{holidays[selectedDate] && <span>Feriado: {holidays[selectedDate]}</span>}</div>
                  <table>
                    <thead>
                      <tr>
                        <th>Funcionário</th>
                        <th className="daily-distribution-head"><span>Distribuição do dia</span><div className="daily-time-axis" aria-hidden="true"><span>05h</span><span>11h</span><span>17h</span><span>23h</span></div></th>
                        <th><span className="sr-only">Ações</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEmployees.map((person) => {
                        const aposDemissao = Boolean(person.DT_DEMISS && selectedDate > iso(person.DT_DEMISS));
                        const antesAdmissao = isBeforeAdmission(person, selectedDate);
                        const inativo = !permiteEscala(person.STATUS);
                        const dayCritiques = critiqueMarkers.get(Number(person.ESCFUNC_ID))?.dates.get(selectedDate) || [];
                        const rowCritiques = critiqueMarkers.get(Number(person.ESCFUNC_ID))?.row || [];
                        const day = daysByEmployee.get(String(person.ESCFUNC_ID))?.get(selectedDate);
                        const fixed = !day && escala?.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(person.ESCFUNC_ID) && iso(item.DT) === selectedDate);
                        return (
                          <tr key={person.ESCFUNC_ID} className={dayCritiques.length || rowCritiques.length ? 'critical' : ''} title={[...rowCritiques, ...dayCritiques].join('\n') || undefined}>
                            <td className="daily-employee"><strong>{person.NOME}</strong><small>{person.CHAPA} · {person.FUNCAO_DESCR || 'Cargo não informado'}{inativo ? ' · Inativo no RM' : ''}</small></td>
                            <td><button className="daily-distribution" type="button" disabled={quickBusy || aposDemissao || antesAdmissao || (inativo && !(canEditHistorical && selectedDate < localToday()))} title={antesAdmissao ? 'Antes da admissão' : aposDemissao ? 'Após desligamento' : inativo ? 'Inativo no RM' : day?.AUSENCIA_PROJETADA ? 'Ausência do RM, ainda não gravada na escala' : undefined} onClick={() => clickDay(person, selectedDate, day)} onDoubleClick={() => doubleClickDay(person, selectedDate, day)} aria-label={`${person.NOME}, ${formatDate(selectedDate)}, ${fixed ? fixed.PROGRAMACAO === 'TRB' ? 'Trabalho fixo' : 'Folga fixa' : shiftLabel(day)}${dayCritiques.length ? `, ${dayCritiques.length} crítica(s)` : ''}`}>
                              {hasShift(day) ? <ShiftTimeline day={day!} /> : <span className="daily-shift-times">{fixed ? fixed.PROGRAMACAO === 'TRB' ? fixed.HR_ENT1 || 'Trabalho fixo' : 'Folga fixa' : shiftLabel(day)}</span>}
                            </button></td>
                            <td><button type="button" className="icon-action" title={`Ações de ${person.NOME}`} aria-label={`Ações de ${person.NOME}`} onClick={(event) => openPersonMenu(event, person)}><MoreVertical size={16} /></button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </section>
              {isPosto && lojaId && mesRef && sectionId && view === 'mensal' && <Simulacao12x36
                lojaId={Number(lojaId)} mesRef={mesRef} escsecaoId={Number(sectionId)}
                dates={dates} holidays={holidays} people={visibleEmployees} scopePeople={scopePeople}
                canEdit={canEdit(user, 'escalas')} />}
              {selectedCell && (
                <div className="cell-detail">
                  {holidays[selectedCell.date] && <span className="holiday-warning" role="status">Feriado nacional: {holidays[selectedCell.date]}.</span>}
                  {Boolean(critiqueMarkers.get(Number(selectedCell.employee.ESCFUNC_ID))?.dates.get(selectedCell.date)?.length) && (
                    <div className="cell-critiques" role="alert">
                      <strong>Críticas deste dia</strong>
                      <ul>{critiqueMarkers.get(Number(selectedCell.employee.ESCFUNC_ID))!.dates.get(selectedCell.date)!.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul>
                    </div>
                  )}
                  <div>
                    <strong>{selectedCell.employee.NOME}</strong>
                    <span>
                      {selectedCell.employee.CHAPA} · {formatDate(selectedCell.date)}
                    </span>
                  </div>
                  <div>
                    <strong>{cellText(selectedCell.day)}</strong>
                    <span>{shiftLabel(selectedCell.day)}</span>
                  </div>
                  {isOfficialLocked(selectedCell.employee) && canEdit(user, 'escalas') && (
                    <span className="official-lock-note">
                      {officialLockMessage}
                      {isWorkDayForHoursOnly(selectedCell.day) ? ' Neste dia você pode ajustar somente o horário.' : ''}
                    </span>
                  )}
                  {canEdit(user, 'escalas') &&
                    canEdit(user, 'escalas-funcionarios') &&
                    (!isOfficialLocked(selectedCell.employee) || isWorkDayForHoursOnly(selectedCell.day)) &&
                    selectedCell.day &&
                    (!selectedCell.employee.DT_DEMISS || selectedCell.date <= iso(selectedCell.employee.DT_DEMISS)) &&
                    (permiteEscala(selectedCell.employee.STATUS) || (canEditHistorical && selectedCell.date < localToday())) &&
                    !selectedCell.day.FIXO_ESCALA &&
                    !selectedCell.day.AUSENCIA_OBRIGATORIA &&
                    !['FER', 'AFA'].includes(String(selectedCell.day.PROGRAMACAO || '').toUpperCase()) &&
                    (canRectifyHistorical || (escala?.status !== 'FINALIZADA'
                      && (selectedCell.date >= localToday() || isWorkDayForHoursOnly(selectedCell.day)))) && (
                      <button
                        type="button"
                        className="button primary"
                        onClick={() =>
                          setEditingCell({ employee: selectedCell.employee, day: selectedCell.day! })
                        }
                      >
                        <Pencil size={15} /> {isOfficialLocked(selectedCell.employee) || isPastHoursOnly(selectedCell.date) ? 'Editar horário' : 'Editar dia'}
                      </button>
                    )}
                  {canEdit(user, 'escalas') && canEdit(user, 'escalas-funcionarios') &&
                    !isOfficialLocked(selectedCell.employee) &&
                    (!selectedCell.employee.DT_DEMISS || selectedCell.date <= iso(selectedCell.employee.DT_DEMISS)) &&
                    (permiteEscala(selectedCell.employee.STATUS) || (canEditHistorical && selectedCell.date < localToday())) &&
                    (canRectifyHistorical || (escala?.status !== 'FINALIZADA' && selectedCell.date >= localToday())) &&
                    !selectedCell.day?.AUSENCIA_OBRIGATORIA &&
                    !['FER', 'AFA'].includes(String(selectedCell.day?.PROGRAMACAO || '').toUpperCase()) &&
                    <button type="button" className="button secondary" onClick={() => setFixedCell({ employee: selectedCell.employee, date: selectedCell.date })}>
                      <Pencil size={15} /> {selectedCell.day?.FIXO_ESCALA ? 'Editar fixo' : 'Adicionar fixo'}
                    </button>}
                  <button type="button" className="button secondary" onClick={() => setSelectedCell(null)}>
                    Fechar
                  </button>
                </div>
              )}
              <div className="schedule-legend">
                <span>
                  <i className="critical" /> Crítica
                </span>
                <span>
                  <i className="work" /> Trabalho
                </span>
                <span>
                  <i className="rest" /> Folga
                </span>
                <span>
                  <i className="fdo" /> Folga Feriado (FDO)
                </span>
                <span>
                  <i className="fdx" /> Folga Memorar (FDX)
                </span>
                <span>
                  <i className="fixed" /> Fixo
                </span>
                <span>
                  <i className="absence" /> Férias / afastamento
                </span>
                <span>
                  <i className="empty" /> Sem programação
                </span>
              </div>
            </>
          )}
        </>
      )}
      {personMenu && createPortal(
        <div className="person-menu-layer" onClick={() => setPersonMenu(null)} onKeyDown={(event) => {
          if (event.key === 'Escape') setPersonMenu(null);
        }}>
          <div className="person-menu-popover" role="menu" style={{ left: personMenu.left, top: personMenu.top }} onClick={(event) => event.stopPropagation()}>
            <button type="button" role="menuitem" onClick={() => {
              const day = dates.map((date) => daysByEmployee.get(String(personMenu.employee.ESCFUNC_ID))?.get(date)).find(Boolean);
              if (day) setSelectedCell({ employee: personMenu.employee, date: iso(day.DT), day });
              setPersonMenu(null);
            }}>Ver detalhes</button>
            {(escala?.status !== 'FINALIZADA' || canEditHistorical) && personMenu.employee.REGIME_ESCALA !== '12X36' && permiteEscala(personMenu.employee.STATUS) && canEdit(user, 'escalas-funcionarios') && !isOfficialLocked(personMenu.employee) && !(personMenu.employee.DT_DEMISS && iso(personMenu.employee.DT_DEMISS) <= localToday()) && <button type="button" role="menuitem" onClick={() => { setShiftTarget(personMenu.employee); setPersonMenu(null); }}>Editar horário-base</button>}
            {escala?.status !== 'FINALIZADA' && permiteEscala(personMenu.employee.STATUS) && !fullAbsenceIds.has(Number(personMenu.employee.ESCFUNC_ID)) && canEdit(user, 'escalas') && !Array.from(daysByEmployee.get(String(personMenu.employee.ESCFUNC_ID))?.values() || []).some((day) => Number(day.OFICIALIZADA) === 1) && <button type="button" role="menuitem" onClick={() => {
              setIndividualTarget(personMenu.employee);
              setPersonMenu(null);
            }}>Gerar escala individual</button>}
            {escala?.status !== 'FINALIZADA' && permiteEscala(personMenu.employee.STATUS) && canEdit(user, 'escalas') && !(personMenu.employee.DT_DEMISS && iso(personMenu.employee.DT_DEMISS) <= localToday()) && <button type="button" role="menuitem" onClick={() => {
              setTransferTarget(personMenu.employee);
              setPersonMenu(null);
            }}>Transferir de subseção</button>}
          </div>
        </div>, document.body,
      )}
      {transferTarget && lojaId && mesRef && <TransferirSubsecao
        lojaId={lojaId} mesRef={mesRef} employee={transferTarget}
        sourceSectionId={Number(isPortariaView ? sectionGroups.front?.ESCSECAO_ID : sectionId)}
        hasOfficializedDays={Array.from(daysByEmployee.get(String(transferTarget.ESCFUNC_ID))?.values() || [])
          .some((day) => Number(day.OFICIALIZADA) === 1)}
        subsecoes={isPortariaView ? frontSubsections : sectionCatalog?.SUBSECOES || []}
        canRetry={user.perfil === 'ADMIN'}
        onClose={() => setTransferTarget(null)}
        onTransferred={({ destination, sectionId: destinationSectionId, warning, scheduled, reapprovalRequired }) => {
          setTransferTarget(null);
          setReload((value) => value + 1);
          if (!scheduled) {
            if (Number(destinationSectionId) !== Number(sectionId)) updateFilter('secao', String(destinationSectionId), true);
            else if (isPortariaView) selectSubsectionInFront(destination);
            else updateFilter('subsecao', destination);
          }
          setActionMessage(warning || (scheduled
            ? `Transferência agendada para ${scheduled}. A escala atual não foi alterada.`
            : reapprovalRequired
              ? 'Funcionário transferido. A escala foi preservada em nova revisão pendente de oficialização.'
              : 'Funcionário transferido e escala individual regenerada.'));
        }}
      />}
      {shiftTarget && lojaId && mesRef && <EditarHorarioBase key={`${shiftTarget.ESCFUNC_ID}-${mesRef}`} employee={shiftTarget} lojaId={lojaId} initialMonth={mesRef.slice(0, 7)} allowRetroactive={canEditHistorical} currentDay={Array.from(daysByEmployee.get(String(shiftTarget.ESCFUNC_ID))?.values() || []).find((day) => hasShift(day) && (canEditHistorical || iso(day.DT) >= localToday()))} onClose={() => setShiftTarget(null)} onSaved={(message) => { setShiftTarget(null); setActionMessage(message); setReload((value) => value + 1); }} />}
      {individualTarget && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => {
        if (event.key === 'Escape' && !actionBusy) setIndividualTarget(null);
      }}><div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="individual-title">
        <h2 id="individual-title">Gerar escala de {individualTarget.NOME}</h2>
        <p>Os dias editáveis deste funcionário serão recalculados. Os demais funcionários não serão gravados novamente.</p>
        {actionError && <div className="notice error" role="alert">{actionError}</div>}
        <div className="confirm-actions"><button className="button secondary" type="button" disabled={actionBusy} onClick={() => setIndividualTarget(null)}>Cancelar</button><button className="button primary" type="button" disabled={actionBusy} onClick={generateIndividual}>{actionBusy ? 'Gerando...' : 'Confirmar geração'}</button></div>
      </div></div>}
      {editingCell && lojaId && mesRef && (
        <EditarDiaEscala
          key={`${editingCell.employee.ESCFUNC_ID}-${editingCell.day.DT}`}
          lojaId={lojaId}
          mesRef={mesRef}
          employee={editingCell.employee}
          day={editingCell.day}
          holidayName={holidays[iso(editingCell.day.DT)]}
          domingo6hHabilitado={domingo6hHabilitado}
          allowRetroactive={canRectifyHistorical || isPastHoursOnly(iso(editingCell.day.DT))}
          hoursOnly={isOfficialLocked(editingCell.employee) || isPastHoursOnly(iso(editingCell.day.DT))}
          hoursOnlyMessage={isOfficialLocked(editingCell.employee) ? officialLockMessage : pastHoursMessage}
          days={(escala?.dias || []).filter(
            (item) => Number(item.ESCFUNC_ID) === Number(editingCell.employee.ESCFUNC_ID),
          )}
          onClose={() => setEditingCell(null)}
          onSaved={() => {
            setEditingCell(null);
            setSelectedCell(null);
            setActionMessage(`Rascunho do funcionário salvo e confirmado pela leitura da escala.${Number(editingCell.day.OFICIALIZADA) === 1 || Number(editingCell.day.JA_OFICIALIZADA) === 1 ? ' Reoficialização necessária.' : ''}`);
            setReload((value) => value + 1);
          }}
        />
      )}
      {bulkEditing && lojaId && mesRef && <EditarDiasEmMassa
        lojaId={lojaId} mesRef={mesRef} dates={dates} people={scopePeople} allDays={escala?.dias || []} holidays={holidays}
        domingo6hHabilitado={domingo6hHabilitado}
        allowRetroactive={canRectifyHistorical}
        initialDate={selectedDate} onClose={() => setBulkEditing(false)}
        onSaved={(count, criticas) => { setBulkEditing(false); setSelectedCell(null); setActionMessage(`${count} colaborador(es) atualizados; revisão confirmada pela leitura da escala.${criticas ? ` ${criticas} crítica(s) ainda precisam ser corrigidas antes da oficialização.` : ''}`); setReload((value) => value + 1); }}
      />}
      {fixedCell && lojaId && mesRef && <EditarFixoEscala
        lojaId={lojaId} mesRef={mesRef} employee={fixedCell.employee} date={fixedCell.date}
        holidayName={holidays[fixedCell.date]}
        domingo6hHabilitado={domingo6hHabilitado}
        existing={escala?.fixos?.find((item) => Number(item.ESCFUNC_ID) === Number(fixedCell.employee.ESCFUNC_ID) && iso(item.DT) === fixedCell.date)}
        generatedDay={escala?.dias?.find((item) => Number(item.ESCFUNC_ID) === Number(fixedCell.employee.ESCFUNC_ID) && iso(item.DT) === fixedCell.date)}
        reference={(escala?.dias || []).find((item) => Number(item.ESCFUNC_ID) === Number(fixedCell.employee.ESCFUNC_ID) && hasShift(item))}
        onClose={() => setFixedCell(null)}
        onSaved={(message) => { setFixedCell(null); setSelectedCell(null); setActionMessage(message); setReload((value) => value + 1); }}
      />}
      {pendingAction && (
        <div
          className="confirm-backdrop"
          role="presentation"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !actionBusy) setPendingAction(null);
          }}
        >
          <div
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="schedule-confirm-title"
          >
            <h2 id="schedule-confirm-title">
              {pendingAction === 'gerar' ? 'Gerar escala' : pendingAction === 'resetar' ? 'Resetar escala' : 'Oficializar escala'}
            </h2>
            <p>
              {pendingAction === 'oficializar'
                ? `Loja ${lojaId} · seção ${section?.DESCR} completa.`
                : `Loja ${lojaId} · ${section?.DESCR} · ${scopeName} · ${scopePeople.length} funcionário(s).`}
            </p>
            <p>
              {pendingAction === 'oficializar'
                ? 'A seção selecionada e as seções relacionadas que estiverem completas e sem críticas serão oficializadas. Cada envio ao RM será registrado separadamente; se alguma seção não puder ser aprovada, ela permanecerá pendente.'
                : pendingAction === 'gerar'
                ? 'A geração recalcula os dias editáveis deste escopo. Alterações manuais futuras podem ser substituídas.'
                : 'O reset remove os dias gerados deste escopo e restaura folgas fixas, férias e afastamentos protegidos.'}
            </p>
            {actionError && (
              <div className="notice error" role="alert">
                {actionError}
              </div>
            )}
            <div className="confirm-actions">
              <button
                autoFocus
                className="button secondary"
                type="button"
                disabled={actionBusy}
                onClick={() => setPendingAction(null)}
              >
                Cancelar
              </button>
              <button
                className="button primary"
                type="button"
                disabled={actionBusy}
                onClick={confirmOperation}
              >
                {actionBusy
                  ? 'Aguarde...'
                  : pendingAction === 'gerar'
                    ? 'Confirmar geração'
                    : pendingAction === 'resetar'
                      ? 'Confirmar reset'
                      : 'Confirmar oficialização'}
              </button>
            </div>
          </div>
        </div>
      )}
      {clearFixedOpen && <div className="confirm-backdrop" role="presentation" onKeyDown={(event) => {
        if (event.key === 'Escape' && !actionBusy) setClearFixedOpen(false);
      }}><div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="clear-fixed-title">
        <h2 id="clear-fixed-title">Resetar horários fixos</h2>
        <p>Você está limpando os horários fixos e folgas fixas da seção “{section?.DESCR}”. Os horários e folgas continuarão na escala como dias normais.</p>
        {actionError && <div className="notice error" role="alert">{actionError}</div>}
        <div className="confirm-actions"><button className="button secondary" type="button" disabled={actionBusy} onClick={() => setClearFixedOpen(false)}>Cancelar</button>
          <button className="button primary" type="button" disabled={actionBusy} onClick={clearFixedHours}>{actionBusy ? 'Resetando...' : 'Confirmar reset'}</button></div>
      </div></div>}
      {canSeeProgress && params.get('progresso') === '1' && lojaId && mesRef && <ProgressoEscalaModal lojaId={lojaId} mesRef={mesRef} onClose={() => updateFilter('progresso', '')} />}
    </main>
  );
}
