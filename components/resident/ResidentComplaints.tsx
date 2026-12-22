"use client";

import { useRef, useState } from "react";
import { FileText, Lock, MessageSquare, MessageSquareWarning, Paperclip, Plus, Users, X } from "lucide-react";
import { Badge, Button, ErrorBanner, Field, Modal, Spinner, inputCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import { fileSize, fmtDateTime, timeAgo } from "@/components/ui/datetime";
import { EVENT_LABEL, STATUS_META, type Status, type Visibility } from "@/components/admin/complaints/types";
import { shrinkPhoto } from "./shrink-photo";

export interface ResidentComplaintRow {
  id: string;
  complaintNumber: number;
  title: string;
  category: string;
  priority: string;
  status: Status;
  visibility: Visibility;
  /** Set only on another flat's complaint. */
  flatLabel: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
}

export interface ResidentComplaintList {
  complaints: ResidentComplaintRow[];
  /** Raised for everyone by other flats. */
  shared: ResidentComplaintRow[];
  categories: Array<{ id: string; name: string }>;
}

/**
 * The flat's own complaints and those other flats raised for everyone. A resident can raise a
 * complaint for staff only or for everyone; after that only staff change it.
 */
export function ResidentComplaints({
  list,
  loginPath,
  openId,
  onOpen,
  onChanged,
}: {
  list: { data?: ResidentComplaintList; error: string | null };
  loginPath: string;
  openId: string | null;
  onOpen: (id: string | null) => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<"mine" | "shared">("mine");
  const [raising, setRaising] = useState(false);
  const data = list.data;
  const rows = data ? (tab === "mine" ? data.complaints : data.shared) : [];
  const active = rows.filter((c) => c.status !== "resolved" && c.status !== "closed");
  const done = rows.filter((c) => c.status === "resolved" || c.status === "closed");

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <MessageSquareWarning className="w-4 h-4" /> Complaints
        </h2>
        {data && data.categories.length > 0 && (
          <Button onClick={() => setRaising(true)}>
            <Plus className="w-3.5 h-3.5" /> New complaint
          </Button>
        )}
      </div>
      <div className="flex gap-1.5 px-1">
        {(
          [
            { id: "mine", label: "My flat", n: data?.complaints.length },
            { id: "shared", label: "From other flats", n: data?.shared.length },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            aria-pressed={tab === t.id}
            className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold border cursor-pointer ${
              tab === t.id
                ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white"
                : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
            }`}
          >
            {t.label}
            {t.n !== undefined && <span className="ml-1.5 font-mono opacity-70">{t.n}</span>}
          </button>
        ))}
      </div>
      {!data ? (
        list.error ? <p className="text-xs text-red-600 px-1">{list.error}</p> : <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-xs text-zinc-500 px-1">{tab === "mine" ? "No complaints from your flat yet." : "No other flat has shared a complaint with everyone."}</p>
      ) : (
        <>
          {active.length > 0 && <Group title="Active" rows={active} onOpen={onOpen} />}
          {done.length > 0 && <Group title="Resolved" rows={done} onOpen={onOpen} />}
        </>
      )}
      {raising && data && (
        <RaiseModal
          categories={data.categories}
          loginPath={loginPath}
          onClose={() => setRaising(false)}
          onSaved={() => {
            setRaising(false);
            setTab("mine");
            onChanged();
          }}
        />
      )}
      {openId && <ComplaintModal id={openId} loginPath={loginPath} onClose={() => onOpen(null)} />}
    </section>
  );
}

const AUDIENCE: Array<{ id: Visibility; label: string; hint: string; icon: typeof Lock }> = [
  { id: "staff", label: "Staff only", hint: "Only the society staff can read it.", icon: Lock },
  { id: "everyone", label: "Everyone", hint: "All flats can read it, with your flat number.", icon: Users },
];

const MAX_FILES = 5;
const ACCEPT = "application/pdf,image/png,image/jpeg,image/webp";
const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

/** Why a chosen file cannot be sent, or null. The server checks again from the file's content. */
function fileProblem(f: File): string | null {
  if (isPdf(f)) return f.size > 4 * 1024 * 1024 ? `${f.name}: PDFs must be under 4 MB` : null;
  if (!f.type.startsWith("image/")) return `${f.name}: choose a photo or a PDF`;
  return f.size > 15 * 1024 * 1024 ? `${f.name}: photos must be under 15 MB` : null;
}

/** Sends the files one by one; returns a message for each that failed. */
async function sendFiles(complaintId: string, files: File[], loginPath: string): Promise<string[]> {
  const failed: string[] = [];
  for (const f of files) {
    try {
      const form = new FormData();
      form.append("file", await shrinkPhoto(f));
      await call(`/api/resident/complaints/${complaintId}/attachments`, { form, loginPath });
    } catch (e) {
      failed.push(`${f.name}: ${errMsg(e)}`);
    }
  }
  return failed;
}

function RaiseModal({
  categories,
  loginPath,
  onClose,
  onSaved,
}: {
  categories: ResidentComplaintList["categories"];
  loginPath: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  // Staff only is the default, so nothing is shared with other flats by accident.
  const [visibility, setVisibility] = useState<Visibility>("staff");
  const [categoryId, setCategoryId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function addFiles(list: FileList | null) {
    const chosen = [...(list ?? [])];
    const problem = chosen.map(fileProblem).find(Boolean);
    if (problem) return setError(problem);
    if (files.length + chosen.length > MAX_FILES) return setError(`Attach at most ${MAX_FILES} files`);
    setError(null);
    setFiles([...files, ...chosen]);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!categoryId) return setError("Choose a category");
    if (title.trim().length < 3) return setError("Write a short title (at least 3 characters)");
    if (description.trim().length < 3) return setError("Describe the problem (at least 3 characters)");
    setSaving(true);
    try {
      const r = await call<{ complaint: { id: string; complaintNumber: number } }>("/api/resident/complaints", {
        body: { categoryId, title: title.trim(), description: description.trim(), location: location.trim() || null, visibility },
        loginPath,
      });
      const failed = await sendFiles(r.complaint.id, files, loginPath);
      toast.success(`Complaint #${r.complaint.complaintNumber} sent to ${visibility === "everyone" ? "everyone" : "the society staff"}`);
      // The complaint itself is saved: a file that failed can be added again from it.
      if (failed.length) toast.error(`Not attached. Open the complaint to try again. ${failed.join("; ")}`);
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="New complaint" icon={<MessageSquareWarning className="w-4 h-4 text-emerald-600" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <ErrorBanner message={error} />
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-semibold mb-1.5">Who should see this?</legend>
          <div className="grid grid-cols-2 gap-2">
            {AUDIENCE.map((a) => {
              const Icon = a.icon;
              return (
                <label
                  key={a.id}
                  className={`p-3 rounded-xl border cursor-pointer focus-within:ring-2 focus-within:ring-emerald-500 ${
                    visibility === a.id ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30" : "border-zinc-200 dark:border-zinc-800"
                  }`}
                >
                  <input type="radio" name="visibility" className="sr-only" checked={visibility === a.id} onChange={() => setVisibility(a.id)} />
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <Icon className="w-3.5 h-3.5" /> {a.label}
                  </span>
                  <span className="block text-[11px] text-zinc-500 mt-1">{a.hint}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <Field label="Category">
          <select className={inputCls} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
            <option value="">Choose…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Lift not working" required />
        </Field>
        <Field label="What is the problem?">
          <textarea className={`${inputCls} min-h-24`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} required />
        </Field>
        <Field label="Place (optional)">
          <input className={inputCls} value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} placeholder="e.g. B wing lift" />
        </Field>
        <div className="space-y-2">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()} disabled={saving || files.length >= MAX_FILES}>
            <Paperclip className="w-3.5 h-3.5" /> Add photos or PDF
          </Button>
          <p className="text-[11px] text-zinc-500">
            Up to {MAX_FILES} files. {visibility === "everyone" ? "All flats can see them." : "Only staff can see them."}
          </p>
          {files.map((f, i) => (
            <div key={i} className="flex items-center gap-2 text-xs">
              <span className="truncate">{f.name}</span>
              <span className="text-zinc-400 shrink-0">{fileSize(f.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                disabled={saving}
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
                className="ml-auto text-zinc-400 hover:text-red-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            {visibility === "everyone" ? "Send to everyone" : "Send to staff"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Group({ title, rows, onOpen }: { title: string; rows: ResidentComplaintRow[]; onOpen: (id: string) => void }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 px-1">{title}</div>
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
        {rows.map((c) => (
          <button key={c.id} onClick={() => onOpen(c.id)} className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold truncate">
                <span className="text-zinc-400 font-mono">#{c.complaintNumber}</span> {c.title}
              </div>
              <div className="text-[11px] text-zinc-500">
                {c.flatLabel ? `Flat ${c.flatLabel} · ` : ""}
                {c.category} · updated {timeAgo(c.updatedAt)}
                {!c.flatLabel && c.visibility === "everyone" ? " · shared with everyone" : ""}
              </div>
            </div>
            <Badge tone={STATUS_META[c.status]?.tone ?? "zinc"}>{STATUS_META[c.status]?.label ?? c.status}</Badge>
          </button>
        ))}
      </div>
    </div>
  );
}

interface Detail {
  complaint: ResidentComplaintRow & { mine: boolean; description: string; location: string | null; resolutionNotes: string | null };
  comments: Array<{ id: string; body: string; author: string; createdAt: string }>;
  history: Array<{ id: string; event: string; fromStatus: Status | null; toStatus: Status | null; note: string | null; createdAt: string }>;
  attachments: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number }>;
  canAttach: boolean;
}

function ComplaintModal({ id, loginPath, onClose }: { id: string; loginPath: string; onClose: () => void }) {
  const { data, error, reload } = useLoad<Detail>(`/api/resident/complaints/${id}`, loginPath);
  const fileRef = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  async function attach(f: File) {
    const problem = fileProblem(f);
    setFileError(problem);
    if (problem) return;
    setSending(true);
    const failed = await sendFiles(id, [f], loginPath);
    setFileError(failed[0] ?? null);
    setSending(false);
    reload();
  }
  const c = data?.complaint;
  return (
    <Modal title={c ? `Complaint #${c.complaintNumber}` : "Complaint"} icon={<MessageSquareWarning className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      {!data || !c ? (
        error ? <p className="text-xs text-red-600">{error}</p> : <Spinner />
      ) : (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_META[c.status]?.tone ?? "zinc"}>{STATUS_META[c.status]?.label ?? c.status}</Badge>
            <span className="text-zinc-500">
              {c.flatLabel ? `Flat ${c.flatLabel} · ` : ""}
              {c.category} · {fmtDateTime(c.createdAt)}
            </span>
            <Badge tone="zinc">{c.visibility === "everyone" ? "Shared with everyone" : "Your flat and staff only"}</Badge>
          </div>
          <div>
            <div className="text-sm font-semibold">{c.title}</div>
            {c.location && <div className="text-zinc-500 mt-0.5">{c.location}</div>}
          </div>
          <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 whitespace-pre-wrap break-words">{c.description}</div>
          {c.resolutionNotes && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 whitespace-pre-wrap break-words">
              <div className="font-semibold text-emerald-800 dark:text-emerald-300 mb-1">Resolution</div>
              {c.resolutionNotes}
            </div>
          )}
          {(data.attachments.length > 0 || data.canAttach) && (
            <section className="space-y-2">
              <h3 className="font-bold flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5" /> Photos and files
              </h3>
              <ErrorBanner message={fileError} />
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {data.attachments.map((a) => (
                  <a
                    key={a.id}
                    href={`/api/resident/complaints/${id}/attachments/${a.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${a.fileName} (${fileSize(a.sizeBytes)})`}
                    className="aspect-square rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden flex flex-col items-center justify-center gap-1 p-1 text-center"
                  >
                    {a.mimeType.startsWith("image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element -- private file behind the resident's session
                      <img src={`/api/resident/complaints/${id}/attachments/${a.id}`} alt={a.fileName} loading="lazy" className="w-full h-full object-cover rounded-lg" />
                    ) : (
                      <>
                        <FileText className="w-6 h-6 text-zinc-400" />
                        <span className="w-full truncate text-[10px]">{a.fileName}</span>
                      </>
                    )}
                  </a>
                ))}
              </div>
              {data.canAttach && (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    accept={ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void attach(f);
                    }}
                  />
                  <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={sending}>
                    <Plus className="w-3.5 h-3.5" /> Add photo or PDF
                  </Button>
                </>
              )}
            </section>
          )}
          {data.comments.length > 0 && (
            <section className="space-y-2">
              <h3 className="font-bold flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5" /> Updates from the office
              </h3>
              {data.comments.map((m) => (
                <div key={m.id} className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-500 mb-1">
                    {m.author} · {fmtDateTime(m.createdAt)}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{m.body}</div>
                </div>
              ))}
            </section>
          )}
          <section className="space-y-2">
            <h3 className="font-bold">Progress</h3>
            <ol className="space-y-2">
              {data.history.map((h) => (
                <li key={h.id} className="flex gap-2">
                  <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />
                  <div>
                    <span className="font-semibold">{EVENT_LABEL[h.event] ?? h.event}</span>
                    <span className="text-zinc-400"> · {fmtDateTime(h.createdAt)}</span>
                    {h.note && <div className="text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap break-words">{h.note}</div>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </Modal>
  );
}
