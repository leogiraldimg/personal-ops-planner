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
  let proxyUrl;
  try {
    proxyUrl = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    const error = new Error('Configuração de proxy corporativo inválida.');
    error.code = 'BUSINESSMAP_PROXY_CONFIG_INVALID';
    throw error;
  }
  if (!['http:', 'https:'].includes(proxyUrl.protocol) || !proxyUrl.hostname) {
    const error = new Error('Configuração de proxy corporativo inválida.');
    error.code = 'BUSINESSMAP_PROXY_CONFIG_INVALID';
    throw error;
  }
  return proxyUrl.toString();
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
  const key = `${proxyUrl}\n${ca ? 'ca' : 'default'}\n${tlsVerifyDisabled ? 'verify-false' : 'verify'}`;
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

export {
  createCorporateFetch,
  isBusinessmapTlsVerifyDisabled,
  isNoProxyMatch,
  selectCorporateProxy,
};
