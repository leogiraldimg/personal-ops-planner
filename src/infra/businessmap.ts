import { Ticket, nowIso } from '../domain/types';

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
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export const normalizeBusinessmapSubdomain = (subdomain: string): string =>
  subdomain.trim().replace(/^https?:\/\//, '').replace(/\.kanbanize\.com.*$/, '').replace(/\/$/, '');

const hostUrl = (subdomain: string) =>
  `https://${normalizeBusinessmapSubdomain(subdomain)}.kanbanize.com`;
const baseUrl = (subdomain: string) => `${hostUrl(subdomain)}/api/v2`;

function basicAuthorization(clientId: string, clientSecret: string): string {
  // RFC 6749 Appendix B: cada parte é form-urlencoded antes do Basic.
  const encode = (value: string) => new URLSearchParams([['value', value]]).toString().slice('value='.length);
  const bytes = new TextEncoder().encode(`${encode(clientId)}:${encode(clientSecret)}`);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `Basic ${btoa(binary)}`;
}

const networkError = () => new Error(
  'Não foi possível conectar ao Businessmap. Confira o subdomínio, a rede e possíveis bloqueios de CORS/política do navegador.',
);

async function responseErrorCode(res: Response): Promise<string> {
  try {
    const data = await res.clone().json() as Record<string, unknown>;
    return typeof data.error === 'string' ? data.error : '';
  } catch {
    return '';
  }
}

export class BusinessmapClient {
  private cachedToken: CachedToken | null = null;
  private tokenRequest: Promise<string> | null = null;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(
    private readonly cfg: BusinessmapConfig,
    options: BusinessmapClientOptions = {},
  ) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private async requestToken(): Promise<string> {
    let res: Response;
    try {
      res = await this.fetchFn(`${hostUrl(this.cfg.subdomain)}/oauth/token`, {
        method: 'POST',
        headers: {
          Authorization: basicAuthorization(this.cfg.clientId, this.cfg.clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
      });
    } catch {
      throw networkError();
    }

    if (!res.ok) {
      const code = await responseErrorCode(res);
      if (res.status === 400 || res.status === 401 || code === 'invalid_client' || code === 'invalid_grant') {
        throw new Error('Businessmap recusou as credenciais OAuth. Confira Client ID e Client Secret.');
      }
      if (res.status === 403 || code === 'unauthorized_client' || code === 'access_denied') {
        throw new Error('OAuth não autorizado no Businessmap. Confira se as credenciais OAuth estão ativas e se sua conta tem permissão de API.');
      }
      throw new Error(`Businessmap respondeu ${res.status} ao solicitar o token OAuth.`);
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
      let res: Response;
      try {
        res = await this.fetchFn(`${baseUrl(this.cfg.subdomain)}${path}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        });
      } catch {
        throw networkError();
      }
      if (res.status === 401 && attempt === 0) {
        if (this.cachedToken?.accessToken === accessToken) this.cachedToken = null;
        continue;
      }
      if (!res.ok) {
        if (res.status === 401) {
          throw new Error('Businessmap recusou o token OAuth (401). Confira as credenciais OAuth e tente novamente.');
        }
        if (res.status === 403) {
          throw new Error('Businessmap negou acesso (403). Confira se OAuth/API estão habilitados e se sua conta tem permissão.');
        }
        throw new Error(`Businessmap respondeu ${res.status} em ${path}.`);
      }
      return res.json() as Promise<unknown>;
    }
    throw new Error('Businessmap recusou o token OAuth (401).');
  }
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
