import {
  AppState, SCHEMA_VERSION, Status, Task, Theme, Ticket, TicketAttachment,
  TicketComment, emptyState,
  statusLabel, todayStr, uid, nowIso,
} from './types';

export const isOpen = (t: Task) => t.status !== 'concluido';
export const themeById = (s: AppState, id: string | null) =>
  id ? s.themes.find((t) => t.id === id) ?? null : null;
export const personById = (s: AppState, id: string | null) =>
  id ? s.people.find((p) => p.id === id) ?? null : null;
export const subthemesOf = (s: AppState, id: string) =>
  s.themes.filter((t) => t.parentId === id).sort((a, b) => a.order - b.order);
/** Tema + subtemas (filtro por tema inclui subtemas). */
export const themeScopeIds = (s: AppState, id: string): string[] =>
  [id, ...subthemesOf(s, id).map((t) => t.id)];
export const themePath = (s: AppState, id: string | null): string => {
  const t = themeById(s, id);
  if (!t) return 'Sem tema';
  const parent = themeById(s, t.parentId);
  return parent ? `${parent.name} › ${t.name}` : t.name;
};

export interface Filters {
  query: string; themeId: string; // '' todos | 'sem-tema' | id
  personId: string; priority: string; type: string; ticket: string; // '' | 'com' | 'sem'
  status: string;
}
export const emptyFilters: Filters = {
  query: '', themeId: '', personId: '', priority: '', type: '', ticket: '', status: '',
};
export function filterTasks(s: AppState, f: Filters): Task[] {
  const q = f.query.trim().toLowerCase();
  const scope = f.themeId && f.themeId !== 'sem-tema' ? themeScopeIds(s, f.themeId) : null;
  return s.tasks.filter((t) => {
    if (q) {
      const localTicketText = [
        ...s.ticketComments.filter((c) => t.ticketIds.includes(c.ticketId)).map((c) => c.body),
        ...s.ticketAttachments.filter((a) => t.ticketIds.includes(a.ticketId)).map((a) => a.name),
      ].join(' ');
      if (!`${t.title} ${t.description} ${t.nextStep} ${t.notes} ${localTicketText}`.toLowerCase().includes(q)) return false;
    }
    if (f.themeId === 'sem-tema' && t.themeId) return false;
    if (scope && (!t.themeId || !scope.includes(t.themeId))) return false;
    if (f.personId && t.ownerId !== f.personId && !t.stakeholderIds.includes(f.personId)) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.type && t.type !== f.type) return false;
    if (f.status && t.status !== f.status) return false;
    if (f.ticket === 'com' && t.ticketIds.length === 0) return false;
    if (f.ticket === 'sem' && t.ticketIds.length > 0) return false;
    return true;
  });
}

export type AlertKind = 'prazo-vencido' | 'follow-up-vencido' | 'parada' | 'sem-proximo-passo' | 'bloqueada';
export interface Alert { taskId: string; kind: AlertKind; label: string }
export function taskAlerts(t: Task, staleDays: number, today = todayStr()): Alert[] {
  if (!isOpen(t)) return [];
  const out: Alert[] = [];
  if (t.dueDate && t.dueDate < today) out.push({ taskId: t.id, kind: 'prazo-vencido', label: `Prazo vencido (${t.dueDate})` });
  if (t.checkInDate && t.checkInDate < today) out.push({ taskId: t.id, kind: 'follow-up-vencido', label: `Check-in/cobrança vencido (${t.checkInDate})` });
  const staleMs = Date.now() - new Date(t.updatedAt).getTime();
  if (staleMs > staleDays * 86_400_000) out.push({ taskId: t.id, kind: 'parada', label: `Sem atualização há mais de ${staleDays} dias` });
  if (!t.nextStep.trim() && t.status !== 'triagem') out.push({ taskId: t.id, kind: 'sem-proximo-passo', label: 'Sem próximo passo definido' });
  if (t.status === 'bloqueado') out.push({ taskId: t.id, kind: 'bloqueada', label: t.blockedReason ? `Bloqueada: ${t.blockedReason}` : 'Bloqueada' });
  return out;
}
export const allAlerts = (s: AppState) =>
  s.tasks.flatMap((t) => taskAlerts(t, s.settings.staleDays));

export function personStats(s: AppState, personId: string) {
  const mine = s.tasks.filter((t) => t.ownerId === personId || t.stakeholderIds.includes(personId));
  const open = mine.filter(isOpen);
  const today = todayStr();
  return {
    total: mine.length, open: open.length,
    overdue: open.filter((t) => t.dueDate && t.dueDate < today).length,
    blocked: open.filter((t) => t.status === 'bloqueado').length,
    stale: open.filter((t) => taskAlerts(t, s.settings.staleDays).some((a) => a.kind === 'parada')).length,
    tasks: mine,
  };
}

export function oneOnOneAgenda(s: AppState, personId: string): string {
  const p = personById(s, personId);
  const st = personStats(s, personId);
  const open = st.tasks.filter(isOpen);
  const line = (t: Task) =>
    `- [${statusLabel(t.status)}] ${t.title} (${themePath(s, t.themeId)})` +
    (t.dueDate ? ` — prazo ${t.dueDate}` : '') +
    (t.nextStep ? ` — próximo passo: ${t.nextStep}` : '');
  const section = (title: string, tasks: Task[]) =>
    tasks.length ? `\n## ${title}\n${tasks.map(line).join('\n')}\n` : '';
  return `# Pauta de 1:1 — ${p?.name ?? 'Pessoa'}\n` +
    section('Bloqueios', open.filter((t) => t.status === 'bloqueado')) +
    section('Decisões pendentes', open.filter((t) => t.type === 'decisao' || t.status === 'revisao')) +
    section('Follow-ups', open.filter((t) => t.type === 'follow-up' || t.status === 'aguardando')) +
    section('Em andamento e demais itens abertos',
      open.filter((t) => !['bloqueado', 'revisao', 'aguardando'].includes(t.status) && t.type !== 'decisao' && t.type !== 'follow-up')) +
    (open.length === 0 ? '\nSem itens abertos.\n' : '');
}

const DONE_WORDS = ['done', 'conclu', 'closed', 'fechad', 'archived', 'arquivad', 'finaliz'];
export const ticketLooksDone = (tk: Ticket) =>
  DONE_WORDS.some((w) => `${tk.column}`.toLowerCase().includes(w));
export interface Divergence { taskId: string; ticketId: string; label: string }
export function divergences(s: AppState): Divergence[] {
  const out: Divergence[] = [];
  for (const t of s.tasks) {
    for (const id of t.ticketIds) {
      const tk = s.tickets.find((x) => x.id === id);
      if (!tk) { out.push({ taskId: t.id, ticketId: id, label: 'Ticket vinculado sem retrato local (sincronize ou vincule manualmente)' }); continue; }
      if (ticketLooksDone(tk) && isOpen(t)) out.push({ taskId: t.id, ticketId: id, label: `Ticket parece concluído no Businessmap (${tk.column}), mas o acompanhamento local está aberto` });
      if (!ticketLooksDone(tk) && !isOpen(t)) out.push({ taskId: t.id, ticketId: id, label: 'Acompanhamento local concluído, mas o ticket segue aberto no Businessmap' });
      if (tk.dueDate && t.dueDate && tk.dueDate.slice(0, 10) !== t.dueDate) out.push({ taskId: t.id, ticketId: id, label: `Prazos divergentes: local ${t.dueDate} × Businessmap ${tk.dueDate.slice(0, 10)}` });
    }
  }
  return out;
}
export const unaccompaniedTickets = (s: AppState) =>
  s.tickets.filter((tk) => !s.tasks.some((t) => t.ticketIds.includes(tk.id)));
export function backlogCoverage(s: AppState) {
  const open = s.tasks.filter(isOpen);
  const withTicket = open.filter((t) => t.ticketIds.length > 0).length;
  const byTheme = s.themes.filter((t) => !t.parentId && !t.archived).map((theme) => {
    const scope = themeScopeIds(s, theme.id);
    const tasks = open.filter((t) => t.themeId && scope.includes(t.themeId));
    return { theme, total: tasks.length, withTicket: tasks.filter((t) => t.ticketIds.length).length };
  });
  const noTheme = open.filter((t) => !t.themeId);
  return {
    openTotal: open.length, withTicket,
    percent: open.length ? Math.round((withTicket / open.length) * 100) : 100,
    byTheme, noThemeTotal: noTheme.length,
    noThemeWithTicket: noTheme.filter((t) => t.ticketIds.length).length,
    unaccompanied: unaccompaniedTickets(s).length,
  };
}
export const isStaleSync = (tk: Ticket, staleDays: number) =>
  !tk.lastSyncedAt || Date.now() - new Date(tk.lastSyncedAt).getTime() > staleDays * 86_400_000;

export function weeklyReport(s: AppState): string {
  const today = todayStr();
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const groups: { name: string; tasks: Task[] }[] = s.themes
    .filter((t) => !t.parentId && !t.archived)
    .sort((a, b) => a.order - b.order)
    .map((theme) => ({
      name: `${theme.name} (saúde: ${theme.health})`,
      tasks: s.tasks.filter((t) => t.themeId && themeScopeIds(s, theme.id).includes(t.themeId)),
    }));
  groups.push({ name: 'Sem tema', tasks: s.tasks.filter((t) => !t.themeId) });
  let out = `# Resumo semanal — ${today}\n`;
  for (const g of groups) {
    if (!g.tasks.length) continue;
    const done = g.tasks.filter((t) => t.completedAt && t.completedAt >= weekAgo);
    const overdue = g.tasks.filter((t) => isOpen(t) && t.dueDate && t.dueDate < today);
    const blocked = g.tasks.filter((t) => t.status === 'bloqueado');
    const decisions = g.tasks.filter((t) => isOpen(t) && (t.type === 'decisao' || t.status === 'revisao'));
    const open = g.tasks.filter(isOpen);
    out += `\n## ${g.name}\nAbertas: ${open.length} · Concluídas (7 dias): ${done.length} · Atrasadas: ${overdue.length} · Bloqueadas: ${blocked.length}\n`;
    const list = (title: string, tasks: Task[]) => {
      if (tasks.length) out += `${title}:\n${tasks.map((t) => `- ${t.title}${t.nextStep ? ` — próximo passo: ${t.nextStep}` : ''}`).join('\n')}\n`;
    };
    list('Concluídas', done); list('Atrasadas', overdue);
    list('Bloqueios', blocked); list('Decisões pendentes', decisions);
  }
  const cov = backlogCoverage(s);
  out += `\n## Backlog oficial (Businessmap)\nCobertura das tarefas abertas com ticket vinculado: ${cov.withTicket}/${cov.openTotal} (${cov.percent}%). Tickets sem acompanhamento local: ${cov.unaccompanied}.\n`;
  return out;
}

export function advanceDate(dateStr: string, kind: Task['recurrence'], interval: number): string {
  const base = dateStr ? new Date(`${dateStr}T12:00:00`) : new Date();
  const n = Math.max(1, interval || 1);
  if (kind === 'diaria') base.setDate(base.getDate() + n);
  else if (kind === 'semanal') base.setDate(base.getDate() + 7 * n);
  else if (kind === 'mensal') base.setMonth(base.getMonth() + n);
  return todayStr(base);
}
/** Ao concluir tarefa recorrente, gera a próxima ocorrência. */
export function nextOccurrence(t: Task): Task | null {
  if (t.recurrence === 'nenhuma') return null;
  const at = nowIso();
  return {
    ...t, id: uid(), status: 'a-fazer', completedAt: null,
    dueDate: t.dueDate ? advanceDate(t.dueDate, t.recurrence, t.recurrenceInterval) : '',
    checkInDate: t.checkInDate ? advanceDate(t.checkInDate, t.recurrence, t.recurrenceInterval) : '',
    checklist: t.checklist.map((c) => ({ ...c, id: uid(), done: false })),
    history: [{ at, text: 'Ocorrência gerada automaticamente pela recorrência.' }],
    createdAt: at, updatedAt: at,
  };
}
export function applyStatusChange(s: AppState, taskId: string, status: Status): AppState {
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task || task.status === status) return s;
  const at = nowIso();
  const updated: Task = {
    ...task, status, updatedAt: at,
    completedAt: status === 'concluido' ? at : null,
    history: [...task.history, { at, text: `Status: ${statusLabel(task.status)} → ${statusLabel(status)}` }],
  };
  const tasks = s.tasks.map((t) => (t.id === taskId ? updated : t));
  if (status === 'concluido') {
    const next = nextOccurrence(updated);
    if (next) tasks.push(next);
  }
  return { ...s, tasks };
}


/* ---------- Comentários e anexos LOCAIS por ticket (nunca enviados ao Businessmap) ---------- */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const commentsForTicket = (s: AppState, ticketId: string): TicketComment[] =>
  s.ticketComments.filter((c) => c.ticketId === ticketId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
export const attachmentsForTicket = (s: AppState, ticketId: string): TicketAttachment[] =>
  s.ticketAttachments.filter((a) => a.ticketId === ticketId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
export const directAttachmentsForTicket = (s: AppState, ticketId: string) =>
  attachmentsForTicket(s, ticketId).filter((a) => !a.commentId);
export const attachmentsForComment = (s: AppState, commentId: string) =>
  s.ticketAttachments.filter((a) => a.commentId === commentId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
export const ticketLocalCounts = (s: AppState, ticketId: string) => ({
  comments: s.ticketComments.filter((c) => c.ticketId === ticketId).length,
  attachments: s.ticketAttachments.filter((a) => a.ticketId === ticketId).length,
  bytes: s.ticketAttachments.filter((a) => a.ticketId === ticketId)
    .reduce((sum, a) => sum + a.size, 0),
});
export const totalAttachmentBytes = (s: AppState) =>
  s.ticketAttachments.reduce((sum, a) => sum + a.size, 0);
export function validateAttachmentSize(name: string, size: number): void {
  if (!Number.isFinite(size) || size < 0) throw new Error(`Anexo inválido: ${name || 'arquivo'}.`);
  if (size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`“${name || 'Arquivo'}” tem ${formatBytes(size)} e excede o limite de ${formatBytes(MAX_ATTACHMENT_BYTES)} por arquivo.`);
  }
}
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let i = 1; i < units.length && value >= 1024; i++) { value /= 1024; unit = units[i]!; }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: value >= 10 ? 1 : 2 })} ${unit}`;
}
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
export const base64ByteLength = (base64: string): number => {
  const clean = base64.replace(/\s/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(clean.length * 3 / 4) - padding);
};
export function makeTicketAttachment(input: {
  ticketId: string; commentId?: string | null; name: string; mimeType: string; bytes: Uint8Array;
}): TicketAttachment {
  validateAttachmentSize(input.name, input.bytes.length);
  return {
    id: uid(), ticketId: input.ticketId, commentId: input.commentId ?? null,
    name: input.name || 'arquivo', mimeType: input.mimeType || 'application/octet-stream',
    size: input.bytes.length, dataBase64: bytesToBase64(input.bytes), createdAt: nowIso(),
  };
}
/** Excluir comentário exclui seus anexos; anexos diretos do ticket permanecem. */
export function deleteTicketComment(s: AppState, commentId: string): AppState {
  return {
    ...s,
    ticketComments: s.ticketComments.filter((c) => c.id !== commentId),
    ticketAttachments: s.ticketAttachments.filter((a) => a.commentId !== commentId),
  };
}
/** Atualiza retratos oficiais sem tocar comentários/anexos locais. */
export function mergeTicketSnapshots(s: AppState, tickets: Ticket[]): AppState {
  const map = new Map(s.tickets.map((t) => [t.id, t]));
  for (const t of tickets) map.set(t.id, t);
  return { ...s, tickets: [...map.values()] };
}

/* ---------- Backup: export/import com migração. Nunca inclui credenciais OAuth. ---------- */
export function exportBackup(s: AppState): string {
  const { themes, people, tasks, tickets, ticketComments, ticketAttachments, settings } = s;
  return JSON.stringify({
    app: 'personal-ops-planner', schemaVersion: SCHEMA_VERSION,
    exportedAt: nowIso(), themes, people, tasks, tickets, ticketComments, ticketAttachments, settings,
  }, null, 2);
}
export function migrateState(raw: unknown): AppState {
  if (!raw || typeof raw !== 'object') throw new Error('Arquivo inválido: não é um objeto JSON.');
  const r = raw as Record<string, unknown>;
  const base = emptyState();
  const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  // Migração simples v0/v1: preenche campos ausentes com padrões.
  const themes = arr<Partial<Theme>>(r.themes).map((t, i) => ({
    id: String(t.id ?? uid()), name: String(t.name ?? 'Tema'), parentId: t.parentId ?? null,
    description: t.description ?? '', color: t.color ?? '#2563eb', ownerId: t.ownerId ?? null,
    stakeholderIds: t.stakeholderIds ?? [], health: t.health ?? 'verde',
    milestones: t.milestones ?? '', risks: t.risks ?? '', decisions: t.decisions ?? '',
    archived: !!t.archived, order: t.order ?? i,
    createdAt: t.createdAt ?? nowIso(), updatedAt: t.updatedAt ?? nowIso(),
  })) as Theme[];
  const people = arr<Record<string, unknown>>(r.people).map((p) => ({
    id: String(p.id ?? uid()), name: String(p.name ?? 'Pessoa'),
    email: String(p.email ?? ''), role: String(p.role ?? ''), notes: String(p.notes ?? ''),
    archived: !!p.archived, createdAt: String(p.createdAt ?? nowIso()),
    updatedAt: String(p.updatedAt ?? nowIso()),
  }));
  const tasks = arr<Partial<Task>>(r.tasks).map((t) => ({
    id: String(t.id ?? uid()), title: String(t.title ?? 'Tarefa'),
    description: t.description ?? '', nextStep: t.nextStep ?? '',
    type: t.type ?? 'propria', status: t.status ?? 'triagem', priority: t.priority ?? 'media',
    ownerId: t.ownerId ?? null, stakeholderIds: t.stakeholderIds ?? [], themeId: t.themeId ?? null,
    dueDate: t.dueDate ?? '', checkInDate: t.checkInDate ?? '', blockedReason: t.blockedReason ?? '',
    checklist: t.checklist ?? [], notes: t.notes ?? '', links: t.links ?? [],
    recurrence: t.recurrence ?? 'nenhuma', recurrenceInterval: t.recurrenceInterval ?? 1,
    ticketIds: (t.ticketIds ?? []).map(String), history: t.history ?? [],
    createdAt: t.createdAt ?? nowIso(), updatedAt: t.updatedAt ?? nowIso(),
    completedAt: t.completedAt ?? null,
  })) as Task[];
  const tickets = arr<Partial<Ticket>>(r.tickets).map((tk) => ({
    id: String(tk.id ?? ''), title: tk.title ?? '', board: tk.board ?? '',
    column: tk.column ?? '', owner: tk.owner ?? '', dueDate: tk.dueDate ?? '',
    url: tk.url ?? '', lastSyncedAt: tk.lastSyncedAt ?? null, manual: !!tk.manual,
  })).filter((tk) => tk.id);
  const ticketIds = new Set(tickets.map((t) => t.id));
  const ticketComments = arr<Partial<TicketComment>>(r.ticketComments).map((c) => ({
    id: String(c.id ?? uid()), ticketId: String(c.ticketId ?? ''),
    body: String(c.body ?? ''), createdAt: String(c.createdAt ?? nowIso()),
    updatedAt: String(c.updatedAt ?? c.createdAt ?? nowIso()),
  })).filter((c) => c.ticketId && ticketIds.has(c.ticketId));
  const commentIds = new Set(ticketComments.map((c) => c.id));
  const commentTicket = new Map(ticketComments.map((c) => [c.id, c.ticketId]));
  const ticketAttachments = arr<Partial<TicketAttachment>>(r.ticketAttachments).map((a) => {
    const dataBase64 = String(a.dataBase64 ?? '');
    const commentId = a.commentId && commentIds.has(String(a.commentId)) ? String(a.commentId) : null;
    return {
      id: String(a.id ?? uid()),
      ticketId: commentId ? commentTicket.get(commentId)! : String(a.ticketId ?? ''),
      commentId,
      name: String(a.name ?? 'arquivo'),
      mimeType: String(a.mimeType ?? 'application/octet-stream'),
      size: base64ByteLength(dataBase64),
      dataBase64,
      createdAt: String(a.createdAt ?? nowIso()),
    };
  }).filter((a) => a.ticketId && ticketIds.has(a.ticketId));
  const settings = { ...base.settings, ...((r.settings as object) ?? {}) };
  return { schemaVersion: SCHEMA_VERSION, themes, people, tasks, tickets, ticketComments, ticketAttachments, settings };
}
export function importBackup(text: string): AppState {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error('Backup inválido: JSON não reconhecido.'); }
  const r = parsed as Record<string, unknown>;
  if (r.app && r.app !== 'personal-ops-planner') throw new Error('Backup de outra aplicação.');
  return migrateState(parsed);
}

/* ---------- Importação Microsoft To Do (CSV/JSON/texto, tolerante) ---------- */
export interface ImportedTask {
  title: string; notes: string; dueDate: string; listName: string; done: boolean;
}
const pick = (obj: Record<string, unknown>, keys: string[]): string => {
  for (const k of Object.keys(obj)) {
    if (keys.includes(k.trim().toLowerCase())) {
      const v = obj[k];
      if (v != null && String(v).trim()) return String(v).trim();
    }
  }
  return '';
};
const normDate = (v: string): string => {
  if (!v) return '';
  const iso = v.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = v.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (br) return `${br[3]}-${br[2]!.padStart(2, '0')}-${br[1]!.padStart(2, '0')}`;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : todayStr(d);
};
function fromRecord(obj: Record<string, unknown>): ImportedTask | null {
  const title = pick(obj, ['title', 'título', 'titulo', 'task', 'tarefa', 'name', 'nome', 'subject']);
  if (!title) return null;
  const status = pick(obj, ['status', 'completed', 'concluída', 'concluida', 'done']).toLowerCase();
  return {
    title,
    notes: pick(obj, ['notes', 'notas', 'note', 'description', 'descrição', 'descricao', 'body']),
    dueDate: normDate(pick(obj, ['due date', 'duedate', 'due', 'vencimento', 'prazo', 'data de vencimento', 'reminder'])),
    listName: pick(obj, ['list', 'lista', 'list name', 'folder', 'categoria', 'category']),
    done: ['true', 'yes', 'sim', 'completed', 'concluída', 'concluida', 'done'].includes(status),
  };
}
export function parseCsv(text: string): Record<string, string>[] {
  const delim = (text.split('\n')[0]?.includes(';') ? ';' : ',');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}
export function parseTodoImport(text: string): ImportedTask[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed) ? parsed
        : ((parsed as Record<string, unknown>).tasks ?? (parsed as Record<string, unknown>).items ?? []);
      if (Array.isArray(list)) {
        return list.map((x) => (typeof x === 'string'
          ? { title: x, notes: '', dueDate: '', listName: '', done: false }
          : fromRecord(x as Record<string, unknown>))).filter((x): x is ImportedTask => !!x);
      }
    } catch { /* cai para texto */ }
  }
  const csv = parseCsv(trimmed);
  if (csv.length) {
    const mapped = csv.map(fromRecord).filter((x): x is ImportedTask => !!x);
    if (mapped.length) return mapped;
  }
  return trimmed.split('\n').map((line) => {
    const m = line.trim().match(/^(?:[-*]\s*)?(?:\[([ xX])\]\s*)?(.+)$/);
    if (!m || !m[2]?.trim()) return null;
    return { title: m[2].trim(), notes: '', dueDate: '', listName: '', done: (m[1] ?? '').toLowerCase() === 'x' };
  }).filter((x): x is ImportedTask => !!x);
}
