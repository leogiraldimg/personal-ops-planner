import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import {
  CORPORATE_PROXY_HEADER,
  handleBusinessmapProxy,
  sanitizeUpstreamCause,
} from './proxy/businessmap-proxy.mjs';
import {
  createCorporateFetchForConfig,
  decodeCorporateProxyHeader,
  effectiveProxySource,
  isBusinessmapTlsVerifyDisabled,
} from './proxy/corporate-proxy.mjs';

declare const process: { env: Record<string, string | undefined> };
const single = process.env.SINGLEFILE === '1';

type Middleware = (
  req: {
    url?: string;
    method?: string;
    headers: Record<string, string | string[] | undefined>;
    [Symbol.asyncIterator](): AsyncIterator<Buffer>;
  },
  res: {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(body?: Uint8Array): void;
  },
  next: () => void,
) => void;

/** Proxy same-origin do Businessmap no dev e no preview do Vite. */
function businessmapProxyMiddleware(): Middleware {
  const tlsVerifyDisabled = isBusinessmapTlsVerifyDisabled(process.env);
  return (req, res, next) => {
    if (!req.url?.startsWith('/api/businessmap/')) { next(); return; }
    void (async () => {
      const host = req.headers.host ?? 'localhost';
      // Só os headers que o proxy usa. Repassar todos (host, connection,
      // content-length, expect...) para o Request do Node pode quebrar a
      // chamada local em alguns navegadores/proxies corporativos.
      const headers = new Headers();
      for (const name of [
        'authorization', 'accept', 'content-type', 'origin', 'sec-fetch-site',
        CORPORATE_PROXY_HEADER,
      ]) {
        const value = req.headers[name];
        if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
        else if (value) headers.set(name, value);
      }
      let body: Uint8Array | undefined;
      if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        body = new Uint8Array(Buffer.concat(chunks));
      }
      const request = new Request(`http://${host}${req.url}`, {
        method: req.method ?? 'GET',
        headers,
        body: body ? body.slice().buffer as ArrayBuffer : undefined,
      });
      // Configuração de proxy da UI local (Dados e configurações), por
      // requisição, prevalecendo sobre env. Somente este middleware a honra;
      // o worker Cloudflare rejeita o header. Nunca registrar o conteúdo.
      let uiProxyConfig = null;
      const proxyHeader = headers.get(CORPORATE_PROXY_HEADER);
      if (proxyHeader) {
        try {
          uiProxyConfig = decodeCorporateProxyHeader(proxyHeader);
        } catch {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (tlsVerifyDisabled) res.setHeader('x-businessmap-tls-verify', 'disabled');
          res.end(new TextEncoder().encode(JSON.stringify({
            error: 'businessmap_proxy_config_invalid',
            cause: 'BUSINESSMAP_PROXY_CONFIG_INVALID',
          })));
          return;
        }
      }
      const upstreamFetch = createCorporateFetchForConfig(process.env, uiProxyConfig);
      const response = await handleBusinessmapProxy(request, upstreamFetch, {
        allowBrowserProxyConfig: true,
      });
      if (!response) { next(); return; }
      res.statusCode = response.status;
      response.headers.forEach((value, name) => res.setHeader(name, value));
      // Origem efetiva do proxy (sem segredo) para a UI/diagnóstico.
      try {
        const subdomain = new URL(req.url ?? '/', `http://${host}`).pathname
          .split('/').filter(Boolean)[2] ?? '';
        res.setHeader('x-businessmap-proxy-source', effectiveProxySource(
          process.env,
          uiProxyConfig,
          `https://${subdomain}.kanbanize.com/oauth/token`,
        ));
      } catch { /* diagnóstico opcional */ }
      // Avisa a UI (sem segredo) quando o opt-in local verify=false está ativo.
      if (tlsVerifyDisabled) res.setHeader('x-businessmap-tls-verify', 'disabled');
      res.end(new Uint8Array(await response.arrayBuffer()));
    })().catch((error: unknown) => {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (tlsVerifyDisabled) res.setHeader('x-businessmap-tls-verify', 'disabled');
      res.end(new TextEncoder().encode(JSON.stringify({
        error: 'businessmap_proxy_upstream_unavailable',
        cause: sanitizeUpstreamCause(error),
      })));
    });
  };
}

function businessmapProxyPlugin(): Plugin {
  return {
    name: 'businessmap-proxy',
    configureServer(server) {
      server.middlewares.use(businessmapProxyMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(businessmapProxyMiddleware());
    },
    generateBundle() {
      if (single) return;
      // Cloudflare Pages (advanced mode): _worker.js autocontido na raiz do
      // dist, gerado a partir da mesma fonte do proxy local. _routes.json
      // limita a invocação do worker às rotas /api/*.
      const sourcePath = fileURLToPath(new URL('./proxy/businessmap-proxy.mjs', import.meta.url));
      const source = readFileSync(sourcePath, 'utf8')
        .replace(/\nexport \{[^}]*\};?\s*$/, '\n');
      const worker = `${source}
export default {
  async fetch(request, env) {
    const proxied = await handleBusinessmapProxy(request);
    if (proxied) return proxied;
    return env.ASSETS.fetch(request);
  },
};
`;
      this.emitFile({ type: 'asset', fileName: '_worker.js', source: worker });
      this.emitFile({
        type: 'asset',
        fileName: '_routes.json',
        source: JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }, null, 2),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), businessmapProxyPlugin(), ...(single ? [viteSingleFile()] : [])],
  build: single
    ? { assetsInlineLimit: 100_000_000, cssCodeSplit: false, chunkSizeWarningLimit: 2000 }
    : {},
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
