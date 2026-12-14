import { AppState } from '../domain/types';
import { migrateState } from '../domain/logic';
import {
  CorporateProxySettings,
  createCorporateProxySettingsStore,
} from './proxySettings';

/**
 * IndexedDB guarda SOMENTE:
 * - "file-handle": FileSystemFileHandle do .sqlite escolhido (para reabrir);
 * - "businessmap-oauth": Client ID/secret OAuth, separados e NUNCA exportados;
 * - "corporate-proxy-settings": HTTP/HTTPS/NO_PROXY da UI (pode conter senha
 *   de proxy), separado e NUNCA exportado;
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

export interface BusinessmapOAuthCredentials {
  clientId: string;
  clientSecret: string;
}

const LEGACY_BUSINESSMAP_KEY = 'businessmap-key';
const BUSINESSMAP_OAUTH_KEY = 'businessmap-oauth';

/**
 * Carrega as credenciais OAuth e apaga o registro legado da autenticação
 * anterior, para não manter segredo antigo no navegador.
 */
export async function loadBusinessmapOAuth(): Promise<BusinessmapOAuthCredentials | null> {
  await kvDelete(LEGACY_BUSINESSMAP_KEY).catch(() => undefined);
  const credentials = await kvGet<BusinessmapOAuthCredentials>(BUSINESSMAP_OAUTH_KEY);
  if (!credentials?.clientId || !credentials?.clientSecret) return null;
  return { clientId: credentials.clientId, clientSecret: credentials.clientSecret };
}

export async function saveBusinessmapOAuth(
  credentials: BusinessmapOAuthCredentials,
): Promise<void> {
  await kvDelete(LEGACY_BUSINESSMAP_KEY).catch(() => undefined);
  await kvSet(BUSINESSMAP_OAUTH_KEY, {
    clientId: credentials.clientId.trim(),
    clientSecret: credentials.clientSecret,
  });
}

export async function clearBusinessmapOAuth(): Promise<void> {
  await Promise.all([
    kvDelete(BUSINESSMAP_OAUTH_KEY),
    kvDelete(LEGACY_BUSINESSMAP_KEY),
  ]);
}

const corporateProxyStore = createCorporateProxySettingsStore({
  get: (key) => kvGet(key),
  set: (key, value) => kvSet(key, value),
  delete: (key) => kvDelete(key),
});

export const loadCorporateProxySettings = (): Promise<CorporateProxySettings | null> =>
  corporateProxyStore.load().catch(() => null);
export const saveCorporateProxySettings = (
  settings: CorporateProxySettings,
): Promise<void> => corporateProxyStore.save(settings);
export const clearCorporateProxySettings = (): Promise<void> =>
  corporateProxyStore.clear();
