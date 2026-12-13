import { AppState, emptyState } from '../domain/types';
import { migrateState } from '../domain/logic';

/**
 * Persistência local em IndexedDB (sem dependências).
 * - Registro "state": dados da aplicação (vai para o backup).
 * - Registro "businessmap-key": chave de API, separada e NUNCA exportada.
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

export async function loadState(): Promise<AppState> {
  try {
    const raw = await kvGet<unknown>('state');
    return raw ? migrateState(raw) : emptyState();
  } catch {
    return emptyState();
  }
}
export const saveState = (s: AppState) => kvSet('state', s);
export const loadApiKey = () => kvGet<string>('businessmap-key');
export const saveApiKey = (key: string) =>
  key ? kvSet('businessmap-key', key) : kvDelete('businessmap-key');
