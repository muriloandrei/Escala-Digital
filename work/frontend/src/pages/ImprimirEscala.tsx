import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Printer, Search } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  getJson,
  type DiaEscala,
  type EscalaMensal,
  type Funcionario,
  type PeriodoOperacional,
  type User,
} from '../api';
import { compareEmployeesByShift } from '../scheduleOrder';
import { ShiftTimeline } from '../ShiftTimeline';
import { formatWorkedMinutes, printBatches, printDayLabel, printPageSize, printSectionIds, printSectionParam, workedMinutes } from '../printSchedule';
import { groupScheduleWeeks } from '../scheduleWeeks';

type ScheduleProgress = { secoes: { escsecaoId: number; oficializada: boolean }[] };
type Mode = 'mensal' | 'semanal' | 'diario' | 'periodo';
type Format = 'juntos' | 'cargos' | 'colaborador';
type Sheet = { title: string; section: string; dates: string[]; people: Funcionario[]; individual: boolean; roster: boolean };

const modeNames: Record<Mode, string> = {
  mensal: 'Mensal',
  semanal: 'Semanal',
  diario: 'Diário',
  periodo: 'Período',
};

function dateLabel(value: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

function weekday(value: string) {
  return new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`))
    .replace('.', '');
}

function dateRange(start: string, end: string) {
  const result: string[] = [];
  const date = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (date <= last && result.length < 42) {
    result.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return result;
}

function dayKind(day?: DiaEscala) {
  if (!day) return 'empty';
  const code = String(day.PROGRAMACAO || '').toUpperCase();
  if (day.AUSENCIA_OBRIGATORIA || code === 'FER' || code === 'AFA') return 'absence';
  if (day.FIXO_ESCALA) return code === 'TRB' ? 'fixed-work' : 'fixed-rest';
  if (code && code !== 'TRB') return 'rest';
  return 'work';
}

function dayText(day: DiaEscala | undefined) {
  if (!day) return '–';
  return day.PROGRAMACAO || 'F';
}

function PrintDayCell({ day, daily }: { day?: DiaEscala; daily: boolean }) {
  if (!day || !['work', 'fixed-work'].includes(dayKind(day))) return <>{dayText(day)}</>;
  if (daily) return <ShiftTimeline day={day} />;
  return <div className="print-four-times">
    <strong>{day.HR_ENT1 || '–'}</strong><span>{day.HR_SAI1 || '–'}</span>
    <span>{day.HR_ENT2 || '–'}</span><strong>{day.HR_SAI2 || '–'}</strong>
  </div>;
}

function SelectList({
  label,
  items,
  excluded,
  onToggle,
  onAll,
  search,
  onSearch,
  feminine = false,
  disabled,
}: {
  label: string;
  items: { key: string; label: string }[];
  excluded: Set<string>;
  onToggle: (key: string) => void;
  onAll: (selected: boolean) => void;
  search: string;
  onSearch: (value: string) => void;
  feminine?: boolean;
  disabled?: Set<string>;
}) {
  const ending = feminine ? 'as' : 'os';
  const selected = items.filter((item) => !excluded.has(item.key)).length;
  const visible = items.filter((item) =>
    item.label.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')),
  );
  return (
    <div className="print-filter-group">
      <strong>{label}</strong>
      <details className="print-select">
        <summary>
          {selected} de {items.length - (disabled?.size || 0)} selecionad{ending}
        </summary>
        <div className="print-select-menu">
          <label className="print-search">
            <Search size={14} />
            <span className="sr-only">Filtrar {label.toLowerCase()}</span>
            <input
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="Filtrar..."
            />
          </label>
          <div className="print-select-actions">
            <button type="button" onClick={() => onAll(true)}>
              Selecionar tod{ending}
            </button>
            <button type="button" onClick={() => onAll(false)}>
              Remover tod{ending}
            </button>
          </div>
          <div className="print-select-options">
            {visible.map((item) => (
              <label key={item.key} className={disabled?.has(item.key) ? 'disabled' : ''}>
                <input
                  type="checkbox"
                  checked={!excluded.has(item.key)}
                  disabled={disabled?.has(item.key)}
                  onChange={() => onToggle(item.key)}
                />
                <span title={item.label}>{item.label}</span>
              </label>
            ))}
            {!visible.length && <p>Nenhum resultado.</p>}
          </div>
        </div>
      </details>
    </div>
  );
}

function PrintSheet({
  sheet,
  page,
  total,
  store,
  status,
  user,
  days,
}: {
  sheet: Sheet;
  page: number;
  total: number;
  store: string;
  status: string;
  user: User;
  days: Map<string, Map<string, DiaEscala>>;
}) {
  const compact = sheet.dates.length > 14;
  const daily = sheet.dates.length === 1;
  const printedAt = new Date().toLocaleString('pt-BR');
  const getDay = (person: Funcionario, date: string) => days.get(String(person.ESCFUNC_ID))?.get(date);
  const heads = sheet.dates.map((date) => (
    <th key={date} className={date.endsWith('01') ? 'print-month-start' : ''}>
      {date.slice(8, 10)}
      {date.slice(5, 7) !== sheet.dates[0]?.slice(5, 7) ? `/${date.slice(5, 7)}` : ''}
      <small>{weekday(date)}</small>
    </th>
  ));
  return (
    <article className={`print-sheet ${compact ? 'compact' : ''} ${daily ? 'daily' : ''} ${sheet.roster ? 'roster' : ''}`}>
      <header className="print-sheet-header">
        <div>
          <h2>Escala de Trabalho · {sheet.title}</h2>
          <span>
            Loja {store.padStart(4, '0')} · {sheet.section}
          </span>
        </div>
        <div>
          <strong>
            Período: {dateLabel(sheet.dates[0])} a {dateLabel(sheet.dates[sheet.dates.length - 1])}
          </strong>
          <span>
            Status: {status || '–'} · Impresso em {printedAt}
          </span>
        </div>
        <img src="/assets/escala-inteligente-logo-transparent.png" alt="Escala Inteligente" />
      </header>
      {sheet.roster ? (
        <div className="print-roster-list">
          {sheet.people.map((person) => {
            const personDays = sheet.dates.map((date) => getDay(person, date));
            const dailyMinutes = personDays.map(workedMinutes);
            const totalMinutes = dailyMinutes.reduce((sum, value) => sum + value, 0);
            return (
              <section className="print-roster-person" key={person.ESCFUNC_ID}>
                <div className="print-roster-heading">
                  <strong>{person.NOME || 'Cadastro não encontrado'} ({person.CHAPA})</strong>
                  <span>{person.FUNCAO_DESCR || 'Cargo não informado'}</span>
                  <span>Ass.: ____________________</span>
                </div>
                <table className="print-roster-grid">
                  <tbody>
                    <tr><th className="print-roster-label" scope="row">Data</th>{sheet.dates.map((date) => <td key={date}>{date.slice(8, 10)}{date.slice(5, 7) !== sheet.dates[0].slice(5, 7) ? `/${date.slice(5, 7)}` : ''}</td>)}</tr>
                    <tr><th className="print-roster-label" scope="row">Dia</th>{sheet.dates.map((date) => <td key={date}>{weekday(date)}</td>)}</tr>
                    {([
                      ['HR_ENT1', 'Entrada'],
                      ['HR_SAI1', 'Saída intervalo'],
                      ['HR_ENT2', 'Retorno'],
                      ['HR_SAI2', 'Saída'],
                    ] as const).map(([field, label]) => (
                      <tr key={field}>
                        <th className="print-roster-label" scope="row">{label}</th>
                        {personDays.map((item, index) => {
                          const kind = dayKind(item);
                          return <td key={sheet.dates[index]} className={kind}>
                            {kind === 'work' || kind === 'fixed-work' ? item?.[field] || '–' : printDayLabel(item)}
                          </td>;
                        })}
                      </tr>
                    ))}
                    <tr><th className="print-roster-label" scope="row">Horas trabalhadas</th>{dailyMinutes.map((value, index) => <td key={sheet.dates[index]}>{value ? formatWorkedMinutes(value) : ''}</td>)}</tr>
                  </tbody>
                </table>
                <div className="print-roster-total"><span>É responsabilidade de cada funcionário cumprir rigorosamente esta escala.</span><strong>Total de horas: {formatWorkedMinutes(totalMinutes)}</strong></div>
              </section>
            );
          })}
        </div>
      ) : sheet.individual ? (
        <div className="print-individual-list">
          {sheet.people.map((person) => (
            <section className="print-person" key={person.ESCFUNC_ID}>
              <div className="print-person-heading">
                <strong>
                  {person.CHAPA} | {person.NOME || 'Cadastro não encontrado'}
                </strong>
                <span>{person.FUNCAO_DESCR || 'Cargo não informado'}</span>
                <span>Ass.: _____________________________________</span>
              </div>
              <table className="print-grid">
                <thead>
                  <tr>
                    <th>Dia</th>
                    {heads}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>{daily ? 'Jornada' : 'Horários'}</th>
                    {sheet.dates.map((date) => {
                      const day = getDay(person, date);
                      return (
                        <td key={date} className={dayKind(day)}>
                          <PrintDayCell day={day} daily={daily} />
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </section>
          ))}
        </div>
      ) : (
        <table className="print-grid">
          <thead>
            <tr>
              <th className="print-person-col">Matrícula | Funcionário · Cargo · Ass.</th>
              {heads}
            </tr>
          </thead>
          <tbody>
            {sheet.people.map((person) => (
              <tr key={person.ESCFUNC_ID}>
                <th className="print-person-col">
                  <strong>
                    {person.CHAPA} | {person.NOME || 'Cadastro não encontrado'}
                  </strong>
                  <span>{person.FUNCAO_DESCR || 'Cargo não informado'}</span>
                  <em>Ass.: _____________________</em>
                </th>
                {sheet.dates.map((date) => {
                  const day = getDay(person, date);
                  return (
                    <td key={date} className={dayKind(day)}>
                      <PrintDayCell day={day} daily={daily} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Trabalhando</th>
              {sheet.dates.map((date) => (
                <td key={date}>
                  {
                    sheet.people.filter(
                      (person) =>
                        ['work', 'fixed-work'].includes(dayKind(getDay(person, date))) && !!getDay(person, date),
                    ).length
                  }
                </td>
              ))}
            </tr>
            <tr>
              <th>Folga / ausência</th>
              {sheet.dates.map((date) => (
                <td key={date}>
                  {
                    sheet.people.filter((person) =>
                      ['rest', 'fixed-rest', 'absence'].includes(dayKind(getDay(person, date))),
                    ).length
                  }
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      )}
      <footer className="print-sheet-footer">
        <span>
          Página {page} de {total}
        </span>
        <span>
          Impresso por {user.nome || user.login} em {printedAt}
        </span>
      </footer>
    </article>
  );
}

export function ImprimirEscala({ user }: { user: User }) {
  const { lojaId = '', mesRef = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<Mode>('mensal');
  const [format, setFormat] = useState<Format>('juntos');
  const [data, setData] = useState<{ escala: EscalaMensal; periodo: PeriodoOperacional; progresso: ScheduleProgress } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [excludedRoles, setExcludedRoles] = useState<Set<string>>(new Set());
  const [excludedPeople, setExcludedPeople] = useState<Set<string>>(new Set());
  const [originSection] = useState(() => params.get('secao'));
  const [sectionSearch, setSectionSearch] = useState('');
  const [roleSearch, setRoleSearch] = useState('');
  const [personSearch, setPersonSearch] = useState('');
  const [week, setWeek] = useState(0);
  const [day, setDay] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  useEffect(() => {
    const previous = document.title;
    document.title = `Visao ${modeNames[mode]} Loja ${lojaId} ${mesRef.slice(0, 7)}`;
    return () => {
      document.title = previous;
    };
  }, [mode, lojaId, mesRef]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getJson<{ escala: EscalaMensal; periodo: PeriodoOperacional; progresso: ScheduleProgress }>(
      `/api/escalas/mensal?${new URLSearchParams({ lojaId, mesRef })}`,
      controller.signal,
    )
      .then((result) => {
        setData(result);
        setDay(result.periodo.inicio);
        setFrom(result.periodo.inicio);
        setTo(result.periodo.fim);
        setLoading(false);
      })
      .catch((reason) => {
        if (reason.name !== 'AbortError') {
          setError(reason.message);
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [lojaId, mesRef]);

  // A API devolve somente as secoes que o usuario pode ver; a selecao nunca sai dessa lista.
  const sections = useMemo(() => data?.escala.secoes || [], [data]);
  // Mesmo criterio do botao Imprimir da escala: so a secao oficializada pode ser impressa.
  const printableIds = useMemo(() => {
    const official = new Set(
      (data?.progresso.secoes || []).filter((item) => item.oficializada).map((item) => Number(item.escsecaoId)),
    );
    return sections.map((item) => Number(item.ESCSECAO_ID)).filter((id) => official.has(id));
  }, [data, sections]);
  const sectionParam = params.get('secao');
  const sectionIds = useMemo(
    () => printSectionIds(sectionParam, sections.map((item) => Number(item.ESCSECAO_ID)), printableIds),
    [sectionParam, sections, printableIds],
  );
  const selectedSections = useMemo(
    () => sections.filter((item) => sectionIds.includes(Number(item.ESCSECAO_ID))),
    [sections, sectionIds],
  );
  const sectionItems = sections.map((item) => ({
    key: String(item.ESCSECAO_ID),
    label: `${item.COD_SECAO ? `${item.COD_SECAO} · ` : ''}${item.DESCR}${printableIds.includes(Number(item.ESCSECAO_ID)) ? '' : ' (não oficializada)'}`,
  }));
  const blockedSections = new Set(
    sectionItems.map((item) => item.key).filter((key) => !printableIds.includes(Number(key))),
  );
  const excludedSections = new Set(
    sectionItems.map((item) => item.key).filter((key) => !sectionIds.includes(Number(key))),
  );
  const sectionSummary =
    selectedSections.length === 0
      ? 'Selecione uma seção'
      : selectedSections.length === 1
        ? selectedSections[0].DESCR
        : selectedSections.length === sections.length
          ? 'Todas as seções'
          : `${selectedSections.length} seções`;
  const backSection =
    !sectionIds.length || sectionIds.includes(Number(originSection)) ? originSection : String(sectionIds[0]);
  const people = useMemo(
    () =>
      (data?.escala.funcionarios || [])
        .filter((person) => sectionIds.includes(Number(person.ESCSECAO_ID))),
    [data, sectionIds],
  );
  const roles = useMemo(
    () =>
      [...new Set(people.map((person) => person.FUNCAO_DESCR || 'Cargo não informado'))].sort((a, b) =>
        a.localeCompare(b, 'pt-BR'),
      ),
    [people],
  );
  const roleItems = roles.map((role) => ({ key: role, label: role }));
  const personItems = people
    .filter((person) => !excludedRoles.has(person.FUNCAO_DESCR || 'Cargo não informado'))
    .map((person) => ({ key: String(person.ESCFUNC_ID), label: `${person.CHAPA} | ${person.NOME || 'Cadastro não encontrado'}` }));
  const allDates = useMemo(() => (data ? dateRange(data.periodo.inicio, data.periodo.fim) : []), [data]);
  const weeks = useMemo(() => groupScheduleWeeks(allDates), [allDates]);
  const selectedDates =
    mode === 'semanal'
      ? weeks[week] || []
      : mode === 'diario'
        ? allDates.filter((date) => date === day)
        : mode === 'periodo'
          ? allDates.filter((date) => date >= from && date <= to)
          : allDates;
  const daysByPerson = useMemo(() => {
    const result = new Map<string, Map<string, DiaEscala>>();
    (data?.escala.dias || []).forEach((entry) => {
      const id = String(entry.ESCFUNC_ID);
      if (!result.has(id)) result.set(id, new Map());
      result.get(id)!.set(String(entry.DT).slice(0, 10), entry);
    });
    return result;
  }, [data]);
  const selectedPeople = people
    .filter((person) =>
      !excludedRoles.has(person.FUNCAO_DESCR || 'Cargo não informado') &&
      !excludedPeople.has(String(person.ESCFUNC_ID)))
    .sort((a, b) => compareEmployeesByShift(a, b, daysByPerson, selectedDates));
  const missingRegistration = selectedPeople.filter((person) => !String(person.NOME || '').trim());
  const sheets = useMemo(() => {
    if (!selectedDates.length || !selectedPeople.length) return [];
    // Cada pagina traz uma unica secao, identificada no cabecalho.
    const groups = selectedSections.flatMap((item) => {
      const sectionPeople = selectedPeople.filter(
        (person) => Number(person.ESCSECAO_ID) === Number(item.ESCSECAO_ID),
      );
      const section = item.DESCR || '';
      return format === 'cargos'
        ? roles
            .filter((role) => !excludedRoles.has(role))
            .map((role) => ({
              section,
              name: role,
              people: sectionPeople.filter(
                (person) => (person.FUNCAO_DESCR || 'Cargo não informado') === role,
              ),
            }))
        : [{ section, name: '', people: sectionPeople }];
    });
    const result: Sheet[] = [];
    groups.forEach((group) => {
      const pageSize = printPageSize(mode, format);
      printBatches(group.people, pageSize).forEach((batch) => {
        result.push({
          title: `${modeNames[mode]}${group.name ? ` · ${group.name}` : ''}`,
          section: group.section,
          dates: selectedDates,
          people: batch,
          individual: format === 'colaborador',
          roster: mode === 'mensal' || mode === 'semanal',
        });
      });
    });
    return result;
  }, [format, mode, roles, selectedSections, selectedPeople, selectedDates, excludedRoles]);

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) {
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectSections(ids: number[]) {
    setParams({ secao: printSectionParam(ids) }, { replace: true });
  }

  function toggleSection(key: string) {
    const id = Number(key);
    selectSections(sectionIds.includes(id) ? sectionIds.filter((item) => item !== id) : [...sectionIds, id]);
  }

  return (
    <main className="content print-page">
      <div className="page-heading print-page-heading">
        <div>
          <Link
            className="back-link"
            to={`/escalas/${encodeURIComponent(lojaId)}/${encodeURIComponent(mesRef)}${backSection ? `?secao=${encodeURIComponent(backSection)}` : ''}`}
          >
            <ArrowLeft size={15} /> Voltar à escala
          </Link>
          <h1>Imprimir escala</h1>
          <p>
            Loja {lojaId} · {sectionSummary} ·{' '}
            {data ? `${dateLabel(data.periodo.inicio)} a ${dateLabel(data.periodo.fim)}` : ''}
          </p>
        </div>
        <button
          className="button primary"
          type="button"
          disabled={!sheets.length || missingRegistration.length > 0}
          onClick={() => window.print()}
        >
          <Printer size={16} /> Imprimir agora
        </button>
      </div>
      {loading && (
        <div className="empty-state" role="status">
          Carregando escala...
        </div>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!loading && !error && missingRegistration.length > 0 && (
        <div className="notice error" role="alert">
          Cadastro não encontrado para a(s) chapa(s) {missingRegistration.map((person) => person.CHAPA).join(', ')}.
          Corrija o vínculo do funcionário ou desmarque a chapa para imprimir os demais.
        </div>
      )}
      {!loading && !error && (
        <div className="print-layout">
          <aside className="print-controls" aria-label="Configuração de impressão">
            <div className="print-modes" role="group" aria-label="Tipo de relatório">
              {(['mensal', 'semanal', 'diario', 'periodo'] as const).map((item) => (
                <button
                  key={item}
                  className={mode === item ? 'selected' : ''}
                  type="button"
                  aria-pressed={mode === item}
                  onClick={() => {
                    setMode(item);
                    if ((item === 'mensal' || item === 'semanal') && format === 'colaborador') setFormat('juntos');
                  }}
                >
                  {modeNames[item]}
                </button>
              ))}
            </div>
            <div className="print-controls-body">
              <SelectList
                label="Seções"
                feminine
                items={sectionItems}
                excluded={excludedSections}
                disabled={blockedSections}
                search={sectionSearch}
                onSearch={setSectionSearch}
                onToggle={toggleSection}
                onAll={(selected) => selectSections(selected ? printableIds : [])}
              />
              <SelectList
                label="Cargos"
                items={roleItems}
                excluded={excludedRoles}
                search={roleSearch}
                onSearch={setRoleSearch}
                onToggle={(key) => toggleSet(setExcludedRoles, key)}
                onAll={(selected) => setExcludedRoles(new Set(selected ? [] : roles))}
              />
              <SelectList
                label="Colaboradores"
                items={personItems}
                excluded={excludedPeople}
                search={personSearch}
                onSearch={setPersonSearch}
                onToggle={(key) => toggleSet(setExcludedPeople, key)}
                onAll={(selected) =>
                  setExcludedPeople(new Set(selected ? [] : personItems.map((item) => item.key)))
                }
              />
              {mode === 'semanal' && (
                <label className="print-filter-group">
                  <strong>Semana</strong>
                  <select value={week} onChange={(event) => setWeek(Number(event.target.value))}>
                    {weeks.map((dates, index) => (
                      <option key={dates[0]} value={index}>
                        {dateLabel(dates[0])} a {dateLabel(dates[dates.length - 1])}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {mode === 'diario' && (
                <label className="print-filter-group">
                  <strong>Dia</strong>
                  <select value={day} onChange={(event) => setDay(event.target.value)}>
                    {allDates.map((date) => (
                      <option key={date} value={date}>
                        {weekday(date)} · {dateLabel(date)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {mode === 'periodo' && (
                <div className="print-date-range">
                  <label className="print-filter-group">
                    <strong>De</strong>
                    <input
                      type="date"
                      min={allDates[0]}
                      max={allDates[allDates.length - 1]}
                      value={from}
                      onChange={(event) => setFrom(event.target.value)}
                    />
                  </label>
                  <label className="print-filter-group">
                    <strong>Até</strong>
                    <input
                      type="date"
                      min={allDates[0]}
                      max={allDates[allDates.length - 1]}
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                    />
                  </label>
                </div>
              )}
              <fieldset className="print-format">
                <legend>Formato</legend>
                {(
                  [
                    ['juntos', 'Colaboradores juntos'],
                    ['cargos', 'Cargos separados'],
                    ...(['mensal', 'semanal'].includes(mode) ? [] : [['colaborador', 'Por colaborador']]),
                  ] as [Format, string][]
                ).map(([value, title]) => (
                  <label key={value} className={format === value ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="print-format"
                      value={value}
                      checked={format === value}
                      onChange={() => setFormat(value)}
                    />
                    {title}
                  </label>
                ))}
              </fieldset>
            </div>
            <div className="print-controls-footer">
              {selectedPeople.length} colaborador(es) · {sheets.length} página(s)
            </div>
          </aside>
          <section className="print-preview" aria-label="Prévia da impressão">
            {!sections.length || !selectedPeople.length || !selectedDates.length ? (
              <div className="empty-state">
                {sections.length && !printableIds.length
                  ? 'Nenhuma seção oficializada. Oficialize a seção antes de imprimir.'
                  : !sectionIds.length && printableIds.length
                    ? 'Selecione ao menos uma seção oficializada para imprimir.'
                    : 'Nenhum dado para imprimir com os filtros selecionados.'}
              </div>
            ) : (
              sheets.map((sheet, index) => (
                <PrintSheet
                  key={`${sheet.title}-${index}`}
                  sheet={sheet}
                  page={index + 1}
                  total={sheets.length}
                  store={lojaId}
                  status={data?.escala.status || ''}
                  user={user}
                  days={daysByPerson}
                />
              ))
            )}
          </section>
        </div>
      )}
    </main>
  );
}
