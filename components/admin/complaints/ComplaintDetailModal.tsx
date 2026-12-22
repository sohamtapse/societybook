"use client";

import { useRef, useState } from "react";
import { Clock, EyeOff, History, Lock, MessageSquare, MessageSquareWarning, Paperclip, Pencil, Trash2, Upload, UserCheck } from "lucide-react";
import { Badge, Button, ErrorBanner, Field, Modal, Spinner, fmtDate, inputCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { fileSize, fmtDateTime } from "@/components/ui/datetime";
import { ComplaintFormModal, type ComplaintsCtx } from "./ComplaintsClient";
import {
  ACTION_META,
  EVENT_LABEL,
  PRIORITIES,
  PRIORITY_META,
  REPORTED_VIA_LABEL,
  STATUS_META,
  type ComplaintDetail,
  type Priority,
  type StatusAction,
} from "./types";

const MAX_FILES = 10;

export function ComplaintDetailModal({
  id,
  ctx,
  onClose,
  onChanged,
}: {
  id: string;
  ctx: ComplaintsCtx;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const det = useLoad<ComplaintDetail>(`/api/admin/complaints/${id}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [action, setAction] = useState<StatusAction | null>(null);
  const [editing, setEditing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const d = det.data;
  const c = d?.complaint;

  /** Runs a change, then reloads this complaint and the list behind it. Returns whether it worked. */
  async function act(key: string, fn: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      det.reload();
      onChanged();
      return true;
    } catch (e) {
      toast.error(errMsg(e));
      det.reload(); // someone else may have changed it meanwhile
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (isPdf ? file.size > 5 * 1024 * 1024 : file.size > 15 * 1024 * 1024) {
      toast.error(isPdf ? "PDFs must be under 5 MB." : "Photos must be under 15 MB.");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    await act("upload", () => call(`/api/admin/complaints/${id}/attachments`, { form }), `Attached ${file.name}`);
  }

  const title = c ? `#${c.complaintNumber} ${c.title}` : "Complaint";

  return (
    <>
      <Modal title={title} icon={<MessageSquareWarning className="w-4 h-4 text-emerald-600 shrink-0" />} onClose={onClose} wide>
        {!d || !c ? (
          det.error ? <ErrorBanner message={det.error} /> : <Spinner />
        ) : (
          <div className="space-y-5">
            {/* ------------------------------------------------------------ status line */}
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_META[c.status].tone}>{STATUS_META[c.status].label}</Badge>
              <Badge tone={PRIORITY_META[c.priority].tone}>{PRIORITY_META[c.priority].label} priority</Badge>
              {c.overdue && <Badge tone="red">Overdue</Badge>}
              {c.reopenCount > 0 && <Badge tone="amber">Reopened {c.reopenCount}×</Badge>}
              {c.visibility === "everyone" && <Badge tone="violet">All residents see it</Badge>}
              {d.you.isAssignee && <Badge tone="emerald">Assigned to you</Badge>}
              {c.status === "closed" && (
                <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
                  <Lock className="w-3 h-3" /> Closed complaints are read-only. Reopen to change them.
                </span>
              )}
            </div>

            {/* ------------------------------------------------------------ actions */}
            {(d.you.canChangeStatus && d.allowedActions.length > 0) || d.you.canEdit || d.you.canHide ? (
              <div className="flex flex-wrap gap-2">
                {d.you.canChangeStatus &&
                  d.allowedActions.map((a) => (
                    <Button
                      key={a}
                      variant={ACTION_META[a].tone}
                      disabled={!!busy}
                      onClick={() =>
                        ACTION_META[a].noteRequired
                          ? setAction(a)
                          : void act(a, () => call(`/api/admin/complaints/${id}/status`, { body: { action: a } }), STATUS_DONE[a])
                      }
                      loading={busy === a}
                    >
                      {ACTION_META[a].label}
                    </Button>
                  ))}
                {d.you.canEdit && (
                  <Button variant="ghost" onClick={() => setEditing(true)} disabled={!!busy}>
                    <Pencil className="w-3.5 h-3.5" /> Edit details
                  </Button>
                )}
                {d.you.canHide && (
                  <Button
                    variant="ghost"
                    disabled={!!busy}
                    loading={busy === "hide"}
                    onClick={async () => {
                      const ok = await askConfirm({
                        title: "Hide from other residents?",
                        message: "Only staff and the flat that raised it will see this complaint. This cannot be undone.",
                        confirmLabel: "Hide",
                        tone: "danger",
                      });
                      if (ok) await act("hide", () => call(`/api/admin/complaints/${id}/hide`, { method: "POST" }), "Hidden from other residents");
                    }}
                  >
                    <EyeOff className="w-3.5 h-3.5" /> Hide from other residents
                  </Button>
                )}
              </div>
            ) : null}

            {/* ------------------------------------------------------------ details */}
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
              <Info k="Category" v={c.category} />
              <Info k="Flat" v={c.flatLabel ?? "Common area"} />
              {c.location && <Info k="Location" v={c.location} />}
              <Info k="Reported via" v={REPORTED_VIA_LABEL[c.reportedVia] ?? c.reportedVia} />
              {(c.reportedByName || c.reportedByPhone) && (
                <Info k="Reported by" v={[c.reportedByName, c.reportedByPhone].filter(Boolean).join(" · ")} />
              )}
              <Info k="Recorded" v={`${fmtDateTime(c.createdAt)}${c.createdBy ? ` by ${c.createdBy}` : ""}`} />
              <Info k="Assigned to" v={c.assignedTo ?? "Not assigned"} />
              <Info k="Due" v={c.dueDate ? fmtDate(c.dueDate) : "No due date"} warn={c.overdue} />
              {c.resolvedAt && <Info k="Resolved" v={fmtDateTime(c.resolvedAt)} />}
              {c.closedAt && <Info k="Closed" v={fmtDateTime(c.closedAt)} />}
            </div>

            <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs whitespace-pre-wrap break-words">
              {c.description}
            </div>
            {c.resolutionNotes && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs whitespace-pre-wrap break-words">
                <div className="font-semibold text-emerald-800 dark:text-emerald-300 mb-1">Resolution</div>
                {c.resolutionNotes}
              </div>
            )}

            {/* ------------------------------------------------------------ assignment & triage */}
            {d.you.canAssign && (
              <AssignTriage
                key={`${c.assignedToUserId}|${c.priority}|${c.dueDate}`}
                ctx={ctx}
                current={{ assignedToUserId: c.assignedToUserId, priority: c.priority, dueDate: c.dueDate }}
                busy={busy}
                onAssign={(userId, note) =>
                  act("assign", () => call(`/api/admin/complaints/${id}/assign`, { body: { assignedToUserId: userId, note: note || null } }), userId ? "Assigned" : "Unassigned")
                }
                onTriage={(body) => act("triage", () => call(`/api/admin/complaints/${id}/triage`, { body }), "Priority and due date saved")}
              />
            )}

            {/* ------------------------------------------------------------ comments */}
            <Comments
              d={d}
              busy={busy}
              onAdd={(body, isInternal) =>
                act("comment", () => call(`/api/admin/complaints/${id}/comments`, { body: { body, isInternal } }), isInternal ? "Internal note added" : "Comment added")
              }
            />

            {/* ------------------------------------------------------------ files */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5" /> Files ({d.attachments.length})
                </h3>
                {d.you.canAttach && d.attachments.length < MAX_FILES && (
                  <>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="application/pdf,image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void upload(f);
                      }}
                    />
                    <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={busy === "upload"} disabled={!!busy}>
                      <Upload className="w-3.5 h-3.5" /> Attach photo / PDF
                    </Button>
                  </>
                )}
              </div>
              {d.attachments.length === 0 ? (
                <p className="text-[11px] text-zinc-500">
                  No files. A PDF up to 5 MB, or a photo (PNG, JPEG, WebP) up to 15 MB, which is compressed on upload. Files you attach are seen by staff only.
                </p>
              ) : (
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800 rounded-xl border border-zinc-200 dark:border-zinc-800">
                  {d.attachments.map((a) => (
                    <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                      <a
                        href={`/api/admin/complaints/${id}/attachments/${a.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline truncate"
                      >
                        {a.fileName}
                      </a>
                      <span className="text-zinc-400 shrink-0">{fileSize(a.sizeBytes)}</span>
                      <span className="text-zinc-400 shrink-0 hidden sm:inline">
                        {a.uploadedBy ? `${a.uploadedBy}, ` : ""}
                        {fmtDateTime(a.createdAt)}
                      </span>
                      {a.canDelete && (
                        <button
                          className="ml-auto text-zinc-400 hover:text-red-600 cursor-pointer disabled:opacity-40"
                          aria-label={`Remove ${a.fileName}`}
                          disabled={!!busy}
                          onClick={async () => {
                            const ok = await askConfirm({ title: "Remove this file?", message: a.fileName, confirmLabel: "Remove", tone: "danger" });
                            if (ok) await act("rm", () => call(`/api/admin/complaints/${id}/attachments/${a.id}`, { method: "DELETE" }), "File removed");
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* ------------------------------------------------------------ history */}
            <section className="space-y-2">
              <h3 className="text-xs font-bold flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" /> History
              </h3>
              <ol className="relative border-l border-zinc-200 dark:border-zinc-800 ml-1.5 space-y-3">
                {[...d.history].reverse().map((h) => (
                  <li key={h.id} className="ml-4 text-xs">
                    <span className="absolute -left-[5px] mt-1 w-2.5 h-2.5 rounded-full bg-zinc-300 dark:bg-zinc-700 border-2 border-white dark:border-zinc-950" />
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="font-semibold">{EVENT_LABEL[h.event] ?? h.event}</span>
                      {h.toStatus && h.fromStatus && (
                        <span className="text-zinc-500">
                          {STATUS_META[h.fromStatus]?.label} → {STATUS_META[h.toStatus]?.label}
                        </span>
                      )}
                      {h.isInternal && <Badge tone="zinc">staff only</Badge>}
                    </div>
                    {h.note && <div className="text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-words mt-0.5">{h.note}</div>}
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {fmtDateTime(h.createdAt)}
                      {h.actor ? ` · ${h.actor}` : ""}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </Modal>

      {action && c && (
        <ActionNoteModal
          action={action}
          everyone={c.visibility === "everyone"}
          complaintNumber={c.complaintNumber}
          busy={busy === action}
          onClose={() => setAction(null)}
          onSubmit={async (note) => {
            const ok = await act(action, () => call(`/api/admin/complaints/${id}/status`, { body: { action, note } }), STATUS_DONE[action]);
            if (ok) setAction(null);
          }}
        />
      )}
      {editing && c && (
        <ComplaintFormModal
          ctx={ctx}
          edit={{
            id,
            values: {
              flatId: c.flatId,
              categoryId: c.categoryId ?? "",
              title: c.title,
              description: c.description,
              location: c.location,
              reportedByName: c.reportedByName,
              reportedByPhone: c.reportedByPhone,
              reportedVia: c.reportedVia,
            },
          }}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            det.reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}

const STATUS_DONE: Record<StatusAction, string> = {
  start: "Marked in progress",
  hold: "Put on hold",
  resume: "Work resumed",
  resolve: "Marked resolved",
  close: "Complaint closed",
  reopen: "Complaint reopened",
};

function Info({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="flex gap-2 min-w-0">
      <span className="text-zinc-500 w-24 shrink-0">{k}</span>
      <span className={`min-w-0 break-words ${warn ? "text-red-600 font-semibold" : "text-zinc-900 dark:text-zinc-100"}`}>{v}</span>
    </div>
  );
}

// ============================================================================ assign & triage

function AssignTriage({
  ctx,
  current,
  busy,
  onAssign,
  onTriage,
}: {
  ctx: ComplaintsCtx;
  current: { assignedToUserId: string | null; priority: Priority; dueDate: string | null };
  busy: string | null;
  onAssign: (userId: string | null, note: string) => Promise<boolean>;
  onTriage: (body: { priority?: Priority; dueDate?: string | null }) => Promise<boolean>;
}) {
  const [assignee, setAssignee] = useState(current.assignedToUserId ?? "");
  const [note, setNote] = useState("");
  const [priority, setPriority] = useState<Priority>(current.priority);
  const [due, setDue] = useState(current.dueDate ?? "");
  // A current assignee who can no longer be assigned (left, disabled) is still shown.
  const known = !current.assignedToUserId || ctx.assignees.some((a) => a.id === current.assignedToUserId);
  const assignChanged = assignee !== (current.assignedToUserId ?? "");
  const triageChanged = priority !== current.priority || due !== (current.dueDate ?? "");

  return (
    <section className="grid md:grid-cols-2 gap-4 p-3 rounded-xl border border-zinc-200 dark:border-zinc-800">
      <div className="space-y-2">
        <h3 className="text-xs font-bold flex items-center gap-1.5">
          <UserCheck className="w-3.5 h-3.5" /> Assignment
        </h3>
        <select className={inputCls} value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assign to">
          <option value="">Not assigned</option>
          {!known && <option value={current.assignedToUserId ?? ""}>Current assignee (no longer available)</option>}
          {ctx.assignees.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        {assignChanged && (
          <input className={inputCls} placeholder="Note for the assignee (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        )}
        <Button
          variant="secondary"
          disabled={!assignChanged || !!busy}
          loading={busy === "assign"}
          onClick={async () => {
            if (await onAssign(assignee || null, note.trim())) setNote("");
          }}
        >
          {assignee ? "Save assignment" : "Remove assignment"}
        </Button>
        {ctx.assignees.length === 0 && (
          <p className="text-[11px] text-zinc-500">No staff can be assigned yet. Give a role the complaints.resolve permission in Staff &amp; Roles.</p>
        )}
      </div>
      <div className="space-y-2">
        <h3 className="text-xs font-bold flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" /> Priority &amp; due date
        </h3>
        <div className="grid grid-cols-2 gap-2">
          <select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value as Priority)} aria-label="Priority">
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_META[p].label}
              </option>
            ))}
          </select>
          <input type="date" className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" />
        </div>
        <Button
          variant="secondary"
          disabled={!triageChanged || !!busy}
          loading={busy === "triage"}
          onClick={() =>
            onTriage({
              ...(priority !== current.priority ? { priority } : {}),
              ...(due !== (current.dueDate ?? "") ? { dueDate: due || null } : {}),
            })
          }
        >
          Save
        </Button>
      </div>
    </section>
  );
}

// ============================================================================ comments

function Comments({ d, busy, onAdd }: { d: ComplaintDetail; busy: string | null; onAdd: (body: string, isInternal: boolean) => Promise<boolean> }) {
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const linkedToFlat = !!d.complaint.flatId;

  return (
    <section className="space-y-2">
      <h3 className="text-xs font-bold flex items-center gap-1.5">
        <MessageSquare className="w-3.5 h-3.5" /> Comments ({d.comments.length})
      </h3>
      {d.comments.length === 0 ? (
        <p className="text-[11px] text-zinc-500">No comments yet.</p>
      ) : (
        <ul className="space-y-2">
          {d.comments.map((m) => (
            <li
              key={m.id}
              className={`p-2.5 rounded-xl text-xs border ${
                m.isInternal
                  ? "bg-amber-50/60 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/60"
                  : "bg-white dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500 mb-1">
                <span className="font-semibold text-zinc-700 dark:text-zinc-300">{m.author ?? "Staff"}</span>
                <span>{fmtDateTime(m.createdAt)}</span>
                {m.isInternal && <Badge tone="amber">internal note</Badge>}
              </div>
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
            </li>
          ))}
        </ul>
      )}
      {d.you.canComment && (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!body.trim()) return;
            if (await onAdd(body.trim(), internal)) {
              setBody("");
              setInternal(false);
            }
          }}
        >
          <textarea
            className={`${inputCls} min-h-16`}
            placeholder={internal ? "Internal note: seen by staff only" : "Write a comment"}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={4000}
            aria-label="Comment"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400 cursor-pointer">
              <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
              Internal note (staff only)
            </label>
            <div className="flex items-center gap-2">
              {linkedToFlat && !internal && (
                <span className="text-[10px] text-zinc-400">{d.complaint.visibility === "everyone" ? "All residents" : "The flat"} can see this comment if complaints are shown in the resident portal.</span>
              )}
              <Button type="submit" variant="secondary" loading={busy === "comment"} disabled={!body.trim() || !!busy}>
                Add comment
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}

// ============================================================================ status note

function ActionNoteModal({
  action,
  everyone,
  complaintNumber,
  busy,
  onClose,
  onSubmit,
}: {
  action: StatusAction;
  everyone: boolean;
  complaintNumber: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: (note: string) => void;
}) {
  const meta = ACTION_META[action];
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title={`${meta.label}: #${complaintNumber}`} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (meta.noteRequired && note.trim().length < 3) return setError("Please write at least a few words.");
          setError(null);
          onSubmit(note.trim());
        }}
      >
        <ErrorBanner message={error} />
        <Field label={meta.prompt} hint={everyone ? "All residents can see this note." : action === "resolve" ? "The flat sees this note if complaints are shown in the resident portal." : undefined}>
          <textarea className={`${inputCls} min-h-24`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} autoFocus />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {meta.label}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
