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

const jsonError = (status, error) => new Response(
  JSON.stringify({ error }),
  {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  },
);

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
async function handleBusinessmapProxy(request, fetchFn = fetch) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/businessmap/')) return null;
  if (isCrossSite(request, url)) {
    return jsonError(403, 'businessmap_proxy_cross_site_forbidden');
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
  let upstream;
  try {
    upstream = await fetchFn(upstreamUrl, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
    });
  } catch {
    return jsonError(502, 'businessmap_proxy_upstream_unavailable');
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

export { handleBusinessmapProxy, resolveBusinessmapProxyTarget };
