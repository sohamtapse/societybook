"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ChevronLeft, ChevronRight, Megaphone, Paperclip, Pencil, Pin, Plus, Search, Send, Trash2, Upload } from "lucide-react";
import { Badge, Button, EmptyState, ErrorBanner, Field, Loading, Modal, Spinner, TableWrap, fmtDate, inputCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { fileSize, fmtDateTime } from "@/components/ui/datetime";

type Audience = "all" | "owners" | "tenants" | "staff";
type NoticeCategory = "general" | "meeting" | "maintenance" | "event" | "emergency" | "financial";
type State = "draft" | "published" | "archived";
type Tone = "zinc" | "emerald" | "amber" | "red" | "blue" | "violet";

export const AUDIENCE_LABEL: Record<Audience, string> = {
  all: "Everyone (all flats)",
  owners: "Owners only",
  tenants: "Tenants only",
  staff: "Staff only (not shown to residents)",
};
export const NOTICE_CATEGORY: Record<NoticeCategory, { label: string; tone: Tone }> = {
  general: { label: "General", tone: "zinc" },
  meeting: { label: "Meeting", tone: "blue" },
  maintenance: { label: "Maintenance work", tone: "amber" },
  event: { label: "Event", tone: "violet" },
  emergency: { label: "Emergency", tone: "red" },
  financial: { label: "Accounts & dues", tone: "emerald" },
};
const STATE_META: Record<State, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "amber" },
  published: { label: "Published", tone: "emerald" },
  archived: { label: "Archived", tone: "zinc" },
};

interface NoticeRow {
  id: string;
  title: string;
  audience: Audience;
  category: NoticeCategory;
  isPinned: boolean;
  isPublished: boolean;
  publishedAt: string | null;
  archivedAt: string | null;
  expiresOn: string | null;
  createdAt: string;
  updatedAt: string;
  state: State;
  expired: boolean;
}
interface NoticeDetail {
  notice: NoticeRow & {
    body: string;
    createdBy: string | null;
    publishedBy: string | null;
    updatedBy: string | null;
  };
  attachments: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string }>;
  you: { canEdit: boolean; canPublish: boolean; canArchive: boolean; canDelete: boolean; canAttach: boolean };
}

const PAGE_SIZE = 25;
const MAX_FILES = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hashNotice = () => {
  const m = /notice=([0-9a-f-]{36})/i.exec(window.location.hash);
  return m && UUID.test(m[1]) ? m[1] : null;
};

export function NoticesClient({ canManage, today }: { canManage: boolean; today: string }) {
  const [state, setState] = useState<State | "all">("all");
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  // Search a moment after typing stops.
  useEffect(() => {
    const v = qInput.trim();
    if (v === q) return;
    const t = setTimeout(() => {
      setQ(v);
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [qInput, q]);

  useEffect(() => {
    const sync = () => setOpenId(hashNotice());
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const url = useMemo(() => {
    const p = new URLSearchParams({ state, page: String(page), pageSize: String(PAGE_SIZE) });
    if (q) p.set("q", q);
    return `/api/admin/notices?${p}`;
  }, [state, q, page]);
  const list = useLoad<{ notices: NoticeRow[]; total: number; page: number }>(url);
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const open = useCallback((id: string) => {
    history.replaceState(null, "", `#notice=${id}`);
    setOpenId(id);
  }, []);
  const close = useCallback(() => {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    setOpenId(null);
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Notices</h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Circulars for residents and staff. Publishing a notice shows it in the resident portal and notifies everyone it is
          addressed to. Published notices are never deleted, only archived.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1.5 flex-wrap flex-1">
          {(["all", "draft", "published", "archived"] as const).map((s) => (
            <button
              key={s}
              onClick={() => {
                setState(s);
                setPage(1);
              }}
              aria-pressed={state === s}
              className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                state === s
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white"
                  : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400"
              }`}
            >
              {s === "all" ? "All" : STATE_META[s].label}
            </button>
          ))}
        </div>
        <label className="relative w-full sm:w-64">
          <span className="sr-only">Search notices</span>
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input className={`${inputCls} pl-8`} placeholder="Search title or text" value={qInput} onChange={(e) => setQInput(e.target.value)} maxLength={100} />
        </label>
        {canManage && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="w-3.5 h-3.5" /> New notice
          </Button>
        )}
      </div>

      {!data ? (
        <Loading error={list.error} />
      ) : data.notices.length === 0 ? (
        <EmptyState icon={<Megaphone className="w-8 h-8" />} title={q ? "No notices match" : "No notices yet"} hint={canManage && !q ? "Write a notice to inform residents." : undefined} />
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Notice</th>
                <th className={thCls}>Audience</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Published</th>
                <th className={thCls}>Expires</th>
              </tr>
            </thead>
            <tbody className={list.loading ? "opacity-60" : ""}>
              {data.notices.map((n) => (
                <tr
                  key={n.id}
                  onClick={() => open(n.id)}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open(n.id))}
                  tabIndex={0}
                  className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/60 focus:outline-none focus:bg-zinc-50 dark:focus:bg-zinc-900/60"
                >
                  <td className={tdCls}>
                    <div className="flex items-center gap-1.5 font-semibold max-w-md">
                      {n.isPinned && <Pin className="w-3 h-3 text-emerald-600 shrink-0" aria-label="Pinned" />}
                      <span className="truncate">{n.title}</span>
                    </div>
                    <div className="mt-0.5">
                      <Badge tone={NOTICE_CATEGORY[n.category].tone}>{NOTICE_CATEGORY[n.category].label}</Badge>
                    </div>
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{AUDIENCE_LABEL[n.audience].split(" (")[0]}</td>
                  <td className={tdCls}>
                    <div className="flex gap-1">
                      <Badge tone={STATE_META[n.state].tone}>{STATE_META[n.state].label}</Badge>
                      {n.expired && n.state === "published" && <Badge tone="zinc">Expired</Badge>}
                    </div>
                  </td>
                  <td className={`${tdCls} whitespace-nowrap text-zinc-500`}>{n.publishedAt ? fmtDateTime(n.publishedAt) : "—"}</td>
                  <td className={`${tdCls} whitespace-nowrap text-zinc-500`}>{n.expiresOn ? fmtDate(n.expiresOn) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>{data.total} notice{data.total === 1 ? "" : "s"}</span>
            {pages > 1 && (
              <div className="flex items-center gap-1">
                <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <span>
                  Page {page} of {pages}
                </span>
                <Button variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                  <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            )}
          </div>
        </>
      )}

      {creating && (
        <NoticeEditor
          today={today}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            list.reload();
            open(id);
          }}
        />
      )}
      {openId && <NoticeDetailModal key={openId} id={openId} today={today} onClose={close} onChanged={list.reload} />}
    </div>
  );
}

// ============================================================================ editor

interface EditorValues {
  title: string;
  body: string;
  audience: Audience;
  category: NoticeCategory;
  isPinned: boolean;
  expiresOn: string | null;
}

function NoticeEditor({
  today,
  edit,
  onClose,
  onSaved,
}: {
  today: string;
  /** Edit of an existing notice; its audience is locked once published. */
  edit?: { id: string; values: EditorValues; published: boolean };
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const v = edit?.values;
  const [title, setTitle] = useState(v?.title ?? "");
  const [body, setBody] = useState(v?.body ?? "");
  const [audience, setAudience] = useState<Audience>(v?.audience ?? "all");
  const [category, setCategory] = useState<NoticeCategory>(v?.category ?? "general");
  const [isPinned, setPinned] = useState(v?.isPinned ?? false);
  const [expiresOn, setExpiresOn] = useState(v?.expiresOn ?? "");
  const [saving, setSaving] = useState<"draft" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(publish: boolean) {
    setError(null);
    if (title.trim().length < 3) return setError("Write a title (at least 3 characters)");
    if (body.trim().length < 3) return setError("Write the notice text");
    // An unchanged expiry is not re-checked (a published notice may have expired already).
    if (expiresOn && expiresOn < today && expiresOn !== (v?.expiresOn ?? "")) return setError("The expiry date is in the past");
    if (publish) {
      const ok = await askConfirm({
        title: "Publish this notice now?",
        message: `${AUDIENCE_LABEL[audience]} will be notified. After publishing, the audience cannot be changed and the notice can only be archived, not deleted.`,
        confirmLabel: "Publish",
      });
      if (!ok) return;
    }
    const values = { title: title.trim(), body: body.trim(), audience, category, isPinned, expiresOn: expiresOn || null };
    setSaving(publish ? "publish" : "draft");
    try {
      if (edit) {
        // Send only what changed (the audience of a published notice never changes).
        const changes = Object.fromEntries(
          Object.entries(values).filter(([k, val]) => val !== (edit.values as unknown as Record<string, unknown>)[k] && !(k === "audience" && edit.published))
        );
        if (Object.keys(changes).length === 0) {
          onClose();
          return;
        }
        await call(`/api/admin/notices/${edit.id}`, { method: "PATCH", body: changes });
        toast.success("Notice saved");
        onSaved(edit.id);
      } else {
        const r = await call<{ notice: { id: string } }>("/api/admin/notices", { body: { ...values, publish } });
        toast.success(publish ? "Notice published" : "Draft saved");
        onSaved(r.notice.id);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Modal title={edit ? "Edit notice" : "New notice"} icon={<Megaphone className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <ErrorBanner message={error} />
        <Field label="Title">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={255} required autoFocus />
        </Field>
        <Field label="Notice" hint="Plain text. Line breaks are kept.">
          <textarea className={`${inputCls} min-h-48`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} required />
        </Field>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Audience" hint={edit?.published ? "Fixed after publishing." : "Owners / tenants: by the flat's current occupancy."}>
            <select className={inputCls} value={audience} onChange={(e) => setAudience(e.target.value as Audience)} disabled={edit?.published}>
              {(Object.keys(AUDIENCE_LABEL) as Audience[]).map((a) => (
                <option key={a} value={a}>
                  {AUDIENCE_LABEL[a]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Category">
            <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value as NoticeCategory)}>
              {(Object.keys(NOTICE_CATEGORY) as NoticeCategory[]).map((c) => (
                <option key={c} value={c}>
                  {NOTICE_CATEGORY[c].label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Expires on (optional)" hint="Residents stop seeing it after this date.">
            <input type="date" className={inputCls} value={expiresOn} min={today} onChange={(e) => setExpiresOn(e.target.value)} />
          </Field>
        </div>
        <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={isPinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin to the top of the list
        </label>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {edit ? (
            <Button type="submit" loading={saving === "draft"}>
              Save
            </Button>
          ) : (
            <>
              <Button type="submit" variant="secondary" loading={saving === "draft"} disabled={!!saving}>
                Save as draft
              </Button>
              <Button type="button" onClick={() => save(true)} loading={saving === "publish"} disabled={!!saving}>
                <Send className="w-3.5 h-3.5" /> Publish now
              </Button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

// ============================================================================ detail

function NoticeDetailModal({ id, today, onClose, onChanged }: { id: string; today: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const det = useLoad<NoticeDetail>(`/api/admin/notices/${id}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const d = det.data;
  const n = d?.notice;

  async function act<T>(key: string, fn: () => Promise<T>, ok: string | ((r: T) => string)): Promise<boolean> {
    setBusy(key);
    try {
      const r = await fn();
      toast.success(typeof ok === "string" ? ok : ok(r));
      det.reload();
      onChanged();
      return true;
    } catch (e) {
      toast.error(errMsg(e));
      det.reload();
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    if (!n) return;
    const ok = await askConfirm({
      title: "Publish this notice?",
      message: `${AUDIENCE_LABEL[n.audience]} will be notified. After publishing, the audience cannot be changed and the notice can only be archived.`,
      confirmLabel: "Publish",
    });
    if (!ok) return;
    await act(
      "publish",
      () => call<{ notified: { residentAccounts: number; staff: number } }>(`/api/admin/notices/${id}/publish`, { method: "POST" }),
      (r) => `Published. Notified ${r.notified.residentAccounts} flat account${r.notified.residentAccounts === 1 ? "" : "s"} and ${r.notified.staff} staff.`
    );
  }

  async function archive() {
    const ok = await askConfirm({
      title: "Archive this notice?",
      message: "Residents will no longer see it. It stays here under Archived and cannot be published again.",
      confirmLabel: "Archive",
      tone: "danger",
    });
    if (ok) await act("archive", () => call(`/api/admin/notices/${id}/archive`, { method: "POST" }), "Notice archived");
  }

  async function remove() {
    const ok = await askConfirm({ title: "Delete this draft?", message: "The draft and its files are deleted. This cannot be undone.", confirmLabel: "Delete", tone: "danger" });
    if (!ok) return;
    setBusy("delete");
    try {
      await call(`/api/admin/notices/${id}`, { method: "DELETE" });
      toast.success("Draft deleted");
      onChanged();
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
      det.reload();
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
    await act("upload", () => call(`/api/admin/notices/${id}/attachments`, { form }), `Attached ${file.name}`);
  }

  return (
    <>
      <Modal title={n?.title ?? "Notice"} icon={<Megaphone className="w-4 h-4 text-emerald-600 shrink-0" />} onClose={onClose} wide>
        {!d || !n ? (
          det.error ? <ErrorBanner message={det.error} /> : <Spinner />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATE_META[n.state].tone}>{STATE_META[n.state].label}</Badge>
              <Badge tone={NOTICE_CATEGORY[n.category].tone}>{NOTICE_CATEGORY[n.category].label}</Badge>
              {n.isPinned && <Badge tone="emerald">Pinned</Badge>}
              {n.expired && <Badge>Expired</Badge>}
              <span className="text-[11px] text-zinc-500">For: {AUDIENCE_LABEL[n.audience]}</span>
            </div>

            {(d.you.canPublish || d.you.canEdit || d.you.canArchive || d.you.canDelete) && (
              <div className="flex flex-wrap gap-2">
                {d.you.canPublish && (
                  <Button onClick={publish} loading={busy === "publish"} disabled={!!busy || (!!n.expiresOn && n.expiresOn < today)}>
                    <Send className="w-3.5 h-3.5" /> Publish
                  </Button>
                )}
                {d.you.canEdit && (
                  <Button variant="secondary" onClick={() => setEditing(true)} disabled={!!busy}>
                    <Pencil className="w-3.5 h-3.5" /> Edit
                  </Button>
                )}
                {d.you.canArchive && (
                  <Button variant="secondary" onClick={archive} loading={busy === "archive"} disabled={!!busy}>
                    <Archive className="w-3.5 h-3.5" /> Archive
                  </Button>
                )}
                {d.you.canDelete && (
                  <Button variant="ghost" onClick={remove} loading={busy === "delete"} disabled={!!busy} className="text-red-600">
                    <Trash2 className="w-3.5 h-3.5" /> Delete draft
                  </Button>
                )}
              </div>
            )}
            {d.you.canPublish && n.expiresOn && n.expiresOn < today && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">The expiry date has passed. Edit it before publishing.</p>
            )}

            <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-sm whitespace-pre-wrap break-words leading-relaxed">
              {n.body}
            </div>

            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-[11px] text-zinc-500">
              <div>
                Written {fmtDateTime(n.createdAt)}
                {n.createdBy ? ` by ${n.createdBy}` : ""}
              </div>
              {n.publishedAt && (
                <div>
                  Published {fmtDateTime(n.publishedAt)}
                  {n.publishedBy ? ` by ${n.publishedBy}` : ""}
                </div>
              )}
              {n.archivedAt && <div>Archived {fmtDateTime(n.archivedAt)}</div>}
              {n.expiresOn && <div>Expires {fmtDate(n.expiresOn)}</div>}
              {n.updatedBy && n.updatedAt !== n.createdAt && (
                <div>
                  Last changed {fmtDateTime(n.updatedAt)} by {n.updatedBy}
                </div>
              )}
            </div>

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
                      <Upload className="w-3.5 h-3.5" /> Attach PDF / photo
                    </Button>
                  </>
                )}
              </div>
              {d.attachments.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No files. Up to {MAX_FILES}: PDF up to 5 MB or a photo up to 15 MB. Residents who can see the notice can open them.</p>
              ) : (
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800 rounded-xl border border-zinc-200 dark:border-zinc-800">
                  {d.attachments.map((a) => (
                    <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                      <a
                        href={`/api/admin/notices/${id}/attachments/${a.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline truncate"
                      >
                        {a.fileName}
                      </a>
                      <span className="text-zinc-400 shrink-0">{fileSize(a.sizeBytes)}</span>
                      {d.you.canAttach && (
                        <button
                          className="ml-auto text-zinc-400 hover:text-red-600 cursor-pointer disabled:opacity-40"
                          aria-label={`Remove ${a.fileName}`}
                          disabled={!!busy}
                          onClick={async () => {
                            const ok = await askConfirm({ title: "Remove this file?", message: a.fileName, confirmLabel: "Remove", tone: "danger" });
                            if (ok) await act("rm", () => call(`/api/admin/notices/${id}/attachments/${a.id}`, { method: "DELETE" }), "File removed");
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
          </div>
        )}
      </Modal>
      {editing && n && (
        <NoticeEditor
          today={today}
          edit={{
            id,
            published: n.state === "published",
            values: { title: n.title, body: n.body, audience: n.audience, category: n.category, isPinned: n.isPinned, expiresOn: n.expiresOn },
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
