"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, ListChecks, MessageSquareWarning, Plus, Search, Tags } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Loading, Modal, TableWrap, inputCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import { fmtDateTime, timeAgo } from "@/components/ui/datetime";
import { fmtDate } from "@/components/admin/accounting/ui";
import { ComplaintDetailModal } from "./ComplaintDetailModal";
import { CategoriesPanel } from "./CategoriesPanel";
import {
  PRIORITIES,
  PRIORITY_META,
  REPORTED_VIA_LABEL,
  STATUS_META,
  type Assignee,
  type Category,
  type ComplaintList,
  type ComplaintPerms,
  type FlatOpt,
  type Priority,
  type ReportedVia,
  type Status,
} from "./types";

export interface ComplaintsCtx {
  perms: ComplaintPerms;
  flats: FlatOpt[];
  userId: string;
  today: string;
  categories: Category[];
  assignees: Assignee[];
  reloadCategories: () => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which complaint the URL hash (#complaint=<id>) points at; notifications link here. */
function hashComplaint(): string | null {
  const m = /complaint=([0-9a-f-]{36})/i.exec(window.location.hash);
  return m && UUID.test(m[1]) ? m[1] : null;
}

type Tab = "list" | "categories";

export function ComplaintsClient(props: { perms: ComplaintPerms; flats: FlatOpt[]; userId: string; today: string }) {
  const [tab, setTab] = useState<Tab>("list");
  const cats = useLoad<{ categories: Category[] }>("/api/admin/complaints/categories");
  const people = useLoad<{ assignees: Assignee[] }>("/api/admin/complaints/assignees");
  const ctx: ComplaintsCtx = {
    ...props,
    categories: cats.data?.categories ?? [],
    assignees: people.data?.assignees ?? [],
    reloadCategories: cats.reload,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Complaints</h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Complaints raised by residents in the portal or recorded by staff. Assign them and track them until they are resolved.
          Every change is kept in the complaint&apos;s history.
        </p>
      </div>

      <nav aria-label="Complaints sections" className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1 border-b border-zinc-200 dark:border-zinc-800">
        {(
          [
            { id: "list", label: "Complaints", icon: ListChecks },
            { id: "categories", label: "Categories", icon: Tags },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={on ? "page" : undefined}
              className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 -mb-px transition-colors cursor-pointer ${
                on ? "border-emerald-600 text-zinc-950 dark:text-white" : "border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {tab === "list" ? <ListPanel {...ctx} /> : <CategoriesPanel {...ctx} loadError={cats.error} loaded={!!cats.data} />}
    </div>
  );
}

// ============================================================================ list

type Preset = "active" | Status | "overdue" | "all";
const ACTIVE: Status[] = ["open", "in_progress", "on_hold"];

interface Filters {
  preset: Preset;
  priority: "" | Priority;
  categoryId: string;
  assignedTo: string; // "" | "me" | "unassigned" | userId
  sort: "newest" | "oldest" | "priority" | "due";
  q: string;
  page: number;
}

const PAGE_SIZE = 25;

function ListPanel(ctx: ComplaintsCtx) {
  const { perms, categories, assignees } = ctx;
  const [f, setF] = useState<Filters>({ preset: "active", priority: "", categoryId: "", assignedTo: "", sort: "newest", q: "", page: 1 });
  const [qInput, setQInput] = useState("");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, page: 1, ...patch }));

  // Search as you type, a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === qInput.trim() ? x : { ...x, q: qInput.trim(), page: 1 })), 350);
    return () => clearTimeout(t);
  }, [qInput]);

  // Open the complaint named in the URL hash (from a notification), now and when it changes.
  useEffect(() => {
    const sync = () => setOpenId(hashComplaint());
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const url = useMemo(() => {
    const p = new URLSearchParams();
    if (f.preset === "active") p.set("status", ACTIVE.join(","));
    else if (f.preset === "overdue") p.set("overdue", "true");
    else if (f.preset !== "all") p.set("status", f.preset);
    if (f.priority) p.set("priority", f.priority);
    if (f.categoryId) p.set("categoryId", f.categoryId);
    if (f.assignedTo) p.set("assignedTo", f.assignedTo);
    if (f.q) p.set("q", f.q);
    p.set("sort", f.sort);
    p.set("page", String(f.page));
    p.set("pageSize", String(PAGE_SIZE));
    return `/api/admin/complaints?${p}`;
  }, [f]);
  const list = useLoad<ComplaintList>(url);
  const data = list.data;
  const counts = data?.counts;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const open = useCallback((id: string) => {
    history.replaceState(null, "", `#complaint=${id}`);
    setOpenId(id);
  }, []);
  const close = useCallback(() => {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    setOpenId(null);
  }, []);

  const presets: Array<{ id: Preset; label: string; n?: number; tone?: string }> = [
    { id: "active", label: "Active", n: counts ? counts.open + counts.in_progress + counts.on_hold : undefined },
    { id: "open", label: "Open", n: counts?.open },
    { id: "in_progress", label: "In progress", n: counts?.in_progress },
    { id: "on_hold", label: "On hold", n: counts?.on_hold },
    { id: "overdue", label: "Overdue", n: counts?.overdue, tone: "red" },
    { id: "resolved", label: "Resolved", n: counts?.resolved },
    { id: "closed", label: "Closed", n: counts?.closed },
    { id: "all", label: "All" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5 flex-1">
          {presets.map((p) => {
            const on = f.preset === p.id;
            return (
              <button
                key={p.id}
                onClick={() => set({ preset: p.id })}
                aria-pressed={on}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                  on
                    ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white"
                    : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400"
                }`}
              >
                {p.tone === "red" && <AlertTriangle className={`w-3 h-3 ${on ? "" : "text-red-600"}`} />}
                {p.label}
                {p.n !== undefined && <span className={`font-mono ${on ? "opacity-80" : "text-zinc-400"}`}>{p.n}</span>}
              </button>
            );
          })}
        </div>
        {perms.canCreate && (
          <Button onClick={() => setCreating(true)} disabled={!categories.some((c) => c.isActive)}>
            <Plus className="w-3.5 h-3.5" /> New complaint
          </Button>
        )}
      </div>

      <Card className="p-3">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <label className="col-span-2 relative">
            <span className="sr-only">Search</span>
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              className={`${inputCls} pl-8`}
              placeholder="Search title, description, name, place or #number"
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
              maxLength={100}
            />
          </label>
          <select className={inputCls} aria-label="Priority" value={f.priority} onChange={(e) => set({ priority: e.target.value as Filters["priority"] })}>
            <option value="">Any priority</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_META[p].label}
              </option>
            ))}
          </select>
          <select className={inputCls} aria-label="Category" value={f.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
            <option value="">Any category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.isActive ? "" : " (not in use)"}
              </option>
            ))}
          </select>
          <select className={inputCls} aria-label="Assigned to" value={f.assignedTo} onChange={(e) => set({ assignedTo: e.target.value })}>
            <option value="">Anyone</option>
            <option value="me">Assigned to me</option>
            <option value="unassigned">Not assigned</option>
            {assignees.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center justify-end gap-2 mt-2">
          <span className="text-[11px] text-zinc-500">Sort</span>
          <select className={`${inputCls} w-auto`} aria-label="Sort" value={f.sort} onChange={(e) => set({ sort: e.target.value as Filters["sort"] })}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="priority">Most urgent first</option>
            <option value="due">Due date</option>
          </select>
        </div>
      </Card>

      {!data ? (
        <Loading error={list.error} />
      ) : data.complaints.length === 0 ? (
        <EmptyState
          icon={<MessageSquareWarning className="w-8 h-8" />}
          title={f.preset === "active" && !f.q && !f.priority && !f.categoryId && !f.assignedTo ? "No active complaints" : "No complaints match"}
          hint={perms.canCreate ? "Record a complaint when a resident reports a problem." : undefined}
        />
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>#</th>
                <th className={thCls}>Complaint</th>
                <th className={thCls}>Category</th>
                <th className={thCls}>Priority</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Assigned to</th>
                <th className={thCls}>Due</th>
                <th className={thCls}>Updated</th>
              </tr>
            </thead>
            <tbody className={list.loading ? "opacity-60" : ""}>
              {data.complaints.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => open(c.id)}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open(c.id))}
                  tabIndex={0}
                  className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/60 focus:outline-none focus:bg-zinc-50 dark:focus:bg-zinc-900/60"
                >
                  <td className={`${tdCls} font-mono text-zinc-500`}>{c.complaintNumber}</td>
                  <td className={tdCls}>
                    <div className="font-semibold max-w-xs truncate">{c.title}</div>
                    <div className="text-[11px] text-zinc-500 truncate max-w-xs">
                      {[c.flatLabel ? `Flat ${c.flatLabel}` : null, c.location, c.reportedByName].filter(Boolean).join(" · ") || "Common area"}
                    </div>
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{c.category}</td>
                  <td className={tdCls}>
                    <Badge tone={PRIORITY_META[c.priority].tone}>{PRIORITY_META[c.priority].label}</Badge>
                  </td>
                  <td className={tdCls}>
                    <Badge tone={STATUS_META[c.status].tone}>{STATUS_META[c.status].label}</Badge>
                    {c.visibility === "everyone" && <div className="text-[10px] text-zinc-500 mt-0.5 whitespace-nowrap">All residents see it</div>}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{c.assignedTo ?? <span className="text-zinc-400">—</span>}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>
                    {c.dueDate ? (
                      <span className={c.overdue ? "text-red-600 font-semibold" : ""}>
                        {fmtDate(c.dueDate)}
                        {c.overdue && " · overdue"}
                      </span>
                    ) : (
                      <span className="text-zinc-400">—</span>
                    )}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap text-zinc-500`} title={fmtDateTime(c.updatedAt)}>
                    {timeAgo(c.updatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>
              {(data.page - 1) * PAGE_SIZE + 1}–{(data.page - 1) * PAGE_SIZE + data.complaints.length} of {data.total}
            </span>
            {pages > 1 && (
              <div className="flex items-center gap-1">
                <Button variant="ghost" disabled={f.page <= 1} onClick={() => setF((x) => ({ ...x, page: x.page - 1 }))} aria-label="Previous page">
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <span>
                  Page {f.page} of {pages}
                </span>
                <Button variant="ghost" disabled={f.page >= pages} onClick={() => setF((x) => ({ ...x, page: x.page + 1 }))} aria-label="Next page">
                  <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            )}
          </div>
        </>
      )}

      {creating && (
        <ComplaintFormModal
          ctx={ctx}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            list.reload();
            open(id);
          }}
        />
      )}
      {openId && <ComplaintDetailModal key={openId} id={openId} ctx={ctx} onClose={close} onChanged={list.reload} />}
    </div>
  );
}

// ============================================================================ create / edit form

export interface ComplaintFormValues {
  flatId: string | null;
  categoryId: string;
  title: string;
  description: string;
  location: string | null;
  reportedByName: string | null;
  reportedByPhone: string | null;
  reportedVia: ReportedVia;
}

/** New complaint (no `edit`) or edit of an existing complaint's details (`edit` = its id and values). */
export function ComplaintFormModal({
  ctx,
  edit,
  onClose,
  onSaved,
}: {
  ctx: ComplaintsCtx;
  edit?: { id: string; values: ComplaintFormValues };
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const toast = useToast();
  const { categories, flats, assignees, perms, today } = ctx;
  const v = edit?.values;
  const [flatId, setFlatId] = useState(v?.flatId ?? "");
  const [flatFilter, setFlatFilter] = useState("");
  const [categoryId, setCategoryId] = useState(v?.categoryId ?? "");
  const [title, setTitle] = useState(v?.title ?? "");
  const [description, setDescription] = useState(v?.description ?? "");
  const [location, setLocation] = useState(v?.location ?? "");
  const [name, setName] = useState(v?.reportedByName ?? "");
  const [phone, setPhone] = useState(v?.reportedByPhone ?? "");
  const [via, setVia] = useState<ReportedVia>(v?.reportedVia ?? "phone");
  const [priority, setPriority] = useState<Priority>("medium");
  const [dueDate, setDueDate] = useState("");
  const [assignTo, setAssignTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The current category stays selectable when editing even if it is no longer in use.
  const catOptions = categories.filter((c) => c.isActive || c.id === v?.categoryId);
  const shownFlats = flatFilter.trim()
    ? flats.filter((x) => x.id === flatId || x.label.toLowerCase().includes(flatFilter.trim().toLowerCase()))
    : flats;
  // Flats that are not in the picker (e.g. edit by someone without the list) keep their value.
  // A complaint raised in the portal keeps its flat and origin (the server refuses to change them).
  const fromPortal = v?.reportedVia === "portal";
  const flatKnown = !flatId || flats.some((x) => x.id === flatId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!categoryId) return setError("Choose a category");
    if (title.trim().length < 3) return setError("Write a short title (at least 3 characters)");
    if (description.trim().length < 3) return setError("Describe the problem (at least 3 characters)");
    if (phone.trim() && !/^[0-9+()\- ]*$/.test(phone.trim())) return setError("Phone can have digits, spaces, +, - and brackets only");
    if (!edit && dueDate && dueDate < today) return setError("The due date is in the past");
    const common = {
      flatId: flatId || null,
      categoryId,
      title: title.trim(),
      description: description.trim(),
      location: location.trim() || null,
      reportedByName: name.trim() || null,
      reportedByPhone: phone.trim() || null,
      reportedVia: via,
    };
    setSaving(true);
    try {
      if (edit) {
        await call(`/api/admin/complaints/${edit.id}`, { method: "PATCH", body: common });
        toast.success("Complaint updated");
        onSaved(edit.id);
      } else {
        const r = await call<{ complaint: { id: string; complaintNumber: number } }>("/api/admin/complaints", {
          body: {
            ...common,
            priority,
            dueDate: dueDate || null,
            ...(perms.canAssign && assignTo ? { assignedToUserId: assignTo } : {}),
          },
        });
        toast.success(`Complaint #${r.complaint.complaintNumber} recorded`);
        onSaved(r.complaint.id);
      }
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={edit ? "Edit complaint details" : "New complaint"} icon={<MessageSquareWarning className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        <ErrorBanner message={error} />
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Category">
            <select className={inputCls} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              <option value="">Choose…</option>
              {catOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Flat" hint={fromPortal ? "Raised by this flat in the resident portal." : "Leave as “Common area” for lifts, gates, parking and the like."}>
            <div className="flex gap-2">
              {flats.length > 15 && !fromPortal && (
                <input className={`${inputCls} w-24`} placeholder="Filter" value={flatFilter} onChange={(e) => setFlatFilter(e.target.value)} aria-label="Filter flats" />
              )}
              <select className={inputCls} value={flatId} onChange={(e) => setFlatId(e.target.value)} disabled={fromPortal}>
                <option value="">Common area / no flat</option>
                {!flatKnown && <option value={flatId}>Current flat</option>}
                {shownFlats.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
          </Field>
        </div>
        <Field label="Title">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Water leaking from ceiling in bathroom" required />
        </Field>
        <Field label="Description">
          <textarea className={`${inputCls} min-h-24`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} required />
        </Field>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Location (optional)">
            <input className={inputCls} value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} placeholder="e.g. B wing lift, terrace" />
          </Field>
          <Field label="Reported via">
            <select className={inputCls} value={via} onChange={(e) => setVia(e.target.value as ReportedVia)} disabled={fromPortal}>
              {(Object.keys(REPORTED_VIA_LABEL) as ReportedVia[]).filter((k) => fromPortal || k !== "portal").map((k) => (
                <option key={k} value={k}>
                  {REPORTED_VIA_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reported by (optional)">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <Field label="Their phone (optional)">
            <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} inputMode="tel" />
          </Field>
        </div>
        {!edit && (
          <div className="grid sm:grid-cols-3 gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <Field label="Priority">
              <select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p].label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due date (optional)">
              <input type="date" className={inputCls} value={dueDate} min={today} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            {perms.canAssign && (
              <Field label="Assign to (optional)">
                <select className={inputCls} value={assignTo} onChange={(e) => setAssignTo(e.target.value)}>
                  <option value="">Not yet</option>
                  {assignees.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            {edit ? "Save changes" : "Record complaint"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
