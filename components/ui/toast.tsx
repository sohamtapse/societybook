"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from "lucide-react";

type ToastKind = "success" | "error" | "info" | "warning";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  count: number;
}

interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
  warning: (message: string) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const MAX_VISIBLE = 4;
// Errors stay longer: they usually need to be read and acted on.
const DURATION: Record<ToastKind, number> = { success: 4000, info: 5000, warning: 7000, error: 8000 };

let nextId = 1;

const FLASH_KEY = "sb_flash_toast";

/**
 * Queue a toast to show on the NEXT page load. Login and logout end with a full page
 * navigation (to drop all client state), which would wipe a normal toast before it is seen.
 */
export function flashToast(kind: ToastKind, message: string) {
  try {
    sessionStorage.setItem(FLASH_KEY, JSON.stringify({ kind, message }));
  } catch {
    // storage blocked (private mode etc.): the toast is simply skipped
  }
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((kind: ToastKind, message: string) => {
    const text = message.trim();
    if (!text) return;
    setToasts((ts) => {
      // The same message again (e.g. repeated failed clicks) bumps a counter instead of stacking.
      const dup = ts.find((t) => t.kind === kind && t.message === text);
      if (dup) return ts.map((t) => (t.id === dup.id ? { ...t, count: t.count + 1, id: nextId++ } : t));
      return [...ts, { id: nextId++, kind, message: text, count: 1 }].slice(-MAX_VISIBLE);
    });
  }, []);

  // Show a toast queued by flashToast() before the last navigation (once).
  useEffect(() => {
    let flash: { kind: ToastKind; message: string } | null = null;
    try {
      const raw = sessionStorage.getItem(FLASH_KEY);
      if (raw) {
        sessionStorage.removeItem(FLASH_KEY);
        flash = JSON.parse(raw);
      }
    } catch {
      flash = null;
    }
    if (!flash || !flash.message || !(flash.kind in DURATION)) return;
    const f = flash;
    const timer = setTimeout(() => push(f.kind, f.message), 0);
    return () => clearTimeout(timer);
  }, [push]);

  const api = useMemo<ToastApi>(
    () => ({
      success: (m) => push("success", m),
      error: (m) => push("error", m),
      info: (m) => push("info", m),
      warning: (m) => push("warning", m),
      dismiss,
    }),
    [push, dismiss]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {/* Region is always mounted so screen readers pick up new toasts. */}
      <div
        aria-label="Notifications"
        className="pointer-events-none fixed z-[100] inset-x-0 bottom-0 sm:inset-x-auto sm:right-4 sm:bottom-4 flex flex-col items-stretch gap-2 p-3 sm:p-0 sm:w-[24rem] pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        {toasts.map((t) => (
          <ToastCard key={t.id} toast={t} onClose={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const STYLES: Record<ToastKind, { box: string; icon: ReactNode }> = {
  success: {
    box: "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950 text-emerald-900 dark:text-emerald-100",
    icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
  },
  error: {
    box: "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950 text-red-900 dark:text-red-100",
    icon: <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400" />,
  },
  warning: {
    box: "border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950 text-amber-900 dark:text-amber-100",
    icon: <TriangleAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />,
  },
  info: {
    box: "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100",
    icon: <Info className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
  },
};

function ToastCard({ toast, onClose }: { toast: ToastItem; onClose: () => void }) {
  const [paused, setPaused] = useState(false);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  // Restarts whenever the toast is re-bumped (new id) or hover/focus ends.
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => closeRef.current(), DURATION[toast.kind]);
    return () => clearTimeout(timer);
  }, [paused, toast.kind]);

  const s = STYLES[toast.kind];
  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-lg text-xs leading-relaxed animate-in fade-in slide-in-from-bottom-2 duration-150 ${s.box}`}
    >
      <span className="mt-0.5 shrink-0">{s.icon}</span>
      <span className="flex-1 min-w-0 break-words">
        {toast.message}
        {toast.count > 1 && (
          <span className="ml-1.5 inline-flex px-1.5 rounded-full bg-black/10 dark:bg-white/15 text-[10px] font-mono">
            ×{toast.count}
          </span>
        )}
      </span>
      <button
        onClick={onClose}
        aria-label="Dismiss notification"
        className="shrink-0 -m-1 p-1 rounded-md opacity-60 hover:opacity-100 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

/** Safe extraction of a readable message from anything thrown. */
export function toastError(toast: ToastApi, e: unknown, fallback = "Something went wrong") {
  toast.error(e instanceof Error && e.message ? e.message : fallback);
}
