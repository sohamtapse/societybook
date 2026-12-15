"use client";

import { useMemo, useState } from "react";
import { BookOpen, Landmark, Scale, Wallet, FileBarChart, Users, Store, Coins, PiggyBank, X } from "lucide-react";
import { Button, Card, EmptyState, ErrorBanner, Field, inputCls } from "@/components/admin/accounting/ui";
import { call, errMsg } from "@/components/collections/shared";
import { useToast, toastError } from "@/components/ui/toast";
import {
  ExportButtons,
  fmtDmy,
  fmtMoney,
  isNegative,
  isZero,
  addDays,
  monthStart,
  type DocColumn,
  type DocRow,
  type DocSide,
  type ReportDoc,
  type ReportsContext,
  type DocSection,
} from "./shared";

type ReportKey =
  | "cash-book"
  | "bank-book"
  | "general-ledger"
  | "trial-balance"
  | "balance-sheet"
  | "income-expenditure"
  | "receivables"
  | "payables"
  | "fund-schedule";

type Param = "range" | "asOf" | "ledger" | "ledgers" | "tbPeriod" | "compareAsOf" | "compareRange";

const CATALOG: Array<{
  key: ReportKey;
  label: string;
  hint: string;
  icon: typeof BookOpen;
  needs: "view" | "bs";
  params: Param[];
}> = [
  { key: "cash-book", label: "Cash book", hint: "Cash receipts and payments with running balance", icon: Wallet, needs: "view", params: ["range", "ledger"] },
  { key: "bank-book", label: "Bank book", hint: "Bank receipts and payments with UTR / cheque references", icon: Landmark, needs: "view", params: ["range", "ledger"] },
  { key: "general-ledger", label: "General ledger", hint: "Every entry per ledger with opening and closing balances", icon: BookOpen, needs: "view", params: ["range", "ledgers"] },
  { key: "trial-balance", label: "Trial balance", hint: "Debit and credit balance of every ledger", icon: Scale, needs: "view", params: ["asOf", "tbPeriod"] },
  { key: "balance-sheet", label: "Balance sheet", hint: "Assets and liabilities, with an optional comparison date", icon: FileBarChart, needs: "bs", params: ["asOf", "compareAsOf"] },
  { key: "income-expenditure", label: "Income & expenditure", hint: "Surplus or deficit for a period, with an optional comparison period", icon: Coins, needs: "bs", params: ["range", "compareRange"] },
  { key: "receivables", label: "Member dues (receivables)", hint: "Outstanding dues per flat, with payments awaiting verification", icon: Users, needs: "view", params: ["asOf"] },
  { key: "payables", label: "Vendor payables", hint: "Unpaid vendor bills with ageing", icon: Store, needs: "view", params: ["asOf"] },
  { key: "fund-schedule", label: "Fund-wise statement", hint: "Each fund's opening, additions, utilisation, closing and investments", icon: PiggyBank, needs: "view", params: ["range"] },
];

interface Form {
  from: string;
  to: string;
  asOf: string;
  accountId: string;
  accountIds: string[];
  tbFrom: string;
  withTbPeriod: boolean;
  compareAsOf: string;
  compareFrom: string;
  compareTo: string;
}

export function ReportsPanel(ctx: ReportsContext) {
  const { today, fyStart, perms, ledgers } = ctx;
  const toast = useToast();
  const available = CATALOG.filter((r) => (r.needs === "bs" ? perms.canViewBS : perms.canView));
  const [key, setKey] = useState<ReportKey>(available[0]?.key ?? "trial-balance");
  const start = fyStart ?? `${Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) >= 4 ? 0 : 1)}-04-01`;
  const [form, setForm] = useState<Form>({
    from: start,
    to: today,
    asOf: today,
    accountId: "",
    accountIds: [],
    tbFrom: start,
    withTbPeriod: false,
    compareAsOf: "",
    compareFrom: "",
    compareTo: "",
  });
  const [result, setResult] = useState<{ query: string; doc: ReportDoc } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const def = available.find((r) => r.key === key) ?? available[0];
  const has = (p: Param) => def?.params.includes(p);
  const bookLedgers = useMemo(
    () => ledgers.filter((l) => l.cashBankType === (key === "cash-book" ? "cash" : "bank")),
    [ledgers, key]
  );

  /** Query string for the chosen report, or a message saying what is missing. */
  const built = ((): { qs: string } | { problem: string } => {
    if (!def) return { problem: "No report available" };
    const p = new URLSearchParams();
    if (has("range")) {
      if (!form.from || !form.to) return { problem: "Choose the period" };
      if (form.from > form.to) return { problem: "The period start must be on or before its end" };
      p.set("from", form.from);
      p.set("to", form.to);
    }
    if (has("asOf")) {
      if (!form.asOf) return { problem: "Choose the date" };
      p.set("asOf", form.asOf);
    }
    if (has("ledger") && form.accountId) p.set("accountId", form.accountId);
    if (has("ledgers") && form.accountIds.length) p.set("accountIds", form.accountIds.join(","));
    if (has("tbPeriod") && form.withTbPeriod) {
      if (!form.tbFrom) return { problem: "Choose the period start" };
      if (form.tbFrom > form.asOf) return { problem: "The period start must be on or before the date" };
      p.set("from", form.tbFrom);
    }
    if (has("compareAsOf") && form.compareAsOf) p.set("compareAsOf", form.compareAsOf);
    if (has("compareRange") && (form.compareFrom || form.compareTo)) {
      if (!form.compareFrom || !form.compareTo) return { problem: "Give both dates of the comparison period, or clear them" };
      if (form.compareFrom > form.compareTo) return { problem: "The comparison period start must be on or before its end" };
      p.set("compareFrom", form.compareFrom);
      p.set("compareTo", form.compareTo);
    }
    return { qs: p.toString() };
  })();

  const query = "qs" in built ? `${def.key}?${built.qs}` : null;
  const stale = !!result && result.query !== query;

  async function run() {
    if (!query) return;
    setLoading(true);
    setError(null);
    try {
      const res = await call<{ document: ReportDoc }>(`/api/admin/reports/${query}`);
      setResult({ query, doc: res.document });
    } catch (e) {
      setError(errMsg(e));
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  if (!available.length) {
    return <EmptyState icon={<FileBarChart className="w-8 h-8" />} title="No financial reports available for your role" />;
  }

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const pickPrevFy = () => {
    // Same length period one year earlier (e.g. FY 2025-26 vs FY 2024-25).
    const back = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, "-02-28");
    set({ compareFrom: back(form.from), compareTo: back(form.to) });
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2" role="radiogroup" aria-label="Report">
        {available.map((r) => {
          const Icon = r.icon;
          const on = r.key === def.key;
          return (
            <button
              key={r.key}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                setKey(r.key);
                setError(null);
                if (r.key !== key) set({ accountId: "" });
              }}
              className={`text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                on
                  ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30 dark:border-emerald-700"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-zinc-700"
              }`}
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                <Icon className={`w-4 h-4 ${on ? "text-emerald-600" : "text-zinc-400"}`} />
                {r.label}
              </div>
              <div className="hidden sm:block text-[11px] text-zinc-500 mt-1 leading-snug">{r.hint}</div>
            </button>
          );
        })}
      </div>

      <Card className="p-4 sm:p-5">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            {has("range") && (
              <>
                <Field label="From">
                  <input type="date" className={inputCls} value={form.from} max={today} onChange={(e) => set({ from: e.target.value })} />
                </Field>
                <Field label="To">
                  <input type="date" className={inputCls} value={form.to} onChange={(e) => set({ to: e.target.value })} />
                </Field>
              </>
            )}
            {has("asOf") && (
              <Field label="As on">
                <input type="date" className={inputCls} value={form.asOf} onChange={(e) => set({ asOf: e.target.value })} />
              </Field>
            )}
            {has("ledger") && (
              <Field label={key === "cash-book" ? "Cash ledger" : "Bank ledger"}>
                <select className={inputCls} value={form.accountId} onChange={(e) => set({ accountId: e.target.value })}>
                  <option value="">All {key === "cash-book" ? "cash" : "bank"} ledgers</option>
                  {bookLedgers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} · {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {has("compareAsOf") && (
              <Field label="Compare with (optional)">
                <input
                  type="date"
                  className={inputCls}
                  value={form.compareAsOf}
                  onChange={(e) => set({ compareAsOf: e.target.value })}
                />
              </Field>
            )}
            {has("tbPeriod") && (
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  <input type="checkbox" checked={form.withTbPeriod} onChange={(e) => set({ withTbPeriod: e.target.checked })} />
                  Show opening and period movement
                </label>
                {form.withTbPeriod && (
                  <input
                    type="date"
                    aria-label="Period from"
                    className={inputCls}
                    value={form.tbFrom}
                    onChange={(e) => set({ tbFrom: e.target.value })}
                  />
                )}
              </div>
            )}
          </div>

          {has("range") && (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="text-zinc-500 self-center mr-1">Quick:</span>
              <QuickBtn onClick={() => set({ from: monthStart(today), to: today })}>This month</QuickBtn>
              <QuickBtn
                onClick={() => {
                  const end = addDays(monthStart(today), -1);
                  set({ from: monthStart(end), to: end });
                }}
              >
                Last month
              </QuickBtn>
              <QuickBtn onClick={() => set({ from: start, to: today })}>This financial year</QuickBtn>
            </div>
          )}

          {has("compareRange") && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <Field label="Compare from (optional)">
                <input type="date" className={inputCls} value={form.compareFrom} onChange={(e) => set({ compareFrom: e.target.value })} />
              </Field>
              <Field label="Compare to">
                <input type="date" className={inputCls} value={form.compareTo} onChange={(e) => set({ compareTo: e.target.value })} />
              </Field>
              <div className="flex gap-1.5 pb-0.5">
                <QuickBtn onClick={pickPrevFy}>Same period last year</QuickBtn>
                {(form.compareFrom || form.compareTo) && (
                  <QuickBtn onClick={() => set({ compareFrom: "", compareTo: "" })}>Clear</QuickBtn>
                )}
              </div>
            </div>
          )}

          {has("ledgers") && (
            <LedgerPicker
              ledgers={ledgers}
              selected={form.accountIds}
              onChange={(accountIds) => set({ accountIds })}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-[11px] text-zinc-500">
              {"problem" in built ? <span className="text-amber-700 dark:text-amber-400">{built.problem}</span> : "Only posted entries are included."}
            </div>
            <Button type="submit" loading={loading} disabled={!query}>
              {result && !stale ? "Refresh report" : "Show report"}
            </Button>
          </div>
        </form>
      </Card>

      <ErrorBanner message={error} />

      {result && (
        <div className={`space-y-3 transition-opacity ${stale ? "opacity-50" : ""}`}>
          {stale && (
            <div className="text-[11px] text-amber-700 dark:text-amber-400">
              The filters have changed — press <strong>Show report</strong> to update.
            </div>
          )}
          <DocView
            doc={result.doc}
            actions={
              perms.canExport ? (
                <ExportButtons
                  url={`/api/admin/reports/${result.query}`}
                  disabled={stale}
                  onError={(e) => toastError(toast, e)}
                  onDone={(n) => toast.success(`Downloaded ${n}`)}
                />
              ) : null
            }
          />
        </div>
      )}
    </div>
  );
}

function QuickBtn({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="px-2 py-1 rounded-md bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium cursor-pointer"
    >
      {children}
    </button>
  );
}

function LedgerPicker({
  ledgers,
  selected,
  onChange,
}: {
  ledgers: ReportsContext["ledgers"];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [q, setQ] = useState("");
  const chosen = new Set(selected);
  const term = q.trim().toLowerCase();
  const matches = term
    ? ledgers.filter((l) => !chosen.has(l.id) && `${l.code} ${l.name}`.toLowerCase().includes(term)).slice(0, 8)
    : [];
  return (
    <div className="space-y-2">
      <Field label="Ledgers" hint="Leave empty for every ledger with activity (a long period may be cut short — pick ledgers to narrow it).">
        <input
          className={inputCls}
          placeholder="Search a ledger by code or name to add it"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </Field>
      {matches.length > 0 && (
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 max-h-56 overflow-y-auto">
          {matches.map((l) => (
            <button
              type="button"
              key={l.id}
              onClick={() => {
                onChange([...selected, l.id]);
                setQ("");
              }}
              className="w-full text-left px-3 py-2 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer"
            >
              <span className="font-mono text-zinc-500">{l.code}</span> {l.name}
            </button>
          ))}
        </div>
      )}
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((id) => {
            const l = ledgers.find((x) => x.id === id);
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-[11px]"
              >
                {l ? `${l.code} ${l.name}` : id}
                <button
                  type="button"
                  aria-label={`Remove ${l?.name ?? "ledger"}`}
                  onClick={() => onChange(selected.filter((x) => x !== id))}
                  className="p-0.5 rounded hover:bg-emerald-100 dark:hover:bg-emerald-900 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            );
          })}
          <button type="button" onClick={() => onChange([])} className="text-[11px] text-zinc-500 hover:text-zinc-800 underline cursor-pointer">
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}

/** Draws a report document: the same sections, columns, rows and notes as the exported files. */
export function DocView({ doc, actions }: { doc: ReportDoc; actions?: React.ReactNode }) {
  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-zinc-950 dark:text-white">{doc.title}</h2>
          <div className="text-xs text-zinc-500 mt-0.5">{doc.period}</div>
          {doc.filters.map((f) => (
            <div key={f.label} className="text-[11px] text-zinc-500">
              {f.label}: {f.value}
            </div>
          ))}
        </div>
        {actions}
      </div>
      {doc.sections.map((s, i) => (
        <DocTable key={i} section={s} />
      ))}
      {doc.notes.length > 0 && (
        <ul className="space-y-1">
          {doc.notes.map((n, i) => (
            <li
              key={i}
              className={`text-[11px] ${/^WARNING/.test(n) ? "text-red-600 dark:text-red-400 font-semibold" : "text-zinc-500 italic"}`}
            >
              {n}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const isNumCol = (t?: string) => t === "money" || t === "number";

function cellText(c: DocColumn, v: DocRow["cells"][string]) {
  return c.type === "money" ? fmtMoney(v as string) : c.type === "date" ? fmtDmy(v as string) : v === null || v === undefined ? "" : String(v);
}

/** Row look, as in Tally: groups bold, ledgers lighter and indented, totals on a band between rules. */
function rowCls(r: DocRow | null, grand = false) {
  if (grand) return "bg-emerald-50 dark:bg-emerald-950/40 font-bold text-zinc-950 dark:text-white";
  if (!r) return "";
  if (r.style === "total") return "bg-zinc-50 dark:bg-zinc-900/70 font-semibold text-zinc-950 dark:text-white";
  if (r.style === "heading") return "font-semibold text-zinc-900 dark:text-zinc-100";
  if (r.style === "muted") return "text-zinc-500 italic";
  return r.indent ? "text-zinc-600 dark:text-zinc-400" : "text-zinc-800 dark:text-zinc-200";
}

const thBase =
  "px-3 py-2 text-[10px] font-mono uppercase tracking-wider text-zinc-600 dark:text-zinc-400 bg-zinc-100 dark:bg-zinc-900 border-b-2 border-zinc-300 dark:border-zinc-700 whitespace-nowrap";

/** The cells of one row (or one side of a row); `r` null is a blank line on the shorter side. */
function Cells({ columns, r, grand, edge }: { columns: DocColumn[]; r: DocRow | null; grand?: boolean; edge?: boolean }) {
  const look = rowCls(r, grand);
  const rule = grand || r?.style === "total" ? "border-y border-zinc-400 dark:border-zinc-600" : "border-b border-zinc-100 dark:border-zinc-800/70";
  return (
    <>
      {columns.map((c, ci) => {
        const v = r ? r.cells[c.key] : null;
        const money = c.type === "money";
        return (
          <td
            key={c.key}
            style={ci === 0 && r?.indent ? { paddingLeft: `${0.75 + r.indent * 1.1}rem` } : undefined}
            className={`px-3 py-1.5 ${look} ${rule} ${edge && ci === columns.length - 1 ? "border-r-2 border-r-zinc-300 dark:border-r-zinc-700" : ""} ${
              isNumCol(c.type)
                ? `text-right font-mono tabular-nums whitespace-nowrap ${
                    money && isNegative(v as string)
                      ? "text-red-600 dark:text-red-400"
                      : money && r && !grand && r.style !== "total" && isZero(v as string) && v !== null && v !== undefined && v !== ""
                        ? "text-zinc-400 dark:text-zinc-600"
                        : ""
                  }`
                : c.type === "date"
                  ? "whitespace-nowrap"
                  : ""
            }`}
          >
            {r ? cellText(c, v) : "\u00a0"}
          </td>
        );
      })}
    </>
  );
}

function DocTable({ section }: { section: DocSection }) {
  if (section.sides) return <TDocTable section={section} sides={section.sides} />;
  return (
    <section className="space-y-2">
      {section.title && <h3 className="text-xs font-bold text-zinc-800 dark:text-zinc-200">{section.title}</h3>}
      <div className="overflow-x-auto rounded-xl border border-zinc-300 dark:border-zinc-700">
        <table className="w-full text-xs">
          <thead>
            <tr>
              {section.columns.map((c) => (
                <th key={c.key} className={`${thBase} ${isNumCol(c.type) ? "text-right" : "text-left"}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.length === 0 && (
              <tr>
                <td colSpan={section.columns.length} className="px-3 py-4 text-center text-zinc-400 italic">
                  No entries
                </td>
              </tr>
            )}
            {section.rows.map((r, ri) => (
              <tr key={ri}>
                <Cells columns={section.columns} r={r} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Two-sided statement in the Tally horizontal form: left and right side by side, the shorter side
 * padded with blank lines so both grand totals sit on the same line at the bottom.
 */
function TDocTable({ section, sides }: { section: DocSection; sides: [DocSide, DocSide] }) {
  const [l, r] = sides;
  const n = Math.max(l.rows.length, r.rows.length);
  const head = (cols: DocColumn[], edge?: boolean) =>
    cols.map((c, ci) => (
      <th
        key={c.key}
        className={`${thBase} ${isNumCol(c.type) ? "text-right" : "text-left"} ${ci === 0 ? "!text-[11px] !text-zinc-900 dark:!text-zinc-100 font-bold" : ""} ${
          edge && ci === cols.length - 1 ? "border-r-2 border-r-zinc-300 dark:border-r-zinc-700" : ""
        }`}
      >
        {c.label}
      </th>
    ));
  return (
    <section className="space-y-2">
      {section.title && <h3 className="text-xs font-bold text-zinc-800 dark:text-zinc-200">{section.title}</h3>}
      <div className="overflow-x-auto rounded-xl border border-zinc-300 dark:border-zinc-700">
        <table className="w-full min-w-[720px] text-xs">
          <thead>
            <tr>
              {head(l.columns, true)}
              {head(r.columns)}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: n }, (_, i) => (
              <tr key={i}>
                <Cells columns={l.columns} r={l.rows[i] ?? null} edge />
                <Cells columns={r.columns} r={r.rows[i] ?? null} />
              </tr>
            ))}
            <tr>
              <Cells columns={l.columns} r={l.total} grand edge />
              <Cells columns={r.columns} r={r.total} grand />
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
