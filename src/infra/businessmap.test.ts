import { describe, expect, it, vi } from 'vitest';
import { BusinessmapClient, businessmapProxyBase, normalizeBusinessmapSubdomain, testBusinessmapConnection } from './businessmap';
import { CORPORATE_PROXY_HEADER, encodeCorporateProxyHeader } from './proxySettings';

const cfg = {
  subdomain: 'minha-empresa',
  clientId: 'client:id+test@example.com',
  clientSecret: 'secret/with:special+chars=',
};

const jsonResponse = (body: unknown, status = 200) => new Response(
  JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } },
);

describe('Businessmap OAuth client credentials', () => {
  it('monta o pedido de token e usa somente Bearer nas consultas GET', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        return jsonResponse({ access_token: 'token-1', token_type: 'Bearer', expires_in: 3600 });
      }
      return jsonResponse({ data: [] });
    });
    const client = new BusinessmapClient(cfg, { fetchFn: fetchFn as typeof fetch });

    await client.getJson('/cards?per_page=200');

    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [tokenUrl, tokenInit] = fetchFn.mock.calls[0]!;
    expect(tokenUrl).toBe('/api/businessmap/minha-empresa/oauth/token');
    expect(tokenInit?.method).toBe('POST');
    expect(tokenInit?.body).toBe('grant_type=client_credentials');
    const tokenHeaders = tokenInit?.headers as Record<string, string>;
    expect(tokenHeaders['Content-Type']).toBe('application/x-www-form-urlencoded');
    const basic = tokenHeaders.Authorization!.replace('Basic ', '');
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(basic), (char) => char.charCodeAt(0)),
    );
    const [encodedId, encodedSecret] = decoded.split(/:(.*)/s);
    expect(new URLSearchParams(`v=${encodedId}`).get('v')).toBe(cfg.clientId);
    expect(new URLSearchParams(`v=${encodedSecret}`).get('v')).toBe(cfg.clientSecret);

    const [dataUrl, dataInit] = fetchFn.mock.calls[1]!;
    expect(dataUrl).toBe('/api/businessmap/minha-empresa/api/v2/cards?per_page=200');
    expect(dataInit?.method).toBe('GET');
    expect(dataInit?.headers).toEqual({
      Authorization: 'Bearer token-1',
      Accept: 'application/json',
    });
  });

  it('reutiliza o token em cache e deduplica pedidos simultâneos', async () => {
    let tokenCalls = 0;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/oauth/token')) {
        tokenCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return jsonResponse({ access_token: 'token-cache', expires_in: 3600 });
      }
      return jsonResponse({ data: [] });
    });
    const client = new BusinessmapClient(cfg, { fetchFn: fetchFn as typeof fetch });

    await Promise.all([client.getJson('/boards'), client.getJson('/users')]);
    await client.getJson('/cards');

    expect(tokenCalls).toBe(1);
  });

  it('renova o token perto do vencimento', async () => {
    let now = 1_000_000;
    let tokenCalls = 0;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/oauth/token')) {
        tokenCalls += 1;
        return jsonResponse({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      return jsonResponse({ data: [] });
    });
    const client = new BusinessmapClient(cfg, {
      fetchFn: fetchFn as typeof fetch,
      now: () => now,
    });

    await client.getJson('/boards');
    now += 3_550_000;
    await client.getJson('/boards');

    expect(tokenCalls).toBe(2);
  });

  it('em 401 renova o token e tenta a consulta uma única vez', async () => {
    let tokenCalls = 0;
    let dataCalls = 0;
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/oauth/token')) {
        tokenCalls += 1;
        return jsonResponse({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      dataCalls += 1;
      const headers = init?.headers as Record<string, string>;
      return headers.Authorization === 'Bearer token-1'
        ? jsonResponse({ error: 'invalid_token' }, 401)
        : jsonResponse({ data: [{ id: 1 }] });
    });
    const client = new BusinessmapClient(cfg, { fetchFn: fetchFn as typeof fetch });

    await expect(client.getJson('/cards')).resolves.toEqual({ data: [{ id: 1 }] });
    expect(tokenCalls).toBe(2);
    expect(dataCalls).toBe(2);
  });

  it('não repete indefinidamente quando o token novo também recebe 401', async () => {
    let tokenCalls = 0;
    let dataCalls = 0;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/oauth/token')) {
        tokenCalls += 1;
        return jsonResponse({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      dataCalls += 1;
      return jsonResponse({ error: 'invalid_token' }, 401);
    });
    const client = new BusinessmapClient(cfg, { fetchFn: fetchFn as typeof fetch });

    await expect(client.getJson('/cards')).rejects.toThrow(/401/);
    expect(tokenCalls).toBe(2);
    expect(dataCalls).toBe(2);
  });

  it('erro de credencial é claro e não vaza o secret', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'invalid_client' }, 401));
    const client = new BusinessmapClient(cfg, { fetchFn: fetchFn as typeof fetch });

    const error = await client.getJson('/cards').catch((e: unknown) => e) as Error;
    expect(error.message).toMatch(/credenciais OAuth/);
    expect(error.message).not.toContain(cfg.clientSecret);
    expect(error.message).not.toContain(cfg.clientId);
  });
});


describe('proxy same-origin e normalização', () => {
  it('normaliza URL completa .businessmap.io e .kanbanize.com com caminho', () => {
    expect(normalizeBusinessmapSubdomain('https://Minha-Empresa.businessmap.io/ctrl_board/1')).toBe('minha-empresa');
    expect(normalizeBusinessmapSubdomain('minha-empresa.kanbanize.com/openapi?x=1')).toBe('minha-empresa');
    expect(businessmapProxyBase('https://minha-empresa.businessmap.io/board', 'https:'))
      .toBe('/api/businessmap/minha-empresa');
  });

  it('em file:// explica a limitação de CORS sem chamar a rede', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({}));
    const client = new BusinessmapClient(cfg, {
      fetchFn: fetchFn as typeof fetch,
      protocol: 'file:',
    });
    await expect(client.getJson('/cards')).rejects.toThrow(/file:\/\/.*CORS/s);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('distingue falha de rede ao obter token da falha ao consultar tickets', async () => {
    const tokenClient = new BusinessmapClient(cfg, {
      fetchFn: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch,
    });
    await expect(tokenClient.getJson('/cards')).rejects.toThrow(/obter o token OAuth.*LOCAL_PROXY_UNREACHABLE/s);

    const dataClient = new BusinessmapClient(cfg, {
      fetchFn: vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/oauth/token')) {
          return jsonResponse({ access_token: 'token-1', expires_in: 3600 });
        }
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    });
    await expect(dataClient.getJson('/cards')).rejects.toThrow(/consultar os tickets/);
  });

  it('502 com causa DNS/certificado/timeout orienta sem vazar secret', async () => {
    const cases = [
      ['ENOTFOUND', /causa ENOTFOUND.*DNS/s],
      ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', /NODE_EXTRA_CA_CERTS.*verify=false/s],
      ['UPSTREAM_TIMEOUT', /causa UPSTREAM_TIMEOUT.*proxy corporativo/s],
      ['BUSINESSMAP_CA_CONFIG_INVALID', /BUSINESSMAP_CA_CERT_PATH.*PEM/s],
    ] as const;
    for (const [cause, pattern] of cases) {
      const client = new BusinessmapClient(cfg, {
        fetchFn: vi.fn(async () => jsonResponse({
          error: 'businessmap_proxy_upstream_unavailable',
          cause,
        }, 502)) as typeof fetch,
      });
      const error = await client.getJson('/cards').catch((e: unknown) => e) as Error;
      expect(error.message).toMatch(/obter o token OAuth/);
      expect(error.message).toMatch(pattern);
      expect(error.message).not.toContain(cfg.clientSecret);
    }
  });

  it('redirect do proxy tem diagnóstico próprio', async () => {
    const client = new BusinessmapClient(cfg, {
      fetchFn: vi.fn(async () => jsonResponse({
        error: 'businessmap_proxy_upstream_redirect',
        cause: 'HTTP_302',
      }, 502)) as typeof fetch,
    });
    await expect(client.getJson('/cards')).rejects.toThrow(/redirecionou.*HTTP_302/s);
  });

  it('proxy indisponível (404 sem código) tem diagnóstico próprio', async () => {
    const client = new BusinessmapClient(cfg, {
      fetchFn: vi.fn(async (input: RequestInfo | URL) => (
        String(input).endsWith('/oauth/token')
          ? jsonResponse({ access_token: 'token-1', expires_in: 3600 })
          : new Response('not found', { status: 404 })
      )) as typeof fetch,
    });
    await expect(client.getJson('/cards')).rejects.toThrow(/Proxy Businessmap indisponível/);
  });
});


describe('proxy corporativo da UI no cliente', () => {
  const proxySettings = {
    httpProxy: '',
    httpsProxy: 'http://proxy.empresa:8080',
    noProxy: 'localhost',
  };

  it('envia a configuração salva ao proxy same-origin em token e dados', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => (
      String(input).endsWith('/oauth/token')
        ? jsonResponse({ access_token: 'token-1', expires_in: 3600 })
        : jsonResponse({ data: [] })
    ));
    const client = new BusinessmapClient(cfg, {
      fetchFn: fetchFn as typeof fetch,
      corporateProxy: proxySettings,
    });
    await client.getJson('/cards');
    const expected = encodeCorporateProxyHeader(proxySettings);
    for (const call of fetchFn.mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(headers[CORPORATE_PROXY_HEADER]).toBe(expected);
    }
  });

  it('sem configuração salva não envia header (volta ao env local)', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => (
      String(input).endsWith('/oauth/token')
        ? jsonResponse({ access_token: 'token-1', expires_in: 3600 })
        : jsonResponse({ data: [] })
    ));
    const client = new BusinessmapClient(cfg, {
      fetchFn: fetchFn as typeof fetch,
      corporateProxy: null,
    });
    await client.getJson('/cards');
    for (const call of fetchFn.mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(headers[CORPORATE_PROXY_HEADER]).toBeUndefined();
    }
  });

  it('teste de conexão usa credenciais falsas e trata 401 invalid_client como sucesso', async () => {
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(
      JSON.stringify({ error: 'invalid_client' }),
      {
        status: 401,
        headers: {
          'Content-Type': 'application/json',
          'x-businessmap-proxy-source': 'ui',
        },
      },
    ));
    const result = await testBusinessmapConnection('minha-empresa', {
      fetchFn: fetchFn as typeof fetch,
      corporateProxy: proxySettings,
    });
    expect(result).toMatchObject({ ok: true, status: 401, code: 'invalid_client', proxySource: 'ui' });
    const headers = fetchFn.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers[CORPORATE_PROXY_HEADER]).toBe(encodeCorporateProxyHeader(proxySettings));
    const basic = headers.Authorization!.replace('Basic ', '');
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(basic), (char) => char.charCodeAt(0)),
    );
    expect(decoded).not.toContain(cfg.clientSecret);
    expect(decoded).toContain('fake-secret');
  });

  it('teste de conexão mostra causa do proxy sem secret real', async () => {
    const result = await testBusinessmapConnection('minha-empresa', {
      fetchFn: vi.fn(async () => jsonResponse({
        error: 'businessmap_proxy_upstream_unavailable',
        cause: 'ETIMEDOUT',
      }, 502)) as typeof fetch,
      corporateProxy: proxySettings,
    });
    expect(result.ok).toBe(false);
    expect(result.cause).toBe('ETIMEDOUT');
    expect(result.message).toMatch(/proxy corporativo/);
    expect(result.message).not.toContain(cfg.clientSecret);
  });
});
