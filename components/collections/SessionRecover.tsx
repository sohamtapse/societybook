"use client";

import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { flashToast } from "@/components/ui/toast";

const GUARD = "sb_session_recover";

/**
 * Rendered by a server page when the access token is missing/expired. Server components cannot set
 * cookies, so the browser renews the session (refresh-token cookie) and reloads once. If renewal
 * fails — or we already tried in the last few seconds — it goes to the login page instead.
 */
export function SessionRecover({ loginPath }: { loginPath: string }) {
  useEffect(() => {
    let cancelled = false;
    const goLogin = () => {
      flashToast("warning", "Please sign in to continue.");
      window.location.href = loginPath;
    };
    const last = Number(sessionStorage.getItem(GUARD) ?? "0");
    if (Date.now() - last < 10_000) {
      sessionStorage.removeItem(GUARD);
      goLogin();
      return;
    }
    fetch("/api/auth/refresh", { method: "POST" })
      .then((r) => {
        if (cancelled) return;
        if (r.ok) {
          sessionStorage.setItem(GUARD, String(Date.now()));
          window.location.reload();
        } else goLogin();
      })
      .catch(() => !cancelled && goLogin());
    return () => {
      cancelled = true;
    };
  }, [loginPath]);

  return (
    <div className="min-h-[50vh] flex items-center justify-center text-xs text-zinc-500 gap-2">
      <Loader2 className="w-4 h-4 animate-spin" /> Checking your session…
    </div>
  );
}
