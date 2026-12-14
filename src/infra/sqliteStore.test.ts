import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AppState, emptyState } from '../domain/types';
import { base64ToBytes, bytesToBase64 } from '../domain/logic';
import {
  exportDatabase, initSqlite, isSqliteBytes, openDatabase, readState, writeState,
} from './sqliteStore';
import { SaveQueue } from './fileStore';

const wasmBinary = readFileSync(
  new URL('../../node_modules/sql.js/dist/sql-wasm.wasm', import.meta.url),
).buffer as ArrayBuffer;

const richState = (): AppState => ({
  ...emptyState(),
  settings: { wipLimit: 3, staleDays: 4, businessmapSubdomain: 'empresa' },
  people: [
    { id: 'p1', name: 'Ana', email: 'ana@exemplo.com', role: 'Dev', notes: '', archived: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'p2', name: 'Bruno', email: '', role: '', notes: 'nota', archived: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  ],
  themes: [
    { id: 't1', name: 'Tema', parentId: null, description: 'obj', color: '#111111', ownerId: 'p1', stakeholderIds: ['p2'], health: 'amarelo', milestones: 'm', risks: 'r', decisions: 'd', archived: false, order: 0, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 't2', name: 'Subtema', parentId: 't1', description: '', color: '#222222', ownerId: null, stakeholderIds: [], health: 'verde', milestones: '', risks: '', decisions: '', archived: false, order: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  ],
  tickets: [
    { id: '123', title: 'Ticket', board: 'Board', column: 'Doing', owner: 'Ana', dueDate: '2026-02-01', url: 'https://exemplo/123', lastSyncedAt: '2026-01-02T00:00:00Z', manual: false },
  ],
  ticketComments: [
    { id: 'tc1', ticketId: '123', body: 'Comentário local\nsegunda linha', createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z' },
  ],
  ticketAttachments: [
    { id: 'ta1', ticketId: '123', commentId: null, name: 'direto.bin', mimeType: 'application/octet-stream', size: 5, dataBase64: bytesToBase64(new Uint8Array([0, 1, 2, 250, 255])), createdAt: '2026-01-02T00:00:00Z' },
    { id: 'ta2', ticketId: '123', commentId: 'tc1', name: 'nota.txt', mimeType: 'text/plain', size: 4, dataBase64: bytesToBase64(new TextEncoder().encode('nota')), createdAt: '2026-01-02T01:00:00Z' },
  ],
  tasks: [
    {
      id: 'a1', title: 'Tarefa', description: 'desc', nextStep: 'passo', type: 'delegada',
      status: 'em-andamento', priority: 'alta', ownerId: 'p1', stakeholderIds: ['p2'],
      themeId: 't2', dueDate: '2026-02-10', checkInDate: '2026-02-05', blockedReason: '',
      checklist: [{ id: 'c1', text: 'item', done: true }], notes: 'n',
      links: [{ label: 'doc', url: 'https://exemplo/doc' }],
      recurrence: 'semanal', recurrenceInterval: 2, ticketIds: ['123'],
      history: [{ at: '2026-01-01T00:00:00Z', text: 'criada' }],
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z', completedAt: null,
    },
    {
      id: 'a2', title: 'Sem tema', description: '', nextStep: '', type: 'propria',
      status: 'triagem', priority: 'media', ownerId: null, stakeholderIds: [],
      themeId: null, dueDate: '', checkInDate: '', blockedReason: '',
      checklist: [], notes: '', links: [], recurrence: 'nenhuma', recurrenceInterval: 1,
      ticketIds: [], history: [], createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z', completedAt: null,
    },
  ],
});

describe('SQLite em arquivo', () => {
  it('round-trip estado -> SQLite -> bytes -> estado preserva tudo', async () => {
    const state = richState();
    const opened = await openDatabase(new Uint8Array(0), wasmBinary);
    expect(opened.initialized).toBe(true);
    writeState(opened.db, state);
    const bytes = exportDatabase(opened.db);
    expect(isSqliteBytes(bytes)).toBe(true);
    opened.db.close();

    const reopened = await openDatabase(bytes, wasmBinary);
    expect(reopened.hadData).toBe(true);
    expect(reopened.state).toEqual(state);
    // Tabelas relacionais de verdade, não um blob JSON.
    const tables = reopened.db.exec(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    )[0]?.values.flat();
    expect(tables).toContain('tasks');
    expect(tables).toContain('task_tickets');
    expect(tables).toContain('theme_stakeholders');
    expect(tables).toContain('ticket_comments');
    expect(tables).toContain('ticket_attachments');
    expect([...base64ToBytes(reopened.state.ticketAttachments[0]!.dataBase64)])
      .toEqual([0, 1, 2, 250, 255]);
    const joined = reopened.db.exec(
      `SELECT tasks.title, themes.name, tickets.title FROM tasks
       JOIN themes ON themes.id = tasks.theme_id
       JOIN task_tickets ON task_tickets.task_id = tasks.id
       JOIN tickets ON tickets.id = task_tickets.ticket_id`,
    )[0]?.values;
    expect(joined).toEqual([['Tarefa', 'Subtema', 'Ticket']]);
    reopened.db.close();
  });

  it('arquivo vazio inicializa schema e estado vazio', async () => {
    const opened = await openDatabase(new Uint8Array(0), wasmBinary);
    expect(opened.state.tasks).toEqual([]);
    expect(readState(opened.db).settings.wipLimit).toBe(5);
    opened.db.close();
  });

  it('rejeita arquivo que não é SQLite sem sobrescrever', async () => {
    await expect(openDatabase(new TextEncoder().encode('isto não é sqlite'), wasmBinary))
      .rejects.toThrow(/não é um banco SQLite/);
  });

  it('rejeita SQLite de outra aplicação', async () => {
    const SQL = await initSqlite(wasmBinary);
    const foreign = new SQL.Database();
    foreign.run('CREATE TABLE outra (id INTEGER)');
    const bytes = foreign.export();
    foreign.close();
    await expect(openDatabase(bytes, wasmBinary)).rejects.toThrow(/não pertence/);
  });

  it('rejeita cabeçalho SQLite corrompido', async () => {
    const corrupted = new Uint8Array(200);
    corrupted.set(new TextEncoder().encode('SQLite format 3\0'));
    await expect(openDatabase(corrupted, wasmBinary)).rejects.toThrow();
  });

  it('referências órfãs são normalizadas em vez de violar FK', async () => {
    const state = richState();
    state.tasks[0]!.ownerId = 'fantasma';
    state.tasks[0]!.themeId = 'fantasma';
    state.tasks[0]!.ticketIds = ['999'];
    const opened = await openDatabase(new Uint8Array(0), wasmBinary);
    writeState(opened.db, state);
    const back = readState(opened.db);
    expect(back.tasks[0]?.ownerId).toBeNull();
    expect(back.tasks[0]?.themeId).toBeNull();
    expect(back.tasks[0]?.ticketIds).toEqual([]);
    opened.db.close();
  });
});

describe('SaveQueue', () => {
  it('serializa escritas e coalesce para o estado mais recente', async () => {
    const written: number[] = [];
    let releaseFirst: (() => void) | null = null;
    const queue = new SaveQueue<number>(async (value) => {
      if (value === 1) await new Promise<void>((r) => { releaseFirst = r; });
      written.push(value);
    });
    const p1 = queue.enqueue(1);
    const p2 = queue.enqueue(2);
    const p3 = queue.enqueue(3);
    await new Promise((r) => setTimeout(r, 10));
    expect(written).toEqual([]);
    releaseFirst!();
    await Promise.all([p1, p2, p3]);
    expect(written).toEqual([1, 3]); // 2 foi coalescido, nunca houve escrita concorrente
  });

  it('propaga erro de escrita para quem aguardava', async () => {
    const queue = new SaveQueue<number>(async () => { throw new Error('disco cheio'); });
    await expect(queue.enqueue(1)).rejects.toThrow('disco cheio');
  });
});


describe('migração e cascatas de comentários/anexos', () => {
  it('abre schema v1 sem tabelas locais, preserva dados e migra para v2', async () => {
    const state = richState();
    const opened = await openDatabase(new Uint8Array(0), wasmBinary);
    writeState(opened.db, { ...state, ticketComments: [], ticketAttachments: [] });
    opened.db.run('DROP TABLE ticket_attachments');
    opened.db.run('DROP TABLE ticket_comments');
    opened.db.run("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    const v1Bytes = exportDatabase(opened.db);
    opened.db.close();

    const migrated = await openDatabase(v1Bytes, wasmBinary);
    expect(migrated.state.tasks).toHaveLength(2);
    expect(migrated.state.tickets).toHaveLength(1);
    expect(migrated.state.ticketComments).toEqual([]);
    expect(migrated.state.ticketAttachments).toEqual([]);
    const version = migrated.db.exec("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.values;
    expect(version).toEqual([['2']]);
    // Depois da migração, o novo registro local grava normalmente.
    writeState(migrated.db, state);
    expect(readState(migrated.db).ticketAttachments).toHaveLength(2);
    migrated.db.close();
  });

  it('FKs: excluir comentário apaga seus anexos; excluir ticket apaga registro local', async () => {
    const opened = await openDatabase(new Uint8Array(0), wasmBinary);
    writeState(opened.db, richState());
    opened.db.run('PRAGMA foreign_keys = ON');
    opened.db.run("DELETE FROM ticket_comments WHERE id = 'tc1'");
    expect(opened.db.exec('SELECT id FROM ticket_attachments ORDER BY id')[0]?.values)
      .toEqual([['ta1']]);
    opened.db.run("DELETE FROM tickets WHERE id = '123'");
    expect(opened.db.exec('SELECT COUNT(*) FROM ticket_comments')[0]?.values).toEqual([[0]]);
    expect(opened.db.exec('SELECT COUNT(*) FROM ticket_attachments')[0]?.values).toEqual([[0]]);
    opened.db.close();
  });
});
