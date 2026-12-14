/**
 * Configuração de proxy corporativo informada na UI (Dados e configurações).
 *
 * Pode conter usuário/senha do proxy, portanto vive SOMENTE no IndexedDB
 * local, em registro separado: nunca entra no SQLite, no backup JSON, no
 * repositório nem em logs. A senha salva nunca é reexibida integralmente.
 */
export interface CorporateProxySettings {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

export const emptyCorporateProxySettings = (): CorporateProxySettings => ({
  httpProxy: '',
  httpsProxy: '',
  noProxy: '',
});

export const CORPORATE_PROXY_HEADER = 'x-planner-corporate-proxy';
export const CORPORATE_PROXY_STORAGE_KEY = 'corporate-proxy-settings';

const MAX_PROXY_URL_LENGTH = 2048;
const MAX_NO_PROXY_LENGTH = 4096;
const PASSWORD_MASK = '********';

const hasControlOrSpace = (value: string) => /[\s\u0000-\u001f\u007f]/.test(value);

function parseProxyUrl(raw: string, label: string): URL {
  const value = raw.trim();
  if (value.length > MAX_PROXY_URL_LENGTH) {
    throw new Error(`${label} é longo demais (máximo ${MAX_PROXY_URL_LENGTH} caracteres).`);
  }
  if (hasControlOrSpace(value)) {
    throw new Error(`${label} não pode conter espaços. Use o formato http://proxy.empresa:8080.`);
  }
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    throw new Error(`${label} inválido. Use o formato http://proxy.empresa:8080.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${label} usa esquema não suportado. Use http:// ou https:// (SOCKS/PAC não são suportados).`);
  }
  if (!url.hostname) {
    throw new Error(`${label} inválido: informe o host do proxy.`);
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error(`${label} não deve conter caminho, query ou fragmento.`);
  }
  return url;
}

/** Valida e normaliza uma URL de proxy; vazio continua vazio. */
export function normalizeProxyUrl(raw: string, label = 'Proxy'): string {
  if (!raw.trim()) return '';
  return parseProxyUrl(raw, label).toString().replace(/\/$/, '');
}

const NO_PROXY_ENTRY_RE = /^(\*|\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

/** Valida e normaliza NO_PROXY (lista separada por vírgulas). */
export function normalizeNoProxy(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  if (value.length > MAX_NO_PROXY_LENGTH) {
    throw new Error(`NO_PROXY é longo demais (máximo ${MAX_NO_PROXY_LENGTH} caracteres).`);
  }
  const entries = value.split(/[\s,]+/).filter(Boolean);
  for (const entry of entries) {
    const candidate = entry.replace(/^https?:\/\//i, '').split('/')[0]!.split('@').pop()!;
    if (!NO_PROXY_ENTRY_RE.test(candidate)) {
      throw new Error(`NO_PROXY contém entrada inválida: use hosts/domínios separados por vírgula (ex.: localhost,127.0.0.1,.empresa.local).`);
    }
    const port = candidate.match(/:(\d{1,5})$/)?.[1];
    if (port && Number(port) > 65535) {
      throw new Error('NO_PROXY contém porta inválida.');
    }
  }
  return entries.join(',');
}

/** Valida o conjunto completo; lança Error com mensagem segura (sem ecoar senha). */
export function normalizeCorporateProxySettings(
  settings: CorporateProxySettings,
): CorporateProxySettings {
  return {
    httpProxy: normalizeProxyUrl(settings.httpProxy, 'HTTP_PROXY'),
    httpsProxy: normalizeProxyUrl(settings.httpsProxy, 'HTTPS_PROXY'),
    noProxy: normalizeNoProxy(settings.noProxy),
  };
}

export const hasCorporateProxySettings = (settings: CorporateProxySettings | null | undefined): boolean =>
  Boolean(settings && (settings.httpProxy || settings.httpsProxy || settings.noProxy));

/** Mascara a senha de uma URL de proxy para exibição; usuário/host/porta ficam visíveis. */
export function maskProxyUrl(raw: string): string {
  if (!raw.trim()) return '';
  try {
    const url = parseProxyUrl(raw, 'Proxy');
    if (url.password) url.password = PASSWORD_MASK;
    return url.toString().replace(/\/$/, '');
  } catch {
    return raw;
  }
}

export const maskCorporateProxySettings = (
  settings: CorporateProxySettings,
): CorporateProxySettings => ({
  httpProxy: maskProxyUrl(settings.httpProxy),
  httpsProxy: maskProxyUrl(settings.httpsProxy),
  noProxy: settings.noProxy,
});

/**
 * Reconcilia o rascunho da UI com o valor salvo: onde a senha continua
 * mascarada, reaproveita a senha salva (permitindo trocar host/porta sem
 * redigitar a senha). Campo limpo continua limpo (remoção explícita do campo).
 */
function mergeMaskedProxyUrl(draft: string, saved: string, label: string): string {
  const value = draft.trim();
  if (!value) return '';
  if (!value.includes(PASSWORD_MASK)) return normalizeProxyUrl(value, label);
  if (!saved) {
    throw new Error(`${label} contém senha mascarada sem valor salvo correspondente; redigite a URL completa.`);
  }
  const savedUrl = parseProxyUrl(saved, label);
  if (!savedUrl.password) {
    throw new Error(`${label} contém senha mascarada sem valor salvo correspondente; redigite a URL completa.`);
  }
  const restored = value.replace(PASSWORD_MASK, savedUrl.password);
  return normalizeProxyUrl(restored, label);
}

export function mergeCorporateProxyDraft(
  draft: CorporateProxySettings,
  saved: CorporateProxySettings | null,
): CorporateProxySettings {
  const base = saved ?? emptyCorporateProxySettings();
  return {
    httpProxy: mergeMaskedProxyUrl(draft.httpProxy, base.httpProxy, 'HTTP_PROXY'),
    httpsProxy: mergeMaskedProxyUrl(draft.httpsProxy, base.httpsProxy, 'HTTPS_PROXY'),
    noProxy: normalizeNoProxy(draft.noProxy),
  };
}

/** Codifica a configuração para o header ao proxy same-origin local (base64url UTF-8). */
export function encodeCorporateProxyHeader(settings: CorporateProxySettings): string {
  const json = JSON.stringify(normalizeCorporateProxySettings(settings));
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface CorporateProxySettingsStore {
  load: () => Promise<CorporateProxySettings | null>;
  save: (settings: CorporateProxySettings) => Promise<void>;
  clear: () => Promise<void>;
}

/**
 * Store com adaptador injetável (testável). A chave é separada e o valor
 * nunca é misturado ao estado da aplicação/SQLite/backup.
 */
export function createCorporateProxySettingsStore(adapter: {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  delete: (key: string) => Promise<void>;
}): CorporateProxySettingsStore {
  return {
    async load() {
      const raw = await adapter.get(CORPORATE_PROXY_STORAGE_KEY) as Partial<CorporateProxySettings> | null;
      if (!raw || typeof raw !== 'object') return null;
      try {
        const settings = normalizeCorporateProxySettings({
          httpProxy: typeof raw.httpProxy === 'string' ? raw.httpProxy : '',
          httpsProxy: typeof raw.httpsProxy === 'string' ? raw.httpsProxy : '',
          noProxy: typeof raw.noProxy === 'string' ? raw.noProxy : '',
        });
        return hasCorporateProxySettings(settings) ? settings : null;
      } catch {
        return null;
      }
    },
    async save(settings) {
      await adapter.set(
        CORPORATE_PROXY_STORAGE_KEY,
        normalizeCorporateProxySettings(settings),
      );
    },
    async clear() {
      await adapter.delete(CORPORATE_PROXY_STORAGE_KEY);
    },
  };
}

/** True em localhost/IP privado/.local (planner local dev/preview). */
export function isLocalPlannerOrigin(
  protocol: string,
  hostname: string,
): boolean {
  if (protocol === 'file:') return false;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1') return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
