import type { Database } from 'sql.js';
import { AppState } from '../domain/types';
import { exportDatabase, openDatabase, writeState } from './sqliteStore';

/* Tipos mínimos da File System Access API (Chrome/Edge). */
export type FsPermission = 'granted' | 'denied' | 'prompt';
export interface PlannerFileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<{
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<FsPermission>;
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<FsPermission>;
}
interface PickerWindow {
  showOpenFilePicker?: (options?: unknown) => Promise<PlannerFileHandle[]>;
  showSaveFilePicker?: (options?: unknown) => Promise<PlannerFileHandle>;
}

export const FILE_NAME = 'personal-ops-planner.sqlite';

type LockCallback = (lock: unknown | null) => Promise<void>;
export interface PlannerLockManager {
  request(name: string, options: { ifAvailable?: boolean }, callback: LockCallback): Promise<void>;
}

/**
 * Trava de aba única idempotente dentro da mesma aba.
 *
 * O React StrictMode monta/desmonta/remonta efeitos em desenvolvimento. Se cada
 * montagem pedisse a Web Lock de novo, a primeira montagem seguraria a trava e a
 * segunda concluiria, incorretamente, que existe outra aba aberta. Por isso a
 * aquisição é compartilhada por um singleton global da aba (inclusive entre
 * recarregamentos de módulo do HMR).
 */
export class PlannerTabLock {
  private acquisition: Promise<boolean> | null = null;
  private waiting: Promise<boolean> | null = null;

  constructor(private readonly locks: PlannerLockManager | undefined) {}

  acquire(): Promise<boolean> {
    if (!this.locks) return Promise.resolve(true);
    if (!this.acquisition) {
      this.acquisition = new Promise<boolean>((resolve) => {
        void this.locks!.request(
          'personal-ops-planner-file',
          { ifAvailable: true },
          async (lock) => {
            resolve(lock != null);
            if (lock) await new Promise<never>(() => undefined);
          },
        ).catch(() => resolve(true));
      });
    }
    return this.acquisition;
  }

  /** Aguarda a outra aba fechar e então segura a trava nesta aba. */
  wait(): Promise<boolean> {
    if (!this.locks) return Promise.resolve(true);
    if (!this.waiting) {
      this.waiting = new Promise<boolean>((resolve) => {
        void this.locks!.request(
          'personal-ops-planner-file',
          {},
          async (lock) => {
            resolve(lock != null);
            if (lock) await new Promise<never>(() => undefined);
          },
        ).catch(() => resolve(false));
      });
    }
    return this.waiting;
  }
}

const tabLockGlobal = globalThis as typeof globalThis & {
  __personalOpsPlannerTabLock?: PlannerTabLock;
};
if (!tabLockGlobal.__personalOpsPlannerTabLock) {
  const locks = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { locks?: PlannerLockManager }).locks
    : undefined;
  tabLockGlobal.__personalOpsPlannerTabLock = new PlannerTabLock(locks);
}
export const plannerTabLock = tabLockGlobal.__personalOpsPlannerTabLock;
const PICKER_TYPES = [{
  description: 'Banco de dados do Personal Ops Planner (SQLite)',
  accept: { 'application/vnd.sqlite3': ['.sqlite', '.db'] },
}];

export const fileAccessSupported = (): boolean => {
  const w = window as unknown as PickerWindow;
  return typeof w.showOpenFilePicker === 'function' && typeof w.showSaveFilePicker === 'function';
};

export async function pickExistingFile(): Promise<PlannerFileHandle> {
  const w = window as unknown as PickerWindow;
  if (!w.showOpenFilePicker) throw new Error('Este navegador não suporta abrir arquivo do disco (use Chrome ou Edge).');
  const [handle] = await w.showOpenFilePicker({ types: PICKER_TYPES, multiple: false });
  if (!handle) throw new Error('Nenhum arquivo selecionado.');
  return handle;
}

export async function pickNewFile(): Promise<PlannerFileHandle> {
  const w = window as unknown as PickerWindow;
  if (!w.showSaveFilePicker) throw new Error('Este navegador não suporta criar arquivo no disco (use Chrome ou Edge).');
  return w.showSaveFilePicker({ suggestedName: FILE_NAME, types: PICKER_TYPES });
}

export async function queryFilePermission(handle: PlannerFileHandle): Promise<FsPermission> {
  if (!handle.queryPermission) return 'granted';
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

export async function requestFilePermission(handle: PlannerFileHandle): Promise<FsPermission> {
  if (!handle.requestPermission) return 'granted';
  return handle.requestPermission({ mode: 'readwrite' });
}

/**
 * Fila serializada de salvamento com coalescência: enquanto uma escrita roda,
 * apenas o estado mais recente fica pendente. Nunca há duas escritas simultâneas.
 */
export class SaveQueue<T> {
  private running = false;
  private pending: { value: T; resolve: () => void; reject: (e: unknown) => void } | null = null;
  private waiters: { resolve: () => void; reject: (e: unknown) => void }[] = [];

  constructor(private readonly write: (value: T) => Promise<void>) {}

  enqueue(value: T): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.running) {
        // Substitui o pendente: quem esperava pelo estado antigo é atendido
        // quando o estado mais novo (que o inclui) for gravado.
        if (this.pending) this.waiters.push({ resolve: this.pending.resolve, reject: this.pending.reject });
        this.pending = { value, resolve, reject };
        return;
      }
      void this.run(value, resolve, reject);
    });
  }

  private async run(
    value: T,
    resolve: () => void,
    reject: (e: unknown) => void,
  ): Promise<void> {
    this.running = true;
    try {
      await this.write(value);
      resolve();
      this.waiters.splice(0).forEach((w) => w.resolve());
    } catch (err) {
      reject(err);
      this.waiters.splice(0).forEach((w) => w.reject(err));
    } finally {
      this.running = false;
      const next = this.pending;
      this.pending = null;
      if (next) void this.run(next.value, next.resolve, next.reject);
    }
  }

  get busy(): boolean {
    return this.running || this.pending != null;
  }
}

export interface OpenedPlannerFile {
  state: AppState;
  initialized: boolean;
  hadData: boolean;
}

/**
 * Sessão com o arquivo .sqlite no disco (ou, no modo manual, apenas em memória
 * até o usuário baixar o arquivo). O banco em memória é só o motor SQLite;
 * a fonte de verdade é o arquivo gravado a cada alteração.
 */
export class PlannerFile {
  private db: Database | null = null;
  readonly queue: SaveQueue<AppState>;

  constructor(
    readonly handle: PlannerFileHandle | null,
    private readonly onSaved?: (at: Date) => void,
  ) {
    this.queue = new SaveQueue<AppState>(async (state) => {
      const bytes = this.serialize(state);
      if (this.handle) await this.writeBytes(bytes);
      this.onSaved?.(new Date());
    });
  }

  get fileName(): string {
    return this.handle?.name ?? FILE_NAME;
  }

  get manual(): boolean {
    return this.handle == null;
  }

  async open(initialState?: AppState): Promise<OpenedPlannerFile> {
    let bytes = new Uint8Array(0);
    if (this.handle) {
      const file = await this.handle.getFile();
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    const opened = await openDatabase(bytes);
    this.db = opened.db;
    if (initialState) {
      writeState(this.db, initialState);
      await this.writeBytes(exportDatabase(this.db));
      this.onSaved?.(new Date());
      return { state: initialState, initialized: opened.initialized, hadData: opened.hadData };
    }
    if (opened.initialized && this.handle) {
      // Arquivo novo/vazio: grava o schema imediatamente para o arquivo existir de fato.
      await this.writeBytes(exportDatabase(this.db));
      this.onSaved?.(new Date());
    }
    return { state: opened.state, initialized: opened.initialized, hadData: opened.hadData };
  }

  /** Abre a partir de bytes (modo manual / importação .sqlite). */
  async openFromBytes(bytes: Uint8Array): Promise<OpenedPlannerFile> {
    const opened = await openDatabase(bytes);
    this.db?.close();
    this.db = opened.db;
    return { state: opened.state, initialized: opened.initialized, hadData: opened.hadData };
  }

  /** Substitui o conteúdo pelo estado dado e grava no disco (se houver handle). */
  async replaceAndSave(state: AppState): Promise<void> {
    await this.queue.enqueue(state);
  }

  save(state: AppState): Promise<void> {
    return this.queue.enqueue(state);
  }

  /** Bytes atuais do banco para baixar/exportar. */
  exportBytes(state: AppState): Uint8Array {
    return this.serialize(state);
  }

  private serialize(state: AppState): Uint8Array {
    if (!this.db) throw new Error('Banco de dados ainda não aberto.');
    writeState(this.db, state);
    return exportDatabase(this.db);
  }

  private async writeBytes(bytes: Uint8Array): Promise<void> {
    if (!this.handle) return;
    let writable: Awaited<ReturnType<PlannerFileHandle['createWritable']>> | null = null;
    try {
      writable = await this.handle.createWritable();
      // Cópia com ArrayBuffer próprio para satisfazer BufferSource.
      await writable.write(bytes.slice().buffer as ArrayBuffer);
      await writable.close();
      writable = null;
    } catch (err) {
      if (writable?.abort) {
        try { await writable.abort(); } catch { /* mantém o erro original */ }
      }
      throw new Error(describeFileError(err));
    }
  }
}

export function describeFileError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : String(err);
  if (name === 'NotAllowedError') {
    return 'Permissão negada para gravar no arquivo. Reconecte o arquivo e autorize o acesso.';
  }
  if (name === 'NotFoundError') {
    return 'Arquivo não encontrado (movido ou apagado?). Reconecte ou crie um novo arquivo.';
  }
  if (name === 'AbortError') return 'Operação cancelada.';
  if (name === 'QuotaExceededError' || /quota|space/i.test(message)) {
    return 'Sem espaço em disco para gravar o arquivo.';
  }
  return message || 'Falha ao gravar o arquivo.';
}

export const isAbortError = (err: unknown): boolean =>
  err instanceof Error && err.name === 'AbortError';
