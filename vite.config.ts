import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { handleBusinessmapProxy, sanitizeUpstreamCause } from './proxy/businessmap-proxy.mjs';
import {
  createCorporateFetch,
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
  // Fetch upstream do Node respeitando proxy corporativo (HTTPS_PROXY etc.).
  const upstreamFetch = createCorporateFetch(process.env);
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
      const response = await handleBusinessmapProxy(request, upstreamFetch);
      if (!response) { next(); return; }
      res.statusCode = response.status;
      response.headers.forEach((value, name) => res.setHeader(name, value));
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
