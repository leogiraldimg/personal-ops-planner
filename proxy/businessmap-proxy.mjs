/**
 * Proxy same-origin restrito para o Businessmap.
 *
 * O navegador não consegue chamar {subdomain}.kanbanize.com diretamente:
 * o preflight CORS do Businessmap não autoriza a origem do planner. Este
 * módulo roda no servidor local do Vite (dev/preview) e no _worker.js do
 * Cloudflare Pages, encaminhando somente as rotas necessárias.
 *
 * Segurança: não é um open proxy. Subdomínio, método e caminho são validados
 * por allowlist; apenas Authorization/Accept/Content-Type são encaminhados;
 * nada é armazenado ou registrado (sem logs de credenciais/token).
 */

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TOKEN_BODY_BYTES = 4096;
// Configuração de proxy corporativo vinda da UI: SOMENTE o middleware local
// do Vite pode honrá-la. No worker Cloudflare/homologação o header é
// rejeitado, para nunca virar open proxy nem aceitar senha de proxy pública.
const CORPORATE_PROXY_HEADER = 'x-planner-corporate-proxy';

const jsonError = (status, error, cause) => new Response(
  JSON.stringify(cause ? { error, cause } : { error }),
  {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  },
);


const SAFE_UPSTREAM_CAUSES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED',
  'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EPROTO',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET', 'UND_ERR_ABORTED', 'UND_ERR_DESTROYED', 'UND_ERR_CLOSED',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'BUSINESSMAP_PROXY_CONFIG_INVALID', 'BUSINESSMAP_CA_CONFIG_INVALID', 'UPSTREAM_TIMEOUT', 'UPSTREAM_REDIRECT',
]);

/**
 * Extrai somente um código de causa conhecido/sanitizado de um erro de fetch.
 * Nunca devolve mensagem, stack, hostname interno ou qualquer valor bruto:
 * a cadeia `cause` do undici/Node pode conter detalhes da rede corporativa.
 */
function sanitizeUpstreamCause(error) {
  const queue = [error];
  const seen = new Set();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const code = typeof current.code === 'string' ? current.code : '';
    if (SAFE_UPSTREAM_CAUSES.has(code)) return code;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') {
      return 'UPSTREAM_TIMEOUT';
    }
    if (Array.isArray(current.errors)) queue.push(...current.errors);
    if (current.cause) queue.push(current.cause);
  }
  return 'UPSTREAM_FETCH_FAILED';
}

/** Aceita subdomínio puro ou URL completa .businessmap.io/.kanbanize.com. */
function normalizeBusinessmapSubdomainInput(input) {
  const host = String(input ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/)[0]
    .split('@').pop()
    .split(':')[0];
  for (const suffix of ['.businessmap.io', '.kanbanize.com']) {
    if (host.endsWith(suffix)) return host.slice(0, -suffix.length);
  }
  return host;
}

/**
 * Valida a rota /api/businessmap/{subdomain}/... e devolve o destino no
 * Businessmap, ou um erro { status, error } sem detalhes sensíveis.
 */
function resolveBusinessmapProxyTarget(method, pathname) {
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] !== 'api' || segments[1] !== 'businessmap' || segments.length < 4) {
    return { status: 404, error: 'businessmap_proxy_route_not_found' };
  }
  let subdomain;
  try {
    subdomain = decodeURIComponent(segments[2]).toLowerCase();
  } catch {
    return { status: 400, error: 'businessmap_proxy_invalid_subdomain' };
  }
  if (!SUBDOMAIN_RE.test(subdomain)) {
    return { status: 400, error: 'businessmap_proxy_invalid_subdomain' };
  }
  const rest = segments.slice(3).map((segment) => {
    try { return decodeURIComponent(segment); } catch { return ''; }
  });
  const isToken = rest.length === 2 && rest[0] === 'oauth' && rest[1] === 'token';
  if (isToken) {
    if (method !== 'POST') return { status: 405, error: 'businessmap_proxy_method_not_allowed' };
    return { subdomain, upstreamPath: '/oauth/token', kind: 'token' };
  }
  const isApi = rest[0] === 'api' && rest[1] === 'v2';
  const resource = rest.slice(2);
  const allowedGet = isApi && (
    (resource.length === 1 && ['cards', 'boards', 'users'].includes(resource[0]))
    || (resource.length === 2 && resource[0] === 'cards' && ID_RE.test(resource[1]))
    || (resource.length === 3 && resource[0] === 'boards' && ID_RE.test(resource[1]) && resource[2] === 'columns')
  );
  if (!allowedGet) return { status: 404, error: 'businessmap_proxy_route_not_found' };
  if (method !== 'GET') return { status: 405, error: 'businessmap_proxy_method_not_allowed' };
  return {
    subdomain,
    upstreamPath: `/api/v2/${resource.map(encodeURIComponent).join('/')}`,
    kind: 'api',
  };
}

function isCrossSite(request, url) {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite === 'cross-site') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== url.host;
  } catch {
    return true;
  }
}

/**
 * Trata uma requisição do proxy. `fetchFn` é injetável para testes.
 * Retorna null quando a rota não é do proxy (para o worker servir assets).
 */
async function handleBusinessmapProxy(request, fetchFn = fetch, options = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/businessmap/')) return null;
  if (isCrossSite(request, url)) {
    return jsonError(403, 'businessmap_proxy_cross_site_forbidden');
  }
  if (request.headers.has(CORPORATE_PROXY_HEADER)
    && options.allowBrowserProxyConfig !== true) {
    return jsonError(
      400,
      'businessmap_proxy_config_not_allowed',
      'BUSINESSMAP_PROXY_CONFIG_INVALID',
    );
  }
  const target = resolveBusinessmapProxyTarget(request.method, url.pathname);
  if (!target.upstreamPath) return jsonError(target.status, target.error);

  const headers = new Headers();
  for (const name of ['authorization', 'accept', 'content-type']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has('accept')) headers.set('accept', 'application/json');

  let body;
  if (target.kind === 'token') {
    body = await request.text();
    if (new TextEncoder().encode(body).byteLength > MAX_TOKEN_BODY_BYTES) {
      return jsonError(413, 'businessmap_proxy_body_too_large');
    }
    const params = new URLSearchParams(body);
    if ([...params.keys()].some((key) => key !== 'grant_type')
      || params.get('grant_type') !== 'client_credentials') {
      return jsonError(400, 'businessmap_proxy_invalid_token_request');
    }
    headers.set('content-type', 'application/x-www-form-urlencoded');
  }

  const upstreamUrl = `https://${target.subdomain}.kanbanize.com${target.upstreamPath}${target.kind === 'api' ? url.search : ''}`;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 15_000;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let upstream;
  try {
    upstream = await fetchFn(upstreamUrl, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (error) {
    return jsonError(
      502,
      'businessmap_proxy_upstream_unavailable',
      timedOut ? 'UPSTREAM_TIMEOUT' : sanitizeUpstreamCause(error),
    );
  } finally {
    clearTimeout(timer);
  }

  // Não seguir redirect: além de o endpoint esperado responder diretamente,
  // seguir Location poderia sair da allowlist (ex.: portal de login/proxy
  // corporativo). O status vira diagnóstico sanitizado para o cliente.
  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonError(
      502,
      'businessmap_proxy_upstream_redirect',
      `HTTP_${upstream.status}`,
    );
  }

  const responseHeaders = new Headers();
  const contentType = upstream.headers.get('content-type');
  if (contentType) responseHeaders.set('content-type', contentType);
  responseHeaders.set('cache-control', 'no-store');
  responseHeaders.set('x-content-type-options', 'nosniff');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export {
  CORPORATE_PROXY_HEADER,
  handleBusinessmapProxy,
  normalizeBusinessmapSubdomainInput,
  resolveBusinessmapProxyTarget,
  sanitizeUpstreamCause,
};
