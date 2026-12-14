export declare function isNoProxyMatch(
  env: Record<string, string | undefined>,
  targetUrl: string | URL,
): boolean;

export declare function selectCorporateProxy(
  env: Record<string, string | undefined>,
  targetUrl: string | URL,
): string;

export declare function createCorporateFetch(
  env?: Record<string, string | undefined>,
  options?: {
    fetchImpl?: typeof fetch;
    proxyFetchImpl?: typeof fetch;
  },
): typeof fetch;

export declare function isBusinessmapTlsVerifyDisabled(
  env: Record<string, string | undefined>,
): boolean;
