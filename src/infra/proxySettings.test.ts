import { describe, expect, it } from 'vitest';
import {
  CORPORATE_PROXY_STORAGE_KEY,
  createCorporateProxySettingsStore,
  encodeCorporateProxyHeader,
  isLocalPlannerOrigin,
  maskCorporateProxySettings,
  mergeCorporateProxyDraft,
  normalizeCorporateProxySettings,
} from './proxySettings';
import { exportBackup } from '../domain/logic';
import { emptyState } from '../domain/types';

describe('configuração de proxy corporativo da UI', () => {
  it('valida e normaliza HTTP/HTTPS/NO_PROXY', () => {
    expect(normalizeCorporateProxySettings({
      httpProxy: 'proxy-http:3128',
      httpsProxy: 'http://user:senha@proxy-https:8080/',
      noProxy: 'localhost, 127.0.0.1 .empresa.local',
    })).toEqual({
      httpProxy: 'http://proxy-http:3128',
      httpsProxy: 'http://user:senha@proxy-https:8080',
      noProxy: 'localhost,127.0.0.1,.empresa.local',
    });
  });

  it('rejeita esquema/caminho/NO_PROXY inválidos sem ecoar senha', () => {
    for (const settings of [
      { httpProxy: '', httpsProxy: 'socks5://user:senha-secreta@proxy:1080', noProxy: '' },
      { httpProxy: 'http://proxy:8080/caminho', httpsProxy: '', noProxy: '' },
      { httpProxy: '', httpsProxy: '', noProxy: 'host inválido!' },
      { httpProxy: `http://proxy/${'x'.repeat(3000)}`, httpsProxy: '', noProxy: '' },
    ]) {
      const error = (() => {
        try { normalizeCorporateProxySettings(settings); return null; }
        catch (e) { return e as Error; }
      })();
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toContain('senha-secreta');
    }
  });

  it('mascara senha salva e preserva ao trocar host; limpar campo remove', () => {
    const saved = {
      httpProxy: '',
      httpsProxy: 'http://user:senha-secreta@proxy:8080',
      noProxy: 'localhost',
    };
    const masked = maskCorporateProxySettings(saved);
    expect(masked.httpsProxy).toBe('http://user:********@proxy:8080');
    expect(masked.httpsProxy).not.toContain('senha-secreta');

    expect(mergeCorporateProxyDraft(
      { ...masked, httpsProxy: 'http://user:********@proxy-novo:3128' },
      saved,
    ).httpsProxy).toBe('http://user:senha-secreta@proxy-novo:3128');

    expect(mergeCorporateProxyDraft(
      { httpProxy: '', httpsProxy: '', noProxy: '' },
      saved,
    )).toEqual({ httpProxy: '', httpsProxy: '', noProxy: '' });
  });

  it('persiste em registro separado e limpar remove; backup não contém proxy', async () => {
    const records = new Map<string, unknown>();
    const store = createCorporateProxySettingsStore({
      get: async (key) => records.get(key) ?? null,
      set: async (key, value) => { records.set(key, value); },
      delete: async (key) => { records.delete(key); },
    });
    const settings = {
      httpProxy: '',
      httpsProxy: 'http://user:senha-secreta@proxy:8080',
      noProxy: 'localhost',
    };
    await store.save(settings);
    expect([...records.keys()]).toEqual([CORPORATE_PROXY_STORAGE_KEY]);
    await expect(store.load()).resolves.toEqual(settings);
    expect(exportBackup(emptyState())).not.toContain('senha-secreta');
    expect(exportBackup(emptyState())).not.toContain(CORPORATE_PROXY_STORAGE_KEY);

    await store.clear();
    await expect(store.load()).resolves.toBeNull();
    expect(records.size).toBe(0);
  });

  it('codifica header base64url sem expor JSON puro', () => {
    const header = encodeCorporateProxyHeader({
      httpProxy: '',
      httpsProxy: 'http://proxy:8080',
      noProxy: 'localhost',
    });
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(header).not.toContain('proxy:8080');
  });

  it('reconhece origem local e rejeita pública/file', () => {
    expect(isLocalPlannerOrigin('http:', 'localhost')).toBe(true);
    expect(isLocalPlannerOrigin('http:', '127.0.0.1')).toBe(true);
    expect(isLocalPlannerOrigin('http:', '192.168.1.10')).toBe(true);
    expect(isLocalPlannerOrigin('https:', 'personal-ops-planner-dev.pages.dev')).toBe(false);
    expect(isLocalPlannerOrigin('file:', '')).toBe(false);
  });
});
