export interface BusinessmapProxyTarget {
  subdomain?: string;
  upstreamPath?: string;
  kind?: 'token' | 'api';
  status?: number;
  error?: string;
}

export declare function resolveBusinessmapProxyTarget(
  method: string,
  pathname: string,
): BusinessmapProxyTarget;

export declare const CORPORATE_PROXY_HEADER: string;

export declare function handleBusinessmapProxy(
  request: Request,
  fetchFn?: typeof fetch,
  options?: { timeoutMs?: number; allowBrowserProxyConfig?: boolean },
): Promise<Response | null>;

export declare function normalizeBusinessmapSubdomainInput(input: string): string;

export declare function sanitizeUpstreamCause(error: unknown): string;
