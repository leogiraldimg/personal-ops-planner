import { describe, expect, it } from 'vitest';
import {
  applyStatusChange, backlogCoverage, divergences, emptyFilters, exportBackup,
  filterTasks, importBackup, oneOnOneAgenda, parseTodoImport, taskAlerts, weeklyReport,
} from './logic';
import { AppState, Task, Theme, emptyState, nowIso, todayStr } from './types';
import { parseTicketRef } from '../infra/businessmap';

const theme = (id: string, name: string, parentId: string | null = null): Theme => ({
  id, name, parentId, description: '', color: '#2563eb', ownerId: null, stakeholderIds: [],
  health: 'verde', milestones: '', risks: '', decisions: '', archived: false, order: 0,
  createdAt: nowIso(), updatedAt: nowIso(),
});
const task = (id: string, title: string, patch: Partial<Task> = {}): Task => ({
  id, title, description: '', nextStep: 'fazer', type: 'propria', status: 'a-fazer',
  priority: 'media', ownerId: null, stakeholderIds: [], themeId: null, dueDate: '',
  checkInDate: '', blockedReason: '', checklist: [], notes: '', links: [],
  recurrence: 'nenhuma', recurrenceInterval: 1, ticketIds: [], history: [],
  createdAt: nowIso(), updatedAt: nowIso(), completedAt: null, ...patch,
});
const state = (patch: Partial<AppState> = {}): AppState => ({ ...emptyState(), ...patch });

describe('temas e filtros', () => {
  it('filtro por tema inclui subtemas e tarefa sem tema é filtrável', () => {
    const s = state({
      themes: [theme('t1', 'Tema'), theme('t2', 'Sub', 't1')],
      tasks: [task('a', 'No subtema', { themeId: 't2' }), task('b', 'Sem tema')],
    });
    expect(filterTasks(s, { ...emptyFilters, themeId: 't1' }).map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(s, { ...emptyFilters, themeId: 'sem-tema' }).map((t) => t.id)).toEqual(['b']);
    expect(filterTasks(s, { ...emptyFilters, ticket: 'sem' })).toHaveLength(2);
  });
  it('relatório semanal inclui seção Sem tema', () => {
    const s = state({ tasks: [task('b', 'Solta', { dueDate: '2000-01-01' })] });
    const report = weeklyReport(s);
    expect(report).toContain('## Sem tema');
    expect(report).toContain('Solta');
  });
});

describe('alertas e recorrência', () => {
  it('detecta prazo, follow-up, parada e sem próximo passo', () => {
    const t = task('a', 'X', {
      dueDate: '2000-01-01', checkInDate: '2000-01-02', nextStep: '',
      updatedAt: '2000-01-01T00:00:00.000Z',
    });
    const kinds = taskAlerts(t, 7, todayStr()).map((a) => a.kind);
    expect(kinds).toContain('prazo-vencido');
    expect(kinds).toContain('follow-up-vencido');
    expect(kinds).toContain('parada');
    expect(kinds).toContain('sem-proximo-passo');
  });
  it('concluir tarefa recorrente gera próxima ocorrência', () => {
    const s = state({ tasks: [task('a', 'Ritual', { recurrence: 'semanal', dueDate: todayStr() })] });
    const next = applyStatusChange(s, 'a', 'concluido');
    expect(next.tasks).toHaveLength(2);
    expect(next.tasks[1]!.status).toBe('a-fazer');
    expect(next.tasks[1]!.dueDate > todayStr()).toBe(true);
  });
});

describe('Businessmap (somente leitura/vínculo)', () => {
  it('detecta divergência, sem acompanhamento e cobertura', () => {
    const s = state({
      themes: [theme('t1', 'Tema')],
      tasks: [task('a', 'Com ticket', { themeId: 't1', ticketIds: ['10'] }), task('b', 'Sem ticket')],
      tickets: [
        { id: '10', title: 'T10', board: 'B', column: 'Done', owner: '', dueDate: '', url: '', lastSyncedAt: nowIso(), manual: false },
        { id: '11', title: 'T11', board: 'B', column: 'Doing', owner: '', dueDate: '', url: '', lastSyncedAt: nowIso(), manual: false },
      ],
    });
    expect(divergences(s)[0]!.label).toContain('concluído');
    const cov = backlogCoverage(s);
    expect(cov.percent).toBe(50);
    expect(cov.unaccompanied).toBe(1);
    expect(cov.byTheme[0]).toMatchObject({ total: 1, withTicket: 1 });
  });
  it('extrai ID de link manual', () => {
    expect(parseTicketRef('https://empresa.kanbanize.com/ctrl_board/1/cards/123/details/').id).toBe('123');
    expect(parseTicketRef('456').id).toBe('456');
  });
});

describe('backup e importação To Do', () => {
  it('backup não contém credenciais OAuth e importação migra/restaura', () => {
    const s = state({ tasks: [task('a', 'X')] });
    const text = exportBackup(s);
    expect(text.toLowerCase()).not.toContain('clientsecret');
    expect(text.toLowerCase()).not.toContain('client_secret');
    expect(text.toLowerCase()).not.toContain('businessmap-oauth');
    const restored = importBackup(text);
    expect(restored.tasks[0]!.title).toBe('X');
    expect(() => importBackup('não-json')).toThrow();
  });
  it('parseia CSV, JSON e texto do To Do', () => {
    const csv = 'Title;Due Date;List;Status\nComprar item;31/12/2026;Casa;Not started\nFeito;01/01/2026;Casa;Completed';
    const fromCsv = parseTodoImport(csv);
    expect(fromCsv).toHaveLength(2);
    expect(fromCsv[0]).toMatchObject({ title: 'Comprar item', dueDate: '2026-12-31', listName: 'Casa' });
    expect(fromCsv[1]!.done).toBe(true);
    const fromJson = parseTodoImport(JSON.stringify([{ title: 'Via JSON', dueDate: '2026-02-03' }]));
    expect(fromJson[0]).toMatchObject({ title: 'Via JSON', dueDate: '2026-02-03' });
    const fromText = parseTodoImport('- [ ] Pendente\n- [x] Concluída');
    expect(fromText.map((t) => t.done)).toEqual([false, true]);
  });
  it('pauta de 1:1 agrupa bloqueios e decisões', () => {
    const s = state({
      people: [{ id: 'p1', name: 'Pessoa Exemplo', email: '', role: '', notes: '', archived: false, createdAt: nowIso(), updatedAt: nowIso() }],
      tasks: [
        task('a', 'Travada', { ownerId: 'p1', status: 'bloqueado', blockedReason: 'aguardando acesso' }),
        task('b', 'Decidir caminho', { ownerId: 'p1', type: 'decisao' }),
      ],
    });
    const agenda = oneOnOneAgenda(s, 'p1');
    expect(agenda).toContain('## Bloqueios');
    expect(agenda).toContain('## Decisões pendentes');
  });
});
