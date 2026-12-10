"use client";

import { ArrowLeft, Printer } from "lucide-react";

/** Toolbar above a printable document; hidden when printing. */
export function PrintActions({ backHref }: { backHref: string }) {
  return (
    <div className="print:hidden mx-auto max-w-[720px] mb-4 flex items-center justify-between">
      <a
        href={backHref}
        onClick={(e) => {
          // Opened in a new tab from the app: closing it returns the user to where they were.
          if (window.opener) {
            e.preventDefault();
            window.close();
          }
        }}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-600 hover:text-zinc-900"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Back
      </a>
      <button
        onClick={() => window.print()}
        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-zinc-900 text-white hover:bg-zinc-700 cursor-pointer"
      >
        <Printer className="w-3.5 h-3.5" /> Print / Save as PDF
      </button>
    </div>
  );
}
