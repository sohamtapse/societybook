import Link from "next/link";
import { ShieldAlert, ArrowLeft } from "lucide-react";

export function AccessDenied({
  section,
  requiredPermission,
}: {
  section: string;
  requiredPermission: string;
}) {
  return (
    <div className="max-w-lg mx-auto mt-12 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs text-center space-y-4">
      <div className="w-12 h-12 rounded-full bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center justify-center text-red-600 dark:text-red-400 mx-auto">
        <ShieldAlert className="w-6 h-6" />
      </div>
      <div className="space-y-1.5">
        <h1 className="text-base font-semibold text-zinc-950 dark:text-white">
          Access Denied — {section}
        </h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Your current role does not have permission to view this section.
        </p>
        <p className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
          Missing permission: <span className="text-red-500 dark:text-red-400">{requiredPermission}</span>
        </p>
      </div>
      <div className="pt-2">
        <Link
          href="/admin"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Overview
        </Link>
      </div>
    </div>
  );
}
