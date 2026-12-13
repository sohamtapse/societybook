"use client";

import { useMemo, useRef, useState } from "react";
import {
  Ban,
  CheckCircle2,
  FileText,
  Paperclip,
  Pencil,
  Plus,
  Send,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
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
import { KeyValue, call, cleanAmount, errMsg, fmtDate, inr, newIdempotencyKey, useLoad } from "@/components/collections/shared";
import { toastError, useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import type { BillsFilter, ExpensesContext } from "./ExpensesClient";
import { ReasonModal } from "./dialogs";
import {
  BILL_STATUS,
  BILL_TYPE_LABEL,
  PAY_MODES,
  PAY_MODE_LABEL,
  accountLabel,
  fileSize,
  type BillDetail,
  type BillRow,
  type BillStatus,
  type BillType,
  type PayMode,
  type VendorRow,
} from "./types";

const STATUS_FILTERS: Array<{ id: "" | BillStatus | "open"; label: string }> = [
  { id: "", label: "All" },
  { id: "draft", label: "Drafts" },
  { id: "pending_approval", label: "Awaiting approval" },
  { id: "open", label: "Unpaid" },
  { id: "paid", label: "Paid" },
  { id: "rejected", label: "Rejected" },
  { id: "cancelled", label: "Cancelled" },
];

export function BillStatusBadge({ status }: { status: BillStatus }) {
  const s = BILL_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function BillsPanel(ctx: ExpensesContext & { initialFilter: BillsFilter }) {
  const { perms, initialFilter } = ctx;
  const [status, setStatus] = useState<string>(initialFilter.status === "approved" ? "open" : initialFilter.status ?? "");
  const [vendorId, setVendorId] = useState(initialFilter.vendorId ?? "");
  const [billType, setBillType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const qs = new URLSearchParams({ limit: "500" });
  if (status === "open") qs.set("open", "1");
  else if (status) qs.set("status", status);
  if (vendorId) qs.set("vendorId", vendorId);
  if (billType) qs.set("billType", billType);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const rangeOk = !from || !to || from <= to;
  const list = useLoad<{ bills: BillRow[] }>(rangeOk ? `/api/admin/expenses/bills?${qs}` : null);
  const vendors = useLoad<{ vendors: VendorRow[] }>("/api/admin/expenses/vendors?includeInactive=1");

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = list.data?.bills ?? [];
    if (!q) return all;
    return all.filter((b) =>
      [b.referenceNumber, b.billNumber, b.vendorName, b.description, b.accountName]
        .filter(Boolean)
        .some((x) => String(x).toLowerCase().includes(q))
    );
  }, [list.data, search]);
  const total = rows.reduce((s, b) => s + Number(b.totalAmount), 0);
  const unpaid = rows.reduce((s, b) => s + Number(b.outstanding), 0);

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setStatus(f.id)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer border ${
                status === f.id
                  ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white"
                  : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
            >
              {f.label}
            </button>
          ))}
          {perms.canCreate && (
            <Button className="ml-auto" onClick={() => setCreating(true)}>
              <Plus className="w-3.5 h-3.5" /> New bill / expense
            </Button>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <Field label="Vendor">
            <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className={inputCls}>
              <option value="">All vendors</option>
              {vendors.data?.vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Type">
            <select value={billType} onChange={(e) => setBillType(e.target.value)} className={inputCls}>
              <option value="">Both</option>
              <option value="vendor_bill">Vendor bills (pay later)</option>
              <option value="direct_expense">Paid expenses</option>
            </select>
          </Field>
          <Field label="Bill date from">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
          </Field>
          <Field label="to">
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Search">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ref, invoice no, vendor…"
              className={inputCls}
            />
          </Field>
        </div>
        {!rangeOk && <p className="text-xs text-red-600">The start date must be on or before the end date.</p>}
      </Card>

      {!list.data ? (
        rangeOk && <Loading error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<FileText className="w-8 h-8" />}
          title="No bills match"
          hint={perms.canCreate ? "Use “New bill / expense” to enter a vendor invoice or an expense already paid." : undefined}
        />
      ) : (
        <>
          <div className="text-[11px] text-zinc-500 flex flex-wrap gap-x-4">
            <span>
              {rows.length} bill{rows.length === 1 ? "" : "s"} · total <strong className="font-mono">{inr(total.toFixed(2))}</strong>
            </span>
            {unpaid > 0 && (
              <span>
                unpaid <strong className="font-mono text-red-600 dark:text-red-400">{inr(unpaid.toFixed(2))}</strong>
              </span>
            )}
            {list.data.bills.length >= 500 && <span className="text-amber-600">Showing the latest 500 — narrow the filters to see older bills.</span>}
          </div>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Ref</th>
                <th className={thCls}>Date</th>
                <th className={thCls}>Vendor / payee</th>
                <th className={thCls}>Category</th>
                <th className={thCls}>Status</th>
                <th className={`${thCls} text-right`}>Total</th>
                <th className={`${thCls} text-right`}>Unpaid</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const overdue =
                  b.dueDate && b.dueDate < ctx.today && Number(b.outstanding) > 0 && ["approved", "partially_paid"].includes(b.status);
                return (
                  <tr
                    key={b.id}
                    onClick={() => setOpenId(b.id)}
                    className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900"
                  >
                    <td className={`${tdCls} font-mono text-[11px]`}>
                      {b.referenceNumber ?? <span className="text-zinc-400">not posted</span>}
                      {b.billNumber && <div className="text-zinc-400">inv {b.billNumber}</div>}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(b.billDate)}</td>
                    <td className={tdCls}>
                      <div className="font-semibold">{b.vendorName ?? "—"}</div>
                      <div className="text-[11px] text-zinc-400">{BILL_TYPE_LABEL[b.billType]}</div>
                    </td>
                    <td className={tdCls}>
                      {b.accountName}
                      {b.fundName && <div className="text-[11px] text-violet-600">Fund: {b.fundName}</div>}
                    </td>
                    <td className={tdCls}>
                      <BillStatusBadge status={b.status} />
                      {overdue && (
                        <div className="text-[10px] text-red-600 mt-0.5 font-semibold">Overdue since {fmtDate(b.dueDate!)}</div>
                      )}
                    </td>
                    <td className={`${tdCls} ${numCls}`}>{inr(b.totalAmount)}</td>
                    <td className={`${tdCls} ${numCls} ${Number(b.outstanding) > 0 ? "font-semibold" : "text-zinc-400"}`}>
                      {["approved", "partially_paid"].includes(b.status) ? inr(b.outstanding) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        </>
      )}

      {creating && (
        <BillFormModal
          ctx={ctx}
          vendors={vendors.data?.vendors ?? []}
          onClose={() => setCreating(false)}
          onSaved={(bill) => {
            setCreating(false);
            list.reload();
            setOpenId(bill.id);
          }}
        />
      )}
      {openId && (
        <BillDetailModal
          ctx={ctx}
          billId={openId}
          vendors={vendors.data?.vendors ?? []}
          onClose={() => setOpenId(null)}
          onChanged={list.reload}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ create / edit

export function BillFormModal({
  ctx,
  vendors,
  existing,
  presetVendorId,
  onClose,
  onSaved,
}: {
  ctx: ExpensesContext;
  vendors: VendorRow[];
  existing?: BillRow;
  presetVendorId?: string;
  onClose: () => void;
  onSaved: (bill: BillRow) => void;
}) {
  const toast = useToast();
  const { expenseAccounts, paidFromAccounts, funds, today } = ctx;
  const [billType, setBillType] = useState<BillType>(existing?.billType ?? "vendor_bill");
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? presetVendorId ?? "");
  const [billNumber, setBillNumber] = useState(existing?.billNumber ?? "");
  const [billDate, setBillDate] = useState(existing?.billDate ?? today);
  const [dueDate, setDueDate] = useState(existing?.dueDate ?? "");
  const [accountId, setAccountId] = useState(
    existing?.expenseAccountId ?? vendors.find((v) => v.id === presetVendorId)?.defaultAccountId ?? ""
  );
  const [fundId, setFundId] = useState(existing?.fundId ?? "");
  const [amount, setAmount] = useState(existing?.amount ?? "");
  const [tax, setTax] = useState(existing && Number(existing.taxAmount) > 0 ? existing.taxAmount : "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [payMode, setPayMode] = useState<PayMode>(existing?.paymentMode ?? "bank_transfer");
  const [paidFrom, setPaidFrom] = useState(existing?.paidFromAccountId ?? "");
  const [payRef, setPayRef] = useState(existing?.paymentReference ?? "");
  const [busy, setBusy] = useState<"draft" | "submit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One key per form: a double-click or network retry cannot create the bill twice.
  const [idemKey] = useState(() => newIdempotencyKey("bill"));

  const activeVendors = vendors.filter((v) => v.isActive || v.id === vendorId);
  const account = expenseAccounts.find((a) => a.id === accountId);
  // A fund ledger that is a liability/equity can only be charged against the fund it controls.
  const fundChoices = account?.requiresFund
    ? funds.filter(
        (f) =>
          (f.isActive || f.id === fundId) &&
          (account.accountType === "liability" || account.accountType === "equity" ? f.controlAccountId === account.id : true)
      )
    : [];
  const amt = cleanAmount(amount);
  const taxAmt = tax.trim() === "" ? "0.00" : cleanAmount(tax) ?? (/^0+(\.0{1,2})?$/.test(tax.trim()) ? "0.00" : null);
  const totalNum = amt && taxAmt ? Number(amt) + Number(taxAmt) : null;

  const problems: string[] = [];
  if (billType === "vendor_bill" && !vendorId) problems.push("Choose the vendor.");
  if (!accountId) problems.push("Choose the expense category.");
  if (account?.requiresFund && !fundId) problems.push("Choose the fund this is charged to.");
  if (!amt) problems.push("Enter the amount (more than 0, up to 2 decimals).");
  if (taxAmt === null) problems.push("Tax must be a valid amount.");
  if (!billDate || billDate > today) problems.push("Bill date cannot be in the future.");
  if (dueDate && dueDate < billDate) problems.push("Due date cannot be before the bill date.");
  if (billType === "direct_expense" && (payMode === "cheque" || payMode === "bank_transfer") && !payRef.trim())
    problems.push("Enter the cheque number / UTR of the payment.");

  const paidFromDefault =
    paidFromAccounts.find((a) => a.systemKey === (payMode === "cash" ? "cash" : "bank")) ?? null;

  async function save(submit: boolean) {
    if (problems.length || busy) return;
    setBusy(submit ? "submit" : "draft");
    setError(null);
    const direct = billType === "direct_expense";
    const body = {
      billType,
      vendorId: vendorId || null,
      billNumber: billNumber.trim() || null,
      billDate,
      dueDate: direct ? null : dueDate || null,
      expenseAccountId: accountId,
      fundId: account?.requiresFund ? fundId : null,
      amount: amt,
      taxAmount: taxAmt,
      description: description.trim() || null,
      paymentMode: direct ? payMode : null,
      paidFromAccountId: direct ? paidFrom || null : null,
      paymentReference: direct ? payRef.trim() || null : null,
    };
    try {
      let bill: BillRow;
      if (existing) {
        bill = (await call<{ bill: BillRow }>(`/api/admin/expenses/bills/${existing.id}`, { method: "PATCH", body })).bill;
        if (submit) bill = (await call<{ bill: BillRow }>(`/api/admin/expenses/bills/${existing.id}/submit`, { body: {} })).bill;
      } else {
        const res = await call<{ bill: BillRow; replay: boolean }>("/api/admin/expenses/bills", {
          body: { ...body, submit, idempotencyKey: idemKey },
        });
        bill = res.bill;
      }
      toast.success(submit ? "Sent for approval" : existing ? "Bill updated" : "Saved as draft");
      onSaved(bill);
    } catch (e) {
      setError(errMsg(e));
      setBusy(null);
    }
  }

  return (
    <Modal
      title={existing ? `Edit ${BILL_TYPE_LABEL[existing.billType].toLowerCase()}` : "New bill / expense"}
      icon={<FileText className="w-4 h-4 text-emerald-600" />}
      onClose={busy ? () => {} : onClose}
      wide
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <div className="grid grid-cols-2 gap-2">
          {(["vendor_bill", "direct_expense"] as const).map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => setBillType(t)}
              className={`text-left p-3 rounded-xl border cursor-pointer ${
                billType === t
                  ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30"
                  : "border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900"
              }`}
            >
              <div className="text-xs font-bold">{t === "vendor_bill" ? "Vendor bill — pay later" : "Expense already paid"}</div>
              <div className="text-[11px] text-zinc-500 mt-0.5">
                {t === "vendor_bill"
                  ? "An invoice to pay later. Approval books it as payable to the vendor."
                  : "Paid on the spot (cash, cheque, UPI…). Approval books the expense and the payment together."}
              </div>
            </button>
          ))}
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <Field label={billType === "vendor_bill" ? "Vendor *" : "Vendor (optional)"}>
            <select
              value={vendorId}
              onChange={(e) => {
                setVendorId(e.target.value);
                const v = vendors.find((x) => x.id === e.target.value);
                if (v?.defaultAccountId && !accountId) setAccountId(v.defaultAccountId);
              }}
              className={inputCls}
            >
              <option value="">{billType === "vendor_bill" ? "Choose vendor…" : "No vendor"}</option>
              {activeVendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.code})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Vendor's invoice no." hint="Checked for duplicates per vendor">
            <input value={billNumber} maxLength={64} onChange={(e) => setBillNumber(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Bill date *">
            <input type="date" value={billDate} max={today} onChange={(e) => setBillDate(e.target.value)} className={inputCls} />
          </Field>
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Expense category (ledger) *">
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                setFundId("");
              }}
              className={inputCls}
            >
              <option value="">Choose…</option>
              {(["expense", "asset", "liability", "equity"] as const).map((type) => {
                const opts = expenseAccounts.filter((a) => a.accountType === type);
                if (!opts.length) return null;
                return (
                  <optgroup
                    key={type}
                    label={{ expense: "Expenses", asset: "Assets (capital items, deposits)", liability: "Charge to a fund", equity: "Charge to a fund" }[type]}
                  >
                    {opts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {accountLabel(a)}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </Field>
          {account?.requiresFund ? (
            <Field label="Fund *" hint="Approval checks the fund has enough balance">
              <select value={fundId} onChange={(e) => setFundId(e.target.value)} className={inputCls}>
                <option value="">Choose fund…</option>
                {fundChoices.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              {fundChoices.length === 0 && <span className="text-[11px] text-red-600">No fund uses this ledger.</span>}
            </Field>
          ) : (
            <div />
          )}
          {billType === "vendor_bill" ? (
            <Field label="Due date">
              <input type="date" value={dueDate} min={billDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
            </Field>
          ) : (
            <div />
          )}
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Amount (₹) *">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={inputCls} />
          </Field>
          <Field label="GST / tax (₹)" hint="Added to the amount">
            <input inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="0.00" className={inputCls} />
          </Field>
          <div className="rounded-xl bg-zinc-50 dark:bg-zinc-900 p-3 flex flex-col justify-center">
            <span className="text-[11px] text-zinc-500">Bill total</span>
            <span className="font-mono font-bold text-sm">{totalNum !== null ? inr(totalNum.toFixed(2)) : "—"}</span>
          </div>
        </div>

        {billType === "direct_expense" && (
          <div className="grid sm:grid-cols-3 gap-3 p-3 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700">
            <Field label="Paid by *">
              <select value={payMode} onChange={(e) => setPayMode(e.target.value as PayMode)} className={inputCls}>
                {PAY_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Paid from">
              <select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} className={inputCls}>
                <option value="">Default ({paidFromDefault ? paidFromDefault.name : "cash / bank"})</option>
                {paidFromAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={payMode === "cheque" || payMode === "bank_transfer" ? "Cheque no. / UTR *" : "Reference"}>
              <input value={payRef} maxLength={64} onChange={(e) => setPayRef(e.target.value)} className={inputCls} />
            </Field>
          </div>
        )}

        <Field label="Description">
          <textarea
            rows={2}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What was bought / which work was done"
            className={inputCls}
          />
        </Field>

        {problems.length > 0 && (
          <ul className="text-[11px] text-zinc-500 list-disc pl-4 space-y-0.5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <ErrorBanner message={error} />
        <p className="text-[11px] text-zinc-500">
          Nothing is posted to the ledger until the bill is approved. Supporting documents can be attached after saving.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={!!busy}>
            Cancel
          </Button>
          <Button type="submit" variant="secondary" loading={busy === "draft"} disabled={problems.length > 0 || !!busy}>
            Save as draft
          </Button>
          <Button type="button" onClick={() => void save(true)} loading={busy === "submit"} disabled={problems.length > 0 || !!busy}>
            <Send className="w-3.5 h-3.5" /> Save &amp; send for approval
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ detail + workflow

export function BillDetailModal({
  ctx,
  billId,
  vendors,
  onClose,
  onChanged,
}: {
  ctx: ExpensesContext;
  billId: string;
  vendors: VendorRow[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { perms, today } = ctx;
  const toast = useToast();
  const askConfirm = useConfirm();
  const detail = useLoad<BillDetail>(`/api/admin/expenses/bills/${billId}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"reject" | "cancel" | "approve" | null>(null);
  const [postingDate, setPostingDate] = useState(today);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => {
    detail.reload();
    onChanged();
  };

  async function act(label: string, fn: () => Promise<unknown>, success: string) {
    setBusy(label);
    try {
      await fn();
      toast.success(success);
      refresh();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  const d = detail.data;
  if (!d) {
    return (
      <Modal title="Bill" onClose={onClose} wide>
        <Loading error={detail.error} />
      </Modal>
    );
  }
  const b = d.bill;
  const editable = b.status === "draft" || b.status === "rejected";
  const posted = !!b.journalEntryId;
  const liveAllocations = d.allocations.filter((a) => !a.reversedAt);
  const title = b.referenceNumber ?? (b.billNumber ? `Invoice ${b.billNumber}` : BILL_TYPE_LABEL[b.billType]);

  if (editing) {
    return (
      <BillFormModal
        ctx={ctx}
        vendors={vendors}
        existing={b}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          refresh();
        }}
      />
    );
  }

  async function upload(file: File) {
    // Photos are compressed on the server, so they may be larger than PDFs (the server re-checks both).
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (isPdf ? file.size > 5 * 1024 * 1024 : file.size > 15 * 1024 * 1024) {
      toast.error(isPdf ? "PDFs must be under 5 MB." : "Photos must be under 15 MB.");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    await act("upload", () => call(`/api/admin/expenses/bills/${b.id}/attachments`, { form }), `Attached ${file.name}`);
  }

  return (
    <>
      <Modal title={title} icon={<FileText className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
        <div className="flex flex-wrap items-center gap-2">
          <BillStatusBadge status={b.status} />
          <Badge tone="zinc">{BILL_TYPE_LABEL[b.billType]}</Badge>
          {b.fundName && <Badge tone="violet">Fund · {b.fundName}</Badge>}
        </div>

        {b.status === "rejected" && b.rejectionReason && (
          <div className="p-3 rounded-lg text-xs bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400">
            <strong>Rejected:</strong> {b.rejectionReason}. Edit the bill and send it again.
          </div>
        )}
        {b.status === "cancelled" && b.cancelReason && (
          <div className="p-3 rounded-lg text-xs bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400">
            <strong>Cancelled:</strong> {b.cancelReason}
            {b.cancellationJournalEntryId && " — the ledger entry was reversed."}
          </div>
        )}

        <div className="grid md:grid-cols-2 gap-x-6">
          <div>
            <KeyValue k="Vendor / payee" v={b.vendorName ?? "—"} />
            <KeyValue k="Vendor's invoice no." v={b.billNumber ?? "—"} mono />
            <KeyValue k="Bill date" v={fmtDate(b.billDate)} />
            {b.billType === "vendor_bill" && <KeyValue k="Due date" v={b.dueDate ? fmtDate(b.dueDate) : "—"} />}
            <KeyValue k="Category" v={accountLabel({ code: b.accountCode, name: b.accountName })} />
            {b.description && <KeyValue k="Description" v={b.description} />}
          </div>
          <div>
            <KeyValue k="Amount" v={inr(b.amount)} mono />
            <KeyValue k="Tax" v={inr(b.taxAmount)} mono />
            <KeyValue k="Total" v={<strong>{inr(b.totalAmount)}</strong>} mono />
            {b.billType === "vendor_bill" && posted && (
              <>
                <KeyValue k="Paid" v={inr(b.paidAmount)} mono />
                <KeyValue k="Unpaid" v={<strong>{inr(b.outstanding)}</strong>} mono />
              </>
            )}
            {b.billType === "direct_expense" && b.paymentMode && (
              <KeyValue
                k="Paid by"
                v={`${PAY_MODE_LABEL[b.paymentMode]}${b.paymentReference ? ` · ${b.paymentReference}` : ""}`}
              />
            )}
            {b.postingDate && <KeyValue k="Posted to ledger on" v={fmtDate(b.postingDate)} />}
          </div>
        </div>

        {/* Workflow actions */}
        <div className="flex flex-wrap gap-2 pt-1">
          {editable && perms.canCreate && (
            <>
              <Button
                onClick={() =>
                  act("submit", () => call(`/api/admin/expenses/bills/${b.id}/submit`, { body: {} }), "Sent for approval")
                }
                loading={busy === "submit"}
                disabled={!!busy}
              >
                <Send className="w-3.5 h-3.5" /> Send for approval
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)} disabled={!!busy}>
                <Pencil className="w-3.5 h-3.5" /> Edit
              </Button>
              <Button
                variant="ghost"
                className="text-red-600"
                disabled={!!busy}
                loading={busy === "delete"}
                onClick={async () => {
                  const ok = await askConfirm({
                    title: "Delete this bill?",
                    message: "It was never posted to the ledger, so it is removed completely along with its documents.",
                    confirmLabel: "Delete",
                    tone: "danger",
                  });
                  if (!ok) return;
                  setBusy("delete");
                  try {
                    await call(`/api/admin/expenses/bills/${b.id}`, { method: "DELETE" });
                    toast.success("Bill deleted");
                    onChanged();
                    onClose();
                  } catch (e) {
                    toastError(toast, e);
                    setBusy(null);
                  }
                }}
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete
              </Button>
            </>
          )}
          {b.status === "pending_approval" && perms.canApprove && (
            <>
              <Button onClick={() => setDialog("approve")} disabled={!!busy}>
                <CheckCircle2 className="w-3.5 h-3.5" /> Approve &amp; post
              </Button>
              <Button variant="secondary" onClick={() => setDialog("reject")} disabled={!!busy}>
                <XCircle className="w-3.5 h-3.5" /> Reject
              </Button>
            </>
          )}
          {b.status === "pending_approval" && !perms.canApprove && (
            <p className="text-[11px] text-zinc-500">Waiting for someone with approval rights.</p>
          )}
          {posted && b.status !== "cancelled" && perms.canApprove && (
            <Button
              variant="ghost"
              className="text-red-600"
              onClick={() => {
                if (liveAllocations.length) {
                  toast.error("Reverse the payments made against this bill first, then cancel it.");
                  return;
                }
                setDialog("cancel");
              }}
              disabled={!!busy}
            >
              <Ban className="w-3.5 h-3.5" /> Cancel bill
            </Button>
          )}
        </div>

        {/* Documents */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5" /> Documents ({d.attachments.length})
            </h3>
            {perms.canCreate && b.status !== "cancelled" && d.attachments.length < 10 && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void upload(f);
                  }}
                />
                <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={busy === "upload"} disabled={!!busy}>
                  <Upload className="w-3.5 h-3.5" /> Attach invoice / photo
                </Button>
              </>
            )}
          </div>
          {d.attachments.length === 0 ? (
            <p className="text-[11px] text-zinc-500">No documents. PDF up to 5 MB, or a photo (PNG, JPEG, WebP) up to 15 MB, which is compressed on upload.</p>
          ) : (
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800 rounded-xl border border-zinc-200 dark:border-zinc-800">
              {d.attachments.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <a
                    href={`/api/admin/expenses/bills/${b.id}/attachments/${a.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline truncate"
                  >
                    {a.fileName}
                  </a>
                  <span className="text-zinc-400 shrink-0">{fileSize(a.sizeBytes)}</span>
                  {perms.canCreate && !posted && (
                    <button
                      className="ml-auto text-zinc-400 hover:text-red-600 cursor-pointer"
                      aria-label={`Remove ${a.fileName}`}
                      disabled={!!busy}
                      onClick={async () => {
                        const ok = await askConfirm({
                          title: "Remove this document?",
                          message: a.fileName,
                          confirmLabel: "Remove",
                          tone: "danger",
                        });
                        if (ok)
                          await act(
                            "rm",
                            () => call(`/api/admin/expenses/bills/${b.id}/attachments/${a.id}`, { method: "DELETE" }),
                            "Document removed"
                          );
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {posted && d.attachments.length > 0 && (
            <p className="text-[11px] text-zinc-400">Documents of a posted bill are kept as audit evidence and cannot be removed.</p>
          )}
        </section>

        {d.allocations.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-bold">Payments against this bill</h3>
            <TableWrap>
              <tbody>
                {d.allocations.map((a) => (
                  <tr key={a.id} className={a.reversedAt ? "opacity-50" : ""}>
                    <td className={`${tdCls} font-mono text-[11px]`}>{a.paymentNumber}</td>
                    <td className={tdCls}>{fmtDate(a.paymentDate)}</td>
                    <td className={tdCls}>{PAY_MODE_LABEL[a.paymentMode]}</td>
                    <td className={tdCls}>{a.reversedAt ? <Badge tone="red">Reversed</Badge> : null}</td>
                    <td className={`${tdCls} ${numCls}`}>{inr(a.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </section>
        )}

        {d.journals.length > 0 && (
          <section className="text-[11px] text-zinc-500 flex flex-wrap gap-x-4 gap-y-1">
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">Ledger vouchers:</span>
            {d.journals.map((j) => (
              <span key={j.id} className="font-mono">
                {j.voucherNumber} · {fmtDate(j.entryDate)} · {j.status}
              </span>
            ))}
          </section>
        )}
      </Modal>

      {dialog === "approve" && (
        <Modal title="Approve and post" icon={<CheckCircle2 className="w-4 h-4 text-emerald-600" />} onClose={() => !busy && setDialog(null)}>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy("approve");
              try {
                await call(`/api/admin/expenses/bills/${b.id}/approve`, { body: { postingDate } });
                toast.success(b.billType === "vendor_bill" ? "Approved — now payable to the vendor" : "Approved and posted as paid");
                setDialog(null);
                refresh();
              } catch (err) {
                toastError(toast, err);
              } finally {
                setBusy(null);
              }
            }}
          >
            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {b.billType === "vendor_bill" ? (
                <>
                  Posts <strong>{inr(b.totalAmount)}</strong> to <em>{b.accountName}</em> and records it as payable to{" "}
                  <strong>{b.vendorName}</strong>.
                </>
              ) : (
                <>
                  Posts <strong>{inr(b.totalAmount)}</strong> to <em>{b.accountName}</em> and records it as paid
                  {b.paymentMode ? ` by ${PAY_MODE_LABEL[b.paymentMode].toLowerCase()}` : ""}.
                </>
              )}{" "}
              Once posted it can only be undone by cancelling, which posts a reversal.
            </p>
            <Field label="Posting date" hint="Between the bill date and today. Must fall in an open accounting period.">
              <input
                type="date"
                value={postingDate}
                min={b.billDate}
                max={today}
                onChange={(e) => setPostingDate(e.target.value)}
                className={inputCls}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDialog(null)} disabled={!!busy}>
                Back
              </Button>
              <Button
                type="submit"
                loading={busy === "approve"}
                disabled={!postingDate || postingDate < b.billDate || postingDate > today}
              >
                Approve &amp; post
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "reject" && (
        <ReasonModal
          title="Reject bill"
          icon={<XCircle className="w-4 h-4 text-red-600" />}
          intro="The bill goes back to the person who entered it, who can correct it and send it again."
          confirmLabel="Reject"
          today={today}
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            await call(`/api/admin/expenses/bills/${b.id}/reject`, { body: { reason } });
            toast.success("Bill rejected");
            setDialog(null);
            refresh();
          }}
        />
      )}
      {dialog === "cancel" && (
        <ReasonModal
          title="Cancel posted bill"
          icon={<Ban className="w-4 h-4 text-red-600" />}
          intro={
            <>
              A reversing entry is posted for <strong>{inr(b.totalAmount)}</strong>; the original entry stays in the ledger for
              the audit trail.
            </>
          }
          confirmLabel="Cancel bill"
          withDate
          minDate={b.postingDate ?? b.billDate}
          today={today}
          onClose={() => setDialog(null)}
          onSubmit={async (reason, date) => {
            await call(`/api/admin/expenses/bills/${b.id}/cancel`, { body: { reason, date } });
            toast.success("Bill cancelled and reversed");
            setDialog(null);
            refresh();
          }}
        />
      )}
    </>
  );
}
