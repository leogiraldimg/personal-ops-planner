import { Ticket, nowIso } from '../domain/types';
import { loadCorporateProxySettings } from './db';
import {
  CORPORATE_PROXY_HEADER,
  CorporateProxySettings,
  encodeCorporateProxyHeader,
  hasCorporateProxySettings,
} from './proxySettings';

/**
 * Cliente Businessmap SOMENTE LEITURA de dados.
 * Autenticação OAuth 2.0 client credentials: o único POST é /oauth/token;
 * todas as chamadas de dados usam GET com Authorization: Bearer.
 * Client ID/secret ficam somente no IndexedDB local (fora do SQLite/backups)
 * e o access token vive apenas em memória.
 */
export interface BusinessmapConfig {
  subdomain: string;
  clientId: string;
  clientSecret: string;
}

type FetchFn = typeof fetch;

export interface BusinessmapClientOptions {
  fetchFn?: FetchFn;
  now?: () => number;
  /** Protocolo da página; injetável para testes. Padrão: location.protocol. */
  protocol?: string;
  /**
   * Configuração de proxy corporativo da UI. Padrão: carrega do IndexedDB
   * local a cada chamada; null força somente variáveis de ambiente locais.
   */
  corporateProxy?: CorporateProxySettings | null;
  corporateProxyProvider?: () => Promise<CorporateProxySettings | null>;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const TOKEN_EXPIRY_MARGIN_MS = 60_000;

/** Evento para a UI avisar quando o proxy local está com verify=false. */
export const BUSINESSMAP_TLS_VERIFY_DISABLED_EVENT = 'businessmap-tls-verify-disabled';
const TLS_VERIFY_DISABLED_STORAGE_KEY = 'businessmap-tls-verify-disabled';

export function businessmapTlsVerifyDisabledSeen(): boolean {
  try {
    return typeof sessionStorage !== 'undefined'
      && sessionStorage.getItem(TLS_VERIFY_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function noteTlsVerifyHeader(res: Response): void {
  if (res.headers.get('x-businessmap-tls-verify') !== 'disabled') return;
  try {
    sessionStorage.setItem(TLS_VERIFY_DISABLED_STORAGE_KEY, '1');
  } catch { /* aviso visual continua via evento */ }
  try {
    window.dispatchEvent(new CustomEvent(BUSINESSMAP_TLS_VERIFY_DISABLED_EVENT));
  } catch { /* fora do navegador */ }
}

/**
 * Aceita só o subdomínio ou uma URL completa
 * (https://minha-empresa.businessmap.io/qualquer/caminho).
 */
export const normalizeBusinessmapSubdomain = (input: string): string => {
  const host = input.trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/)[0]!
    .split('@').pop()!
    .split(':')[0]!;
  for (const suffix of ['.businessmap.io', '.kanbanize.com']) {
    if (host.endsWith(suffix)) return host.slice(0, -suffix.length);
  }
  return host;
};

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Base same-origin do proxy. O Businessmap não autoriza CORS para a origem do
 * planner, então o navegador nunca chama kanbanize.com diretamente: em
 * http/https usa /api/businessmap/{subdomain}/... (middleware do Vite em
 * dev/preview e _worker.js no Cloudflare Pages). Em file:// não há proxy.
 */
export function businessmapProxyBase(subdomain: string, protocol?: string): string {
  const normalized = normalizeBusinessmapSubdomain(subdomain);
  if (!SUBDOMAIN_RE.test(normalized)) {
    throw new Error('Subdomínio Businessmap inválido. Informe só o subdomínio (ex.: minha-empresa) ou a URL da conta.');
  }
  const effectiveProtocol = protocol
    ?? (typeof location !== 'undefined' ? location.protocol : 'http:');
  if (effectiveProtocol === 'file:') {
    throw new Error(
      'A integração Businessmap não funciona abrindo o HTML único via file://, porque o Businessmap bloqueia chamadas diretas do navegador (CORS) e não há proxy local. Rode com npm run dev/preview ou use a homologação; o vínculo manual continua disponível.',
    );
  }
  return `/api/businessmap/${encodeURIComponent(normalized)}`;
}

function basicAuthorization(clientId: string, clientSecret: string): string {
  // RFC 6749 Appendix B: cada parte é form-urlencoded antes do Basic.
  const encode = (value: string) => new URLSearchParams([['value', value]]).toString().slice('value='.length);
  const bytes = new TextEncoder().encode(`${encode(clientId)}:${encode(clientSecret)}`);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `Basic ${btoa(binary)}`;
}

type Stage = 'token' | 'dados';
const stageLabel = (stage: Stage) => (stage === 'token' ? 'obter o token OAuth' : 'consultar os tickets');

/**
 * O fetch same-origin nem chegou ao proxy (servidor dev parado, origem sem
 * proxy, bloqueio local). Diferente de 502, em que o proxy respondeu mas não
 * alcançou o Businessmap.
 */
const networkError = (stage: Stage) => new Error(
  `Não foi possível falar com o proxy do planner ao ${stageLabel(stage)} (LOCAL_PROXY_UNREACHABLE). `
  + 'Confira se você está no localhost do npm run dev/preview (servidor rodando, reiniciado após git pull/npm install) '
  + 'ou na homologação atualizada, e rode npm run diagnose:businessmap -- <subdomínio>. '
  + 'Envie de volta só este código/status, nunca o Client Secret.',
);
const safeErrorCode = (code: string) => (/^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : '');
const safeCauseCode = (cause: string) => (/^[A-Z0-9_]{1,64}$/.test(cause) ? cause : '');

const causeGuidance = (cause: string): string => {
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(cause)) {
    return 'Parece DNS: confira o subdomínio, VPN/DNS corporativo e se HTTP_PROXY/HTTPS_PROXY/NO_PROXY estão corretos em Dados e configurações (ou no terminal do npm run dev).';
  }
  if ([
    'UPSTREAM_TIMEOUT', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_TLS_HANDSHAKE_TIMEOUT',
  ].includes(cause)) {
    return 'Parece timeout de firewall/proxy corporativo: o navegador pode usar proxy/PAC que o Node não usa sozinho. Configure HTTPS_PROXY (e NO_PROXY se preciso) em Dados e configurações ou no terminal, reinicie o dev se usar variável e rode o diagnóstico.';
  }
  if ([
    'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'EPROTO',
    'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  ].includes(cause)) {
    return 'Parece certificado/CA corporativa (inspeção TLS): aponte NODE_EXTRA_CA_CERTS ou BUSINESSMAP_CA_CERT_PATH para o PEM da CA da empresa, ou rode npm run dev:system-ca se o Node suportar, e reinicie o dev. verify=false só existe como opt-in local explícito (BUSINESSMAP_TLS_VERIFY=false no dev/preview) e traz risco de interceptação do Client Secret/token; prefira a CA.';
  }
  if (cause === 'BUSINESSMAP_CA_CONFIG_INVALID') {
    return 'BUSINESSMAP_CA_CERT_PATH aponta para um PEM ilegível/inválido; corrija o caminho da CA corporativa e reinicie o dev, sem desativar a verificação TLS.';
  }
  if (cause === 'BUSINESSMAP_PROXY_CONFIG_INVALID') {
    return 'A configuração de proxy corporativo está malformada ou usa esquema não suportado; corrija HTTP_PROXY/HTTPS_PROXY/NO_PROXY em Dados e configurações (ou nas variáveis do terminal) e tente novamente.';
  }
  if ([
    'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'EHOSTUNREACH',
    'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_DESTROYED', 'UND_ERR_CLOSED',
  ].includes(cause)) {
    return 'A conexão foi recusada/interrompida: confira proxy corporativo em Dados e configurações (HTTP_PROXY/HTTPS_PROXY/NO_PROXY), firewall e VPN e rode o diagnóstico.';
  }
  return 'Confira subdomínio, rede/VPN e proxy corporativo em Dados e configurações (HTTP_PROXY/HTTPS_PROXY/NO_PROXY) e rode npm run diagnose:businessmap -- <subdomínio>.';
};

const proxyErrorMessage = (
  stage: Stage,
  status: number,
  code: string,
  cause = '',
): string | null => {
  if (!code.startsWith('businessmap_proxy_')) return null;
  const safeCause = safeCauseCode(cause);
  if (code === 'businessmap_proxy_upstream_unavailable') {
    return `O proxy não conseguiu alcançar o Businessmap ao ${stageLabel(stage)} (${status}${safeCause ? `, causa ${safeCause}` : ''}). ${causeGuidance(safeCause)}`;
  }
  if (code === 'businessmap_proxy_upstream_redirect') {
    return `O Businessmap/proxy corporativo redirecionou a chamada ao ${stageLabel(stage)} (${status}${safeCause ? `, causa ${safeCause}` : ''}), o que indica portal de login, inspeção ou bloqueio de rede. Confira proxy/VPN e rode o diagnóstico; envie só status/causa, nunca o secret.`;
  }
  if (code === 'businessmap_proxy_config_not_allowed') {
    return 'A configuração de proxy corporativo da UI só funciona no planner local (npm run dev/preview); na homologação pública ela é rejeitada e nenhuma senha de proxy deve ser cadastrada lá. Remova a configuração salva neste navegador ou rode localmente.';
  }
  if (code === 'businessmap_proxy_config_invalid') {
    return `Configuração de proxy corporativo inválida ao ${stageLabel(stage)} (${status}). ${causeGuidance('BUSINESSMAP_PROXY_CONFIG_INVALID')}`;
  }
  if (code === 'businessmap_proxy_cross_site_forbidden') {
    return `O proxy recusou a chamada ao ${stageLabel(stage)} por origem cruzada (403). Abra o planner pela mesma origem do proxy.`;
  }
  return `O proxy Businessmap recusou a chamada ao ${stageLabel(stage)} (${status}, ${code}). Confira subdomínio e se o ambiente está atualizado com o proxy.`;
};

async function responseErrorDetails(
  res: Response,
): Promise<{ code: string; cause: string }> {
  try {
    const data = await res.clone().json() as Record<string, unknown>;
    return {
      code: typeof data.error === 'string' ? data.error : '',
      cause: typeof data.cause === 'string' ? data.cause : '',
    };
  } catch {
    return { code: '', cause: '' };
  }
}

export class BusinessmapClient {
  private cachedToken: CachedToken | null = null;
  private tokenRequest: Promise<string> | null = null;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly protocol?: string;
  private readonly corporateProxy?: CorporateProxySettings | null;
  private readonly corporateProxyProvider?: () => Promise<CorporateProxySettings | null>;

  constructor(
    private readonly cfg: BusinessmapConfig,
    options: BusinessmapClientOptions = {},
  ) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    this.protocol = options.protocol;
    this.corporateProxy = options.corporateProxy;
    this.corporateProxyProvider = options.corporateProxyProvider;
  }

  private async proxyHeaders(): Promise<Record<string, string>> {
    const settings = this.corporateProxy !== undefined
      ? this.corporateProxy
      : await (this.corporateProxyProvider ?? loadCorporateProxySettings)()
        .catch(() => null);
    if (!hasCorporateProxySettings(settings)) return {};
    return { [CORPORATE_PROXY_HEADER]: encodeCorporateProxyHeader(settings!) };
  }

  private async requestToken(): Promise<string> {
    const base = businessmapProxyBase(this.cfg.subdomain, this.protocol);
    let res: Response;
    try {
      res = await this.fetchFn(`${base}/oauth/token`, {
        method: 'POST',
        headers: {
          Authorization: basicAuthorization(this.cfg.clientId, this.cfg.clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          ...(await this.proxyHeaders()),
        },
        body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
      });
    } catch {
      throw networkError('token');
    }

    noteTlsVerifyHeader(res);
    if (!res.ok) {
      const details = await responseErrorDetails(res);
      const code = safeErrorCode(details.code);
      const proxyMessage = proxyErrorMessage('token', res.status, code, details.cause);
      if (proxyMessage) throw new Error(proxyMessage);
      if ((res.status === 404 || res.status === 405) && !code) {
        throw new Error(`Proxy Businessmap indisponível neste ambiente ao obter o token OAuth (${res.status}). Rode npm run dev/preview atualizado ou use a homologação com o worker; reinicie o servidor após git pull/npm install.`);
      }
      if (res.status === 400 || res.status === 401 || code === 'invalid_client' || code === 'invalid_grant') {
        throw new Error(`Businessmap recusou as credenciais OAuth ao obter o token (${res.status}${code ? `, ${code}` : ''}). Confira Client ID e Client Secret.`);
      }
      if (res.status === 403 || code === 'unauthorized_client' || code === 'access_denied') {
        throw new Error(`OAuth não autorizado no Businessmap ao obter o token (${res.status}${code ? `, ${code}` : ''}). Confira se as credenciais OAuth estão ativas e se sua conta tem permissão de API.`);
      }
      throw new Error(`Businessmap respondeu ${res.status}${code ? ` (${code})` : ''} ao obter o token OAuth.`);
    }

    let data: Record<string, unknown>;
    try {
      data = await res.json() as Record<string, unknown>;
    } catch {
      throw new Error('Businessmap retornou uma resposta OAuth inválida.');
    }
    const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
    const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : Number(data.expires_in);
    if (!accessToken) throw new Error('Businessmap não retornou um access token OAuth válido.');
    const ttlMs = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 3600_000;
    this.cachedToken = { accessToken, expiresAt: this.now() + ttlMs };
    return accessToken;
  }

  private getToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.cachedToken
      && this.cachedToken.expiresAt - TOKEN_EXPIRY_MARGIN_MS > this.now()) {
      return Promise.resolve(this.cachedToken.accessToken);
    }
    if (!this.tokenRequest) {
      if (forceRefresh) this.cachedToken = null;
      this.tokenRequest = this.requestToken().finally(() => { this.tokenRequest = null; });
    }
    return this.tokenRequest;
  }

  async getJson(path: string): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const accessToken = await this.getToken(attempt > 0);
      const base = businessmapProxyBase(this.cfg.subdomain, this.protocol);
      let res: Response;
      try {
        res = await this.fetchFn(`${base}/api/v2${path}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            ...(await this.proxyHeaders()),
          },
        });
      } catch {
        throw networkError('dados');
      }
      noteTlsVerifyHeader(res);
      if (res.status === 401 && attempt === 0) {
        if (this.cachedToken?.accessToken === accessToken) this.cachedToken = null;
        continue;
      }
      if (!res.ok) {
        const details = await responseErrorDetails(res);
        const code = safeErrorCode(details.code);
        const proxyMessage = proxyErrorMessage('dados', res.status, code, details.cause);
        if (proxyMessage) throw new Error(proxyMessage);
        if ((res.status === 404 || res.status === 405) && !code) {
          throw new Error(`Proxy Businessmap indisponível neste ambiente ao consultar os tickets (${res.status}). Atualize a homologação/dev para a versão com proxy same-origin.`);
        }
        if (res.status === 401) {
          throw new Error('Businessmap recusou o token OAuth (401). Confira as credenciais OAuth e tente novamente.');
        }
        if (res.status === 403) {
          throw new Error(`Businessmap negou acesso ao consultar os tickets (403${code ? `, ${code}` : ''}). Confira se OAuth/API estão habilitados e se sua conta tem permissão.`);
        }
        throw new Error(`Businessmap respondeu ${res.status}${code ? ` (${code})` : ''} ao consultar os tickets (${path}).`);
      }
      return res.json() as Promise<unknown>;
    }
    throw new Error('Businessmap recusou o token OAuth (401).');
  }
}

export interface BusinessmapConnectionTestResult {
  ok: boolean;
  status: number | null;
  code: string;
  cause: string;
  proxySource: string;
  tlsVerifyDisabled: boolean;
  message: string;
}

/**
 * Testa alcance do Businessmap com credenciais FALSAS (nunca usa o secret
 * real). 401 invalid_client é o sucesso esperado: prova que proxy/rede/TLS
 * chegaram à validação de credenciais.
 */
export async function testBusinessmapConnection(
  subdomain: string,
  options: {
    fetchFn?: FetchFn;
    protocol?: string;
    corporateProxy?: CorporateProxySettings | null;
  } = {},
): Promise<BusinessmapConnectionTestResult> {
  const base = businessmapProxyBase(subdomain, options.protocol);
  const fetchFn = options.fetchFn ?? fetch;
  const settings = options.corporateProxy !== undefined
    ? options.corporateProxy
    : await loadCorporateProxySettings().catch(() => null);
  const headers: Record<string, string> = {
    Authorization: basicAuthorization('planner-diagnostic', 'fake-secret'),
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  if (hasCorporateProxySettings(settings)) {
    headers[CORPORATE_PROXY_HEADER] = encodeCorporateProxyHeader(settings!);
  }
  let res: Response;
  try {
    res = await fetchFn(`${base}/oauth/token`, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    });
  } catch {
    return {
      ok: false,
      status: null,
      code: 'LOCAL_PROXY_UNREACHABLE',
      cause: '',
      proxySource: '',
      tlsVerifyDisabled: false,
      message: networkError('token').message,
    };
  }
  noteTlsVerifyHeader(res);
  const details = await responseErrorDetails(res);
  const code = safeErrorCode(details.code);
  const cause = safeCauseCode(details.cause);
  const proxySource = res.headers.get('x-businessmap-proxy-source') ?? '';
  const tlsVerifyDisabled = res.headers.get('x-businessmap-tls-verify') === 'disabled';
  const sourceLabel = proxySource ? ` Origem do proxy: ${proxySource}.` : '';
  if (res.status === 401 && code === 'invalid_client') {
    return {
      ok: true,
      status: res.status,
      code,
      cause,
      proxySource,
      tlsVerifyDisabled,
      message: `Conexão OK: o Businessmap respondeu 401 invalid_client às credenciais falsas do teste, ou seja, rede/proxy/TLS alcançaram a validação.${sourceLabel}`,
    };
  }
  const proxyMessage = proxyErrorMessage('token', res.status, code, cause);
  return {
    ok: false,
    status: res.status,
    code,
    cause,
    proxySource,
    tlsVerifyDisabled,
    message: `${proxyMessage ?? `O Businessmap respondeu ${res.status}${code ? ` (${code})` : ''} ao teste com credenciais falsas.`}${sourceLabel}`,
  };
}

/**
 * Cache de cliente por configuração para reaproveitar o token em memória entre
 * busca/sincronização. Trocar subdomínio ou credenciais cria um cliente novo.
 */
let sharedClient: { cfg: BusinessmapConfig; client: BusinessmapClient } | null = null;
function clientFor(cfg: BusinessmapConfig): BusinessmapClient {
  const normalized = {
    subdomain: normalizeBusinessmapSubdomain(cfg.subdomain),
    clientId: cfg.clientId.trim(),
    clientSecret: cfg.clientSecret,
  };
  if (!sharedClient
    || sharedClient.cfg.subdomain !== normalized.subdomain
    || sharedClient.cfg.clientId !== normalized.clientId
    || sharedClient.cfg.clientSecret !== normalized.clientSecret) {
    sharedClient = { cfg: normalized, client: new BusinessmapClient(normalized) };
  }
  return sharedClient.client;
}

async function getJson(cfg: BusinessmapConfig, path: string): Promise<unknown> {
  return clientFor(cfg).getJson(path);
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (v == null ? '' : String(v));
function toTicket(raw: Rec, subdomain: string, boards: Map<string, string>, columns: Map<string, string>, users: Map<string, string> = new Map()): Ticket {
  const id = str(raw.card_id ?? raw.id);
  const boardId = str(raw.board_id ?? raw.boardId);
  const columnId = str(raw.column_id ?? raw.columnId);
  const owner = raw.owner ?? raw.owner_id ?? raw.assignee ?? raw.assignee_id ?? raw.owner_name;
  return {
    id,
    title: str(raw.title ?? raw.name),
    board: str(raw.board_name) || boards.get(boardId) || boardId,
    column: str(raw.column_name ?? raw.column ?? raw.status) || columns.get(columnId) || columnId,
    owner: typeof owner === 'object' && owner ? str((owner as Rec).name ?? (owner as Rec).username) : (users.get(str(owner)) || str(owner)),
    dueDate: str(raw.deadline ?? raw.due_date ?? raw.planned_end_date).slice(0, 10),
    url: `https://${normalizeBusinessmapSubdomain(subdomain)}.kanbanize.com/ctrl_board/${boardId || ''}/cards/${id}/details/`,
    lastSyncedAt: nowIso(),
    manual: false,
  };
}
const asList = (data: unknown): Rec[] => {
  if (Array.isArray(data)) return data as Rec[];
  const r = data as Rec;
  for (const k of ['data', 'cards', 'items', 'results']) {
    if (Array.isArray(r?.[k])) return r[k] as Rec[];
  }
  return r && typeof r === 'object' ? [r] : [];
};

async function boardMaps(cfg: BusinessmapConfig) {
  const boards = new Map<string, string>();
  const columns = new Map<string, string>();
  const users = new Map<string, string>();
  try {
    const boardList = asList(await getJson(cfg, '/boards'));
    for (const b of boardList) boards.set(str(b.board_id ?? b.id), str(b.name ?? b.title));
    // Nomes das colunas por board (enriquecimento opcional, somente GET).
    await Promise.all(boardList.slice(0, 20).map(async (b) => {
      const boardId = str(b.board_id ?? b.id);
      if (!boardId) return;
      try {
        for (const c of asList(await getJson(cfg, `/boards/${encodeURIComponent(boardId)}/columns`))) {
          columns.set(str(c.column_id ?? c.id), str(c.name ?? c.title));
        }
      } catch { /* segue com o ID da coluna */ }
    }));
  } catch { /* board é enriquecimento opcional */ }
  try {
    for (const u of asList(await getJson(cfg, '/users'))) {
      users.set(str(u.user_id ?? u.id), str(u.name ?? u.username ?? u.email));
    }
  } catch { /* responsável é enriquecimento opcional */ }
  return { boards, columns, users };
}

/** Busca tickets (GET /cards) e filtra localmente por título/ID. */
export async function searchTickets(cfg: BusinessmapConfig, query: string): Promise<Ticket[]> {
  const [{ boards, columns, users }, data] = await Promise.all([
    boardMaps(cfg),
    getJson(cfg, '/cards?per_page=200'),
  ]);
  const q = query.trim().toLowerCase();
  return asList(data)
    .map((raw) => toTicket(raw, cfg.subdomain, boards, columns, users))
    .filter((t) => t.id && (!q || t.title.toLowerCase().includes(q) || t.id === q));
}

/** Atualiza o retrato de um ticket (GET /cards/{id}). */
export async function fetchTicket(cfg: BusinessmapConfig, id: string): Promise<Ticket> {
  const [{ boards, columns, users }, data] = await Promise.all([
    boardMaps(cfg),
    getJson(cfg, `/cards/${encodeURIComponent(id)}`),
  ]);
  const raw = asList(data)[0];
  if (!raw) throw new Error(`Ticket ${id} não encontrado no Businessmap.`);
  return toTicket(raw, cfg.subdomain, boards, columns, users);
}

/** Extrai ID de um link ou texto de vínculo manual. */
export function parseTicketRef(input: string): { id: string; url: string } {
  const text = input.trim();
  const urlMatch = text.match(/https?:\/\/\S+/);
  const url = urlMatch ? urlMatch[0] : '';
  const idMatch = text.match(/cards?\/(\d+)/i) ?? text.match(/\b(\d{2,})\b/) ?? text.match(/^(\S+)$/);
  return { id: idMatch ? idMatch[1]! : text, url };
}
