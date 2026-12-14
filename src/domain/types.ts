export const SCHEMA_VERSION = 2;

export type Health = 'verde' | 'amarelo' | 'vermelho';
export type TaskType = 'propria' | 'delegada' | 'monitoramento' | 'decisao' | 'follow-up';
export type Priority = 'baixa' | 'media' | 'alta' | 'critica';
export type Status =
  | 'triagem' | 'a-fazer' | 'em-andamento' | 'aguardando'
  | 'bloqueado' | 'revisao' | 'concluido';

export const STATUSES: { id: Status; label: string }[] = [
  { id: 'triagem', label: 'Triagem' },
  { id: 'a-fazer', label: 'A fazer' },
  { id: 'em-andamento', label: 'Em andamento' },
  { id: 'aguardando', label: 'Aguardando terceiros' },
  { id: 'bloqueado', label: 'Bloqueado' },
  { id: 'revisao', label: 'Em revisão/decisão' },
  { id: 'concluido', label: 'Concluído' },
];
export const statusLabel = (s: Status) => STATUSES.find((x) => x.id === s)?.label ?? s;
export const TYPE_LABELS: Record<TaskType, string> = {
  propria: 'Própria', delegada: 'Delegada', monitoramento: 'Monitoramento',
  decisao: 'Decisão', 'follow-up': 'Follow-up',
};
export const PRIORITY_LABELS: Record<Priority, string> = {
  baixa: 'Baixa', media: 'Média', alta: 'Alta', critica: 'Crítica',
};

export interface Theme {
  id: string; name: string; parentId: string | null;
  description: string; color: string; ownerId: string | null;
  stakeholderIds: string[]; health: Health;
  milestones: string; risks: string; decisions: string;
  archived: boolean; order: number; createdAt: string; updatedAt: string;
}
export interface Person {
  id: string; name: string; email: string; role: string; notes: string;
  archived: boolean; createdAt: string; updatedAt: string;
}
export interface ChecklistItem { id: string; text: string; done: boolean }
export interface TaskLink { label: string; url: string }
export interface HistoryEntry { at: string; text: string }
export type RecurrenceKind = 'nenhuma' | 'diaria' | 'semanal' | 'mensal';
export interface Task {
  id: string; title: string; description: string; nextStep: string;
  type: TaskType; status: Status; priority: Priority;
  ownerId: string | null; stakeholderIds: string[]; themeId: string | null;
  dueDate: string; checkInDate: string; blockedReason: string;
  checklist: ChecklistItem[]; notes: string; links: TaskLink[];
  recurrence: RecurrenceKind; recurrenceInterval: number;
  ticketIds: string[]; history: HistoryEntry[];
  createdAt: string; updatedAt: string; completedAt: string | null;
}
/** Retrato local (somente leitura) de um ticket do Businessmap. */
export interface Ticket {
  id: string; title: string; board: string; column: string;
  owner: string; dueDate: string; url: string;
  lastSyncedAt: string | null; manual: boolean;
}
export interface TicketComment {
  id: string; ticketId: string; body: string;
  createdAt: string; updatedAt: string;
}
export interface TicketAttachment {
  id: string; ticketId: string; commentId: string | null;
  name: string; mimeType: string; size: number;
  /** Conteúdo em base64 no estado/JSON; no SQLite é gravado como BLOB. */
  dataBase64: string; createdAt: string;
}
export interface Settings {
  wipLimit: number; staleDays: number; businessmapSubdomain: string;
}
export interface AppState {
  schemaVersion: number;
  themes: Theme[]; people: Person[]; tasks: Task[]; tickets: Ticket[];
  ticketComments: TicketComment[]; ticketAttachments: TicketAttachment[];
  settings: Settings;
}
export const emptyState = (): AppState => ({
  schemaVersion: SCHEMA_VERSION, themes: [], people: [], tasks: [], tickets: [],
  ticketComments: [], ticketAttachments: [],
  settings: { wipLimit: 5, staleDays: 7, businessmapSubdomain: '' },
});
export const uid = () =>
  (globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
export const nowIso = () => new Date().toISOString();
export const todayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
