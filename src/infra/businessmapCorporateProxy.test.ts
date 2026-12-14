import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createCorporateFetch,
  createCorporateFetchForConfig,
  decodeCorporateProxyHeader,
  effectiveProxyEnv,
  effectiveProxySource,
  isBusinessmapTlsVerifyDisabled,
  isNoProxyMatch,
  selectCorporateProxy,
} from '../../proxy/corporate-proxy.mjs';
import { encodeCorporateProxyHeader } from './proxySettings';

const target = 'https://minha-empresa.kanbanize.com/oauth/token';

describe('seleção de proxy corporativo', () => {
  it('prefere HTTPS_PROXY e aceita HTTP_PROXY como fallback', () => {
    expect(selectCorporateProxy({
      HTTPS_PROXY: 'http://proxy-https:8080',
      HTTP_PROXY: 'http://proxy-http:3128',
    }, target)).toBe('http://proxy-https:8080/');
    expect(selectCorporateProxy({ http_proxy: 'proxy-http:3128' }, target))
      .toBe('http://proxy-http:3128/');
    expect(selectCorporateProxy({}, target)).toBe('');
  });

  it('respeita NO_PROXY exato, subdomínio, porta e curinga', () => {
    const env = { HTTPS_PROXY: 'http://proxy:8080' };
    expect(isNoProxyMatch({ ...env, NO_PROXY: 'minha-empresa.kanbanize.com' }, target)).toBe(true);
    expect(isNoProxyMatch({ ...env, NO_PROXY: '.kanbanize.com' }, target)).toBe(true);
    expect(isNoProxyMatch({ ...env, NO_PROXY: 'kanbanize.com:443' }, target)).toBe(true);
    expect(isNoProxyMatch({ ...env, NO_PROXY: 'kanbanize.com:8443' }, target)).toBe(false);
    expect(isNoProxyMatch({ ...env, no_proxy: '*' }, target)).toBe(true);
    expect(selectCorporateProxy({ ...env, NO_PROXY: 'kanbanize.com' }, target)).toBe('');
  });

  it('configuração inválida gera código sanitizado sem vazar credencial', () => {
    const error = (() => {
      try {
        selectCorporateProxy({ HTTPS_PROXY: 'socks5://user:senha-secreta@proxy:1080' }, target);
        return null;
      } catch (e) {
        return e as Error & { code?: string };
      }
    })();
    expect(error?.code).toBe('BUSINESSMAP_PROXY_CONFIG_INVALID');
    expect(error?.message).not.toContain('senha-secreta');
  });
});

describe('fetch corporativo', () => {
  it('sem proxy usa fetch direto; com proxy usa dispatcher undici', async () => {
    const direct = vi.fn(async () => new Response('direto'));
    const viaProxy = vi.fn(async (_input: unknown, _init?: Record<string, unknown>) => new Response('proxy'));

    const directFetch = createCorporateFetch({}, {
      fetchImpl: direct as typeof fetch,
      proxyFetchImpl: viaProxy as typeof fetch,
    });
    await directFetch(target, { method: 'POST' });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(viaProxy).not.toHaveBeenCalled();

    const proxyFetch = createCorporateFetch(
      { HTTPS_PROXY: 'http://proxy:8080' },
      { fetchImpl: direct as typeof fetch, proxyFetchImpl: viaProxy as typeof fetch },
    );
    await proxyFetch(target, { method: 'POST' });
    expect(viaProxy).toHaveBeenCalledTimes(1);
    expect(viaProxy.mock.calls[0]![1]?.dispatcher).toBeDefined();
  });

  it('CA corporativa configurável mantém verificação e usa dispatcher', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'planner-ca-'));
    try {
      const caPath = join(dir, 'ca.pem');
      writeFileSync(caPath, '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n');
      const viaProxy = vi.fn(async (_input: unknown, _init?: Record<string, unknown>) => new Response('ok'));
      const fetchFn = createCorporateFetch(
        { BUSINESSMAP_CA_CERT_PATH: caPath },
        { proxyFetchImpl: viaProxy as typeof fetch },
      );
      await fetchFn(target, { method: 'POST' });
      expect(viaProxy.mock.calls[0]![1]?.dispatcher).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CA ilegível gera código sanitizado', async () => {
    const fetchFn = createCorporateFetch(
      { BUSINESSMAP_CA_CERT_PATH: '/caminho/inexistente/ca.pem' },
      { proxyFetchImpl: vi.fn(async () => new Response('ok')) as typeof fetch },
    );
    const error = await fetchFn(target).catch((e: unknown) => e) as Error & { code?: string };
    expect(error.code).toBe('BUSINESSMAP_CA_CONFIG_INVALID');
    expect(error.message).not.toContain('/caminho/inexistente');
  });
});


describe('verify=false opt-in local escopado', () => {
  it('só o valor false inequívoco ativa', () => {
    expect(isBusinessmapTlsVerifyDisabled({ BUSINESSMAP_TLS_VERIFY: 'false' })).toBe(true);
    expect(isBusinessmapTlsVerifyDisabled({ BUSINESSMAP_TLS_VERIFY: ' FALSE ' })).toBe(true);
    for (const value of [undefined, '', 'true', '0', 'no', 'off', 'false-ish']) {
      expect(isBusinessmapTlsVerifyDisabled({ BUSINESSMAP_TLS_VERIFY: value })).toBe(false);
    }
  });

  it('sem a variável usa fetch direto; com ela usa dispatcher, combinável com proxy', async () => {
    const direct = vi.fn(async () => new Response('direto'));
    const viaDispatcher = vi.fn(async (_i: unknown, _init?: Record<string, unknown>) => new Response('ok'));

    await createCorporateFetch({}, {
      fetchImpl: direct as typeof fetch,
      proxyFetchImpl: viaDispatcher as typeof fetch,
    })(target, { method: 'POST' });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(viaDispatcher).not.toHaveBeenCalled();

    await createCorporateFetch(
      { BUSINESSMAP_TLS_VERIFY: 'false', HTTPS_PROXY: 'http://proxy:8080' },
      { fetchImpl: direct as typeof fetch, proxyFetchImpl: viaDispatcher as typeof fetch },
    )(target, { method: 'POST' });
    expect(viaDispatcher).toHaveBeenCalledTimes(1);
    expect(viaDispatcher.mock.calls[0]![1]?.dispatcher).toBeDefined();
  });

  it('fonte do worker não contém ativação insegura', () => {
    const workerSource = readFileSync(
      new URL('../../proxy/businessmap-proxy.mjs', import.meta.url),
      'utf8',
    );
    expect(workerSource).not.toContain('BUSINESSMAP_TLS_VERIFY');
    expect(workerSource).not.toContain('rejectUnauthorized');
    expect(workerSource).not.toContain('NODE_TLS_REJECT_UNAUTHORIZED');
  });
});


describe('configuração de proxy vinda da UI local', () => {
  it('decodifica header válido e rejeita inválido sem vazar senha', () => {
    const header = encodeCorporateProxyHeader({
      httpProxy: 'http://proxy-http:3128',
      httpsProxy: 'http://user:senha-secreta@proxy-https:8080',
      noProxy: 'localhost,.empresa.local',
    });
    expect(decodeCorporateProxyHeader(header)).toEqual({
      httpProxy: 'http://proxy-http:3128/',
      httpsProxy: 'http://user:senha-secreta@proxy-https:8080/',
      noProxy: 'localhost,.empresa.local',
    });
    for (const bad of ['', 'não-base64!', 'e30', encodeCorporateProxyHeader({
      httpProxy: '', httpsProxy: '', noProxy: '',
    }).slice(0, -2)]) {
      const error = (() => {
        try { decodeCorporateProxyHeader(bad); return null; }
        catch (e) { return e as Error & { code?: string }; }
      })();
      expect(error?.code).toBe('BUSINESSMAP_PROXY_CONFIG_INVALID');
      expect(error?.message).not.toContain('senha-secreta');
    }
  });

  it('UI prevalece sobre env, NO_PROXY da UI dispensa e limpar volta ao env', () => {
    const env = {
      HTTPS_PROXY: 'http://proxy-env:8080',
      HTTP_PROXY: 'http://proxy-env-http:3128',
      NO_PROXY: 'outro.example',
      BUSINESSMAP_TLS_VERIFY: 'false',
    };
    const ui = {
      httpProxy: '',
      httpsProxy: 'http://proxy-ui:9090',
      noProxy: '',
    };
    expect(selectCorporateProxy(effectiveProxyEnv(env, ui), target))
      .toBe('http://proxy-ui:9090/');
    expect(effectiveProxyEnv(env, ui).BUSINESSMAP_TLS_VERIFY).toBe('false');
    expect(effectiveProxySource(env, ui, target)).toBe('ui');

    const uiNoProxy = { ...ui, noProxy: 'kanbanize.com' };
    expect(selectCorporateProxy(effectiveProxyEnv(env, uiNoProxy), target)).toBe('');
    expect(effectiveProxySource(env, uiNoProxy, target)).toBe('no-proxy-ui');

    expect(selectCorporateProxy(effectiveProxyEnv(env, null), target))
      .toBe('http://proxy-env:8080/');
    expect(effectiveProxySource(env, null, target)).toBe('env');
    expect(effectiveProxySource({}, null, target)).toBe('direct');
  });

  it('dispatcher é resolvido por requisição conforme a configuração', async () => {
    const direct = vi.fn(async () => new Response('direto'));
    const viaProxy = vi.fn(async (_i: unknown, _init?: Record<string, unknown>) => new Response('proxy'));
    const options = {
      fetchImpl: direct as typeof fetch,
      proxyFetchImpl: viaProxy as typeof fetch,
    };

    await createCorporateFetchForConfig({}, {
      httpProxy: '', httpsProxy: 'http://proxy-ui:8080', noProxy: '',
    }, options)(target, { method: 'POST' });
    expect(viaProxy).toHaveBeenCalledTimes(1);
    const firstDispatcher = viaProxy.mock.calls[0]![1]?.dispatcher;
    expect(firstDispatcher).toBeDefined();

    await createCorporateFetchForConfig({}, {
      httpProxy: '', httpsProxy: 'http://outro-proxy:8080', noProxy: '',
    }, options)(target, { method: 'POST' });
    expect(viaProxy).toHaveBeenCalledTimes(2);
    expect(viaProxy.mock.calls[1]![1]?.dispatcher).not.toBe(firstDispatcher);

    await createCorporateFetchForConfig(
      { HTTPS_PROXY: 'http://proxy-env:8080' },
      { httpProxy: '', httpsProxy: 'http://proxy-ui:8080', noProxy: 'kanbanize.com' },
      options,
    )(target, { method: 'POST' });
    expect(direct).toHaveBeenCalledTimes(1);
  });
});
