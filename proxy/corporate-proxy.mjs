/**
 * Fetch upstream do Businessmap no Node (Vite dev/preview e diagnóstico).
 *
 * O navegador corporativo costuma usar proxy/PAC/CA do sistema, mas o fetch
 * do Node ignora isso. Este módulo respeita as variáveis convencionais
 * HTTPS_PROXY/https_proxy/HTTP_PROXY/http_proxy e NO_PROXY/no_proxy somente
 * neste caminho Node; nada daqui entra no bundle do navegador nem no
 * _worker.js do Cloudflare Pages.
 *
 * Nunca registra a URL do proxy (ela pode conter credenciais).
 */
import { readFileSync } from 'node:fs';
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';

function firstEnvValue(env, names) {
  for (const name of names) {
    const value = env?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function parseNoProxyEntry(entry) {
  let value = entry.trim().toLowerCase();
  if (!value) return null;
  if (value === '*') return { host: '*', port: '' };
  value = value.replace(/^https?:\/\//, '').split('/')[0];
  // Remove userinfo defensivamente; NO_PROXY normalmente não o contém.
  value = value.split('@').pop();
  let host = value;
  let port = '';
  const portMatch = value.match(/^(.*):(\d{1,5})$/);
  if (portMatch) {
    host = portMatch[1];
    port = portMatch[2];
  }
  host = host.replace(/^\./, '').replace(/\.$/, '');
  return host ? { host, port } : null;
}

/** True quando NO_PROXY/no_proxy dispensa o proxy para a URL alvo. */
function isNoProxyMatch(env, targetUrl) {
  const raw = firstEnvValue(env, ['NO_PROXY', 'no_proxy']);
  if (!raw) return false;
  const target = new URL(targetUrl);
  const targetHost = target.hostname.toLowerCase().replace(/\.$/, '');
  const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80');
  return raw.split(/[\s,]+/).some((entry) => {
    const parsed = parseNoProxyEntry(entry);
    if (!parsed) return false;
    if (parsed.host === '*') return true;
    if (parsed.port && parsed.port !== targetPort) return false;
    return targetHost === parsed.host || targetHost.endsWith(`.${parsed.host}`);
  });
}

const MAX_PROXY_URL_LENGTH = 2048;
const MAX_NO_PROXY_LENGTH = 4096;
const MAX_PROXY_HEADER_LENGTH = 8192;

function proxyConfigError() {
  const error = new Error('Configuração de proxy corporativo inválida.');
  error.code = 'BUSINESSMAP_PROXY_CONFIG_INVALID';
  return error;
}

/** Valida uma URL de proxy (http/https, sem caminho/query) sem ecoar credenciais. */
function validateProxyUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  if (value.length > MAX_PROXY_URL_LENGTH || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw proxyConfigError();
  }
  let proxyUrl;
  try {
    proxyUrl = new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    throw proxyConfigError();
  }
  if (!['http:', 'https:'].includes(proxyUrl.protocol)
    || !proxyUrl.hostname
    || (proxyUrl.pathname && proxyUrl.pathname !== '/')
    || proxyUrl.search
    || proxyUrl.hash) {
    throw proxyConfigError();
  }
  return proxyUrl.toString();
}

const NO_PROXY_ENTRY_RE = /^(\*|\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

function validateNoProxy(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  if (value.length > MAX_NO_PROXY_LENGTH) throw proxyConfigError();
  const entries = value.split(/[\s,]+/).filter(Boolean);
  for (const entry of entries) {
    const candidate = entry.replace(/^https?:\/\//i, '').split('/')[0].split('@').pop();
    if (!NO_PROXY_ENTRY_RE.test(candidate)) throw proxyConfigError();
    const port = candidate.match(/:(\d{1,5})$/)?.[1];
    if (port && Number(port) > 65535) throw proxyConfigError();
  }
  return entries.join(',');
}

/**
 * Decodifica a configuração de proxy vinda da UI local (header base64url).
 * Somente o middleware Vite deve chamar isto; o worker Cloudflare rejeita o
 * header antes. Nunca registra o conteúdo (pode conter senha de proxy).
 */
function decodeCorporateProxyHeader(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_PROXY_HEADER_LENGTH
    || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw proxyConfigError();
  }
  let parsed;
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  } catch {
    throw proxyConfigError();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw proxyConfigError();
  }
  const allowed = new Set(['httpProxy', 'httpsProxy', 'noProxy']);
  if (Object.keys(parsed).some((key) => !allowed.has(key))) throw proxyConfigError();
  for (const key of allowed) {
    if (parsed[key] !== undefined && typeof parsed[key] !== 'string') {
      throw proxyConfigError();
    }
  }
  const config = {
    httpProxy: validateProxyUrl(parsed.httpProxy ?? ''),
    httpsProxy: validateProxyUrl(parsed.httpsProxy ?? ''),
    noProxy: validateNoProxy(parsed.noProxy ?? ''),
  };
  if (!config.httpProxy && !config.httpsProxy && !config.noProxy) {
    throw proxyConfigError();
  }
  return config;
}

const PROXY_ENV_NAMES = [
  'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy',
];

/**
 * Ambiente efetivo: configuração salva na UI (quando presente) prevalece
 * sobre as variáveis de ambiente para HTTP/HTTPS/NO_PROXY; CA e
 * BUSINESSMAP_TLS_VERIFY continuam vindo do processo local.
 */
function effectiveProxyEnv(env, uiConfig) {
  if (!uiConfig) return { ...(env ?? {}) };
  const effective = { ...(env ?? {}) };
  for (const name of PROXY_ENV_NAMES) delete effective[name];
  if (uiConfig.httpProxy) effective.HTTP_PROXY = uiConfig.httpProxy;
  if (uiConfig.httpsProxy) effective.HTTPS_PROXY = uiConfig.httpsProxy;
  if (uiConfig.noProxy) effective.NO_PROXY = uiConfig.noProxy;
  return effective;
}

/** Origem efetiva do proxy para diagnóstico/UI: ui, env, no-proxy-* ou direct. */
function effectiveProxySource(env, uiConfig, targetUrl) {
  const effective = effectiveProxyEnv(env, uiConfig);
  const source = uiConfig ? 'ui' : 'env';
  const hasProxy = Boolean(firstEnvValue(effective, [
    'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy',
  ]));
  if (hasProxy && isNoProxyMatch(effective, targetUrl)) return `no-proxy-${source}`;
  if (selectCorporateProxy(effective, targetUrl)) return source;
  return 'direct';
}

/**
 * Seleciona o proxy corporativo para uma URL, ou '' para conexão direta.
 * Para alvo HTTPS prefere HTTPS_PROXY e aceita HTTP_PROXY como fallback
 * (convenção comum em redes corporativas); idem, invertido, para HTTP.
 * Lança erro com código sanitizado se a variável estiver malformada.
 */
function selectCorporateProxy(env, targetUrl) {
  const target = new URL(targetUrl);
  if (isNoProxyMatch(env, target)) return '';
  const names = target.protocol === 'https:'
    ? ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']
    : ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy'];
  const raw = firstEnvValue(env, names);
  if (!raw) return '';
  return validateProxyUrl(raw);
}

/**
 * Opt-in LOCAL e escopado de verify=false, autorizado explicitamente pelo
 * usuário para o ambiente corporativo: somente BUSINESSMAP_TLS_VERIFY=false
 * (valor inequívoco) no processo Vite/diagnóstico desativa a verificação
 * TLS, e apenas no fetch upstream do Businessmap (combinável com proxy
 * corporativo). Nunca é padrão, nunca entra no worker/homologação e não usa
 * NODE_TLS_REJECT_UNAUTHORIZED global. Risco: MITM pode capturar Client
 * Secret/token; prefira CA corporativa/system-ca quando possível.
 */
function isBusinessmapTlsVerifyDisabled(env) {
  const value = env?.BUSINESSMAP_TLS_VERIFY;
  return typeof value === 'string' && value.trim().toLowerCase() === 'false';
}

const agentsByKey = new Map();
let cachedCa = { path: '', content: null };

/**
 * CA corporativa opcional via BUSINESSMAP_CA_CERT_PATH (PEM), com
 * verificação TLS ligada. Alternativas: NODE_EXTRA_CA_CERTS (lido na
 * partida do Node) ou --use-system-ca nas versões do Node que suportam.
 */
function corporateCa(env) {
  const path = firstEnvValue(env, ['BUSINESSMAP_CA_CERT_PATH']);
  if (!path) return null;
  if (cachedCa.path === path && cachedCa.content) return cachedCa.content;
  try {
    const content = readFileSync(path, 'utf8');
    if (!content.includes('BEGIN CERTIFICATE')) throw new Error('invalid pem');
    cachedCa = { path, content };
    return content;
  } catch {
    const error = new Error('CA corporativa configurada não pôde ser lida.');
    error.code = 'BUSINESSMAP_CA_CONFIG_INVALID';
    throw error;
  }
}

function agentFor(proxyUrl, ca, tlsVerifyDisabled = false) {
  let caKey = 'default';
  if (ca) {
    let hash = 0;
    for (let i = 0; i < ca.length; i += 1) hash = ((hash * 31) + ca.charCodeAt(i)) >>> 0;
    caKey = `ca-${ca.length}-${hash}`;
  }
  const key = `${proxyUrl}\n${caKey}\n${tlsVerifyDisabled ? 'verify-false' : 'verify'}`;
  let agent = agentsByKey.get(key);
  if (!agent) {
    const tls = {
      ...(ca ? { ca } : {}),
      ...(tlsVerifyDisabled ? { rejectUnauthorized: false } : {}),
    };
    agent = proxyUrl
      ? new ProxyAgent(Object.keys(tls).length > 0
        ? { uri: proxyUrl, requestTls: tls, proxyTls: tls }
        : proxyUrl)
      : new Agent({ connect: tls });
    agentsByKey.set(key, agent);
  }
  return agent;
}

/**
 * Cria um fetch compatível com o proxy same-origin. Sem variáveis de proxy,
 * usa o fetch global do Node; com proxy, usa undici + ProxyAgent.
 * `fetchImpl`/`proxyFetchImpl` são injetáveis para testes.
 */
function createCorporateFetch(env = process.env, options = {}) {
  const directFetch = options.fetchImpl ?? fetch;
  const proxyFetch = options.proxyFetchImpl ?? undiciFetch;
  return async (input, init = {}) => {
    const targetUrl = typeof input === 'string' || input instanceof URL
      ? String(input)
      : input.url;
    const proxyUrl = selectCorporateProxy(env, targetUrl);
    const ca = corporateCa(env);
    const tlsVerifyDisabled = isBusinessmapTlsVerifyDisabled(env);
    if (!proxyUrl && !ca && !tlsVerifyDisabled) return directFetch(input, init);
    return proxyFetch(input, {
      ...init,
      dispatcher: agentFor(proxyUrl, ca, tlsVerifyDisabled),
    });
  };
}

/**
 * Fetch por requisição com a configuração da UI local (se houver) prevalecendo
 * sobre o ambiente. Dispatcher é resolvido a cada chamada; agentes undici são
 * cacheados por proxy/CA/verify dentro do processo.
 */
function createCorporateFetchForConfig(env = process.env, uiConfig = null, options = {}) {
  return createCorporateFetch(effectiveProxyEnv(env, uiConfig), options);
}

export {
  createCorporateFetch,
  createCorporateFetchForConfig,
  decodeCorporateProxyHeader,
  effectiveProxyEnv,
  effectiveProxySource,
  isBusinessmapTlsVerifyDisabled,
  isNoProxyMatch,
  selectCorporateProxy,
  validateNoProxy,
  validateProxyUrl,
};
