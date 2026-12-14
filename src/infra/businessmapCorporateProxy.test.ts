import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createCorporateFetch,
  isBusinessmapTlsVerifyDisabled,
  isNoProxyMatch,
  selectCorporateProxy,
} from '../../proxy/corporate-proxy.mjs';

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
