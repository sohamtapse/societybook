"use client";

import { MessageSquare, MessageSquareWarning } from "lucide-react";
import { Badge, Modal, Spinner } from "@/components/admin/accounting/ui";
import { useLoad } from "@/components/collections/shared";
import { fmtDateTime, timeAgo } from "@/components/ui/datetime";
import { EVENT_LABEL, STATUS_META, type Status } from "@/components/admin/complaints/types";

export interface ResidentComplaintRow {
  id: string;
  complaintNumber: number;
  title: string;
  category: string;
  priority: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
}

/**
 * The flat's own complaints, recorded by the society office. Read-only: residents do not raise
 * complaints online (outside the initial scope); they contact the office.
 */
export function ResidentComplaints({
  list,
  loginPath,
  openId,
  onOpen,
}: {
  list: { data?: { complaints: ResidentComplaintRow[] }; error: string | null };
  loginPath: string;
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const data = list.data;
  const active = data?.complaints.filter((c) => c.status !== "resolved" && c.status !== "closed") ?? [];
  const done = data?.complaints.filter((c) => c.status === "resolved" || c.status === "closed") ?? [];

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-bold flex items-center gap-1.5 px-1">
        <MessageSquareWarning className="w-4 h-4" /> My complaints
      </h2>
      <p className="text-[11px] text-zinc-500 px-1">
        Complaints the society office has recorded for your flat. To report a new problem, contact the society office.
      </p>
      {!data ? (
        list.error ? <p className="text-xs text-red-600 px-1">{list.error}</p> : <Spinner />
      ) : data.complaints.length === 0 ? (
        <p className="text-xs text-zinc-500 px-1">No complaints recorded for your flat.</p>
      ) : (
        <>
          {active.length > 0 && <Group title="In progress" rows={active} onOpen={onOpen} />}
          {done.length > 0 && <Group title="Resolved" rows={done} onOpen={onOpen} />}
        </>
      )}
      {openId && <ComplaintModal id={openId} loginPath={loginPath} onClose={() => onOpen(null)} />}
    </section>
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
                {c.category} · updated {timeAgo(c.updatedAt)}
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
  complaint: ResidentComplaintRow & { description: string; location: string | null; resolutionNotes: string | null };
  comments: Array<{ id: string; body: string; author: string; createdAt: string }>;
  history: Array<{ id: string; event: string; fromStatus: Status | null; toStatus: Status | null; note: string | null; createdAt: string }>;
}

function ComplaintModal({ id, loginPath, onClose }: { id: string; loginPath: string; onClose: () => void }) {
  const { data, error } = useLoad<Detail>(`/api/resident/complaints/${id}`, loginPath);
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
              {c.category} · recorded {fmtDateTime(c.createdAt)}
            </span>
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
