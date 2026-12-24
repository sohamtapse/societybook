"use client";

import { CalendarClock } from "lucide-react";
import { Badge, Modal, Spinner } from "@/components/admin/accounting/ui";
import { useLoad } from "@/components/collections/shared";
import type { MeetingItem } from "@/components/meetings/MeetingBanner";
import { inDays, whenWhere } from "@/lib/services/meetings/schedule";

const URL = "/api/resident/meetings";

function StatusBadge({ m }: { m: MeetingItem }) {
  if (m.status === "cancelled") return <Badge tone="red">Cancelled</Badge>;
  if (m.status === "held") return <Badge tone="emerald">Held</Badge>;
  return <Badge tone="blue">{inDays(m.daysLeft)}</Badge>;
}

/** Society meetings residents are invited to. Shows nothing when there are none. */
export function ResidentMeetings({ loginPath, openId, onOpen }: { loginPath: string; openId: string | null; onOpen: (id: string | null) => void }) {
  const coming = useLoad<{ meetings: MeetingItem[] }>(`${URL}?scope=upcoming&pageSize=10`, loginPath);
  const past = useLoad<{ meetings: MeetingItem[] }>(`${URL}?scope=past&pageSize=5`, loginPath);
  const error = coming.error ?? past.error;
  const all = [...(coming.data?.meetings ?? []), ...(past.data?.meetings ?? [])];

  return (
    <>
      {(all.length > 0 || error) && (
        <section className="space-y-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5 px-1">
            <CalendarClock className="w-4 h-4" /> Society meetings
          </h2>
          {error && <p className="text-xs text-red-600 px-1">{error}</p>}
          {all.length > 0 && (
            <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
              {all.map((m) => (
                <button key={m.id} onClick={() => onOpen(m.id)} className="w-full text-left px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer space-y-1">
                  <div className="flex items-start gap-2">
                    <span className="text-sm font-semibold flex-1 min-w-0 break-words">{m.title}</span>
                    <StatusBadge m={m} />
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 break-words">{whenWhere(m)}</p>
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      {openId && <MeetingModal key={openId} id={openId} loginPath={loginPath} onClose={() => onOpen(null)} />}
    </>
  );
}

function MeetingModal({ id, loginPath, onClose }: { id: string; loginPath: string; onClose: () => void }) {
  const { data, error } = useLoad<{ meeting: MeetingItem }>(`${URL}/${id}`, loginPath);
  const m = data?.meeting;
  return (
    <Modal title={m?.title ?? "Meeting"} icon={<CalendarClock className="w-4 h-4 text-emerald-600 shrink-0" />} onClose={onClose}>
      {!m ? (
        error ? (
          <p className="text-xs text-red-600">{error === "Meeting not found" ? "This meeting is no longer available." : error}</p>
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-4 text-sm">
          <StatusBadge m={m} />
          <p className="break-words">{whenWhere(m)}</p>
          {m.cancelReason && <p className="text-xs text-zinc-500 break-words">Reason: {m.cancelReason}</p>}
          <TextBlock title="Agenda" text={m.agenda} />
          <TextBlock title="Minutes" text={m.minutes} />
        </div>
      )}
    </Modal>
  );
}

export function TextBlock({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-bold">{title}</h3>
      <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-sm whitespace-pre-wrap break-words leading-relaxed">
        {text}
      </div>
    </section>
  );
}
