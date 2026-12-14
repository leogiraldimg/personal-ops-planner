import { useEffect, useRef, useState } from 'react';
import { AppState, TicketAttachment, TicketComment, nowIso, uid } from '../domain/types';
import {
  MAX_ATTACHMENT_BYTES, attachmentsForComment, base64ToBytes, commentsForTicket,
  deleteTicketComment, directAttachmentsForTicket, formatBytes, makeTicketAttachment,
  ticketLocalCounts, validateAttachmentSize,
} from '../domain/logic';

type SetState = (fn: (s: AppState) => AppState) => void;
type Tab = 'resumo' | 'comentarios' | 'anexos';

const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('pt-BR');
const isPreviewable = (a: TicketAttachment) =>
  a.mimeType.startsWith('image/') || a.mimeType === 'application/pdf';

async function filesToAttachments(
  files: FileList | File[], ticketId: string, commentId: string | null,
): Promise<TicketAttachment[]> {
  const list = [...files];
  // Valida todos antes de ler qualquer conteúdo para não carregar arquivo grande.
  for (const file of list) validateAttachmentSize(file.name, file.size);
  const out: TicketAttachment[] = [];
  for (const file of list) {
    out.push(makeTicketAttachment({
      ticketId, commentId, name: file.name, mimeType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    }));
  }
  return out;
}

function AttachmentCard({ attachment, onRemove }: {
  attachment: TicketAttachment; onRemove: () => void;
}) {
  const [previewUrl, setPreviewUrl] = useState('');
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const blobUrl = () => URL.createObjectURL(new Blob(
    [base64ToBytes(attachment.dataBase64).slice().buffer as ArrayBuffer],
    { type: attachment.mimeType },
  ));
  const togglePreview = () => {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); setPreviewUrl(''); }
    else setPreviewUrl(blobUrl());
  };
  const download = () => {
    const url = blobUrl();
    const a = document.createElement('a');
    a.href = url; a.download = attachment.name; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="attachment-card">
      <div className="attachment-main">
        <b>{attachment.name}</b>
        <span className="muted">{formatBytes(attachment.size)} · {attachment.mimeType || 'tipo desconhecido'}
          {' '}· {fmtDateTime(attachment.createdAt)}</span>
      </div>
      <div className="row">
        {isPreviewable(attachment) && (
          <button type="button" className="btn secondary small" onClick={togglePreview}>
            {previewUrl ? 'Fechar prévia' : 'Prévia'}
          </button>
        )}
        <button type="button" className="btn secondary small" onClick={download}>Baixar</button>
        <button type="button" className="btn danger small" onClick={() => {
          if (window.confirm(`Excluir o anexo “${attachment.name}”?`)) onRemove();
        }}>Excluir</button>
      </div>
      {previewUrl && attachment.mimeType.startsWith('image/') && (
        <img className="attachment-preview" src={previewUrl} alt={`Prévia de ${attachment.name}`} />
      )}
      {previewUrl && attachment.mimeType === 'application/pdf' && (
        <iframe className="attachment-pdf" src={previewUrl} title={`Prévia de ${attachment.name}`} />
      )}
    </div>
  );
}

function AttachmentPicker({ label, onFiles }: {
  label: string; onFiles: (files: File[]) => Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const handle = async (files: FileList | File[]) => {
    setError('');
    try { await onFiles([...files]); }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível anexar o arquivo.'); }
  };
  return (
    <div>
      <div
        className={`dropzone${dragging ? ' dragging' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); void handle(e.dataTransfer.files); }}
      >
        <span>Arraste arquivos para cá ou</span>
        <button type="button" className="btn secondary small" onClick={() => inputRef.current?.click()}>
          {label}
        </button>
        <span className="muted">até {formatBytes(MAX_ATTACHMENT_BYTES)} por arquivo</span>
        <input ref={inputRef} type="file" multiple hidden aria-label={label}
          onChange={(e) => { if (e.target.files) void handle(e.target.files); e.target.value = ''; }} />
      </div>
      {error && <div className="banner danger" role="alert">{error}</div>}
    </div>
  );
}

export default function TicketDetail({ state, setState, ticketId, close, say }: {
  state: AppState; setState: SetState; ticketId: string;
  close: () => void; say: (m: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('resumo');
  const [newBody, setNewBody] = useState('');
  const [pending, setPending] = useState<TicketAttachment[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [editPending, setEditPending] = useState<TicketAttachment[]>([]);
  const ticket = state.tickets.find((t) => t.id === ticketId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  if (!ticket) return null;
  const comments = commentsForTicket(state, ticketId);
  const direct = directAttachmentsForTicket(state, ticketId);
  const counts = ticketLocalCounts(state, ticketId);
  const linkedTasks = state.tasks.filter((t) => t.ticketIds.includes(ticketId));

  const removeAttachment = (id: string) => {
    setState((s) => ({ ...s, ticketAttachments: s.ticketAttachments.filter((a) => a.id !== id) }));
    say('Anexo excluído.');
  };
  const addDirect = async (files: File[]) => {
    const attachments = await filesToAttachments(files, ticketId, null);
    setState((s) => ({ ...s, ticketAttachments: [...s.ticketAttachments, ...attachments] }));
    say(`${attachments.length} anexo(s) adicionado(s) ao ticket.`);
  };
  const createComment = () => {
    if (!newBody.trim() && pending.length === 0) return;
    const at = nowIso();
    const comment: TicketComment = {
      id: uid(), ticketId, body: newBody.trim(), createdAt: at, updatedAt: at,
    };
    const attachments = pending.map((a) => ({ ...a, commentId: comment.id }));
    setState((s) => ({
      ...s,
      ticketComments: [...s.ticketComments, comment],
      ticketAttachments: [...s.ticketAttachments, ...attachments],
    }));
    setNewBody(''); setPending([]);
    say('Comentário local registrado.');
  };
  const startEdit = (comment: TicketComment) => {
    setEditingId(comment.id); setEditBody(comment.body); setEditPending([]);
  };
  const saveEdit = () => {
    if (!editingId) return;
    const attachments = editPending.map((a) => ({ ...a, commentId: editingId }));
    setState((s) => ({
      ...s,
      ticketComments: s.ticketComments.map((c) => c.id === editingId
        ? { ...c, body: editBody.trim(), updatedAt: nowIso() } : c),
      ticketAttachments: [...s.ticketAttachments, ...attachments],
    }));
    setEditingId(null); setEditPending([]);
    say('Comentário local atualizado.');
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'resumo', label: 'Resumo' },
    { id: 'comentarios', label: `Comentários (${counts.comments})` },
    { id: 'anexos', label: `Anexos do ticket (${direct.length})` },
  ];

  return (
    <div className="modal-backdrop ticket-detail-backdrop" onClick={close}>
      <div className="modal ticket-detail" role="dialog" aria-modal="true"
        aria-label={`Ticket ${ticket.id}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-heading">
          <h2>#{ticket.id} — {ticket.title || '(sem título)'}</h2>
          <button type="button" className="modal-close" aria-label="Fechar" onClick={close}>×</button>
        </div>
        <div className="banner info">
          Comentários e anexos são <b>locais do planner</b>, gravados no seu arquivo SQLite.
          Eles nunca são postados ou enviados ao Businessmap, que continua somente leitura.
        </div>
        <div className="tabs" role="tablist" aria-label="Detalhe do ticket">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" id={`ticket-tab-${t.id}`}
              aria-selected={tab === t.id} aria-controls={`ticket-panel-${t.id}`}
              className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'resumo' && (
          <div role="tabpanel" id="ticket-panel-resumo" aria-labelledby="ticket-tab-resumo">
            <dl className="ticket-summary">
              <div><dt>Board</dt><dd>{ticket.board || '—'}</dd></div>
              <div><dt>Coluna/status oficial</dt><dd>{ticket.column || '—'}</dd></div>
              <div><dt>Responsável</dt><dd>{ticket.owner || '—'}</dd></div>
              <div><dt>Prazo</dt><dd>{ticket.dueDate ? ticket.dueDate.split('-').reverse().join('/') : '—'}</dd></div>
              <div><dt>Última sincronização</dt>
                <dd>{ticket.lastSyncedAt ? fmtDateTime(ticket.lastSyncedAt) : 'nunca sincronizado'}</dd></div>
              <div><dt>Registro local</dt>
                <dd>{counts.comments} comentário(s) · {counts.attachments} anexo(s) · {formatBytes(counts.bytes)}</dd></div>
            </dl>
            {ticket.url && <p><a href={ticket.url} target="_blank" rel="noreferrer">Abrir no Businessmap</a></p>}
            <h3>Tarefas locais vinculadas</h3>
            {linkedTasks.length === 0
              ? <p className="muted">Nenhuma tarefa local vinculada. Comentários e anexos permanecem no ticket mesmo sem vínculo.</p>
              : <ul>{linkedTasks.map((t) => <li key={t.id}>{t.title}</li>)}</ul>}
          </div>
        )}

        {tab === 'comentarios' && (
          <div role="tabpanel" id="ticket-panel-comentarios" aria-labelledby="ticket-tab-comentarios">
            <label>Novo comentário local
              <textarea value={newBody} onChange={(e) => setNewBody(e.target.value)}
                placeholder="Registre contexto, decisões, evidências…" rows={4} />
            </label>
            <AttachmentPicker label="Anexar ao comentário" onFiles={async (files) => {
              const attachments = await filesToAttachments(files, ticketId, null);
              setPending((p) => [...p, ...attachments]);
            }} />
            {pending.map((a) => (
              <AttachmentCard key={a.id} attachment={a}
                onRemove={() => setPending((p) => p.filter((x) => x.id !== a.id))} />
            ))}
            <div className="actions">
              <button type="button" className="btn" disabled={!newBody.trim() && pending.length === 0}
                onClick={createComment}>Registrar comentário</button>
            </div>
            {comments.length === 0
              ? <div className="empty"><b>Nenhum comentário local</b>Registre o primeiro comentário deste ticket.</div>
              : comments.map((comment) => (
                <article key={comment.id} className="ticket-comment">
                  <div className="muted">
                    {fmtDateTime(comment.createdAt)}
                    {comment.updatedAt !== comment.createdAt && ` · editado em ${fmtDateTime(comment.updatedAt)}`}
                  </div>
                  {editingId === comment.id ? (
                    <>
                      <label>Editar comentário
                        <textarea value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={4} />
                      </label>
                      <AttachmentPicker label="Adicionar anexo ao comentário" onFiles={async (files) => {
                        const attachments = await filesToAttachments(files, ticketId, comment.id);
                        setEditPending((p) => [...p, ...attachments]);
                      }} />
                      {editPending.map((a) => (
                        <AttachmentCard key={a.id} attachment={a}
                          onRemove={() => setEditPending((p) => p.filter((x) => x.id !== a.id))} />
                      ))}
                      <div className="actions">
                        <button type="button" className="btn" onClick={saveEdit}>Salvar comentário</button>
                        <button type="button" className="btn secondary"
                          onClick={() => { setEditingId(null); setEditPending([]); }}>Cancelar</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="comment-body">{comment.body || '(comentário somente com anexos)'}</p>
                      <div className="actions">
                        <button type="button" className="btn secondary small" onClick={() => startEdit(comment)}>Editar</button>
                        <button type="button" className="btn danger small" onClick={() => {
                          if (window.confirm('Excluir este comentário e seus anexos?')) {
                            setState((s) => deleteTicketComment(s, comment.id));
                            say('Comentário excluído.');
                          }
                        }}>Excluir comentário</button>
                      </div>
                    </>
                  )}
                  {attachmentsForComment(state, comment.id).map((a) => (
                    <AttachmentCard key={a.id} attachment={a} onRemove={() => removeAttachment(a.id)} />
                  ))}
                </article>
              ))}
          </div>
        )}

        {tab === 'anexos' && (
          <div role="tabpanel" id="ticket-panel-anexos" aria-labelledby="ticket-tab-anexos">
            <p className="muted">Anexos diretos do ticket, sem associação a comentário.
              Total local do ticket (incluindo anexos de comentários): {formatBytes(counts.bytes)}.</p>
            <AttachmentPicker label="Anexar ao ticket" onFiles={addDirect} />
            {direct.length === 0
              ? <div className="empty"><b>Nenhum anexo direto</b>Anexe evidências, documentos ou imagens ao ticket.</div>
              : direct.map((a) => (
                <AttachmentCard key={a.id} attachment={a} onRemove={() => removeAttachment(a.id)} />
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
