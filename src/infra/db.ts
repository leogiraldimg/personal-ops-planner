import { AppState } from '../domain/types';
import { migrateState } from '../domain/logic';

/**
 * IndexedDB guarda SOMENTE:
 * - "file-handle": FileSystemFileHandle do .sqlite escolhido (para reabrir);
 * - "businessmap-key": chave de API, separada e NUNCA exportada;
 * - "state": estado legado da versão anterior, apenas para migração única.
 * Os dados da aplicação vivem no arquivo SQLite no disco.
 */
const DB_NAME = 'personal-ops-planner';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kvGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}
async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function kvDelete(key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Estado da versão anterior (IndexedDB), só para migração. Null se não houver dados. */
export async function loadLegacyState(): Promise<AppState | null> {
  try {
    const raw = await kvGet<unknown>('state');
    if (!raw) return null;
    const state = migrateState(raw);
    const hasData = state.themes.length + state.people.length
      + state.tasks.length + state.tickets.length > 0;
    return hasData ? state : null;
  } catch {
    return null;
  }
}
export const clearLegacyState = () => kvDelete('state');

export const loadFileHandle = () => kvGet<FileSystemFileHandle>('file-handle');
export const saveFileHandle = (handle: FileSystemFileHandle) => kvSet('file-handle', handle);
export const clearFileHandle = () => kvDelete('file-handle');

export const loadApiKey = () => kvGet<string>('businessmap-key');
export const saveApiKey = (key: string) =>
  key ? kvSet('businessmap-key', key) : kvDelete('businessmap-key');
