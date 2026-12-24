"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CheckCheck, Loader2 } from "lucide-react";
import { call, errMsg } from "@/components/collections/shared";
import { timeAgo } from "@/components/ui/datetime";

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

interface ListResponse {
  notifications: NotificationItem[];
  unreadCount: number;
  nextBefore: string | null;
}

/** Background check for new notifications while the tab is visible. */
const POLL_MS = 3 * 60_000;
/** Coming back to the tab refreshes only if the last check is older than this. */
const FRESH_MS = 60_000;

/**
 * Bell with an unread count and a drop-down of the latest notifications.
 * `base` is /api/admin/notifications or /api/resident/notifications; the server only ever returns
 * the signed-in user's (or flat's) own notifications for the current society.
 */
export function NotificationBell({
  base,
  loginPath,
  onOpen,
  align = "right",
}: {
  base: string;
  loginPath: string;
  /** Called when a notification is clicked (after it is marked read), e.g. to open the complaint. */
  onOpen?: (n: NotificationItem) => void;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** When the list was last requested (ms); 0 = never. */
  const lastLoad = useRef(0);

  const load = useCallback(async () => {
    lastLoad.current = Date.now();
    try {
      const r = await call<ListResponse>(`${base}?limit=20`, { loginPath });
      setItems(r.notifications);
      setUnread(r.unreadCount);
      setNextBefore(r.nextBefore);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [base, loginPath]);

  // Initial load, then poll every few minutes while the tab is visible. Returning to the tab
  // refreshes at once, unless the list was checked within the last minute.
  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - lastLoad.current >= POLL_MS - 1_000) void load();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastLoad.current >= FRESH_MS) void load();
    };
    // Something else on the page (the meeting reminder) has just added a notification.
    const onAdded = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("sb:notifications", onAdded);
    return () => {
      window.removeEventListener("sb:notifications", onAdded);
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function markRead(body: { ids: string[] } | { all: true }) {
    try {
      await call(`${base}/read`, { body, loginPath });
      const now = new Date().toISOString();
      setItems((xs) => xs.map((x) => ("all" in body || body.ids.includes(x.id) ? { ...x, readAt: x.readAt ?? now } : x)));
      setUnread((u) => ("all" in body ? 0 : Math.max(0, u - body.ids.length)));
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function more() {
    if (!nextBefore) return;
    setLoading(true);
    try {
      const r = await call<ListResponse>(`${base}?limit=20&before=${encodeURIComponent(nextBefore)}`, { loginPath });
      setItems((xs) => [...xs, ...r.notifications.filter((n) => !xs.some((x) => x.id === n.id))]);
      setNextBefore(r.nextBefore);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  function click(n: NotificationItem) {
    if (!n.readAt) void markRead({ ids: [n.id] });
    setOpen(false);
    onOpen?.(n);
  }

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => {
          setOpen((o) => !o);
          if (!open) void load();
        }}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        className="relative p-2 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-zinc-800 cursor-pointer"
      >
        <Bell className="w-4 h-4" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-600 text-white text-[9px] font-bold leading-4 text-center">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          className={`absolute z-50 mt-2 ${align === "right" ? "right-0" : "left-0"} w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden`}
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-zinc-200 dark:border-zinc-800">
            <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100">Notifications</span>
            {unread > 0 && (
              <button
                onClick={() => markRead({ all: true })}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" /> Mark all read
              </button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
            {error && <div className="px-3 py-2 text-[11px] text-red-600">{error}</div>}
            {items.length === 0 && !error ? (
              <div className="px-3 py-8 text-center text-xs text-zinc-500">No notifications yet.</div>
            ) : (
              items.map((n) => (
                <button
                  key={n.id}
                  onClick={() => click(n)}
                  className={`w-full text-left px-3 py-2.5 flex gap-2 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer ${n.readAt ? "" : "bg-emerald-50/50 dark:bg-emerald-950/20"}`}
                >
                  <span
                    className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${n.readAt ? "bg-transparent" : "bg-emerald-600"}`}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className={`block text-xs ${n.readAt ? "text-zinc-600 dark:text-zinc-400" : "font-semibold text-zinc-900 dark:text-zinc-100"}`}>
                      {n.title}
                    </span>
                    {n.body && <span className="block text-[11px] text-zinc-500 line-clamp-2 mt-0.5">{n.body}</span>}
                    <span className="block text-[10px] text-zinc-400 mt-0.5">{timeAgo(n.createdAt)}</span>
                  </span>
                </button>
              ))
            )}
            {nextBefore && (
              <button
                onClick={more}
                disabled={loading}
                className="w-full py-2 text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900 inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                {loading && <Loader2 className="w-3 h-3 animate-spin" />} Show older
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
