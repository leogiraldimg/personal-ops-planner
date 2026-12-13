import { Ticket, nowIso } from '../domain/types';

/**
 * Cliente Businessmap SOMENTE LEITURA.
 * Usa exclusivamente GET na API v2. Não existe nenhum método de escrita aqui:
 * a aplicação nunca cria, move, comenta ou altera tickets.
 * A chave é informada pelo usuário, fica só no IndexedDB local e nunca entra
 * em backup, build ou repositório.
 */
export interface BusinessmapConfig { subdomain: string; apiKey: string }

const baseUrl = (subdomain: string) =>
  `https://${subdomain.trim().replace(/^https?:\/\//, '').replace(/\.kanbanize\.com.*$/, '')}.kanbanize.com/api/v2`;

async function getJson(cfg: BusinessmapConfig, path: string): Promise<unknown> {
  const res = await fetch(`${baseUrl(cfg.subdomain)}${path}`, {
    method: 'GET',
    headers: { apikey: cfg.apiKey, Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? 'Businessmap recusou a chave (401/403). Confira subdomínio, chave e permissão de API.'
        : `Businessmap respondeu ${res.status} em ${path}.`,
    );
  }
  return res.json() as Promise<unknown>;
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
    url: `https://${subdomain.trim()}.kanbanize.com/ctrl_board/${boardId || ''}/cards/${id}/details/`,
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
