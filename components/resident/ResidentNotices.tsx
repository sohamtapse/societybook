"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Megaphone, Paperclip, Pin } from "lucide-react";
import { Badge, Button, Modal, Spinner } from "@/components/admin/accounting/ui";
import { fmtDate, useLoad } from "@/components/collections/shared";
import { fileSize, fmtDateTime } from "@/components/ui/datetime";

type NoticeCategory = "general" | "meeting" | "maintenance" | "event" | "emergency" | "financial";
type Tone = "zinc" | "emerald" | "amber" | "red" | "blue" | "violet";
const CATEGORY: Record<NoticeCategory, { label: string; tone: Tone }> = {
  general: { label: "General", tone: "zinc" },
  meeting: { label: "Meeting", tone: "blue" },
  maintenance: { label: "Maintenance work", tone: "amber" },
  event: { label: "Event", tone: "violet" },
  emergency: { label: "Emergency", tone: "red" },
  financial: { label: "Accounts & dues", tone: "emerald" },
};

interface FileRef {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}
interface Notice {
  id: string;
  title: string;
  body: string;
  category: NoticeCategory;
  isPinned: boolean;
  publishedAt: string;
  expiresOn: string | null;
  attachments?: FileRef[];
}

const PAGE_SIZE = 20;

/** Society notices addressed to this flat (the server decides which ones the flat may see). */
export function ResidentNotices({ loginPath, openId, onOpen }: { loginPath: string; openId: string | null; onOpen: (id: string | null) => void }) {
  const [page, setPage] = useState(1);
  const list = useLoad<{ notices: Notice[]; total: number }>(`/api/resident/notices?page=${page}&pageSize=${PAGE_SIZE}`, loginPath);
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-bold flex items-center gap-1.5 px-1">
        <Megaphone className="w-4 h-4" /> Notices
      </h2>
      {!data ? (
        list.error ? (
          <p className="text-xs text-red-600 px-1">{list.error}</p>
        ) : (
          <Spinner />
        )
      ) : data.notices.length === 0 ? (
        <p className="text-xs text-zinc-500 px-1">No notices right now.</p>
      ) : (
        <>
          <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
            {data.notices.map((n) => (
              <button key={n.id} onClick={() => onOpen(n.id)} className="w-full text-left px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer space-y-1">
                <div className="flex items-start gap-2">
                  {n.isPinned && <Pin className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" aria-label="Pinned" />}
                  <span className="text-sm font-semibold flex-1 min-w-0">{n.title}</span>
                  <Badge tone={CATEGORY[n.category]?.tone ?? "zinc"}>{CATEGORY[n.category]?.label ?? n.category}</Badge>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2 whitespace-pre-line">{n.body}</p>
                <div className="text-[10px] text-zinc-400 flex items-center gap-2">
                  <span>{fmtDateTime(n.publishedAt)}</span>
                  {!!n.attachments?.length && (
                    <span className="inline-flex items-center gap-0.5">
                      <Paperclip className="w-3 h-3" /> {n.attachments.length}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Newer notices">
                <ChevronLeft className="w-4 h-4" />
              </Button>
              Page {page} of {pages}
              <Button variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Older notices">
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          )}
        </>
      )}
      {openId && <NoticeModal id={openId} loginPath={loginPath} onClose={() => onOpen(null)} />}
    </section>
  );
}

function NoticeModal({ id, loginPath, onClose }: { id: string; loginPath: string; onClose: () => void }) {
  const { data, error } = useLoad<{ notice: Notice; attachments: FileRef[] }>(`/api/resident/notices/${id}`, loginPath);
  const n = data?.notice;
  return (
    <Modal title={n?.title ?? "Notice"} icon={<Megaphone className="w-4 h-4 text-emerald-600 shrink-0" />} onClose={onClose} wide>
      {!data || !n ? (
        error ? (
          <p className="text-xs text-red-600">{error === "Notice not found" ? "This notice is no longer available." : error}</p>
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
            <Badge tone={CATEGORY[n.category]?.tone ?? "zinc"}>{CATEGORY[n.category]?.label ?? n.category}</Badge>
            <span>Published {fmtDateTime(n.publishedAt)}</span>
            {n.expiresOn && <span>· until {fmtDate(n.expiresOn)}</span>}
          </div>
          <div className="text-sm whitespace-pre-wrap break-words leading-relaxed">{n.body}</div>
          {data.attachments.length > 0 && (
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800 rounded-xl border border-zinc-200 dark:border-zinc-800">
              {data.attachments.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <Paperclip className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <a
                    href={`/api/resident/notices/${n.id}/attachments/${a.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline truncate"
                  >
                    {a.fileName}
                  </a>
                  <span className="text-zinc-400 shrink-0 ml-auto">{fileSize(a.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
