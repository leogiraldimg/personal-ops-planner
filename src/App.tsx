import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState, Health, PRIORITY_LABELS, Person, Priority, STATUSES, Status, TYPE_LABELS,
  Task, TaskType, Theme, Ticket, emptyState, nowIso, statusLabel, todayStr, uid,
} from './domain/types';
import {
  Filters, allAlerts, applyStatusChange, backlogCoverage, divergences, emptyFilters,
  exportBackup, filterTasks, importBackup, isOpen, isStaleSync, oneOnOneAgenda,
  formatBytes, mergeTicketSnapshots, parseTodoImport, personById, personStats, subthemesOf, taskAlerts, themeById,
  ticketLocalCounts, totalAttachmentBytes,
  themePath, themeScopeIds, unaccompaniedTickets, weeklyReport, ImportedTask,
} from './domain/logic';
import {
  clearBusinessmapOAuth, clearCorporateProxySettings, clearFileHandle, clearLegacyState,
  loadBusinessmapOAuth, loadCorporateProxySettings,
  loadFileHandle, loadLegacyState, saveBusinessmapOAuth, saveCorporateProxySettings,
  saveFileHandle,
} from './infra/db';
import {
  CorporateProxySettings,
  emptyCorporateProxySettings,
  hasCorporateProxySettings,
  isLocalPlannerOrigin,
  maskCorporateProxySettings,
  mergeCorporateProxyDraft,
} from './infra/proxySettings';
import {
  FILE_NAME, PlannerFile, PlannerFileHandle, describeFileError, fileAccessSupported,
  isAbortError, pickExistingFile, pickNewFile, plannerTabLock, queryFilePermission,
  requestFilePermission,
} from './infra/fileStore';
import {
  BUSINESSMAP_TLS_VERIFY_DISABLED_EVENT,
  businessmapTlsVerifyDisabledSeen,
  fetchTicket,
  parseTicketRef,
  searchTickets,
  testBusinessmapConnection,
} from './infra/businessmap';
import TicketDetail from './ui/TicketDetail';

type View = 'dashboard' | 'kanban' | 'hoje' | 'semana' | 'lista' | 'calendario'
  | 'pessoas' | 'temas' | 'aguardando' | 'businessmap' | 'relatorios' | 'dados';
const VIEWS: { id: View; label: string; subtitle: string; mark: string }[] = [
  { id: 'dashboard', label: 'Dashboard', subtitle: 'O panorama do dia, sem ruído.', mark: '01' },
  { id: 'kanban', label: 'Kanban', subtitle: 'Fluxo, bloqueios e limite de WIP em uma tela.', mark: '02' },
  { id: 'hoje', label: 'Hoje', subtitle: 'Prazos, cobranças e o que já está em movimento.', mark: '03' },
  { id: 'semana', label: 'Semana', subtitle: 'Os próximos sete dias em ordem.', mark: '04' },
  { id: 'lista', label: 'Lista', subtitle: 'Todas as tarefas, prontas para comparar.', mark: '05' },
  { id: 'calendario', label: 'Calendário', subtitle: 'Prazos distribuídos pelo mês.', mark: '06' },
  { id: 'aguardando', label: 'Aguardando terceiros', subtitle: 'Follow-ups e dependências que pedem cobrança.', mark: '07' },
  { id: 'pessoas', label: 'Pessoas', subtitle: 'Carga, atrasos e pautas de 1:1.', mark: '08' },
  { id: 'temas', label: 'Temas e subtemas', subtitle: 'A estrutura viva das suas frentes.', mark: '09' },
  { id: 'businessmap', label: 'Businessmap', subtitle: 'Backlog oficial vinculado, somente leitura.', mark: '10' },
  { id: 'relatorios', label: 'Relatórios', subtitle: 'Resumo semanal pronto para compartilhar.', mark: '11' },
  { id: 'dados', label: 'Dados e configurações', subtitle: 'Arquivo SQLite, backups e importações.', mark: '12' },
];

/** Marca original: sol listrado e palmeiras em SVG inline (sem assets externos). */
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="brand-sun" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffe29a" /><stop offset="48%" stopColor="#ff8fb2" />
          <stop offset="100%" stopColor="#e84393" />
        </linearGradient>
        <clipPath id="brand-clip"><rect x="2" y="2" width="60" height="60" rx="16" /></clipPath>
      </defs>
      <g clipPath="url(#brand-clip)">
        <rect width="64" height="64" fill="#172554" />
        <circle cx="32" cy="31" r="17" fill="url(#brand-sun)" />
        <path d="M12 34h40M9 40h46M6 47h52" stroke="#172554" strokeWidth="3" />
        <path d="M8 64c8-8 17-11 26-9 8 2 14 5 22 9Z" fill="#062f3a" />
        <path d="M15 64c1-13 4-22 10-29M25 35c-6-5-12-6-17-3M25 35c-2-7-7-11-13-12M25 35c3-7 9-10 15-9M25 35c7-3 13-2 17 3" fill="none" stroke="#03151f" strokeWidth="3.4" strokeLinecap="round" />
        <path d="M52 64c-1-10-3-17-7-22M45 42c-5-4-10-5-14-3M45 42c3-5 8-7 13-6" fill="none" stroke="#03151f" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  );
}

function SunsetScene() {
  return (
    <svg className="sunset-scene" viewBox="0 0 720 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="gate-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1e1b4b" /><stop offset="42%" stopColor="#6d28d9" />
          <stop offset="72%" stopColor="#db2777" /><stop offset="100%" stopColor="#fb923c" />
        </linearGradient>
        <linearGradient id="gate-sun" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff7ae" /><stop offset="55%" stopColor="#ffb86b" />
          <stop offset="100%" stopColor="#ff4f9a" />
        </linearGradient>
      </defs>
      <rect width="720" height="300" fill="url(#gate-sky)" />
      <circle cx="360" cy="178" r="96" fill="url(#gate-sun)" />
      <path d="M238 184h244M228 202h264M218 222h284M205 246h310" stroke="#3b0764" strokeWidth="7" opacity=".72" />
      <path d="M0 252h720v48H0Z" fill="#082f3a" />
      <path d="M0 252h720M70 300l150-48M220 300l90-48M360 300v-48M500 300l-90-48M650 300l-150-48M0 272h720M0 288h720" stroke="#22d3ee" strokeWidth="1.4" opacity=".5" />
      <g fill="none" stroke="#020617" strokeLinecap="round">
        <path d="M92 300c4-70 15-118 38-151M130 149c-28-22-58-25-86-12M130 149c-10-32-34-52-64-56M130 149c14-30 42-45 74-42M130 149c32-14 62-10 84 10M130 149c28 2 48 16 58 38" strokeWidth="10" />
        <path d="M638 300c-4-58-13-98-32-126M606 174c-24-18-50-21-74-10M606 174c12-26 36-39 64-36M606 174c27-12 53-8 72 9" strokeWidth="9" />
      </g>
    </svg>
  );
}

const newTask = (patch: Partial<Task> = {}): Task => {
  const at = nowIso();
  return {
    id: uid(), title: '', description: '', nextStep: '', type: 'propria', status: 'triagem',
    priority: 'media', ownerId: null, stakeholderIds: [], themeId: null, dueDate: '',
    checkInDate: '', blockedReason: '', checklist: [], notes: '', links: [],
    recurrence: 'nenhuma', recurrenceInterval: 1, ticketIds: [],
    history: [{ at, text: 'Tarefa criada.' }], createdAt: at, updatedAt: at, completedAt: null,
    ...patch,
  };
};
const newTheme = (parentId: string | null, order: number): Theme => {
  const at = nowIso();
  return {
    id: uid(), name: '', parentId, description: '', color: '#2563eb', ownerId: null,
    stakeholderIds: [], health: 'verde', milestones: '', risks: '', decisions: '',
    archived: false, order, createdAt: at, updatedAt: at,
  };
};
const newPerson = (): Person => {
  const at = nowIso();
  return { id: uid(), name: '', email: '', role: '', notes: '', archived: false, createdAt: at, updatedAt: at };
};
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
function download(name: string, text: string, type = 'application/json') {
  downloadBytes(name, new TextEncoder().encode(text), type);
}
function downloadBytes(name: string, bytes: Uint8Array, type = 'application/vnd.sqlite3') {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
const fmtTime = (d: Date) => d.toLocaleTimeString('pt-BR', { hour12: false });

type FilePhase = 'checking' | 'needs-file' | 'needs-permission' | 'opening' | 'ready' | 'locked' | 'error';
type SaveStatus =
  | { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: Date }
  | { kind: 'error'; message: string } | { kind: 'manual' };
const fmtDate = (d: string) => (d ? d.split('-').reverse().join('/') : '—');

export default function App() {
  const [state, setState] = useState<AppState>(emptyState);
  const [phase, setPhase] = useState<FilePhase>('checking');
  const [fileError, setFileError] = useState('');
  const [legacy, setLegacy] = useState<AppState | null>(null);
  const [migrateLegacy, setMigrateLegacy] = useState(true);
  const [pendingHandle, setPendingHandle] = useState<PlannerFileHandle | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ kind: 'idle' });
  const plannerRef = useRef<PlannerFile | null>(null);
  const suppressSaveRef = useRef(true);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [view, setView] = useState<View>('dashboard');
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [quick, setQuick] = useState('');
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [editingTheme, setEditingTheme] = useState<Theme | null>(null);
  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [detailTicketId, setDetailTicketId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const saveTimer = useRef<number | undefined>(undefined);

  const persist = (next: AppState) => {
    const planner = plannerRef.current;
    if (!planner) return;
    if (planner.manual) { setSaveStatus({ kind: 'manual' }); return; }
    setSaveStatus({ kind: 'saving' });
    planner.save(next)
      .then(() => setSaveStatus({ kind: 'saved', at: new Date() }))
      .catch((err: unknown) => setSaveStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : describeFileError(err),
      }));
  };

  const startSession = async (
    handle: PlannerFileHandle | null,
    initialState?: AppState,
    bytes?: Uint8Array,
  ) => {
    setPhase('opening');
    setFileError('');
    const planner = new PlannerFile(handle, (at) => setSaveStatus({ kind: 'saved', at }));
    try {
      const opened = bytes
        ? await planner.openFromBytes(bytes)
        : await planner.open(initialState);
      plannerRef.current = planner;
      suppressSaveRef.current = true;
      setState(opened.state);
      setPhase('ready');
      setSaveStatus(handle ? { kind: 'saved', at: new Date() } : { kind: 'manual' });
      if (handle) {
        await saveFileHandle(handle as unknown as FileSystemFileHandle).catch(() => undefined);
      }
      if (initialState && legacy && handle) {
        // Migração confirmada no arquivo: só agora o legado do navegador é removido.
        // No modo manual o legado é mantido até o usuário baixar o .sqlite.
        await clearLegacyState().catch(() => undefined);
        setLegacy(null);
      }
    } catch (err) {
      setPhase('error');
      setFileError(err instanceof Error ? err.message : describeFileError(err));
    }
  };

  const openWithHandle = async (handle: PlannerFileHandle) => {
    // Se há legado e o usuário quer migrar, confirma antes de sobrescrever arquivo com dados.
    if (legacy && migrateLegacy) {
      try {
        const probe = new PlannerFile(handle);
        const opened = await probe.open();
        if (opened.hadData && !window.confirm(
          `O arquivo ${handle.name} já tem dados do planner. Sobrescrever com os dados migrados do navegador?`,
        )) {
          await startSession(handle);
          return;
        }
      } catch (err) {
        setPhase('error');
        setFileError(err instanceof Error ? err.message : describeFileError(err));
        return;
      }
      await startSession(handle, legacy);
      return;
    }
    await startSession(handle);
  };

  const chooseFile = async (create: boolean) => {
    try {
      const handle = create ? await pickNewFile() : await pickExistingFile();
      const permission = await requestFilePermission(handle);
      if (permission !== 'granted') {
        setPendingHandle(handle);
        setPhase('needs-permission');
        return;
      }
      await openWithHandle(handle);
    } catch (err) {
      if (isAbortError(err)) return;
      setPhase('error');
      setFileError(err instanceof Error ? err.message : describeFileError(err));
    }
  };

  const reconnect = async () => {
    if (!pendingHandle) { setPhase('needs-file'); return; }
    try {
      const permission = await requestFilePermission(pendingHandle);
      if (permission !== 'granted') {
        setFileError('Permissão negada. Autorize o acesso ao arquivo para continuar.');
        return;
      }
      await openWithHandle(pendingHandle);
    } catch (err) {
      setPhase('error');
      setFileError(err instanceof Error ? err.message : describeFileError(err));
    }
  };

  const forgetFile = async () => {
    await clearFileHandle().catch(() => undefined);
    setPendingHandle(null);
    setFileError('');
    setPhase('needs-file');
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Uma aba por vez sobre o mesmo arquivo. A aquisição é idempotente na
      // própria aba para o StrictMode/HMR não gerar falso "outra aba".
      const acquired = await plannerTabLock.acquire();
      if (!acquired) {
        if (!cancelled) setPhase('locked');
        // Se a outra aba fechar, esta assume automaticamente.
        const released = await plannerTabLock.wait();
        if (released && !cancelled) window.location.reload();
        return;
      }
      if (cancelled) return;
      const [legacyState, handle] = await Promise.all([
        loadLegacyState(),
        loadFileHandle().catch(() => null),
      ]);
      if (cancelled) return;
      setLegacy(legacyState);
      if (!handle) { setPhase('needs-file'); return; }
      const plannerHandle = handle as unknown as PlannerFileHandle;
      setPendingHandle(plannerHandle);
      const permission = await queryFilePermission(plannerHandle);
      if (cancelled) return;
      if (permission === 'granted') {
        // Reabertura automática só quando já há arquivo válido; migração pede gesto.
        if (legacyState) { setPhase('needs-permission'); return; }
        await startSession(plannerHandle);
      } else {
        setPhase('needs-permission');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== 'ready') return;
    if (suppressSaveRef.current) { suppressSaveRef.current = false; return; }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => persist(state), 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, phase]);

  useEffect(() => {
    const flush = () => {
      if (phase !== 'ready' || suppressSaveRef.current) return;
      window.clearTimeout(saveTimer.current);
      persist(stateRef.current);
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', flush);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const filtered = useMemo(() => filterTasks(state, filters), [state, filters]);
  const open = state.tasks.filter(isOpen);
  const alerts = useMemo(() => allAlerts(state), [state]);
  const say = (msg: string) => { setNotice(msg); window.setTimeout(() => setNotice(''), 4500); };

  const upsertTask = (task: Task) => {
    setState((s) => {
      const exists = s.tasks.some((t) => t.id === task.id);
      const withTask = exists
        ? { ...s, tasks: s.tasks.map((t) => (t.id === task.id ? { ...task, status: t.status } : t)) }
        : { ...s, tasks: [...s.tasks, { ...task, status: 'triagem' as Status }] };
      return applyStatusChange(withTask, task.id, task.status);
    });
    setEditingTask(null); say('Tarefa salva.');
  };
  const moveTask = (id: string, status: Status) => setState((s) => applyStatusChange(s, id, status));
  const deleteTask = (id: string) => {
    setState((s) => ({ ...s, tasks: s.tasks.filter((t) => t.id !== id) }));
    setEditingTask(null); say('Tarefa excluída.');
  };
  const upsertTheme = (theme: Theme) => {
    setState((s) => ({
      ...s,
      themes: s.themes.some((t) => t.id === theme.id)
        ? s.themes.map((t) => (t.id === theme.id ? theme : t))
        : [...s.themes, theme],
    }));
    setEditingTheme(null); say('Tema salvo.');
  };
  const upsertPerson = (person: Person) => {
    setState((s) => ({
      ...s,
      people: s.people.some((p) => p.id === person.id)
        ? s.people.map((p) => (p.id === person.id ? person : p))
        : [...s.people, person],
    }));
    setEditingPerson(null); say('Pessoa salva.');
  };
  const quickCapture = () => {
    const title = quick.trim();
    if (!title) return;
    setState((s) => ({ ...s, tasks: [...s.tasks, newTask({ title })] }));
    setQuick(''); say('Capturado na Triagem (sem tema).');
  };

  if (phase !== 'ready') {
    return (
      <FileGate
        phase={phase}
        error={fileError}
        legacy={legacy}
        migrateLegacy={migrateLegacy}
        setMigrateLegacy={setMigrateLegacy}
        pendingName={pendingHandle?.name}
        supported={fileAccessSupported()}
        chooseFile={chooseFile}
        reconnect={reconnect}
        forgetFile={forgetFile}
        manualNew={() => void startSession(null, legacy && migrateLegacy ? legacy : undefined)}
        manualOpen={(bytes) => void startSession(null, undefined, bytes)}
      />
    );
  }

  const planner = plannerRef.current;
  const currentView = VIEWS.find((v) => v.id === view);
  const saveStateClass = planner?.manual ? 'manual' : saveStatus.kind;
  const saveLabel = planner?.manual
    ? 'Modo manual: baixe o .sqlite para persistir'
    : saveStatus.kind === 'saving' ? 'Salvando no arquivo…'
      : saveStatus.kind === 'saved' ? `Salvo às ${fmtTime(saveStatus.at)}`
        : saveStatus.kind === 'error' ? `Erro ao salvar: ${saveStatus.message}`
          : 'Arquivo conectado';

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand"><BrandMark /><span>Personal Ops Planner<small>Local-first · sem backend</small></span></div>
        <nav className="nav" aria-label="Visões">
          {VIEWS.map((v) => (
            <button key={v.id} className={view === v.id ? 'active' : ''}
              aria-current={view === v.id ? 'page' : undefined} onClick={() => setView(v.id)}>
              <span className="nav-mark" aria-hidden="true">{v.mark}</span><span>{v.label}</span>
            </button>
          ))}
        </nav>
        <div className={`file-status ${saveStateClass}`} role="status" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>
            <b>{planner?.manual ? 'Modo manual' : saveLabel}</b>
            <small>{planner?.manual
              ? 'Baixe o .sqlite em Dados para não perder alterações.'
              : planner?.fileName}</small>
          </span>
        </div>
      </aside>
      <main>
        <div className="topbar">
          <div className="page-heading">
            <span className="eyebrow">Personal Ops · {currentView?.mark}</span>
            <h1>{currentView?.label}</h1>
            <p>{currentView?.subtitle}</p>
          </div>
          <form className="quick" onSubmit={(e) => { e.preventDefault(); quickCapture(); }}>
            <label className="quick-label" htmlFor="quick-capture">Captura rápida</label>
            <input id="quick-capture" aria-label="Captura rápida" placeholder="Digite uma tarefa e pressione Enter"
              value={quick} onChange={(e) => setQuick(e.target.value)} />
            <kbd aria-hidden="true">Enter</kbd>
            <button className="btn warn" type="submit">Capturar</button>
          </form>
          <button className="btn new-task" onClick={() => setEditingTask(newTask())}>+ Nova tarefa</button>
        </div>
        {notice && (
          <div className="banner info notice" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="Fechar aviso" onClick={() => setNotice('')}>×</button>
          </div>
        )}
        {['kanban', 'hoje', 'semana', 'lista', 'calendario', 'aguardando'].includes(view) && (
          <FilterBar state={state} filters={filters} setFilters={setFilters} count={filtered.length} />
        )}
        {view === 'dashboard' && <Dashboard state={state} alerts={alerts.length} go={setView} openTask={setEditingTask} />}
        {view === 'kanban' && <Kanban state={state} tasks={filtered} move={moveTask} openTask={setEditingTask} />}
        {view === 'hoje' && <Today state={state} tasks={filtered} openTask={setEditingTask} />}
        {view === 'semana' && <Week state={state} tasks={filtered} openTask={setEditingTask} />}
        {view === 'lista' && <TaskTable state={state} tasks={filtered} openTask={setEditingTask} />}
        {view === 'calendario' && <Calendar state={state} tasks={filtered} openTask={setEditingTask} />}
        {view === 'aguardando' && (
          <TaskTable state={state} openTask={setEditingTask}
            tasks={filtered.filter((t) => isOpen(t) && (t.status === 'aguardando' || (t.checkInDate && t.checkInDate < todayStr())))} />
        )}
        {view === 'pessoas' && (
          <People state={state} edit={setEditingPerson} openTask={setEditingTask} say={say} />
        )}
        {view === 'temas' && (
          <Themes state={state} edit={setEditingTheme} setState={setState} go={setView} setFilters={setFilters} />
        )}
        {view === 'businessmap' && (
          <Businessmap state={state} setState={setState} say={say} editTask={setEditingTask} openTicket={setDetailTicketId} />
        )}
        {view === 'relatorios' && <Reports state={state} say={say} />}
        {view === 'dados' && (
          <DataView
            state={state} setState={setState} say={say}
            fileName={planner?.fileName ?? FILE_NAME}
            manual={planner?.manual ?? true}
            saveLabel={saveLabel}
            exportSqlite={() => {
              if (!planner) return;
              downloadBytes(planner.fileName, planner.exportBytes(state));
              say('Arquivo .sqlite baixado.');
            }}
            importSqlite={async (bytes) => {
              if (!planner) return;
              const opened = await planner.openFromBytes(bytes);
              suppressSaveRef.current = true;
              setState(opened.state);
              await planner.replaceAndSave(opened.state);
              setSaveStatus(planner.manual ? { kind: 'manual' } : { kind: 'saved', at: new Date() });
              say('Arquivo .sqlite importado e gravado.');
            }}
          />
        )}
      </main>
      {editingTask && (
        <TaskForm state={state} initial={editingTask} close={() => setEditingTask(null)}
          save={upsertTask} remove={deleteTask} openTicket={setDetailTicketId} />
      )}
      {detailTicketId && (
        <TicketDetail state={state} setState={setState} ticketId={detailTicketId}
          close={() => setDetailTicketId(null)} say={say} />
      )}
      {editingTheme && (
        <ThemeForm state={state} initial={editingTheme} close={() => setEditingTheme(null)}
          save={upsertTheme} setState={setState} say={say} />
      )}
      {editingPerson && (
        <PersonForm initial={editingPerson} close={() => setEditingPerson(null)} save={upsertPerson} />
      )}
    </div>
  );
}

function FileGate(props: {
  phase: FilePhase; error: string; legacy: AppState | null;
  migrateLegacy: boolean; setMigrateLegacy: (v: boolean) => void;
  pendingName?: string; supported: boolean;
  chooseFile: (create: boolean) => Promise<void>;
  reconnect: () => Promise<void>; forgetFile: () => Promise<void>;
  manualNew: () => void; manualOpen: (bytes: Uint8Array) => void;
}) {
  const legacyCount = props.legacy
    ? props.legacy.tasks.length + props.legacy.themes.length + props.legacy.people.length
    : 0;
  return (
    <main className="gate">
      <SunsetScene />
      <section className="card gate-card">
        <div className="brand gate-brand">
          <BrandMark /><span>Personal Ops Planner<small>SQLite em arquivo no disco</small></span>
        </div>
        <p className="gate-kicker">Seu arquivo. Seu ritmo. Nenhuma nuvem no caminho.</p>
        {props.phase === 'checking' && <p>Abrindo seu arquivo de dados…</p>}
        {props.phase === 'opening' && <p>Abrindo o arquivo e carregando o banco SQLite…</p>}
        {props.phase === 'locked' && (
          <>
            <p><b>O planner já está aberto em outra aba.</b></p>
            <p className="muted">Para não gravar o mesmo arquivo de dois lugares ao mesmo tempo,
              feche a outra aba; esta página continuará automaticamente.</p>
            <div className="actions"><button className="btn" onClick={() => window.location.reload()}>Recarregar</button></div>
          </>
        )}
        {(props.phase === 'needs-file' || props.phase === 'needs-permission' || props.phase === 'error') && (
          <>
            <p>Seus dados vivem num arquivo <b>{FILE_NAME}</b> no seu disco — não no navegador.
              {props.phase === 'needs-permission' && props.pendingName
                ? <> Reconecte <b>{props.pendingName}</b> para continuar de onde parou.</>
                : ' Crie um arquivo novo ou abra um existente para começar.'}</p>
            {props.error && <div className="banner danger" role="alert">{props.error}</div>}
            {props.legacy && (
              <label className="checkrow" style={{ margin: '12px 0' }}>
                <input type="checkbox" checked={props.migrateLegacy}
                  onChange={(e) => props.setMigrateLegacy(e.target.checked)} />
                Migrar os dados atuais salvos no navegador ({legacyCount} registro(s)) para o arquivo SQLite.
                O legado só é apagado depois da gravação confirmada.
              </label>
            )}
            {props.supported ? (
              <div className="actions">
                {props.phase === 'needs-permission' && props.pendingName && (
                  <button className="btn warn" onClick={() => void props.reconnect()}>
                    Reconectar {props.pendingName}</button>
                )}
                <button className="btn" onClick={() => void props.chooseFile(true)}>Criar novo arquivo…</button>
                <button className="btn secondary" onClick={() => void props.chooseFile(false)}>Abrir arquivo existente…</button>
                {props.pendingName && (
                  <button className="btn danger" onClick={() => void props.forgetFile()}>Esquecer arquivo salvo</button>
                )}
              </div>
            ) : (
              <>
                <div className="banner danger" role="alert">
                  Este navegador não suporta salvamento automático em arquivo no disco.
                  Use <b>Chrome ou Edge</b> para persistência automática. Aqui, você pode abrir um
                  .sqlite e baixar o arquivo manualmente a cada alteração importante —
                  sem baixar, as alterações se perdem ao fechar a aba.
                </div>
                <div className="actions">
                  <label className="btn secondary" style={{ cursor: 'pointer' }}>Abrir .sqlite…
                    <input type="file" accept=".sqlite,.db,application/vnd.sqlite3" hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void file.arrayBuffer().then((buf) => props.manualOpen(new Uint8Array(buf)));
                      }} />
                  </label>
                  <button className="btn" onClick={props.manualNew}>Começar novo (manual)</button>
                </div>
              </>
            )}
            <p className="muted">Dica: guarde o arquivo numa pasta sincronizada ou com backup
              (por exemplo, Documentos ou OneDrive). As credenciais OAuth do Businessmap nunca entram no arquivo.</p>
          </>
        )}
      </section>
    </main>
  );
}

function FilterBar({ state, filters, setFilters, count }: {
  state: AppState; filters: Filters; setFilters: (f: Filters) => void; count: number;
}) {
  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });
  const roots = state.themes.filter((t) => !t.parentId && !t.archived);
  const hasFilters = Object.values(filters).some(Boolean);
  return (
    <div className="filters" role="search">
      <div className="filters-heading">
        <b>Refinar visão</b><span>{count} tarefa(s)</span>
        {hasFilters && <button type="button" onClick={() => setFilters(emptyFilters)}>Limpar filtros</button>}
      </div>
      <input aria-label="Buscar" placeholder={`Buscar (${count} tarefas)`} value={filters.query}
        onChange={(e) => set({ query: e.target.value })} />
      <select aria-label="Tema" value={filters.themeId} onChange={(e) => set({ themeId: e.target.value })}>
        <option value="">Todos os temas</option><option value="sem-tema">Sem tema</option>
        {roots.map((t) => (
          <optgroup key={t.id} label={t.name}>
            <option value={t.id}>{t.name} (com subtemas)</option>
            {subthemesOf(state, t.id).filter((x) => !x.archived).map((sub) => (
              <option key={sub.id} value={sub.id}>› {sub.name}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <select aria-label="Pessoa" value={filters.personId} onChange={(e) => set({ personId: e.target.value })}>
        <option value="">Todas as pessoas</option>
        {state.people.filter((p) => !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select aria-label="Status" value={filters.status} onChange={(e) => set({ status: e.target.value })}>
        <option value="">Todos os status</option>
        {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
      <select aria-label="Tipo" value={filters.type} onChange={(e) => set({ type: e.target.value })}>
        <option value="">Todos os tipos</option>
        {Object.entries(TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <select aria-label="Prioridade" value={filters.priority} onChange={(e) => set({ priority: e.target.value })}>
        <option value="">Todas as prioridades</option>
        {Object.entries(PRIORITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <select aria-label="Ticket Businessmap" value={filters.ticket} onChange={(e) => set({ ticket: e.target.value })}>
        <option value="">Com/sem ticket</option><option value="com">Com ticket</option><option value="sem">Sem ticket</option>
      </select>
    </div>
  );
}

function TaskCard({ state, task, openTask, move }: {
  state: AppState; task: Task; openTask: (t: Task) => void; move?: (id: string, s: Status) => void;
}) {
  const alerts = taskAlerts(task, state.settings.staleDays);
  const theme = themeById(state, task.themeId);
  return (
    <article className={`task priority-${task.priority} status-${task.status}`} draggable={!!move}
      style={{ borderLeftColor: theme?.color ?? '#7c3aed' }}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
        e.currentTarget.classList.add('dragging');
      }}
      onDragEnd={(e) => e.currentTarget.classList.remove('dragging')}>
      <div className="title">
        <button className="task-title" onClick={() => openTask(task)}>{task.title}</button>
      </div>
      <div className="task-meta">{themePath(state, task.themeId)}
        {task.ownerId ? ` · ${personById(state, task.ownerId)?.name ?? ''}` : ''}
        {task.dueDate ? ` · prazo ${fmtDate(task.dueDate)}` : ''}</div>
      {task.nextStep && <div className="next-step"><span>Próximo passo</span>{task.nextStep}</div>}
      {task.status === 'bloqueado' && task.blockedReason && (
        <div className="blocked-reason"><span>Bloqueio</span>{task.blockedReason}</div>
      )}
      <div className="badges">
        <span className="badge">{TYPE_LABELS[task.type]}</span>
        <span className={`badge priority-badge ${task.priority === 'critica' ? 'danger' : task.priority === 'alta' ? 'warn' : ''}`}>
          {task.priority === 'critica' ? '◆ ' : task.priority === 'alta' ? '▲ ' : ''}{PRIORITY_LABELS[task.priority]}
        </span>
        {task.ticketIds.map((id) => <span key={id} className="badge ok">BM #{id}</span>)}
        {task.recurrence !== 'nenhuma' && <span className="badge">↻ {task.recurrence}</span>}
        {alerts.map((a) => <span key={a.kind} className="badge danger">{a.label}</span>)}
      </div>
      {move && (
        <select aria-label={`Mover ${task.title} para`} value={task.status}
          onChange={(e) => move(task.id, e.target.value as Status)}>
          {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      )}
    </article>
  );
}

function Dashboard({ state, alerts, go, openTask }: {
  state: AppState; alerts: number; go: (v: View) => void; openTask: (t: Task) => void;
}) {
  const today = todayStr();
  const open = state.tasks.filter(isOpen);
  const cov = backlogCoverage(state);
  const kpis = [
    { label: 'Tarefas abertas', value: open.length },
    { label: 'Atrasadas', value: open.filter((t) => t.dueDate && t.dueDate < today).length, alert: true },
    { label: 'Bloqueadas', value: open.filter((t) => t.status === 'bloqueado').length, alert: true },
    { label: 'Decisões pendentes', value: open.filter((t) => t.type === 'decisao' || t.status === 'revisao').length },
    { label: 'Follow-ups vencidos', value: open.filter((t) => t.checkInDate && t.checkInDate < today).length, alert: true },
    { label: 'Alertas ativos', value: alerts, alert: alerts > 0 },
    { label: 'Sem tema', value: open.filter((t) => !t.themeId).length },
    { label: 'Cobertura Businessmap', value: `${cov.percent}%` },
  ];
  const alertTasks = open.filter((t) => taskAlerts(t, state.settings.staleDays).length > 0);
  return (
    <>
      {state.themes.length === 0 && (
        <div className="empty" style={{ marginBottom: 14 }}>
          <b>Comece criando seus temas</b>
          Nenhum tema foi pré-cadastrado, como você pediu. Crie temas e subtemas do seu jeito —
          ou capture tarefas sem tema e classifique depois.
          <div className="actions" style={{ justifyContent: 'center' }}>
            <button className="btn" onClick={() => go('temas')}>Criar primeiro tema</button>
          </div>
        </div>
      )}
      <div className="grid" style={{ marginBottom: 14 }}>
        {kpis.map((k) => (
          <div key={k.label} className={`kpi ${k.alert && Number(k.value) > 0 ? 'alert' : ''}`}>
            <b>{k.value}</b><span>{k.label}</span>
          </div>
        ))}
      </div>
      <section className="card"><h2>Saúde dos temas</h2>
        {state.themes.filter((t) => !t.parentId && !t.archived).length === 0
          ? <p className="muted">Sem temas ativos.</p>
          : state.themes.filter((t) => !t.parentId && !t.archived).map((theme) => {
            const scope = themeScopeIds(state, theme.id);
            const tasks = open.filter((t) => t.themeId && scope.includes(t.themeId));
            return (
              <p className="health-row" key={theme.id}><span className="dot" style={{ background: theme.color }} />
                <b>{theme.name}</b> — <span className={`health-${theme.health}`}>● {theme.health}</span>
                {' '}· {tasks.length} abertas · {tasks.filter((t) => t.dueDate && t.dueDate < today).length} atrasadas
                {' '}· {tasks.filter((t) => t.status === 'bloqueado').length} bloqueadas</p>
            );
          })}
      </section>
      <section className="card"><h2>Precisa de atenção</h2>
        {alertTasks.length === 0 ? <p className="muted">Nenhum alerta ativo. Horizonte limpo.</p>
          : alertTasks.slice(0, 20).map((t) => <TaskCard key={t.id} state={state} task={t} openTask={openTask} />)}
      </section>
    </>
  );
}

function Kanban({ state, tasks, move, openTask }: {
  state: AppState; tasks: Task[]; move: (id: string, s: Status) => void; openTask: (t: Task) => void;
}) {
  const [over, setOver] = useState<Status | null>(null);
  const inProgress = tasks.filter((t) => t.status === 'em-andamento').length;
  return (
    <>
      {inProgress > state.settings.wipLimit && (
        <div className="banner danger">⚠ WIP excedido: {inProgress} tarefas em andamento (limite {state.settings.wipLimit}).</div>
      )}
      <div className="kanban">
        {STATUSES.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.id);
          const exceeded = col.id === 'em-andamento' && colTasks.length > state.settings.wipLimit;
          return (
            <section key={col.id} className={`column ${over === col.id ? 'over' : ''}`}
              aria-label={col.label}
              onDragOver={(e) => { e.preventDefault(); setOver(col.id); }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => { e.preventDefault(); setOver(null); move(e.dataTransfer.getData('text/plain'), col.id); }}>
              <h3>{col.label}<span className={`wip ${exceeded ? 'exceeded' : ''}`}>
                {colTasks.length}{col.id === 'em-andamento' ? `/${state.settings.wipLimit}` : ''}</span></h3>
              {colTasks.map((t) => <TaskCard key={t.id} state={state} task={t} openTask={openTask} move={move} />)}
              {colTasks.length === 0 && <p className="column-empty">Nenhuma tarefa aqui.<span>Solte um card nesta coluna.</span></p>}
            </section>
          );
        })}
      </div>
      <p className="muted">Arraste os cards ou use o seletor de status em cada card (teclado).</p>
    </>
  );
}

function Today({ state, tasks, openTask }: { state: AppState; tasks: Task[]; openTask: (t: Task) => void }) {
  const today = todayStr();
  const due = tasks.filter((t) => isOpen(t) && t.dueDate && t.dueDate <= today);
  const checkins = tasks.filter((t) => isOpen(t) && t.checkInDate && t.checkInDate <= today);
  const doing = tasks.filter((t) => t.status === 'em-andamento');
  const Section = ({ title, list }: { title: string; list: Task[] }) => (
    <section className="card"><h2>{title} ({list.length})</h2>
      {list.length ? list.map((t) => <TaskCard key={t.id} state={state} task={t} openTask={openTask} />)
        : <p className="muted">Nada aqui.</p>}</section>
  );
  return <><Section title="Prazos de hoje e vencidos" list={due} />
    <Section title="Check-ins/cobranças de hoje e vencidos" list={checkins} />
    <Section title="Em andamento" list={doing} /></>;
}

function Week({ state, tasks, openTask }: { state: AppState; tasks: Task[]; openTask: (t: Task) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() + i);
    return todayStr(d);
  });
  return <>{days.map((day) => {
    const list = tasks.filter((t) => isOpen(t) && (t.dueDate === day || t.checkInDate === day));
    return (
      <section key={day} className="card"><h2>{fmtDate(day)}{day === todayStr() ? ' (hoje)' : ''} — {list.length}</h2>
        {list.length ? list.map((t) => <TaskCard key={t.id} state={state} task={t} openTask={openTask} />)
          : <p className="muted">Sem prazos ou check-ins.</p>}</section>
    );
  })}</>;
}

function TaskTable({ state, tasks, openTask }: { state: AppState; tasks: Task[]; openTask: (t: Task) => void }) {
  if (!tasks.length) return <div className="empty"><b>Nenhuma tarefa</b>Ajuste os filtros ou capture uma tarefa.</div>;
  return (
    <div className="card" style={{ overflowX: 'auto' }}>
      <table><thead><tr>
        <th>Tarefa</th><th>Status</th><th>Tema</th><th>Responsável</th><th>Prazo</th><th>Check-in</th><th>Tickets</th>
      </tr></thead><tbody>
        {tasks.map((t) => (
          <tr key={t.id} className="clickable" onClick={() => openTask(t)} tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') openTask(t); }}>
            <td><b>{t.title}</b>{t.nextStep && <div className="muted">Próximo: {t.nextStep}</div>}
              <div className="badges"><span className={`badge ${t.priority === 'critica' ? 'danger' : t.priority === 'alta' ? 'warn' : ''}`}>{PRIORITY_LABELS[t.priority]}</span></div></td>
            <td><span className="badge status-badge">{statusLabel(t.status)}</span></td><td>{themePath(state, t.themeId)}</td>
            <td>{personById(state, t.ownerId)?.name ?? '—'}</td>
            <td>{fmtDate(t.dueDate)}</td><td>{fmtDate(t.checkInDate)}</td>
            <td>{t.ticketIds.map((id) => `#${id}`).join(', ') || '—'}</td>
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}

function Calendar({ state, tasks, openTask }: { state: AppState; tasks: Task[]; openTask: (t: Task) => void }) {
  const [offset, setOffset] = useState(0);
  const base = new Date(); base.setDate(1); base.setMonth(base.getMonth() + offset);
  const year = base.getFullYear(), month = base.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: firstDow }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => todayStr(new Date(year, month, i + 1))),
  ];
  return (
    <section className="card">
      <div className="row"><h2 style={{ margin: 0 }}>
        {base.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</h2>
        <span className="spacer" />
        <button className="btn secondary small" onClick={() => setOffset(offset - 1)}>← Mês anterior</button>
        <button className="btn secondary small" onClick={() => setOffset(0)}>Hoje</button>
        <button className="btn secondary small" onClick={() => setOffset(offset + 1)}>Próximo mês →</button>
      </div>
      <div className="calendar-weekdays" aria-hidden="true">
        {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => <span key={d}>{d}</span>)}
      </div>
      <div className="calendar">
        {cells.map((day, i) => (
          <div key={i} className={`cal-day ${day === todayStr() ? 'today' : ''} ${day ? '' : 'outside'}`}>
            {day && <><span className="d">{Number(day.slice(8))}</span>
              {tasks.filter((t) => t.dueDate === day).map((t) => (
                <button key={t.id} onClick={() => openTask(t)} title={t.title}>
                  {t.status === 'concluido' ? '✓ ' : ''}{t.title}</button>
              ))}</>}
          </div>
        ))}
      </div>
      <p className="muted">Mostra tarefas pela data de prazo. {state.tasks.filter((t) => !t.dueDate).length} tarefas sem prazo não aparecem aqui.</p>
    </section>
  );
}

function People({ state, edit, openTask, say }: {
  state: AppState; edit: (p: Person) => void; openTask: (t: Task) => void; say: (m: string) => void;
}) {
  const [agendaFor, setAgendaFor] = useState<string>('');
  const [showArchived, setShowArchived] = useState(false);
  const people = state.people.filter((p) => showArchived || !p.archived);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn" onClick={() => edit(newPerson())}>Nova pessoa</button>
        <label className="checkrow"><input type="checkbox" checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)} /> Mostrar arquivadas</label>
      </div>
      {people.length === 0 && <div className="empty"><b>Nenhuma pessoa cadastrada</b>
        Cadastre pessoas do time e stakeholders para acompanhar carga e pautas de 1:1.</div>}
      <div className="grid">
        {people.map((p) => {
          const st = personStats(state, p.id);
          return (
            <section key={p.id} className="card">
              <h2>{p.name}{p.archived ? ' (arquivada)' : ''}</h2>
              <p className="muted">{p.role}{p.email ? ` · ${p.email}` : ''}</p>
              <div className="person-stats" aria-label={`Resumo de ${p.name}`}>
                <span><b>{st.open}</b> abertas</span><span><b>{st.overdue}</b> atrasadas</span>
                <span><b>{st.blocked}</b> bloqueadas</span><span><b>{st.stale}</b> sem atualização</span>
              </div>
              <div className="actions">
                <button className="btn secondary small" onClick={() => edit(p)}>Editar</button>
                <button className="btn secondary small" onClick={() => setAgendaFor(agendaFor === p.id ? '' : p.id)}>Pauta de 1:1</button>
              </div>
              {agendaFor === p.id && (
                <>
                  <pre className="report">{oneOnOneAgenda(state, p.id)}</pre>
                  <button className="btn small" onClick={() => void copyText(oneOnOneAgenda(state, p.id)).then((ok) => say(ok ? 'Pauta copiada.' : 'Não foi possível copiar.'))}>
                    Copiar pauta</button>
                  {st.tasks.filter(isOpen).map((t) => <TaskCard key={t.id} state={state} task={t} openTask={openTask} />)}
                </>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

function Themes({ state, edit, setState, go, setFilters }: {
  state: AppState; edit: (t: Theme) => void;
  setState: (fn: (s: AppState) => AppState) => void;
  go: (v: View) => void; setFilters: (f: Filters) => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const roots = state.themes.filter((t) => !t.parentId && (showArchived || !t.archived))
    .sort((a, b) => a.order - b.order);
  const reorder = (theme: Theme, dir: -1 | 1) => setState((s) => {
    const siblings = s.themes.filter((t) => t.parentId === theme.parentId).sort((a, b) => a.order - b.order);
    const idx = siblings.findIndex((t) => t.id === theme.id);
    const other = siblings[idx + dir];
    if (!other) return s;
    return {
      ...s, themes: s.themes.map((t) =>
        t.id === theme.id ? { ...t, order: other.order } : t.id === other.id ? { ...t, order: theme.order } : t),
    };
  });
  const toggleArchive = (theme: Theme) => setState((s) => ({
    ...s, themes: s.themes.map((t) => (t.id === theme.id ? { ...t, archived: !t.archived, updatedAt: nowIso() } : t)),
  }));
  const Row = ({ theme, depth }: { theme: Theme; depth: number }) => {
    const scope = themeScopeIds(state, theme.id);
    const count = state.tasks.filter((t) => isOpen(t) && t.themeId && scope.includes(t.themeId)).length;
    return (
      <li>
        <div className="row">
          <span className="dot" style={{ background: theme.color }} />
          <b>{theme.name}</b>
          <span className={`health-${theme.health}`}>● {theme.health}</span>
          {theme.archived && <span className="badge warn">arquivado</span>}
          <span className="muted">{count} tarefas abertas{depth === 0 ? ' (com subtemas)' : ''}</span>
          <span className="spacer" />
          <button className="btn secondary small" aria-label={`Mover ${theme.name} para cima`} onClick={() => reorder(theme, -1)}>↑</button>
          <button className="btn secondary small" aria-label={`Mover ${theme.name} para baixo`} onClick={() => reorder(theme, 1)}>↓</button>
          <button className="btn secondary small" onClick={() => { setFilters({ ...emptyFilters, themeId: theme.id }); go('kanban'); }}>Ver tarefas</button>
          {depth === 0 && <button className="btn secondary small"
            onClick={() => edit(newTheme(theme.id, subthemesOf(state, theme.id).length))}>Novo subtema</button>}
          <button className="btn secondary small" onClick={() => edit(theme)}>Editar</button>
          <button className="btn secondary small" onClick={() => toggleArchive(theme)}>
            {theme.archived ? 'Reativar' : 'Arquivar'}</button>
        </div>
        {(theme.description || theme.milestones || theme.risks || theme.decisions) && (
          <p className="muted">
            {theme.description}{theme.milestones ? ` · Marcos: ${theme.milestones}` : ''}
            {theme.risks ? ` · Riscos: ${theme.risks}` : ''}{theme.decisions ? ` · Decisões: ${theme.decisions}` : ''}
          </p>
        )}
        {depth === 0 && (
          <ul>{subthemesOf(state, theme.id).filter((t) => showArchived || !t.archived)
            .map((sub) => <Row key={sub.id} theme={sub} depth={1} />)}</ul>
        )}
      </li>
    );
  };
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn" onClick={() => edit(newTheme(null, roots.length))}>Novo tema</button>
        <label className="checkrow"><input type="checkbox" checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)} /> Mostrar arquivados</label>
        <span className="muted">{state.tasks.filter((t) => isOpen(t) && !t.themeId).length} tarefas abertas sem tema</span>
      </div>
      {roots.length === 0
        ? <div className="empty"><b>Nenhum tema cadastrado</b>
            A estrutura começa vazia, sem carga inicial. Crie o primeiro tema quando fizer sentido.</div>
        : <ul className="tree">{roots.map((t) => <Row key={t.id} theme={t} depth={0} />)}</ul>}
    </>
  );
}

function Businessmap({ state, setState, say, editTask, openTicket }: {
  state: AppState; setState: (fn: (s: AppState) => AppState) => void;
  say: (m: string) => void; editTask: (t: Task) => void; openTicket: (id: string) => void;
}) {
  const [clientId, setClientId] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [savedCredentials, setSavedCredentials] = useState<{ clientId: string; clientSecret: string } | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Ticket[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manualRef, setManualRef] = useState('');
  const [tlsVerifyDisabled, setTlsVerifyDisabled] = useState(businessmapTlsVerifyDisabledSeen);
  const [linkTaskId, setLinkTaskId] = useState('');
  const subdomain = state.settings.businessmapSubdomain;
  const cov = backlogCoverage(state);
  const divs = divergences(state);
  const unaccompanied = unaccompaniedTickets(state);

  useEffect(() => {
    const onTlsVerifyDisabled = () => setTlsVerifyDisabled(true);
    window.addEventListener(BUSINESSMAP_TLS_VERIFY_DISABLED_EVENT, onTlsVerifyDisabled);
    return () => window.removeEventListener(
      BUSINESSMAP_TLS_VERIFY_DISABLED_EVENT,
      onTlsVerifyDisabled,
    );
  }, []);
  useEffect(() => {
    void loadBusinessmapOAuth().then((credentials) => {
      if (!credentials) return;
      setClientId(credentials.clientId);
      setSavedCredentials(credentials);
      setClientSecretInput('');
    }).catch(() => undefined);
  }, []);
  const mergeTickets = (tickets: Ticket[]) =>
    setState((s) => mergeTicketSnapshots(s, tickets));
  const clientSecret = clientSecretInput
    || (savedCredentials?.clientId === clientId.trim() ? savedCredentials.clientSecret : '');
  const hasOAuthCredentials = Boolean(subdomain.trim() && clientId.trim() && clientSecret);
  const cfg = () => ({ subdomain, clientId: clientId.trim(), clientSecret });
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao consultar o Businessmap. Verifique proxy, rede e permissões.');
    } finally { setBusy(false); }
  };
  const linkToTask = (ticket: Ticket, taskId: string) => {
    mergeTickets([ticket]);
    if (taskId) setState((s) => ({
      ...s, tasks: s.tasks.map((t) => t.id === taskId && !t.ticketIds.includes(ticket.id)
        ? { ...t, ticketIds: [...t.ticketIds, ticket.id], updatedAt: nowIso() } : t),
    }));
    say(taskId ? `Ticket #${ticket.id} vinculado.` : `Ticket #${ticket.id} salvo para acompanhamento.`);
  };
  const TicketRow = ({ ticket }: { ticket: Ticket }) => (
    <div className="task" style={{ cursor: 'default' }}>
      <div className="title">#{ticket.id} — {ticket.title || '(sem título)'}</div>
      <div className="muted">Board: {ticket.board || '—'} · Coluna/status oficial: {ticket.column || '—'}
        {' '}· Responsável: {ticket.owner || '—'} · Prazo: {ticket.dueDate ? fmtDate(ticket.dueDate) : '—'}</div>
      <div className="badges">
        {ticket.manual && <span className="badge warn">vínculo manual</span>}
        <span className={`badge ${isStaleSync(ticket, state.settings.staleDays) ? 'danger' : 'ok'}`}>
          {ticket.lastSyncedAt ? `sincronizado em ${new Date(ticket.lastSyncedAt).toLocaleString('pt-BR')}` : 'nunca sincronizado'}
        </span>
        <span className="badge">{ticketLocalCounts(state, ticket.id).comments} comentário(s) locais</span>
        <span className="badge">{ticketLocalCounts(state, ticket.id).attachments} anexo(s) locais
          {' '}({formatBytes(ticketLocalCounts(state, ticket.id).bytes)})</span>
        {ticket.url && <a className="badge" href={ticket.url} target="_blank" rel="noreferrer">Abrir no Businessmap</a>}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn small" onClick={() => { mergeTickets([ticket]); openTicket(ticket.id); }}>
          Detalhes, comentários e anexos</button>
        <select aria-label={`Vincular ticket ${ticket.id} à tarefa`} value={linkTaskId}
          onChange={(e) => setLinkTaskId(e.target.value)} style={{ maxWidth: 320 }}>
          <option value="">Selecionar tarefa para vincular…</option>
          {state.tasks.filter(isOpen).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <button className="btn secondary small" disabled={!linkTaskId} onClick={() => linkToTask(ticket, linkTaskId)}>Vincular</button>
        <button className="btn secondary small" onClick={() => {
          mergeTickets([ticket]);
          editTask(newTask({
            title: ticket.title || `Ticket #${ticket.id}`, type: 'monitoramento',
            ticketIds: [ticket.id], dueDate: ticket.dueDate,
            notes: `Criada a partir do ticket Businessmap #${ticket.id}.`,
            links: ticket.url ? [{ label: `Businessmap #${ticket.id}`, url: ticket.url }] : [],
          }));
        }}>Criar tarefa local</button>
      </div>
    </div>
  );

  return (
    <>
      <div className="banner info">Integração <b>somente leitura</b>: esta aplicação só faz consultas (GET).
        Ela nunca cria, move, comenta ou altera tickets no Businessmap. Comentários e anexos do detalhe do ticket são locais do planner.</div>
      {tlsVerifyDisabled && (
        <div className="banner danger" role="alert">
          <b>Verificação TLS desativada localmente</b> (BUSINESSMAP_TLS_VERIFY=false no processo
          dev/preview): vale só para o upstream Businessmap, nunca na homologação, mas traz risco
          de interceptação (MITM) do Client Secret/token. Para desligar, remova a variável e
          reinicie o servidor; prefira a CA corporativa quando possível.
        </div>
      )}
      {error && <div className="banner danger" role="alert">{error}</div>}
      <section className="card"><h2>Configuração local</h2>
        <div className="form">
          <label>Subdomínio Businessmap
            <input placeholder="ex.: minha-empresa ou URL da conta" value={subdomain}
              onChange={(e) => setState((s) => ({ ...s, settings: { ...s.settings, businessmapSubdomain: e.target.value } }))} />
          </label>
          <label>Client ID OAuth
            <input autoComplete="username" placeholder="Client ID" value={clientId}
              onChange={(e) => setClientId(e.target.value)} />
          </label>
          <label>Client Secret OAuth (mascarado, só neste navegador)
            <input type="password" autoComplete="current-password"
              placeholder={savedCredentials?.clientId === clientId.trim() && savedCredentials
                ? '•••••••• (salvo)' : '••••••••'}
              value={clientSecretInput}
              onChange={(e) => setClientSecretInput(e.target.value)} />
          </label>
        </div>
        <div className="actions">
          <button className="btn" disabled={!clientId.trim() || !clientSecret}
            onClick={() => void saveBusinessmapOAuth({ clientId: clientId.trim(), clientSecret })
              .then(() => {
                setSavedCredentials({ clientId: clientId.trim(), clientSecret });
                setClientSecretInput('');
                say('Credenciais OAuth salvas localmente (fora do SQLite e dos backups).');
              })
              .catch(() => setError('Não foi possível salvar as credenciais OAuth neste navegador.'))}>
            Salvar credenciais localmente</button>
          <button className="btn danger" onClick={() => {
            setClientId(''); setClientSecretInput(''); setSavedCredentials(null);
            void clearBusinessmapOAuth(); say('Credenciais OAuth removidas.');
          }}>Remover credenciais</button>
        </div>
        <p className="muted">Crie as credenciais no Businessmap em <b>My Account → API → OAuth credentials</b>.
          Client ID e Client Secret ficam somente no IndexedDB deste navegador, fora do SQLite, dos backups, do build
          e do repositório; o access token fica apenas em memória e é renovado automaticamente.
          Não cadastre um Client Secret real no ambiente público de homologação. A consulta passa por um proxy
          same-origin restrito (dev/preview local ou homologação), porque o Businessmap bloqueia chamadas diretas
          do navegador por CORS; abrindo o HTML único via file:// a integração não funciona e resta o vínculo manual. Proxy corporativo (HTTP_PROXY/HTTPS_PROXY/NO_PROXY) pode ser configurado em Dados e configurações, só no planner local.</p>
      </section>

      <section className="card"><h2>Buscar tickets</h2>
        <form className="row" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const found = await searchTickets(cfg(), query);
            setResults(found); mergeTickets(found);
            say(`${found.length} ticket(s) encontrados e salvos como retrato local.`);
          });
        }}>
          <input style={{ maxWidth: 420 }} placeholder="Título ou ID do ticket" value={query}
            onChange={(e) => setQuery(e.target.value)} aria-label="Buscar ticket" />
          <button className="btn" disabled={busy || !hasOAuthCredentials} type="submit">
            {busy ? 'Buscando…' : 'Buscar (somente leitura)'}</button>
          <button className="btn secondary" type="button" disabled={busy || !hasOAuthCredentials || state.tickets.length === 0}
            onClick={() => void run(async () => {
              const updated: Ticket[] = [];
              for (const t of state.tickets.filter((x) => !x.manual)) updated.push(await fetchTicket(cfg(), t.id));
              mergeTickets(updated); say(`${updated.length} ticket(s) sincronizados.`);
            })}>Sincronizar retratos salvos</button>
        </form>
        {results.map((t) => <TicketRow key={t.id} ticket={t} />)}
      </section>

      <section className="card"><h2>Vínculo manual por ID ou URL</h2>
        <form className="row" onSubmit={(e) => {
          e.preventDefault();
          const { id, url } = parseTicketRef(manualRef);
          if (!id) return;
          linkToTask({
            id, title: '', board: '', column: '', owner: '', dueDate: '',
            url: url || (subdomain ? `https://${subdomain}.kanbanize.com/` : ''),
            lastSyncedAt: null, manual: true,
          }, linkTaskId);
          setManualRef('');
        }}>
          <input style={{ maxWidth: 420 }} placeholder="ID ou URL do ticket" value={manualRef}
            onChange={(e) => setManualRef(e.target.value)} aria-label="ID ou URL do ticket" />
          <select aria-label="Tarefa do vínculo manual" value={linkTaskId} onChange={(e) => setLinkTaskId(e.target.value)} style={{ maxWidth: 320 }}>
            <option value="">Sem vincular a tarefa por enquanto</option>
            {state.tasks.filter(isOpen).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
          <button className="btn secondary" type="submit">Vincular manualmente</button>
        </form>
      </section>

      <section className="card"><h2>Cobertura do backlog por tema</h2>
        <p>Tarefas abertas com ticket: <b>{cov.withTicket}/{cov.openTotal} ({cov.percent}%)</b>
          {' '}· Sem tema com ticket: {cov.noThemeWithTicket}/{cov.noThemeTotal}
          {' '}· Tickets sem acompanhamento: {cov.unaccompanied}</p>
        {cov.byTheme.map(({ theme, total, withTicket }) => (
          <p key={theme.id}><span className="dot" style={{ background: theme.color }} />
            {theme.name}: {withTicket}/{total} com ticket</p>
        ))}
      </section>

      <section className="card"><h2>Divergências</h2>
        {divs.length === 0 ? <p className="muted">Nenhuma divergência detectada.</p>
          : divs.map((d, i) => (
            <p key={i}>⚠ <b>{state.tasks.find((t) => t.id === d.taskId)?.title}</b> × ticket #{d.ticketId}: {d.label}</p>
          ))}
      </section>

      <section className="card"><h2>Tickets sem acompanhamento local ({unaccompanied.length})</h2>
        {unaccompanied.length === 0 ? <p className="muted">Todos os tickets salvos têm acompanhamento.</p>
          : unaccompanied.map((t) => <TicketRow key={t.id} ticket={t} />)}
      </section>

      <section className="card"><h2>Todos os retratos salvos ({state.tickets.length})</h2>
        {state.tickets.length === 0 ? <p className="muted">Nenhum ticket buscado ou vinculado ainda.</p>
          : state.tickets.map((t) => <TicketRow key={t.id} ticket={t} />)}
      </section>
    </>
  );
}

function Reports({ state, say }: { state: AppState; say: (m: string) => void }) {
  const report = useMemo(() => weeklyReport(state), [state]);
  return (
    <section className="card"><h2>Resumo semanal por tema</h2>
      <p className="muted">Texto pronto para copiar para e-mail ou Teams (sem integração direta).</p>
      <pre className="report">{report}</pre>
      <div className="actions">
        <button className="btn" onClick={() => void copyText(report).then((ok) => say(ok ? 'Relatório copiado.' : 'Não foi possível copiar.'))}>Copiar relatório</button>
        <button className="btn secondary" onClick={() => download(`resumo-semanal-${todayStr()}.md`, report, 'text/markdown')}>Baixar .md</button>
      </div>
    </section>
  );
}

function DataView({ state, setState, say, fileName, manual, saveLabel, exportSqlite, importSqlite }: {
  state: AppState; setState: (fn: (s: AppState) => AppState) => void; say: (m: string) => void;
  fileName: string; manual: boolean; saveLabel: string;
  exportSqlite: () => void; importSqlite: (bytes: Uint8Array) => Promise<void>;
}) {
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<ImportedTask[]>([]);
  const [createThemes, setCreateThemes] = useState(true);
  const [error, setError] = useState('');
  const [savedProxy, setSavedProxy] = useState<CorporateProxySettings | null>(null);
  const [proxyDraft, setProxyDraft] = useState<CorporateProxySettings>(emptyCorporateProxySettings);
  const [proxyTestSubdomain, setProxyTestSubdomain] = useState(state.settings.businessmapSubdomain);
  const [proxyTestResult, setProxyTestResult] = useState('');
  const [proxyTestOk, setProxyTestOk] = useState<boolean | null>(null);
  const [proxyBusy, setProxyBusy] = useState(false);
  const localOrigin = typeof location !== 'undefined'
    && isLocalPlannerOrigin(location.protocol, location.hostname);
  const fileOrigin = typeof location !== 'undefined' && location.protocol === 'file:';
  useEffect(() => {
    void loadCorporateProxySettings().then((settings) => {
      setSavedProxy(settings);
      if (settings) setProxyDraft(maskCorporateProxySettings(settings));
    }).catch(() => undefined);
  }, []);
  const readFile = (file: File, cb: (text: string) => void) => { void file.text().then(cb); };

  const doImportTodo = () => {
    if (!preview.length) return;
    setState((s) => {
      let themes = [...s.themes];
      const themeFor = (listName: string): string | null => {
        if (!listName || !createThemes) return null;
        const found = themes.find((t) => !t.parentId && t.name.toLowerCase() === listName.toLowerCase());
        if (found) return found.id;
        const created = { ...newTheme(null, themes.filter((t) => !t.parentId).length), name: listName };
        themes = [...themes, created];
        return created.id;
      };
      const tasks = preview.map((item) => newTask({
        title: item.title, notes: item.notes, dueDate: item.dueDate,
        themeId: themeFor(item.listName),
        status: item.done ? 'concluido' : 'triagem',
        completedAt: item.done ? nowIso() : null,
        history: [{ at: nowIso(), text: 'Importada do Microsoft To Do.' }],
      }));
      return { ...s, themes, tasks: [...s.tasks, ...tasks] };
    });
    setPreview([]); setImportText(''); say('Tarefas importadas para a Triagem.');
  };

  return (
    <>
      {error && <div className="banner danger" role="alert">{error}</div>}
      <section className="card"><h2>Configurações</h2>
        <div className="form">
          <label>Limite de WIP (Em andamento)
            <input type="number" min={1} value={state.settings.wipLimit}
              onChange={(e) => setState((s) => ({ ...s, settings: { ...s.settings, wipLimit: Math.max(1, Number(e.target.value) || 1) } }))} />
          </label>
          <label>Dias para considerar tarefa parada / retrato desatualizado
            <input type="number" min={1} value={state.settings.staleDays}
              onChange={(e) => setState((s) => ({ ...s, settings: { ...s.settings, staleDays: Math.max(1, Number(e.target.value) || 1) } }))} />
          </label>
        </div>
      </section>

      <section className="card"><h2>Proxy corporativo (Businessmap)</h2>
        {!localOrigin && (
          <div className="banner danger" role="alert">
            {fileOrigin
              ? 'Abrindo via file:// não há proxy local: a integração Businessmap e esta configuração não funcionam. Rode com npm run dev/preview.'
              : 'Esta configuração só funciona no planner local (npm run dev/preview). Na homologação pública ela é rejeitada: não cadastre senha de proxy neste ambiente.'}
          </div>
        )}
        <p className="muted">
          {hasCorporateProxySettings(savedProxy)
            ? <>Estado: <b>configuração salva neste navegador</b> — ela prevalece sobre as variáveis
              de ambiente do processo local. Limpar volta a usar o ambiente.</>
            : <>Estado: <b>sem configuração salva</b> — usando as variáveis de ambiente do processo
              local (HTTP_PROXY/HTTPS_PROXY/NO_PROXY), se houver.</>}
          {' '}A senha de proxy salva nunca é reexibida integralmente; para trocar host/porta
          mantendo a senha, edite a URL deixando a máscara. Limpar um campo e salvar remove só ele.
        </p>
        <div className="form">
          <label>HTTP_PROXY
            <input autoComplete="off" spellCheck={false} disabled={!localOrigin}
              placeholder="ex.: http://proxy.empresa:8080"
              value={proxyDraft.httpProxy}
              onChange={(e) => setProxyDraft((d) => ({ ...d, httpProxy: e.target.value }))} />
          </label>
          <label>HTTPS_PROXY
            <input autoComplete="off" spellCheck={false} disabled={!localOrigin}
              placeholder="ex.: http://proxy.empresa:8080 ou http://usuario:senha@proxy.empresa:8080"
              value={proxyDraft.httpsProxy}
              onChange={(e) => setProxyDraft((d) => ({ ...d, httpsProxy: e.target.value }))} />
          </label>
          <label>NO_PROXY
            <input autoComplete="off" spellCheck={false} disabled={!localOrigin}
              placeholder="ex.: localhost,127.0.0.1,.empresa.local"
              value={proxyDraft.noProxy}
              onChange={(e) => setProxyDraft((d) => ({ ...d, noProxy: e.target.value }))} />
          </label>
          <label>Subdomínio para o teste de conexão
            <input autoComplete="off" spellCheck={false} disabled={!localOrigin}
              placeholder="ex.: minha-empresa (configure também na aba Businessmap)"
              value={proxyTestSubdomain}
              onChange={(e) => setProxyTestSubdomain(e.target.value)} />
          </label>
        </div>
        <div className="actions">
          <button className="btn" disabled={!localOrigin || proxyBusy} onClick={() => {
            void (async () => {
              try {
                const merged = mergeCorporateProxyDraft(proxyDraft, savedProxy);
                if (!hasCorporateProxySettings(merged)) {
                  await clearCorporateProxySettings();
                  setSavedProxy(null);
                  setProxyDraft(emptyCorporateProxySettings());
                  say('Proxy corporativo limpo; voltando às variáveis de ambiente locais.');
                  return;
                }
                await saveCorporateProxySettings(merged);
                setSavedProxy(merged);
                setProxyDraft(maskCorporateProxySettings(merged));
                setError('');
                say('Proxy corporativo salvo localmente (fora do SQLite e dos backups).');
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Configuração de proxy inválida.');
              }
            })();
          }}>Salvar proxy</button>
          <button className="btn secondary" disabled={!localOrigin || proxyBusy || !proxyTestSubdomain.trim()}
            onClick={() => {
              void (async () => {
                setProxyBusy(true); setProxyTestResult(''); setProxyTestOk(null);
                try {
                  const merged = mergeCorporateProxyDraft(proxyDraft, savedProxy);
                  const result = await testBusinessmapConnection(proxyTestSubdomain, {
                    corporateProxy: hasCorporateProxySettings(merged) ? merged : null,
                  });
                  setProxyTestOk(result.ok);
                  setProxyTestResult(result.message);
                } catch (err) {
                  setProxyTestOk(false);
                  setProxyTestResult(err instanceof Error ? err.message : 'Falha no teste de conexão.');
                } finally { setProxyBusy(false); }
              })();
            }}>{proxyBusy ? 'Testando…' : 'Testar conexão'}</button>
          <button className="btn danger" disabled={!localOrigin || proxyBusy} onClick={() => {
            void clearCorporateProxySettings().then(() => {
              setSavedProxy(null);
              setProxyDraft(emptyCorporateProxySettings());
              setProxyTestResult(''); setProxyTestOk(null);
              say('Proxy corporativo removido; voltando às variáveis de ambiente locais.');
            }).catch(() => setError('Não foi possível remover o proxy corporativo.'));
          }}>Remover/limpar proxy</button>
        </div>
        {proxyTestResult && (
          <div className={`banner ${proxyTestOk ? 'info' : 'danger'}`} role="status">
            {proxyTestResult}
          </div>
        )}
        <p className="muted">Guardado somente no IndexedDB deste navegador, em registro separado:
          nunca entra no SQLite, no backup JSON, no repositório nem em logs. O teste usa credenciais
          falsas (401 invalid_client é o sucesso esperado) e nunca o Client Secret real.
          Somente proxies http/https são suportados; arquivo PAC e autenticação integrada
          NTLM/Kerberos não são interpretados automaticamente.</p>
      </section>

      <section className="card"><h2>Arquivo SQLite no disco</h2>
        <p className="muted">
          {manual
            ? '⚠️ Modo manual: nenhum arquivo conectado. Baixe o .sqlite para persistir suas alterações; salvamento automático exige Chrome ou Edge.'
            : <>Fonte principal dos dados: <b>{fileName}</b>. {saveLabel}.</>}
        </p>
        <div className="actions">
          <button className="btn" onClick={exportSqlite}>Baixar .sqlite</button>
          <label className="btn secondary" style={{ cursor: 'pointer' }}>Importar .sqlite…
            <input type="file" accept=".sqlite,.db,application/vnd.sqlite3" hidden onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (!window.confirm('Importar substitui os dados atuais e grava no arquivo conectado. Continuar?')) return;
              void file.arrayBuffer()
                .then((buf) => importSqlite(new Uint8Array(buf)))
                .then(() => setError(''))
                .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Arquivo .sqlite inválido.'));
            }} />
          </label>
        </div>
        <p className="muted">Comentários locais: <b>{state.ticketComments.length}</b> · Anexos locais:
          {' '}<b>{state.ticketAttachments.length}</b> ({formatBytes(totalAttachmentBytes(state))}),
          gravados como BLOB neste arquivo.</p>
        <p className="muted">O arquivo é um banco SQLite relacional comum: pode ser inspecionado
          com qualquer ferramenta SQLite. As credenciais OAuth do Businessmap nunca entram nele.</p>
      </section>

      <section className="card"><h2>Backup (JSON, sem credenciais OAuth)</h2>
        <div className="actions">
          <button className="btn" onClick={() => download(`personal-ops-planner-backup-${todayStr()}.json`, exportBackup(state))}>
            Exportar backup</button>
          <label className="btn secondary" style={{ cursor: 'pointer' }}>Importar backup
            <input type="file" accept="application/json,.json" hidden onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              readFile(file, (text) => {
                try { const restored = importBackup(text); setState(() => restored); setError(''); say('Backup restaurado.'); }
                catch (err) { setError(err instanceof Error ? err.message : 'Backup inválido.'); }
              });
            }} />
          </label>
        </div>
        <p className="muted">Importar substitui os dados locais atuais. O backup JSON inclui comentários e anexos locais em base64 (pode ficar grande); as credenciais OAuth do Businessmap nunca são exportadas nem restauradas.</p>
      </section>

      <section className="card"><h2>Importar do Microsoft To Do</h2>
        <p className="muted">Formatos aceitos: CSV (colunas Title/Título, Due Date/Vencimento, List/Lista, Status, Notes/Notas),
          JSON (lista de objetos com title/dueDate/list/notes) ou texto (uma tarefa por linha, aceita “- [ ]” e “- [x]”).
          Confira a prévia antes de importar.</p>
        <label>Arquivo CSV/JSON/texto
          <input type="file" accept=".csv,.json,.txt,text/csv,application/json,text/plain"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) readFile(file, (text) => { setImportText(text); setPreview(parseTodoImport(text)); });
            }} />
        </label>
        <label style={{ marginTop: 10 }}>Ou cole o conteúdo
          <textarea value={importText} onChange={(e) => setImportText(e.target.value)}
            placeholder={'Title;Due Date;List\nExemplo de tarefa;31/12/2026;Minha lista'} />
        </label>
        <div className="actions">
          <button className="btn secondary" onClick={() => setPreview(parseTodoImport(importText))}>Pré-visualizar</button>
          <label className="checkrow"><input type="checkbox" checked={createThemes}
            onChange={(e) => setCreateThemes(e.target.checked)} /> Criar temas a partir das listas</label>
          <button className="btn" disabled={!preview.length} onClick={doImportTodo}>
            Importar {preview.length || ''} tarefa(s)</button>
        </div>
        {preview.length > 0 && (
          <table><thead><tr><th>Título</th><th>Prazo</th><th>Lista</th><th>Concluída</th></tr></thead>
            <tbody>{preview.slice(0, 50).map((item, i) => (
              <tr key={i}><td>{item.title}</td><td>{fmtDate(item.dueDate)}</td><td>{item.listName || '—'}</td>
                <td>{item.done ? 'Sim' : 'Não'}</td></tr>
            ))}</tbody></table>
        )}
      </section>
    </>
  );
}

function Modal({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-heading"><h2>{title}</h2>
          <button type="button" className="modal-close" aria-label="Fechar" onClick={close}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
function PeopleChecks({ state, value, onChange, label }: {
  state: AppState; value: string[]; onChange: (v: string[]) => void; label: string;
}) {
  const people = state.people.filter((p) => !p.archived || value.includes(p.id));
  return (
    <fieldset className="people-checks">
      <legend className="muted">{label}</legend>
      {people.length === 0 && <span className="muted">Nenhuma pessoa cadastrada.</span>}
      {people.map((p) => (
        <label key={p.id} className="checkrow">
          <input type="checkbox" checked={value.includes(p.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
          {p.name}</label>
      ))}
    </fieldset>
  );
}

function TaskForm({ state, initial, close, save, remove, openTicket }: {
  state: AppState; initial: Task; close: () => void;
  save: (t: Task) => void; remove: (id: string) => void; openTicket: (id: string) => void;
}) {
  const [draft, setDraft] = useState<Task>(initial);
  const [checkText, setCheckText] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [manualTickets, setManualTickets] = useState('');
  const set = (patch: Partial<Task>) => setDraft((d) => ({ ...d, ...patch }));
  const roots = state.themes.filter((t) => !t.parentId && !t.archived);
  const exists = state.tasks.some((t) => t.id === initial.id);
  const submit = () => {
    if (!draft.title.trim()) return;
    const extra = manualTickets.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    save({
      ...draft, title: draft.title.trim(), updatedAt: nowIso(),
      ticketIds: [...new Set([...draft.ticketIds, ...extra])],
    });
  };
  return (
    <Modal title={exists ? 'Editar tarefa' : 'Nova tarefa'} close={close}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label className="full">Título *
          <input autoFocus required value={draft.title} onChange={(e) => set({ title: e.target.value })} /></label>
        <label className="full">Descrição
          <textarea value={draft.description} onChange={(e) => set({ description: e.target.value })} /></label>
        <label className="full">Próximo passo
          <input value={draft.nextStep} onChange={(e) => set({ nextStep: e.target.value })} /></label>
        <label>Status
          <select value={draft.status} onChange={(e) => set({ status: e.target.value as Status })}>
            {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        <label>Tipo
          <select value={draft.type} onChange={(e) => set({ type: e.target.value as TaskType })}>
            {Object.entries(TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Prioridade
          <select value={draft.priority} onChange={(e) => set({ priority: e.target.value as Priority })}>
            {Object.entries(PRIORITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Tema/subtema (opcional)
          <select value={draft.themeId ?? ''} onChange={(e) => set({ themeId: e.target.value || null })}>
            <option value="">Sem tema</option>
            {roots.map((t) => (
              <optgroup key={t.id} label={t.name}>
                <option value={t.id}>{t.name}</option>
                {subthemesOf(state, t.id).filter((x) => !x.archived).map((sub) => (
                  <option key={sub.id} value={sub.id}>› {sub.name}</option>))}
              </optgroup>
            ))}
          </select></label>
        <label>Responsável
          <select value={draft.ownerId ?? ''} onChange={(e) => set({ ownerId: e.target.value || null })}>
            <option value="">Sem responsável</option>
            {state.people.filter((p) => !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        <PeopleChecks state={state} label="Envolvidos" value={draft.stakeholderIds}
          onChange={(v) => set({ stakeholderIds: v })} />
        <label>Prazo<input type="date" value={draft.dueDate} onChange={(e) => set({ dueDate: e.target.value })} /></label>
        <label>Check-in/cobrança<input type="date" value={draft.checkInDate}
          onChange={(e) => set({ checkInDate: e.target.value })} /></label>
        <label>Recorrência
          <select value={draft.recurrence} onChange={(e) => set({ recurrence: e.target.value as Task['recurrence'] })}>
            <option value="nenhuma">Nenhuma</option><option value="diaria">Diária</option>
            <option value="semanal">Semanal</option><option value="mensal">Mensal</option></select></label>
        <label>Intervalo da recorrência
          <input type="number" min={1} value={draft.recurrenceInterval}
            onChange={(e) => set({ recurrenceInterval: Math.max(1, Number(e.target.value) || 1) })} /></label>
        {draft.status === 'bloqueado' && (
          <label className="full">Motivo do bloqueio
            <input value={draft.blockedReason} onChange={(e) => set({ blockedReason: e.target.value })} /></label>
        )}
        <div className="full">
          <b>Checklist</b>
          {draft.checklist.map((item) => (
            <div key={item.id} className="row">
              <label className="checkrow">
                <input type="checkbox" checked={item.done} onChange={(e) => set({
                  checklist: draft.checklist.map((c) => c.id === item.id ? { ...c, done: e.target.checked } : c),
                })} />
                <span style={{ textDecoration: item.done ? 'line-through' : 'none' }}>{item.text}</span></label>
              <button type="button" className="btn danger small"
                onClick={() => set({ checklist: draft.checklist.filter((c) => c.id !== item.id) })}>Remover</button>
            </div>
          ))}
          <div className="row" style={{ marginTop: 6 }}>
            <input placeholder="Novo item do checklist" value={checkText} onChange={(e) => setCheckText(e.target.value)} />
            <button type="button" className="btn secondary small" onClick={() => {
              if (checkText.trim()) { set({ checklist: [...draft.checklist, { id: uid(), text: checkText.trim(), done: false }] }); setCheckText(''); }
            }}>Adicionar</button>
          </div>
        </div>
        <label className="full">Notas<textarea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        <div className="full"><b>Links</b>
          {draft.links.map((link, i) => (
            <div key={i} className="row">
              <a href={link.url} target="_blank" rel="noreferrer">{link.label || link.url}</a>
              <button type="button" className="btn danger small"
                onClick={() => set({ links: draft.links.filter((_, j) => j !== i) })}>Remover</button>
            </div>
          ))}
          <div className="row" style={{ marginTop: 6 }}>
            <input placeholder="Rótulo" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} />
            <input placeholder="https://…" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} />
            <button type="button" className="btn secondary small" onClick={() => {
              if (linkUrl.trim()) { set({ links: [...draft.links, { label: linkLabel.trim(), url: linkUrl.trim() }] }); setLinkLabel(''); setLinkUrl(''); }
            }}>Adicionar link</button>
          </div>
        </div>
        <div className="full"><b>Tickets Businessmap vinculados</b>
          {state.tickets.length === 0 && <p className="muted">Nenhum retrato salvo; informe IDs manualmente ou busque na visão Businessmap.</p>}
          {state.tickets.map((tk) => (
            <div key={tk.id} className="row">
              <label className="checkrow">
                <input type="checkbox" checked={draft.ticketIds.includes(tk.id)}
                  onChange={(e) => set({
                    ticketIds: e.target.checked ? [...draft.ticketIds, tk.id] : draft.ticketIds.filter((x) => x !== tk.id),
                  })} />
                #{tk.id} {tk.title} <span className="muted">({tk.column || 'status oficial desconhecido'})
                  {' '}· {ticketLocalCounts(state, tk.id).comments} comentário(s)
                  {' '}· {ticketLocalCounts(state, tk.id).attachments} anexo(s)</span></label>
              <button type="button" className="btn secondary small" onClick={() => openTicket(tk.id)}>
                Comentários/anexos</button>
            </div>
          ))}
          <label style={{ marginTop: 8 }}>IDs manuais adicionais (separados por vírgula)
            <input value={manualTickets} onChange={(e) => setManualTickets(e.target.value)} placeholder="123, 456" /></label>
        </div>
        {draft.history.length > 0 && (
          <div className="full"><b>Histórico</b>
            <ul className="muted">{[...draft.history].reverse().slice(0, 12).map((h, i) => (
              <li key={i}>{new Date(h.at).toLocaleString('pt-BR')} — {h.text}</li>))}</ul></div>
        )}
        <div className="actions full">
          <button className="btn" type="submit">Salvar tarefa</button>
          <button className="btn secondary" type="button" onClick={close}>Cancelar</button>
          <span className="spacer" />
          {exists && <button className="btn danger" type="button"
            onClick={() => { if (window.confirm('Excluir esta tarefa?')) remove(draft.id); }}>Excluir</button>}
        </div>
      </form>
    </Modal>
  );
}

function ThemeForm({ state, initial, close, save, setState, say }: {
  state: AppState; initial: Theme; close: () => void; save: (t: Theme) => void;
  setState: (fn: (s: AppState) => AppState) => void; say: (m: string) => void;
}) {
  const [draft, setDraft] = useState<Theme>(initial);
  const [taskDest, setTaskDest] = useState('');
  const [subDest, setSubDest] = useState('promover');
  const set = (patch: Partial<Theme>) => setDraft((d) => ({ ...d, ...patch }));
  const exists = state.themes.some((t) => t.id === initial.id);
  const linkedTasks = state.tasks.filter((t) => t.themeId === initial.id);
  const children = subthemesOf(state, initial.id);
  const otherRoots = state.themes.filter((t) => !t.parentId && t.id !== initial.id && !t.archived);
  const deleteTheme = () => {
    if (!window.confirm(`Excluir "${initial.name}"? As tarefas vinculadas serão tratadas conforme o destino escolhido.`)) return;
    setState((s) => ({
      ...s,
      tasks: s.tasks.map((t) => t.themeId === initial.id ? { ...t, themeId: taskDest || null } : t),
      themes: s.themes
        .filter((t) => t.id !== initial.id)
        .map((t) => {
          if (t.parentId !== initial.id) return t;
          if (subDest === 'promover') return { ...t, parentId: null };
          if (subDest === 'arquivar') return { ...t, archived: true };
          return { ...t, parentId: subDest };
        }),
    }));
    close(); say('Tema excluído com tarefas tratadas.');
  };
  return (
    <Modal title={exists ? 'Editar tema/subtema' : initial.parentId ? 'Novo subtema' : 'Novo tema'} close={close}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        if (draft.name.trim()) save({ ...draft, name: draft.name.trim(), updatedAt: nowIso() });
      }}>
        <label className="full">Nome *
          <input autoFocus required value={draft.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>Tema pai (mover subtema)
          <select value={draft.parentId ?? ''} disabled={children.length > 0}
            onChange={(e) => set({ parentId: e.target.value || null })}>
            <option value="">É um tema (sem pai)</option>
            {otherRoots.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {children.length > 0 && <span className="muted">Tema com subtemas não pode virar subtema.</span>}</label>
        <label>Cor<input type="color" value={draft.color} onChange={(e) => set({ color: e.target.value })} /></label>
        <label>Saúde
          <select value={draft.health} onChange={(e) => set({ health: e.target.value as Health })}>
            <option value="verde">Verde</option><option value="amarelo">Amarelo</option><option value="vermelho">Vermelho</option>
          </select></label>
        <label>Responsável
          <select value={draft.ownerId ?? ''} onChange={(e) => set({ ownerId: e.target.value || null })}>
            <option value="">Sem responsável</option>
            {state.people.filter((p) => !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        <PeopleChecks state={state} label="Stakeholders" value={draft.stakeholderIds}
          onChange={(v) => set({ stakeholderIds: v })} />
        <label className="full">Descrição/objetivo
          <textarea value={draft.description} onChange={(e) => set({ description: e.target.value })} /></label>
        <label className="full">Próximos marcos
          <textarea value={draft.milestones} onChange={(e) => set({ milestones: e.target.value })} /></label>
        <label className="full">Riscos
          <textarea value={draft.risks} onChange={(e) => set({ risks: e.target.value })} /></label>
        <label className="full">Decisões pendentes
          <textarea value={draft.decisions} onChange={(e) => set({ decisions: e.target.value })} /></label>
        <label className="checkrow"><input type="checkbox" checked={draft.archived}
          onChange={(e) => set({ archived: e.target.checked })} /> Arquivado</label>
        <div className="actions full">
          <button className="btn" type="submit">Salvar</button>
          <button className="btn secondary" type="button" onClick={close}>Cancelar</button>
        </div>
      </form>
      {exists && (
        <section style={{ borderTop: '1px solid var(--border)', marginTop: 18, paddingTop: 14 }}>
          <h3>Excluir com segurança</h3>
          <p className="muted">{linkedTasks.length} tarefa(s) diretamente vinculadas
            {children.length ? ` e ${children.length} subtema(s)` : ''}. Escolha o destino antes de excluir.</p>
          <div className="form">
            <label>Destino das tarefas vinculadas
              <select value={taskDest} onChange={(e) => setTaskDest(e.target.value)}>
                <option value="">Deixar sem tema</option>
                {state.themes.filter((t) => t.id !== initial.id && !t.archived).map((t) => (
                  <option key={t.id} value={t.id}>{themePath(state, t.id)}</option>))}
              </select></label>
            {children.length > 0 && (
              <label>Destino dos subtemas
                <select value={subDest} onChange={(e) => setSubDest(e.target.value)}>
                  <option value="promover">Promover a temas</option>
                  <option value="arquivar">Arquivar subtemas</option>
                  {otherRoots.map((t) => <option key={t.id} value={t.id}>Mover para {t.name}</option>)}
                </select></label>
            )}
          </div>
          <div className="actions"><button className="btn danger" onClick={deleteTheme}>Excluir tema</button></div>
        </section>
      )}
    </Modal>
  );
}

function PersonForm({ initial, close, save }: {
  initial: Person; close: () => void; save: (p: Person) => void;
}) {
  const [draft, setDraft] = useState<Person>(initial);
  const set = (patch: Partial<Person>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <Modal title={initial.name ? 'Editar pessoa' : 'Nova pessoa'} close={close}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        if (draft.name.trim()) save({ ...draft, name: draft.name.trim(), updatedAt: nowIso() });
      }}>
        <label className="full">Nome *
          <input autoFocus required value={draft.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>E-mail<input type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} /></label>
        <label>Papel/função<input value={draft.role} onChange={(e) => set({ role: e.target.value })} /></label>
        <label className="full">Notas<textarea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        <label className="checkrow"><input type="checkbox" checked={draft.archived}
          onChange={(e) => set({ archived: e.target.checked })} /> Arquivada (mantém histórico)</label>
        <div className="actions full">
          <button className="btn" type="submit">Salvar</button>
          <button className="btn secondary" type="button" onClick={close}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
