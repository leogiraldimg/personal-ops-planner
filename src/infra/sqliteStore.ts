import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import {
  AppState, Health, Person, Priority, RecurrenceKind, SCHEMA_VERSION, Status,
  Task, TaskType, Theme, Ticket, TicketAttachment, TicketComment, emptyState,
} from '../domain/types';
import { base64ToBytes, bytesToBase64, migrateState } from '../domain/logic';

/**
 * SQLite real (sql.js/WASM) com schema relacional versionado.
 * O arquivo .sqlite escolhido pelo usuário é a ÚNICA fonte principal dos dados:
 * carregamos os bytes, operamos em memória e exportamos os bytes de volta ao disco.
 * As credenciais OAuth do Businessmap nunca entram neste banco.
 */
export const SQLITE_APP_ID = 'personal-ops-planner';
export const SQLITE_SCHEMA_VERSION = 2;
const HEADER = 'SQLite format 3\0';

let sqlPromise: Promise<SqlJsStatic> | null = null;

/** Inicializa o motor SQLite. No navegador o WASM vem embutido no build. */
export function initSqlite(wasmBinary?: ArrayBuffer): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      if (wasmBinary) return initSqlJs({ wasmBinary });
      const { default: wasmUrl } = await import('sql.js/dist/sql-wasm.wasm?url');
      const res = await fetch(wasmUrl);
      if (!res.ok) throw new Error(`Falha ao carregar o motor SQLite (HTTP ${res.status}).`);
      return initSqlJs({ wasmBinary: await res.arrayBuffer() });
    })();
  }
  return sqlPromise;
}

export function isSqliteBytes(bytes: Uint8Array): boolean {
  if (bytes.length < HEADER.length) return false;
  for (let i = 0; i < HEADER.length; i++) {
    if (bytes[i] !== HEADER.charCodeAt(i)) return false;
  }
  return true;
}

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  wip_limit INTEGER NOT NULL,
  stale_days INTEGER NOT NULL,
  businessmap_subdomain TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS themes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES themes(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#2563eb',
  owner_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  health TEXT NOT NULL DEFAULT 'verde',
  milestones TEXT NOT NULL DEFAULT '',
  risks TEXT NOT NULL DEFAULT '',
  decisions TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_themes_parent ON themes(parent_id);
CREATE TABLE IF NOT EXISTS theme_stakeholders (
  theme_id TEXT NOT NULL REFERENCES themes(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (theme_id, person_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  next_step TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  owner_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  theme_id TEXT REFERENCES themes(id) ON DELETE SET NULL,
  due_date TEXT NOT NULL DEFAULT '',
  check_in_date TEXT NOT NULL DEFAULT '',
  blocked_reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recurrence TEXT NOT NULL DEFAULT 'nenhuma',
  recurrence_interval INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_theme ON tasks(theme_id);
CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(owner_id);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
CREATE TABLE IF NOT EXISTS task_stakeholders (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (task_id, person_id)
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_checklist_task ON checklist_items(task_id);
CREATE TABLE IF NOT EXISTS task_links (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS task_history (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  text TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_history_task ON task_history(task_id);
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  board TEXT NOT NULL DEFAULT '',
  column_name TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  last_synced_at TEXT,
  manual INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS task_tickets (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (task_id, ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_task_tickets_ticket ON task_tickets(ticket_id);
CREATE TABLE IF NOT EXISTS ticket_comments (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_comments_ticket ON ticket_comments(ticket_id, created_at);
CREATE TABLE IF NOT EXISTS ticket_attachments (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES ticket_comments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket ON ticket_attachments(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_comment ON ticket_attachments(comment_id);
`;

type Row = Record<string, unknown>;

function queryAll(db: Database, sql: string, params: unknown[] = []): Row[] {
  const stmt = db.prepare(sql);
  try {
    if (params.length) stmt.bind(params as never[]);
    const rows: Row[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as Row);
    return rows;
  } finally {
    stmt.free();
  }
}
const one = (db: Database, sql: string, params: unknown[] = []): Row | null =>
  queryAll(db, sql, params)[0] ?? null;
const str = (v: unknown, fallback = ''): string => (v == null ? fallback : String(v));
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (v: unknown): boolean => num(v) !== 0;
const nullable = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

function tableNames(db: Database): string[] {
  return queryAll(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .map((r) => str(r.name));
}

export interface OpenedDatabase {
  db: Database;
  state: AppState;
  /** true quando o arquivo estava vazio e o schema foi inicializado agora. */
  initialized: boolean;
  /** true quando já havia dados do planner no arquivo. */
  hadData: boolean;
}

/**
 * Abre (ou inicializa) um banco a partir dos bytes do arquivo.
 * - bytes vazios: banco novo com schema.
 * - bytes SQLite de outra aplicação / corrompidos: erro, sem sobrescrever nada.
 */
export async function openDatabase(bytes: Uint8Array, wasmBinary?: ArrayBuffer): Promise<OpenedDatabase> {
  const SQL = await initSqlite(wasmBinary);
  if (bytes.length === 0) {
    const db = new SQL.Database();
    initializeSchema(db);
    return { db, state: emptyState(), initialized: true, hadData: false };
  }
  if (!isSqliteBytes(bytes)) {
    throw new Error('Arquivo inválido: não é um banco SQLite (cabeçalho não reconhecido). Nada foi sobrescrito.');
  }
  let db: Database;
  try {
    db = new SQL.Database(bytes);
  } catch {
    throw new Error('Arquivo SQLite corrompido ou ilegível. Nada foi sobrescrito.');
  }
  try {
    const integrity = one(db, 'PRAGMA integrity_check');
    const integrityValue = integrity ? str(Object.values(integrity)[0]) : '';
    if (integrityValue !== 'ok') {
      throw new Error(`Arquivo SQLite com problema de integridade (${integrityValue || 'desconhecido'}). Nada foi sobrescrito.`);
    }
    const tables = tableNames(db);
    if (tables.length === 0) {
      initializeSchema(db);
      return { db, state: emptyState(), initialized: true, hadData: false };
    }
    if (!tables.includes('meta')) {
      throw new Error('Este arquivo SQLite não pertence ao Personal Ops Planner. Nada foi sobrescrito.');
    }
    const appRow = one(db, "SELECT value FROM meta WHERE key = 'app'");
    if (!appRow || str(appRow.value) !== SQLITE_APP_ID) {
      throw new Error('Este arquivo SQLite não pertence ao Personal Ops Planner. Nada foi sobrescrito.');
    }
    const versionRow = one(db, "SELECT value FROM meta WHERE key = 'schema_version'");
    const version = num(versionRow?.value, 0);
    if (version > SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `Arquivo criado por uma versão mais nova do planner (schema ${version} > ${SQLITE_SCHEMA_VERSION}). Atualize a aplicação. Nada foi sobrescrito.`,
      );
    }
    migrateSchema(db, version);
    const state = readState(db);
    const hadData = state.themes.length + state.people.length + state.tasks.length + state.tickets.length
      + state.ticketComments.length + state.ticketAttachments.length > 0;
    return { db, state, initialized: false, hadData };
  } catch (err) {
    db.close();
    throw err;
  }
}

function initializeSchema(db: Database): void {
  db.run(SCHEMA_SQL);
  db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', ['app', SQLITE_APP_ID]);
  db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', ['schema_version', String(SQLITE_SCHEMA_VERSION)]);
  db.run('INSERT OR IGNORE INTO settings(id, wip_limit, stale_days, businessmap_subdomain) VALUES (1, 5, 7, ?)', ['']);
}

/** Migrações incrementais do schema do arquivo. v2 adiciona comentários/anexos locais. */
function migrateSchema(db: Database, fromVersion: number): void {
  if (fromVersion < 1) {
    initializeSchema(db);
    return;
  }
  // v1 -> v2: SCHEMA_SQL usa CREATE TABLE/INDEX IF NOT EXISTS, preservando todos os dados.
  db.run(SCHEMA_SQL);
  db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)',
    ['schema_version', String(SQLITE_SCHEMA_VERSION)]);
}

export function readState(db: Database): AppState {
  const settingsRow = one(db, 'SELECT * FROM settings WHERE id = 1');
  const people: Person[] = queryAll(db, 'SELECT * FROM people ORDER BY created_at, name').map((r) => ({
    id: str(r.id), name: str(r.name), email: str(r.email), role: str(r.role),
    notes: str(r.notes), archived: bool(r.archived),
    createdAt: str(r.created_at), updatedAt: str(r.updated_at),
  }));
  const themeStakeholders = queryAll(db, 'SELECT * FROM theme_stakeholders ORDER BY position');
  const themes: Theme[] = queryAll(db, 'SELECT * FROM themes ORDER BY sort_order, created_at').map((r) => ({
    id: str(r.id), name: str(r.name), parentId: nullable(r.parent_id),
    description: str(r.description), color: str(r.color, '#2563eb'),
    ownerId: nullable(r.owner_id),
    stakeholderIds: themeStakeholders.filter((s) => s.theme_id === r.id).map((s) => str(s.person_id)),
    health: (str(r.health, 'verde') as Health),
    milestones: str(r.milestones), risks: str(r.risks), decisions: str(r.decisions),
    archived: bool(r.archived), order: num(r.sort_order),
    createdAt: str(r.created_at), updatedAt: str(r.updated_at),
  }));
  const taskStakeholders = queryAll(db, 'SELECT * FROM task_stakeholders ORDER BY position');
  const checklist = queryAll(db, 'SELECT * FROM checklist_items ORDER BY position');
  const links = queryAll(db, 'SELECT * FROM task_links ORDER BY position');
  const history = queryAll(db, 'SELECT * FROM task_history ORDER BY position');
  const taskTickets = queryAll(db, 'SELECT * FROM task_tickets ORDER BY position');
  const tasks: Task[] = queryAll(db, 'SELECT * FROM tasks ORDER BY created_at').map((r) => ({
    id: str(r.id), title: str(r.title), description: str(r.description),
    nextStep: str(r.next_step), type: str(r.type, 'propria') as TaskType,
    status: str(r.status, 'triagem') as Status, priority: str(r.priority, 'media') as Priority,
    ownerId: nullable(r.owner_id),
    stakeholderIds: taskStakeholders.filter((s) => s.task_id === r.id).map((s) => str(s.person_id)),
    themeId: nullable(r.theme_id),
    dueDate: str(r.due_date), checkInDate: str(r.check_in_date),
    blockedReason: str(r.blocked_reason),
    checklist: checklist.filter((c) => c.task_id === r.id)
      .map((c) => ({ id: str(c.id), text: str(c.text), done: bool(c.done) })),
    notes: str(r.notes),
    links: links.filter((l) => l.task_id === r.id)
      .map((l) => ({ label: str(l.label), url: str(l.url) })),
    recurrence: str(r.recurrence, 'nenhuma') as RecurrenceKind,
    recurrenceInterval: Math.max(1, num(r.recurrence_interval, 1)),
    ticketIds: taskTickets.filter((t) => t.task_id === r.id).map((t) => str(t.ticket_id)),
    history: history.filter((h) => h.task_id === r.id)
      .map((h) => ({ at: str(h.at), text: str(h.text) })),
    createdAt: str(r.created_at), updatedAt: str(r.updated_at),
    completedAt: nullable(r.completed_at),
  }));
  const tickets: Ticket[] = queryAll(db, 'SELECT * FROM tickets ORDER BY id').map((r) => ({
    id: str(r.id), title: str(r.title), board: str(r.board), column: str(r.column_name),
    owner: str(r.owner), dueDate: str(r.due_date), url: str(r.url),
    lastSyncedAt: nullable(r.last_synced_at), manual: bool(r.manual),
  }));
  const ticketComments: TicketComment[] = queryAll(
    db, 'SELECT * FROM ticket_comments ORDER BY created_at, id',
  ).map((r) => ({
    id: str(r.id), ticketId: str(r.ticket_id), body: str(r.body),
    createdAt: str(r.created_at), updatedAt: str(r.updated_at),
  }));
  const ticketAttachments: TicketAttachment[] = queryAll(
    db, 'SELECT * FROM ticket_attachments ORDER BY created_at, id',
  ).map((r) => {
    const data = r.data instanceof Uint8Array ? r.data : new Uint8Array();
    return {
      id: str(r.id), ticketId: str(r.ticket_id), commentId: nullable(r.comment_id),
      name: str(r.name, 'arquivo'), mimeType: str(r.mime_type, 'application/octet-stream'),
      size: data.length, dataBase64: bytesToBase64(data), createdAt: str(r.created_at),
    };
  });
  return migrateState({
    schemaVersion: SCHEMA_VERSION,
    themes, people, tasks, tickets, ticketComments, ticketAttachments,
    settings: {
      wipLimit: Math.max(1, num(settingsRow?.wip_limit, 5)),
      staleDays: Math.max(1, num(settingsRow?.stale_days, 7)),
      businessmapSubdomain: str(settingsRow?.businessmap_subdomain),
    },
  });
}

/**
 * Grava o estado inteiro nas tabelas relacionais numa única transação.
 * Referências órfãs (pessoa/tema/ticket removidos) são normalizadas para NULL/ignoradas
 * para nunca violar FKs.
 */
export function writeState(db: Database, rawState: AppState): void {
  const state = migrateState(rawState);
  const personIds = new Set(state.people.map((p) => p.id));
  const themeIds = new Set(state.themes.map((t) => t.id));
  const ticketIds = new Set(state.tickets.map((t) => t.id));
  const personOrNull = (id: string | null) => (id && personIds.has(id) ? id : null);
  const themeOrNull = (id: string | null) => (id && themeIds.has(id) ? id : null);

  db.run('PRAGMA foreign_keys = ON');
  db.run('BEGIN IMMEDIATE');
  try {
    for (const table of [
      'ticket_attachments', 'ticket_comments',
      'task_tickets', 'task_history', 'task_links', 'checklist_items',
      'task_stakeholders', 'tasks', 'theme_stakeholders', 'themes',
      'tickets', 'people', 'settings',
    ]) {
      db.run(`DELETE FROM ${table}`);
    }
    db.run(
      'INSERT INTO settings(id, wip_limit, stale_days, businessmap_subdomain) VALUES (1, ?, ?, ?)',
      [state.settings.wipLimit, state.settings.staleDays, state.settings.businessmapSubdomain],
    );
    for (const p of state.people) {
      db.run(
        'INSERT INTO people(id, name, email, role, notes, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [p.id, p.name, p.email, p.role, p.notes, p.archived ? 1 : 0, p.createdAt, p.updatedAt],
      );
    }
    // Temas pai antes dos subtemas para respeitar a FK de parent_id.
    const orderedThemes = [...state.themes].sort((a, b) =>
      Number(a.parentId != null) - Number(b.parentId != null) || a.order - b.order);
    for (const t of orderedThemes) {
      db.run(
        `INSERT INTO themes(id, name, parent_id, description, color, owner_id, health,
           milestones, risks, decisions, archived, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [t.id, t.name, themeOrNull(t.parentId), t.description, t.color, personOrNull(t.ownerId),
          t.health, t.milestones, t.risks, t.decisions, t.archived ? 1 : 0, t.order,
          t.createdAt, t.updatedAt],
      );
    }
    for (const t of state.themes) {
      t.stakeholderIds.filter((id) => personIds.has(id)).forEach((personId, i) => {
        db.run('INSERT OR IGNORE INTO theme_stakeholders(theme_id, person_id, position) VALUES (?, ?, ?)',
          [t.id, personId, i]);
      });
    }
    for (const ticket of state.tickets) {
      db.run(
        `INSERT INTO tickets(id, title, board, column_name, owner, due_date, url, last_synced_at, manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ticket.id, ticket.title, ticket.board, ticket.column, ticket.owner,
          ticket.dueDate, ticket.url, ticket.lastSyncedAt, ticket.manual ? 1 : 0],
      );
    }
    const commentIds = new Set(state.ticketComments.map((c) => c.id));
    for (const c of state.ticketComments) {
      if (!ticketIds.has(c.ticketId)) continue;
      db.run(
        'INSERT INTO ticket_comments(id, ticket_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [c.id, c.ticketId, c.body, c.createdAt, c.updatedAt],
      );
    }
    for (const a of state.ticketAttachments) {
      if (!ticketIds.has(a.ticketId)) continue;
      const bytes = base64ToBytes(a.dataBase64);
      db.run(
        `INSERT INTO ticket_attachments(id, ticket_id, comment_id, name, mime_type, size, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [a.id, a.ticketId, a.commentId && commentIds.has(a.commentId) ? a.commentId : null,
          a.name, a.mimeType, bytes.length, bytes, a.createdAt],
      );
    }
    for (const t of state.tasks) {
      db.run(
        `INSERT INTO tasks(id, title, description, next_step, type, status, priority, owner_id,
           theme_id, due_date, check_in_date, blocked_reason, notes, recurrence,
           recurrence_interval, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [t.id, t.title, t.description, t.nextStep, t.type, t.status, t.priority,
          personOrNull(t.ownerId), themeOrNull(t.themeId), t.dueDate, t.checkInDate,
          t.blockedReason, t.notes, t.recurrence, t.recurrenceInterval,
          t.createdAt, t.updatedAt, t.completedAt],
      );
      t.stakeholderIds.filter((id) => personIds.has(id)).forEach((personId, i) => {
        db.run('INSERT OR IGNORE INTO task_stakeholders(task_id, person_id, position) VALUES (?, ?, ?)',
          [t.id, personId, i]);
      });
      t.checklist.forEach((item, i) => {
        db.run('INSERT INTO checklist_items(id, task_id, text, done, position) VALUES (?, ?, ?, ?, ?)',
          [item.id, t.id, item.text, item.done ? 1 : 0, i]);
      });
      t.links.forEach((link, i) => {
        db.run('INSERT INTO task_links(task_id, label, url, position) VALUES (?, ?, ?, ?)',
          [t.id, link.label, link.url, i]);
      });
      t.history.forEach((entry, i) => {
        db.run('INSERT INTO task_history(task_id, at, text, position) VALUES (?, ?, ?, ?)',
          [t.id, entry.at, entry.text, i]);
      });
      t.ticketIds.filter((id) => ticketIds.has(id)).forEach((ticketId, i) => {
        db.run('INSERT OR IGNORE INTO task_tickets(task_id, ticket_id, position) VALUES (?, ?, ?)',
          [t.id, ticketId, i]);
      });
    }
    db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', ['app', SQLITE_APP_ID]);
    db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)',
      ['schema_version', String(SQLITE_SCHEMA_VERSION)]);
    db.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)',
      ['updated_at', new Date().toISOString()]);
    db.run('COMMIT');
  } catch (err) {
    try { db.run('ROLLBACK'); } catch { /* transação já encerrada */ }
    throw err;
  }
}

/** Serializa o banco para os bytes do arquivo .sqlite. */
export function exportDatabase(db: Database): Uint8Array {
  return db.export();
}
