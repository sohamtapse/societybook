"use client";

import { useState } from "react";
import { ArrowRight, Eye, EyeOff, Home, Loader2 } from "lucide-react";
import { flashToast, toastError, useToast } from "@/components/ui/toast";

export default function ResidentLoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const u = username.trim().toUpperCase();
    if (u.length < 3) {
      toast.error("Enter your flat login ID, e.g. GREENVALLEY-T1-A-101.");
      return;
    }
    if (!password) {
      toast.error("Enter your password.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/resident-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Sign in failed");
      const flat = data.resident?.flatNumber;
      flashToast("success", flat ? `Welcome! Signed in to flat ${flat}.` : "Welcome! You are signed in.");
      // Hard navigation on purpose: starts the portal with no client state from any earlier session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard navigation drops all client state on purpose
      window.location.href = "/resident";
    } catch (err) {
      toastError(toast, err, "Unable to sign in");
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950 px-4 py-12 text-zinc-100 antialiased">
      <div className="w-full max-w-[400px]">
        <div className="mb-8">
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-900/60 text-xs font-mono text-zinc-400 mb-4">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            Resident Portal
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white flex items-center gap-2">
            <Home className="w-6 h-6 text-emerald-400" />
            Flat Sign In
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            View your maintenance dues, pay online or by UPI, and download receipts.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 backdrop-blur-md p-6 shadow-2xl space-y-4"
        >
          <div>
            <label htmlFor="username" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Flat login ID
            </label>
            <input
              id="username"
              type="text"
              required
              autoComplete="username"
              autoCapitalize="characters"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="GREENVALLEY-T1-A-101"
              className="w-full px-3 py-2.5 text-sm bg-zinc-950/80 border border-zinc-800 rounded-lg text-white placeholder:text-zinc-600 focus:outline-none focus:ring-1 focus:ring-zinc-500 font-mono uppercase"
            />
            <p className="mt-1 text-[11px] text-zinc-500">Given to you by your society office.</p>
          </div>

          <div>
            <label htmlFor="password" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Password
            </label>
            <div className="relative">
              <input
                id="password"
                type={show ? "text" : "password"}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2.5 pr-10 text-sm bg-zinc-950/80 border border-zinc-800 rounded-lg text-white placeholder:text-zinc-600 focus:outline-none focus:ring-1 focus:ring-zinc-500"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-white hover:bg-zinc-200 text-zinc-950 font-medium text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> Signing in…
              </>
            ) : (
              <>
                Sign in <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          <p className="text-[11px] text-zinc-500 text-center">Forgot your password? Ask your society office to reset it.</p>
        </form>

        <div className="mt-8 text-center text-xs text-zinc-500">
          Society staff?{" "}
          <a href="/login" className="text-zinc-400 hover:text-white underline underline-offset-4">
            Staff sign in
          </a>
        </div>
      </div>
    </div>
  );
}
