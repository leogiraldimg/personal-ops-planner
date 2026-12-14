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

export declare function handleBusinessmapProxy(
  request: Request,
  fetchFn?: typeof fetch,
): Promise<Response | null>;
