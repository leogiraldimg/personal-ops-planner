export interface CorporateProxyUiConfig {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

export declare function isNoProxyMatch(
  env: Record<string, string | undefined>,
  targetUrl: string | URL,
): boolean;

export declare function selectCorporateProxy(
  env: Record<string, string | undefined>,
  targetUrl: string | URL,
): string;

export declare function validateProxyUrl(raw: string): string;
export declare function validateNoProxy(raw: string): string;
export declare function decodeCorporateProxyHeader(value: string): CorporateProxyUiConfig;

export declare function effectiveProxyEnv(
  env: Record<string, string | undefined>,
  uiConfig: CorporateProxyUiConfig | null,
): Record<string, string | undefined>;

export declare function effectiveProxySource(
  env: Record<string, string | undefined>,
  uiConfig: CorporateProxyUiConfig | null,
  targetUrl: string | URL,
): string;

export declare function createCorporateFetch(
  env?: Record<string, string | undefined>,
  options?: {
    fetchImpl?: typeof fetch;
    proxyFetchImpl?: typeof fetch;
  },
): typeof fetch;

export declare function createCorporateFetchForConfig(
  env?: Record<string, string | undefined>,
  uiConfig?: CorporateProxyUiConfig | null,
  options?: {
    fetchImpl?: typeof fetch;
    proxyFetchImpl?: typeof fetch;
  },
): typeof fetch;

export declare function isBusinessmapTlsVerifyDisabled(
  env: Record<string, string | undefined>,
): boolean;
