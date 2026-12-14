import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  CORPORATE_PROXY_HEADER,
  handleBusinessmapProxy,
  normalizeBusinessmapSubdomainInput,
  resolveBusinessmapProxyTarget,
  sanitizeUpstreamCause,
} from '../../proxy/businessmap-proxy.mjs';

const origin = 'https://personal-ops-planner-dev.pages.dev';

describe('validação do proxy Businessmap', () => {
  it('aceita somente token POST e GETs necessários', () => {
    expect(resolveBusinessmapProxyTarget('POST', '/api/businessmap/minha-empresa/oauth/token'))
      .toMatchObject({ subdomain: 'minha-empresa', upstreamPath: '/oauth/token', kind: 'token' });
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/minha-empresa/api/v2/cards'))
      .toMatchObject({ upstreamPath: '/api/v2/cards', kind: 'api' });
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/minha-empresa/api/v2/boards/42/columns'))
      .toMatchObject({ upstreamPath: '/api/v2/boards/42/columns' });
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/minha-empresa/oauth/token').status).toBe(405);
    expect(resolveBusinessmapProxyTarget('POST', '/api/businessmap/minha-empresa/api/v2/cards').status).toBe(405);
    expect(resolveBusinessmapProxyTarget('DELETE', '/api/businessmap/minha-empresa/api/v2/cards/1').status).toBe(405);
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/minha-empresa/api/v2/admin/users').status).toBe(404);
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/minha-empresa/api/v2/cards/../users').status).toBe(404);
  });

  it('rejeita subdomínio inválido ou tentativa de outro host', () => {
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/-bad-/api/v2/cards').status).toBe(400);
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/evil.com/api/v2/cards').status).toBe(400);
    expect(resolveBusinessmapProxyTarget('GET', '/api/businessmap/a_b/api/v2/cards').status).toBe(400);
  });

  it('rejeita requisição cross-site sem chamar o upstream', async () => {
    const fetchFn = vi.fn(async () => new Response('{}'));
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/api/v2/cards`,
      { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' } },
    ), fetchFn as typeof fetch);
    expect(response?.status).toBe(403);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('encaminhamento do proxy Businessmap', () => {
  it('encaminha token só com headers necessários e preserva status/corpo', async () => {
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ access_token: 'token-1', expires_in: 3600 }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' } },
    ));
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/oauth/token`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Basic abc',
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Cookie: 'session=nao-encaminhar',
          Origin: origin,
        },
        body: 'grant_type=client_credentials',
      },
    ), fetchFn as typeof fetch);

    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ access_token: 'token-1' });
    expect(response?.headers.get('set-cookie')).toBeNull();
    expect(response?.headers.get('cache-control')).toBe('no-store');
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://minha-empresa.kanbanize.com/oauth/token');
    const headers = init?.headers as Headers;
    expect(headers.get('authorization')).toBe('Basic abc');
    expect(headers.get('cookie')).toBeNull();
    expect(init?.body).toBe('grant_type=client_credentials');
  });

  it('encaminha GET da API com query e Bearer', async () => {
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"data":[]}', {
      headers: { 'Content-Type': 'application/json' },
    }));
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/api/v2/cards?per_page=200`,
      { headers: { Authorization: 'Bearer token-1', Origin: origin } },
    ), fetchFn as typeof fetch);
    expect(response?.status).toBe(200);
    expect(fetchFn.mock.calls[0]![0])
      .toBe('https://minha-empresa.kanbanize.com/api/v2/cards?per_page=200');
  });

  it('rejeita corpo de token fora do grant permitido', async () => {
    const fetchFn = vi.fn(async () => new Response('{}'));
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/oauth/token`,
      { method: 'POST', body: 'grant_type=password&username=x', headers: { Origin: origin } },
    ), fetchFn as typeof fetch);
    expect(response?.status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('upstream indisponível vira 502 sem detalhes', async () => {
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/api/v2/cards`,
      { headers: { Authorization: 'Bearer token-1', Origin: origin } },
    ), vi.fn(async () => { throw new Error('segredo-no-erro'); }) as typeof fetch);
    expect(response?.status).toBe(502);
    const text = await response?.text();
    expect(text).not.toContain('segredo-no-erro');
    expect(JSON.parse(text!)).toMatchObject({ cause: 'UPSTREAM_FETCH_FAILED' });
  });

  it('devolve causa sanitizada da cadeia de erro do fetch', async () => {
    const inner = Object.assign(new Error('getaddrinfo host-interno'), { code: 'ENOTFOUND' });
    const outer = new TypeError('fetch failed', { cause: inner });
    expect(sanitizeUpstreamCause(outer)).toBe('ENOTFOUND');
    expect(sanitizeUpstreamCause(new AggregateError([
      Object.assign(new Error('x'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
    ]))).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
    expect(sanitizeUpstreamCause(new Error('qualquer segredo'))).toBe('UPSTREAM_FETCH_FAILED');

    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/oauth/token`,
      {
        method: 'POST',
        headers: { Authorization: 'Basic abc', Origin: origin },
        body: 'grant_type=client_credentials',
      },
    ), vi.fn(async () => { throw outer; }) as typeof fetch);
    expect(response?.status).toBe(502);
    await expect(response?.json()).resolves.toMatchObject({
      error: 'businessmap_proxy_upstream_unavailable',
      cause: 'ENOTFOUND',
    });
  });

  it('timeout upstream vira causa UPSTREAM_TIMEOUT', async () => {
    const fetchFn = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/api/v2/cards`,
      { headers: { Authorization: 'Bearer token-1', Origin: origin } },
    ), fetchFn as typeof fetch, { timeoutMs: 5 });
    expect(response?.status).toBe(502);
    await expect(response?.json()).resolves.toMatchObject({ cause: 'UPSTREAM_TIMEOUT' });
    expect(fetchFn.mock.calls[0]![1]?.signal).toBeDefined();
  });

  it('redirect upstream não é seguido e vira diagnóstico sanitizado', async () => {
    const response = await handleBusinessmapProxy(new Request(
      `${origin}/api/businessmap/minha-empresa/oauth/token`,
      {
        method: 'POST',
        headers: { Authorization: 'Basic abc', Origin: origin },
        body: 'grant_type=client_credentials',
      },
    ), vi.fn(async () => new Response(null, {
      status: 302,
      headers: { Location: 'https://portal-interno.example/login' },
    })) as typeof fetch);
    expect(response?.status).toBe(502);
    const text = await response?.text();
    expect(text).not.toContain('portal-interno');
    expect(JSON.parse(text!)).toMatchObject({
      error: 'businessmap_proxy_upstream_redirect',
      cause: 'HTTP_302',
    });
  });

  it('normaliza URL completa do diagnóstico', () => {
    expect(normalizeBusinessmapSubdomainInput('https://minha-empresa.businessmap.io/board'))
      .toBe('minha-empresa');
  });
});


describe('configuração de proxy da UI: worker rejeita, local aceita', () => {
  const requestWithProxyConfig = () => new Request(
    `${origin}/api/businessmap/minha-empresa/oauth/token`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Basic abc',
        Origin: origin,
        [CORPORATE_PROXY_HEADER]: 'config-codificada',
      },
      body: 'grant_type=client_credentials',
    },
  );

  it('sem allowBrowserProxyConfig (worker/homologação) rejeita sem chamar upstream', async () => {
    const fetchFn = vi.fn(async () => new Response('{}'));
    const response = await handleBusinessmapProxy(requestWithProxyConfig(), fetchFn as typeof fetch);
    expect(response?.status).toBe(400);
    await expect(response?.json()).resolves.toMatchObject({
      error: 'businessmap_proxy_config_not_allowed',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('com allowBrowserProxyConfig (middleware Vite) encaminha sem repassar o header ao upstream', async () => {
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ error: 'invalid_client' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    ));
    const response = await handleBusinessmapProxy(
      requestWithProxyConfig(),
      fetchFn as typeof fetch,
      { allowBrowserProxyConfig: true },
    );
    expect(response?.status).toBe(401);
    const headers = fetchFn.mock.calls[0]![1]?.headers as Headers;
    expect(headers.get(CORPORATE_PROXY_HEADER)).toBeNull();
  });

  it('fonte do worker não honra configuração de proxy do navegador', () => {
    const workerSource = readFileSync(
      new URL('../../proxy/businessmap-proxy.mjs', import.meta.url),
      'utf8',
    );
    expect(workerSource).toContain('businessmap_proxy_config_not_allowed');
    expect(workerSource).not.toContain('ProxyAgent');
    expect(workerSource).not.toContain('decodeCorporateProxyHeader');
  });
});
