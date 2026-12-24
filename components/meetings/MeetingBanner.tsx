"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, X } from "lucide-react";
import { Button } from "@/components/admin/accounting/ui";
import { call, errMsg } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import { fmtDay, fmtTimes, inDays, whenWhere } from "@/lib/services/meetings/schedule";

export interface MeetingItem {
  id: string;
  title: string;
  meetingDate: string;
  startTime: string;
  endTime: string | null;
  venue: string;
  status: "scheduled" | "held" | "cancelled";
  started: boolean;
  daysLeft: number;
  agenda: string | null;
  minutes: string | null;
  cancelReason: string | null;
}
interface Reminders {
  loginKey: string;
  reminders: MeetingItem[];
  toConfirm: MeetingItem[];
  newNotifications: number;
}

/** Sent after a meeting changes, so the banner updates at once. */
export const MEETINGS_CHANGED = "sb:meetings-changed";
export const meetingsChanged = () => window.dispatchEvent(new Event(MEETINGS_CHANGED));

const POLL_MS = 30 * 60_000;
const FRESH_MS = 10 * 60_000;

/** A closed reminder comes back the next day, when the meeting changes, and after the next login. */
const keyOf = (m: MeetingItem, kind: string) => [kind, m.id, m.meetingDate, m.startTime, m.daysLeft].join("|");

function readClosed(store: string, loginKey: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(store) ?? "null") as { login?: string; closed?: string[] } | null;
    return v?.login === loginKey && Array.isArray(v.closed) ? v.closed : [];
  } catch {
    return [];
  }
}

/**
 * Reminders of coming society meetings, shown on every page. `base` is /api/admin/meetings or
 * /api/resident/meetings; the server decides who is reminded of what. Managers are also asked
 * whether a meeting whose time has passed was held.
 */
export function MeetingBanner({ base, loginPath, onOpen }: { base: string; loginPath: string; onOpen: (meetingId: string) => void }) {
  const toast = useToast();
  const store = `sb_meeting_closed:${base}`;
  const [data, setData] = useState<Reminders | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const lastLoad = useRef(0);

  const load = useCallback(async () => {
    lastLoad.current = Date.now();
    try {
      const r = await call<Reminders>(`${base}/reminders`, { loginPath });
      setData(r);
      setClosed(readClosed(store, r.loginKey));
      if (r.newNotifications > 0) window.dispatchEvent(new Event("sb:notifications"));
    } catch {
      // The page itself reports connection problems; the reminder is fetched again later.
    }
  }, [base, loginPath, store]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const again = (age: number) => () => {
      if (document.visibilityState === "visible" && Date.now() - lastLoad.current >= age) void load();
    };
    const t = setInterval(again(POLL_MS - 1_000), POLL_MS);
    const onVisible = again(FRESH_MS);
    const onChanged = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(MEETINGS_CHANGED, onChanged);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(MEETINGS_CHANGED, onChanged);
    };
  }, [load]);

  if (!data) return null;

  function close(key: string) {
    const next = [...closed, key];
    setClosed(next);
    try {
      localStorage.setItem(store, JSON.stringify({ login: data!.loginKey, closed: next.slice(-50) }));
    } catch {
      /* private mode: closed until the page is reloaded */
    }
  }

  async function markHeld(m: MeetingItem) {
    setBusy(m.id);
    try {
      await call(`${base}/${m.id}/status`, { body: { action: "held" }, loginPath });
      toast.success("Marked as held");
      meetingsChanged();
      onOpen(m.id);
    } catch (e) {
      toast.error(errMsg(e));
      void load();
    } finally {
      setBusy(null);
    }
  }

  const confirm = data.toConfirm.filter((m) => !closed.includes(keyOf(m, "confirm")));
  const coming = data.reminders.filter((m) => !closed.includes(keyOf(m, "coming")));
  if (!confirm.length && !coming.length) return null;

  const box = "rounded-xl border px-4 py-3 flex items-start gap-3";
  const x = (key: string) => (
    <button onClick={() => close(key)} aria-label="Close reminder for now" className="p-1 rounded-md opacity-60 hover:opacity-100 cursor-pointer shrink-0">
      <X className="w-4 h-4" />
    </button>
  );

  return (
    <div className="space-y-2 mb-5" role="region" aria-label="Meeting reminders">
      {confirm.map((m) => (
        <div key={m.id} className={`${box} border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200`}>
          <CalendarClock className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="text-sm font-semibold break-words">Was &quot;{m.title}&quot; held?</div>
            <div className="text-xs break-words">{whenWhere(m)}</div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => markHeld(m)} loading={busy === m.id} disabled={!!busy}>
                Yes, it was held
              </Button>
              <Button variant="secondary" onClick={() => onOpen(m.id)} disabled={!!busy}>
                No, move or cancel it
              </Button>
            </div>
          </div>
          {x(keyOf(m, "confirm"))}
        </div>
      ))}
      {coming.map((m) => (
        <div
          key={m.id}
          className={`${box} border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200`}
        >
          <CalendarClock className="w-5 h-5 shrink-0 mt-0.5" />
          <button onClick={() => onOpen(m.id)} className="flex-1 min-w-0 text-left cursor-pointer">
            <div className="text-sm font-semibold break-words">
              {m.title} {inDays(m.daysLeft)}
              {m.daysLeft <= 0 ? ` at ${fmtTimes(m.startTime, m.endTime)}` : ""}
            </div>
            <div className="text-xs mt-0.5 break-words">
              {fmtDay(m.meetingDate)}, {fmtTimes(m.startTime, m.endTime)}, {m.venue}
            </div>
          </button>
          {x(keyOf(m, "coming"))}
        </div>
      ))}
    </div>
  );
}
