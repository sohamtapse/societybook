"use client";

import { useState } from "react";
import { AlertTriangle, Download, FileUp, ListChecks, Trash2, Upload } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  TableWrap,
  inputCls,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { call, cleanAmount, errMsg, useLoad } from "@/components/collections/shared";
import { useToast, toastError } from "@/components/ui/toast";
import { ReasonModal } from "@/components/admin/expenses/dialogs";
import { downloadFile, fmtDmy, fmtMoney } from "./shared";
import type { BankCtx } from "./BankPanel";
import type { ColumnMapping, StatementImport, StatementPreview } from "./bank-types";

const MAX_BYTES = 5 * 1024 * 1024;

export function BankStatements(ctx: BankCtx) {
  const { ledger, perms, today, goTo, refreshLedgers } = ctx;
  const toast = useToast();
  const { data, error, reload } = useLoad<{ imports: StatementImport[] }>(
    `/api/admin/bank-reconciliation/imports?accountId=${ledger.id}`
  );
  const [importing, setImporting] = useState(false);
  const [discarding, setDiscarding] = useState<StatementImport | null>(null);

  const canImport = perms.canReconcile && ledger.isActive;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Upload the bank statement for <strong className="text-zinc-800 dark:text-zinc-200">{ledger.name}</strong> as CSV or
          Excel, exactly as downloaded from net banking. The file is kept as evidence. Importing never creates an
          accounting entry — it only suggests matches for you to review.
        </p>
        {canImport && (
          <Button onClick={() => setImporting(true)}>
            <FileUp className="w-3.5 h-3.5" /> Import statement
          </Button>
        )}
      </div>

      {!data ? (
        <Loading error={error} />
      ) : data.imports.length === 0 ? (
        <EmptyState
          icon={<FileUp className="w-8 h-8" />}
          title="No statements imported yet"
          hint={canImport ? "Import the first bank statement to start reconciling." : undefined}
        />
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block">
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Period</th>
                  <th className={thCls}>File</th>
                  <th className={`${thCls} text-right`}>Opening</th>
                  <th className={`${thCls} text-right`}>Closing</th>
                  <th className={thCls}>Rows</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody>
                {data.imports.map((i) => (
                  <tr key={i.id} className={i.status !== "active" ? "opacity-60" : ""}>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {fmtDmy(i.fromDate)} – {fmtDmy(i.toDate)}
                    </td>
                    <td className={tdCls}>
                      <div className="font-medium break-all">{i.fileName}</div>
                      <div className="text-[10px] text-zinc-500">
                        {i.importedBy ?? "—"} · {new Date(i.importedAt).toLocaleDateString("en-IN")}
                      </div>
                    </td>
                    <td className={`${tdCls} ${numCls}`}>{i.openingBalance ? fmtMoney(i.openingBalance) : "—"}</td>
                    <td className={`${tdCls} ${numCls}`}>{i.closingBalance ? fmtMoney(i.closingBalance) : "—"}</td>
                    <td className={tdCls}>
                      <RowCounts i={i} />
                    </td>
                    <td className={tdCls}>
                      <ImportStatus i={i} />
                    </td>
                    <td className={`${tdCls} whitespace-nowrap text-right`}>
                      <ImportActions
                        i={i}
                        canDiscard={perms.canReconcile}
                        onReview={() => goTo("review", i.id)}
                        onDiscard={() => setDiscarding(i)}
                        onError={(e) => toastError(toast, e)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </div>
          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {data.imports.map((i) => (
              <Card key={i.id} className={`p-4 space-y-2 ${i.status !== "active" ? "opacity-60" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold">
                      {fmtDmy(i.fromDate)} – {fmtDmy(i.toDate)}
                    </div>
                    <div className="text-[11px] text-zinc-500 break-all">{i.fileName}</div>
                  </div>
                  <ImportStatus i={i} />
                </div>
                <div className="text-[11px] text-zinc-600 dark:text-zinc-400">
                  Opening {i.openingBalance ? fmtMoney(i.openingBalance) : "—"} · Closing{" "}
                  {i.closingBalance ? fmtMoney(i.closingBalance) : "—"}
                </div>
                <RowCounts i={i} />
                <ImportActions
                  i={i}
                  canDiscard={perms.canReconcile}
                  onReview={() => goTo("review", i.id)}
                  onDiscard={() => setDiscarding(i)}
                  onError={(e) => toastError(toast, e)}
                />
              </Card>
            ))}
          </div>
        </>
      )}

      {importing && (
        <ImportModal
          ctx={ctx}
          onClose={() => setImporting(false)}
          onImported={(id) => {
            setImporting(false);
            reload();
            refreshLedgers();
            goTo("review", id);
          }}
        />
      )}
      {discarding && (
        <ReasonModal
          title="Discard statement import"
          icon={<Trash2 className="w-5 h-5 text-red-600" />}
          intro={
            <>
              <strong>{discarding.fileName}</strong> ({fmtDmy(discarding.fromDate)} – {fmtDmy(discarding.toDate)}) will no
              longer be used, and any matches made on its rows are released. The file and its rows stay on record for the
              audit trail. Not possible once part of it is in an approved reconciliation.
            </>
          }
          confirmLabel="Discard import"
          today={today}
          onClose={() => setDiscarding(null)}
          onSubmit={async (reason) => {
            await call(`/api/admin/bank-reconciliation/imports/${discarding.id}/discard`, { body: { reason } });
            toast.success("Statement import discarded");
            setDiscarding(null);
            reload();
            refreshLedgers();
          }}
        />
      )}
    </div>
  );
}

function RowCounts({ i }: { i: StatementImport }) {
  return (
    <div className="flex flex-wrap gap-1">
      <Badge>{i.rowCount} rows</Badge>
      {i.matched > 0 && <Badge tone="emerald">{i.matched} matched</Badge>}
      {i.toReview > 0 && <Badge tone="amber">{i.toReview} to review</Badge>}
      {i.unmatched > 0 && <Badge tone="red">{i.unmatched} unmatched</Badge>}
      {i.ignored > 0 && <Badge>{i.ignored} excluded</Badge>}
    </div>
  );
}

function ImportStatus({ i }: { i: StatementImport }) {
  if (i.status === "active") return <Badge tone="emerald">active</Badge>;
  return (
    <span title={i.discardReason ?? undefined}>
      <Badge tone="red">discarded</Badge>
      {i.discardReason && <div className="text-[10px] text-zinc-500 mt-0.5 max-w-48">{i.discardReason}</div>}
    </span>
  );
}

function ImportActions({
  i,
  canDiscard,
  onReview,
  onDiscard,
  onError,
}: {
  i: StatementImport;
  canDiscard: boolean;
  onReview: () => void;
  onDiscard: () => void;
  onError: (e: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="inline-flex flex-wrap gap-1">
      <Button variant="ghost" onClick={onReview} aria-label={`Review rows of ${i.fileName}`}>
        <ListChecks className="w-3.5 h-3.5" /> Rows
      </Button>
      <Button
        variant="ghost"
        loading={busy}
        aria-label={`Download ${i.fileName}`}
        onClick={async () => {
          setBusy(true);
          try {
            await downloadFile(`/api/admin/bank-reconciliation/imports/${i.id}/file`);
          } catch (e) {
            onError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        {!busy && <Download className="w-3.5 h-3.5" />} File
      </Button>
      {canDiscard && i.status === "active" && (
        <Button variant="ghost" onClick={onDiscard} className="text-red-600 hover:text-red-700" aria-label={`Discard ${i.fileName}`}>
          <Trash2 className="w-3.5 h-3.5" /> Discard
        </Button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ import: upload → check → import

const FIELDS: Array<{ key: keyof ColumnMapping; label: string; required?: boolean }> = [
  { key: "date", label: "Date", required: true },
  { key: "description", label: "Description / narration", required: true },
  { key: "reference", label: "Reference / cheque no." },
  { key: "debit", label: "Withdrawal (debit)" },
  { key: "credit", label: "Deposit (credit)" },
  { key: "amount", label: "Single amount column" },
  { key: "drCr", label: "Dr / Cr indicator" },
  { key: "balance", label: "Balance" },
];

function ImportModal({
  ctx,
  onClose,
  onImported,
}: {
  ctx: BankCtx;
  onClose: () => void;
  onImported: (importId: string) => void;
}) {
  const { ledger } = ctx;
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [opening, setOpening] = useState("");
  const [notes, setNotes] = useState("");
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  /** The preview and the exact inputs it was made with: import only what was checked. */
  const [checked, setChecked] = useState<{ preview: StatementPreview; mapping: ColumnMapping | null; opening: string } | null>(null);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMapping, setShowMapping] = useState(false);

  const openingClean = opening.trim() === "" ? "" : cleanSigned(opening);
  const openingBad = opening.trim() !== "" && openingClean === null;
  const upToDate = !!checked && checked.mapping === mapping && checked.opening === (openingClean ?? "");

  function formData(preview: boolean) {
    const fd = new FormData();
    fd.set("file", file!);
    fd.set("accountId", ledger.id);
    if (openingClean) fd.set("openingBalance", openingClean);
    // Columns marked "not in file" are left out (the server would read a null as column A).
    if (mapping) {
      fd.set("mapping", JSON.stringify(Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== null && v !== undefined))));
    }
    if (notes.trim()) fd.set("notes", notes.trim());
    if (preview) fd.set("preview", "1");
    return fd;
  }

  async function check() {
    if (!file || openingBad) return;
    setBusy("check");
    setError(null);
    try {
      const res = await call<{ preview: StatementPreview }>("/api/admin/bank-reconciliation/imports", { form: formData(true) });
      setChecked({ preview: res.preview, mapping, opening: openingClean ?? "" });
      if (!res.preview.mapping) setShowMapping(true);
    } catch (e) {
      setError(errMsg(e));
      setChecked(null);
    } finally {
      setBusy(null);
    }
  }

  async function doImport() {
    if (!file || !checked?.preview.canImport || !upToDate) return;
    setBusy("import");
    setError(null);
    try {
      const res = await call<{
        import: { id: string };
        warnings: string[];
        matching: { suggested: number; ambiguous: number; unmatched: number };
      }>("/api/admin/bank-reconciliation/imports", { form: formData(false) });
      const m = res.matching;
      toast.success(
        `Imported ${checked.preview.rows.length} rows: ${m.suggested} suggested, ${m.ambiguous} with several candidates, ${m.unmatched} unmatched`
      );
      onImported(res.import.id);
    } catch (e) {
      setError(errMsg(e));
      setBusy(null);
    }
  }

  const p = checked?.preview;
  const headers = p?.headers ?? [];
  const effective = mapping ?? p?.mapping ?? null;

  return (
    <Modal title={`Import statement · ${ledger.name}`} icon={<Upload className="w-5 h-5" />} onClose={busy ? () => {} : onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label="Statement file" hint="CSV, XLSX or XLS, under 5 MB, up to 5,000 rows.">
            <input
              type="file"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className={inputCls}
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setError(null);
                setChecked(null);
                setMapping(null);
                setShowMapping(false);
                if (f && f.size > MAX_BYTES) {
                  setError("The statement file must be under 5 MB");
                  setFile(null);
                  e.target.value = "";
                  return;
                }
                setFile(f);
              }}
            />
          </Field>
          <Field label="Opening balance (optional)" hint="Only needed if the file has no balance column.">
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="e.g. 125000.00"
              value={opening}
              onChange={(e) => setOpening(e.target.value)}
            />
            {openingBad && <span className="block text-[11px] text-red-600 mt-1">Enter an amount like 125000.50</span>}
          </Field>
          <Field label="Notes (optional)">
            <input className={inputCls} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={check} loading={busy === "check"} disabled={!file || openingBad || !!busy}>
            {checked ? "Check again" : "Check file"}
          </Button>
          {p && (
            <Button variant="ghost" onClick={() => setShowMapping((s) => !s)}>
              {showMapping ? "Hide column mapping" : "Adjust column mapping"}
            </Button>
          )}
        </div>

        <ErrorBanner message={error} />

        {p && showMapping && (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-3">
            <div className="text-xs text-zinc-600 dark:text-zinc-400">
              {p.mapping
                ? "Columns were detected automatically. Change them if something is read wrongly, then check again."
                : "The columns could not be detected. Tell us which row holds the headings and which column is which, then check again."}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
              <Field label="Heading row number">
                <input
                  type="number"
                  min={1}
                  className={inputCls}
                  value={(effective?.headerRow ?? 0) + 1}
                  onChange={(e) => {
                    const n = Math.max(1, Math.floor(Number(e.target.value) || 1));
                    setMapping({ ...(effective ?? { date: 0, description: 1 }), headerRow: n - 1 });
                  }}
                />
              </Field>
              <Field label="Date format">
                <select
                  className={inputCls}
                  value={effective?.dateOrder ?? "dmy"}
                  onChange={(e) =>
                    setMapping({
                      ...(effective ?? { headerRow: 0, date: 0, description: 1 }),
                      dateOrder: e.target.value as ColumnMapping["dateOrder"],
                    })
                  }
                >
                  <option value="dmy">DD/MM/YYYY</option>
                  <option value="mdy">MM/DD/YYYY</option>
                  <option value="ymd">YYYY-MM-DD</option>
                </select>
              </Field>
              {FIELDS.map((f) => {
                const v = effective?.[f.key];
                return (
                  <Field key={f.key} label={f.label + (f.required ? " *" : "")}>
                    <select
                      className={inputCls}
                      value={v === null || v === undefined ? "" : String(v)}
                      onChange={(e) => {
                        const n = e.target.value === "" ? null : Number(e.target.value);
                        const base = effective ?? { headerRow: 0, date: 0, description: 1 };
                        if (f.required && n === null) return;
                        setMapping({ ...base, [f.key]: n });
                      }}
                    >
                      {!f.required && <option value="">— not in file —</option>}
                      {headers.map((h, i) => (
                        <option key={i} value={i}>
                          {colName(i)}: {h || "(blank)"}
                        </option>
                      ))}
                      {headers.length === 0 &&
                        Array.from({ length: 12 }, (_, i) => (
                          <option key={i} value={i}>
                            Column {colName(i)}
                          </option>
                        ))}
                    </select>
                  </Field>
                );
              })}
            </div>
            <div className="text-[11px] text-zinc-500">
              Use either Withdrawal + Deposit columns, or a single amount column (negative = withdrawal, or with a Dr / Cr
              column).
            </div>
          </div>
        )}

        {p && (
          <div className={`space-y-3 ${upToDate ? "" : "opacity-60"}`}>
            {!upToDate && (
              <div className="text-[11px] text-amber-700 dark:text-amber-400">
                You changed the mapping or opening balance — press <strong>Check again</strong> before importing.
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <Summary k="Period" v={p.fromDate && p.toDate ? `${fmtDmy(p.fromDate)} – ${fmtDmy(p.toDate)}` : "—"} />
              <Summary k="Rows" v={String(p.rows.length)} />
              <Summary k="Opening balance" v={p.opening !== null ? fmtMoney(p.opening) : "not given"} />
              <Summary k="Closing balance" v={p.closing !== null ? fmtMoney(p.closing) : "—"} />
              <Summary k="Total withdrawals" v={fmtMoney(p.totalDebit)} />
              <Summary k="Total deposits" v={fmtMoney(p.totalCredit)} />
              <Summary k="File type" v={p.kind.toUpperCase()} />
            </div>

            {p.errors.length > 0 && (
              <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 space-y-1">
                <div className="text-xs font-semibold text-red-700 dark:text-red-400">
                  {p.errors.length} problem{p.errors.length === 1 ? "" : "s"} must be fixed before importing
                </div>
                <ul className="text-[11px] text-red-700 dark:text-red-400 list-disc pl-4 max-h-40 overflow-y-auto">
                  {p.errors.slice(0, 50).map((e, i) => (
                    <li key={i}>
                      {e.row !== null && <strong>Row {e.row}: </strong>}
                      {e.message}
                    </li>
                  ))}
                  {p.errors.length > 50 && <li>…and {p.errors.length - 50} more</li>}
                </ul>
              </div>
            )}
            {p.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3">
                <ul className="text-[11px] text-amber-800 dark:text-amber-300 space-y-1">
                  {p.warnings.map((w, i) => (
                    <li key={i} className="flex gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {w}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {p.rows.length > 0 && (
              <div>
                <div className="text-[11px] text-zinc-500 mb-1">
                  {p.rows.length > 15 ? `First 15 of ${p.rows.length} rows` : "Rows read from the file"} — check that dates
                  and amounts are right:
                </div>
                <TableWrap>
                  <thead>
                    <tr>
                      <th className={thCls}>#</th>
                      <th className={thCls}>Date</th>
                      <th className={thCls}>Description</th>
                      <th className={thCls}>Ref</th>
                      <th className={`${thCls} text-right`}>Withdrawal</th>
                      <th className={`${thCls} text-right`}>Deposit</th>
                      <th className={`${thCls} text-right`}>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.rows.slice(0, 15).map((r) => (
                      <tr key={r.rowNumber}>
                        <td className={`${tdCls} text-zinc-400`}>{r.rowNumber}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>{fmtDmy(r.date)}</td>
                        <td className={tdCls}>{r.description}</td>
                        <td className={`${tdCls} font-mono text-[11px]`}>{r.reference ?? ""}</td>
                        <td className={`${tdCls} ${numCls}`}>{r.debit !== "0.00" ? fmtMoney(r.debit) : ""}</td>
                        <td className={`${tdCls} ${numCls}`}>{r.credit !== "0.00" ? fmtMoney(r.credit) : ""}</td>
                        <td className={`${tdCls} ${numCls}`}>{r.balance !== null ? fmtMoney(r.balance) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800 pt-3">
          <Button variant="ghost" onClick={onClose} disabled={!!busy}>
            Cancel
          </Button>
          <Button onClick={doImport} loading={busy === "import"} disabled={!p?.canImport || !upToDate || !!busy}>
            {p?.canImport ? `Import ${p.rows.length} rows` : "Import"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Summary({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-zinc-500">{k}</div>
      <div className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">{v}</div>
    </div>
  );
}

/** A, B, …, Z, AA — spreadsheet column names for the mapping picker. */
function colName(i: number): string {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** An opening balance may be negative (overdraft): "-1,234.5" -> "-1234.50"; null if invalid. */
function cleanSigned(v: string): string | null {
  const s = v.trim().replace(/,/g, "");
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  if (/^0+(\.0{1,2})?$/.test(body)) return "0.00";
  const c = cleanAmount(body);
  return c === null ? null : neg ? `-${c}` : c;
}
