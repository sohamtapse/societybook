"use client";

import { useMemo, useState } from "react";
import { Banknote, HandCoins, Plus, Undo2 } from "lucide-react";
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
import type { ExpensesContext } from "./ExpensesClient";
import { ReasonModal } from "./dialogs";
import { BillStatusBadge } from "./BillsPanel";
import {
  PAY_MODES,
  PAY_MODE_LABEL,
  accountLabel,
  type BillRow,
  type PayMode,
  type VendorPaymentDetail,
  type VendorPaymentRow,
  type VendorRow,
} from "./types";

/** Paise arithmetic for allocation totals, so 0.1 + 0.2 style float errors never block a payment. */
const paise = (v: string) => {
  const c = cleanAmount(v);
  return c ? Math.round(Number(c) * 100) : 0;
};
const rupees = (p: number) => (p / 100).toFixed(2);

export function PaymentsPanel(ctx: ExpensesContext) {
  const { perms } = ctx;
  const [vendorId, setVendorId] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [paying, setPaying] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const qs = new URLSearchParams({ limit: "500" });
  if (vendorId) qs.set("vendorId", vendorId);
  if (status) qs.set("status", status);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const rangeOk = !from || !to || from <= to;
  const list = useLoad<{ payments: VendorPaymentRow[] }>(rangeOk ? `/api/admin/expenses/payments?${qs}` : null);
  const vendors = useLoad<{ vendors: VendorRow[] }>("/api/admin/expenses/vendors?includeInactive=1");
  const rows = list.data?.payments ?? [];
  const total = rows.filter((p) => p.status === "posted").reduce((s, p) => s + paise(p.amount), 0);

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
          <Field label="Vendor">
            <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className={inputCls}>
              <option value="">All vendors</option>
              {vendors.data?.vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
              <option value="">All</option>
              <option value="posted">Posted</option>
              <option value="reversed">Reversed</option>
            </select>
          </Field>
          <Field label="Paid from">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
          </Field>
          <Field label="to">
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          </Field>
          {perms.canPay ? (
            <Button onClick={() => setPaying(true)}>
              <Plus className="w-3.5 h-3.5" /> Pay a vendor
            </Button>
          ) : (
            <div />
          )}
        </div>
        {!rangeOk && <p className="text-xs text-red-600 mt-2">The start date must be on or before the end date.</p>}
      </Card>

      {!list.data ? (
        rangeOk && <Loading error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Banknote className="w-8 h-8" />} title="No vendor payments yet" />
      ) : (
        <>
          <div className="text-[11px] text-zinc-500">
            {rows.length} payment{rows.length === 1 ? "" : "s"} · posted total{" "}
            <strong className="font-mono">{inr(rupees(total))}</strong>
          </div>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Voucher</th>
                <th className={thCls}>Date</th>
                <th className={thCls}>Vendor</th>
                <th className={thCls}>Mode</th>
                <th className={thCls}>Status</th>
                <th className={`${thCls} text-right`}>Amount</th>
                <th className={`${thCls} text-right`}>Not applied</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} onClick={() => setOpenId(p.id)} className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900">
                  <td className={`${tdCls} font-mono text-[11px]`}>{p.paymentNumber}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(p.paymentDate)}</td>
                  <td className={`${tdCls} font-semibold`}>{p.vendorName}</td>
                  <td className={tdCls}>
                    {PAY_MODE_LABEL[p.paymentMode]}
                    {p.reference && <div className="text-[11px] text-zinc-400 font-mono">{p.reference}</div>}
                  </td>
                  <td className={tdCls}>
                    {p.status === "posted" ? <Badge tone="emerald">Posted</Badge> : <Badge tone="red">Reversed</Badge>}
                  </td>
                  <td className={`${tdCls} ${numCls} ${p.status === "reversed" ? "line-through text-zinc-400" : ""}`}>
                    {inr(p.amount)}
                  </td>
                  <td className={`${tdCls} ${numCls} ${Number(p.unallocatedAmount) > 0 ? "text-amber-600 font-semibold" : "text-zinc-400"}`}>
                    {Number(p.unallocatedAmount) > 0 ? inr(p.unallocatedAmount) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </>
      )}

      {paying && (
        <PayVendorModal
          ctx={ctx}
          vendors={vendors.data?.vendors ?? []}
          onClose={() => setPaying(false)}
          onPaid={(id) => {
            setPaying(false);
            list.reload();
            vendors.reload();
            setOpenId(id);
          }}
        />
      )}
      {openId && (
        <PaymentDetailModal
          ctx={ctx}
          paymentId={openId}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            list.reload();
            vendors.reload();
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ pay a vendor

type AllocMode = "auto" | "manual" | "advance";

export function PayVendorModal({
  ctx,
  vendors,
  presetVendorId,
  onClose,
  onPaid,
}: {
  ctx: ExpensesContext;
  vendors: VendorRow[];
  presetVendorId?: string;
  onClose: () => void;
  onPaid: (paymentId: string) => void;
}) {
  const { today, paidFromAccounts } = ctx;
  const toast = useToast();
  const [vendorId, setVendorId] = useState(presetVendorId ?? "");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [mode, setMode] = useState<PayMode>("bank_transfer");
  const [paidFrom, setPaidFrom] = useState("");
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [allocMode, setAllocMode] = useState<AllocMode>("auto");
  const [split, setSplit] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fresh key per vendor so a retry of THIS payment can never post twice.
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey("vpay"));

  const openBills = useLoad<{ bills: BillRow[] }>(vendorId ? `/api/admin/expenses/bills?vendorId=${vendorId}&open=1` : null);
  const bills = useMemo(
    () =>
      [...(openBills.data?.bills ?? [])].sort(
        (a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.billDate.localeCompare(b.billDate)
      ),
    [openBills.data]
  );
  const vendor = vendors.find((v) => v.id === vendorId);
  const owed = bills.reduce((s, b) => s + paise(b.outstanding), 0);
  const amt = cleanAmount(amount);
  const amtP = amt ? paise(amt) : 0;
  const splitP = Object.values(split).reduce((s, v) => s + paise(v), 0);
  const manualOver = bills.find((b) => split[b.id] && paise(split[b.id]) > paise(b.outstanding));
  const badSplit = Object.values(split).some((v) => v.trim() !== "" && !cleanAmount(v));

  const problems: string[] = [];
  if (!vendorId) problems.push("Choose the vendor.");
  if (!amt) problems.push("Enter the amount paid.");
  if (!date || date > today) problems.push("Payment date cannot be in the future.");
  if ((mode === "cheque" || mode === "bank_transfer") && !reference.trim()) problems.push("Enter the cheque number / UTR.");
  if (allocMode === "manual") {
    if (badSplit) problems.push("Each amount against a bill must be a valid amount.");
    if (manualOver) problems.push(`More than the unpaid amount entered against ${manualOver.referenceNumber}.`);
    if (splitP > amtP) problems.push("The amounts against bills add up to more than the payment.");
  }

  const fillOldestFirst = () => {
    let left = amtP;
    const next: Record<string, string> = {};
    for (const b of bills) {
      if (left <= 0) break;
      const take = Math.min(left, paise(b.outstanding));
      next[b.id] = rupees(take);
      left -= take;
    }
    setSplit(next);
  };

  async function submit() {
    if (problems.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const allocations =
        allocMode === "manual"
          ? Object.entries(split)
              .filter(([, v]) => paise(v) > 0)
              .map(([billId, v]) => ({ billId, amount: cleanAmount(v)! }))
          : undefined;
      const res = await call<{ payment: { id: string }; replay: boolean }>("/api/admin/expenses/payments", {
        body: {
          vendorId,
          amount: amt,
          paymentDate: date,
          paymentMode: mode,
          paidFromAccountId: paidFrom || null,
          reference: reference.trim() || null,
          remarks: remarks.trim() || null,
          allocations,
          autoAllocate: allocMode === "auto",
          idempotencyKey: idemKey,
        },
      });
      toast.success(res.replay ? "This payment was already recorded" : "Payment recorded and posted");
      onPaid(res.payment.id);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  const leftover = allocMode === "auto" ? Math.max(amtP - owed, 0) : allocMode === "manual" ? Math.max(amtP - splitP, 0) : amtP;
  const defaultFrom = paidFromAccounts.find((a) => a.systemKey === (mode === "cash" ? "cash" : "bank"));

  return (
    <Modal title="Pay a vendor" icon={<Banknote className="w-4 h-4 text-emerald-600" />} onClose={busy ? () => {} : onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Vendor *">
            <select
              value={vendorId}
              onChange={(e) => {
                setVendorId(e.target.value);
                setSplit({});
                setIdemKey(newIdempotencyKey("vpay"));
              }}
              className={inputCls}
            >
              <option value="">Choose vendor…</option>
              {vendors
                .filter((v) => v.isActive || v.id === vendorId)
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.code})
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Amount paid (₹) *">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={inputCls} />
          </Field>
          <Field label="Payment date *">
            <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Mode *">
            <select value={mode} onChange={(e) => setMode(e.target.value as PayMode)} className={inputCls}>
              {PAY_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Paid from">
            <select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} className={inputCls}>
              <option value="">Default ({defaultFrom?.name ?? "cash / bank"})</option>
              {paidFromAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={mode === "cheque" || mode === "bank_transfer" ? "Cheque no. / UTR *" : "Reference"}>
            <input value={reference} maxLength={64} onChange={(e) => setReference(e.target.value)} className={inputCls} />
          </Field>
        </div>

        {vendor && (
          <div className="rounded-xl bg-zinc-50 dark:bg-zinc-900 p-3 text-xs flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Unpaid bills: <strong className="font-mono">{inr(rupees(owed))}</strong> ({bills.length})
            </span>
            {Number(vendor.unallocatedPayments) > 0 && (
              <span className="text-amber-600">
                Already holds an advance of <strong className="font-mono">{inr(vendor.unallocatedPayments)}</strong>
              </span>
            )}
            {(vendor.bankAccountNumber || vendor.upiId) && (
              <span className="text-zinc-500">
                Pay to: {vendor.bankAccountNumber ? `A/c ${vendor.bankAccountNumber} · ${vendor.bankIfsc ?? ""}` : ""}
                {vendor.upiId ? ` UPI ${vendor.upiId}` : ""}
              </span>
            )}
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">Apply this payment to</legend>
          <div className="grid sm:grid-cols-3 gap-2">
            {(
              [
                ["auto", "Oldest bills first", "Settles bills by due date; any extra is kept as an advance."],
                ["manual", "Bills I choose", "Enter how much goes against each bill."],
                ["advance", "Keep as advance", "Apply to bills later from the payment."],
              ] as const
            ).map(([id, label, hint]) => (
              <label
                key={id}
                className={`p-3 rounded-xl border cursor-pointer ${
                  allocMode === id ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30" : "border-zinc-200 dark:border-zinc-800"
                }`}
              >
                <input type="radio" name="alloc" className="sr-only" checked={allocMode === id} onChange={() => setAllocMode(id)} />
                <div className="text-xs font-bold">{label}</div>
                <div className="text-[11px] text-zinc-500">{hint}</div>
              </label>
            ))}
          </div>
        </fieldset>

        {allocMode === "manual" && vendorId && (
          <div className="space-y-2">
            {!openBills.data ? (
              <Loading error={openBills.error} />
            ) : bills.length === 0 ? (
              <p className="text-xs text-zinc-500">This vendor has no unpaid bills — the payment will be kept as an advance.</p>
            ) : (
              <>
                <div className="flex justify-between items-center">
                  <span className="text-[11px] text-zinc-500">
                    Applied <strong className="font-mono">{inr(rupees(splitP))}</strong> of {inr(amt ?? "0")}
                  </span>
                  <Button type="button" variant="ghost" onClick={fillOldestFirst} disabled={!amt}>
                    Fill oldest first
                  </Button>
                </div>
                <TableWrap>
                  <thead>
                    <tr>
                      <th className={thCls}>Bill</th>
                      <th className={thCls}>Due</th>
                      <th className={`${thCls} text-right`}>Unpaid</th>
                      <th className={`${thCls} text-right w-36`}>Pay now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.map((b) => (
                      <tr key={b.id}>
                        <td className={`${tdCls} font-mono text-[11px]`}>
                          {b.referenceNumber}
                          {b.billNumber && <span className="text-zinc-400"> · {b.billNumber}</span>}
                        </td>
                        <td className={tdCls}>{b.dueDate ? fmtDate(b.dueDate) : "—"}</td>
                        <td className={`${tdCls} ${numCls}`}>{inr(b.outstanding)}</td>
                        <td className={tdCls}>
                          <input
                            inputMode="decimal"
                            aria-label={`Amount for ${b.referenceNumber}`}
                            value={split[b.id] ?? ""}
                            onChange={(e) => setSplit((s) => ({ ...s, [b.id]: e.target.value }))}
                            placeholder="0.00"
                            className={`${inputCls} text-right`}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              </>
            )}
          </div>
        )}

        <Field label="Remarks">
          <input value={remarks} maxLength={2000} onChange={(e) => setRemarks(e.target.value)} className={inputCls} />
        </Field>

        {amt && leftover > 0 && (
          <p className="text-[11px] text-amber-600">
            {inr(rupees(leftover))} will be kept as an advance with this vendor.
          </p>
        )}
        {problems.length > 0 && (
          <ul className="text-[11px] text-zinc-500 list-disc pl-4 space-y-0.5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={problems.length > 0}>
            Record payment
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ payment detail

export function PaymentDetailModal({
  ctx,
  paymentId,
  onClose,
  onChanged,
}: {
  ctx: ExpensesContext;
  paymentId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { perms, today } = ctx;
  const toast = useToast();
  const detail = useLoad<VendorPaymentDetail>(`/api/admin/expenses/payments/${paymentId}`);
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState(false);
  const p = detail.data?.payment;
  const open = useLoad<{ bills: BillRow[] }>(
    p && p.status === "posted" && Number(p.unallocatedAmount) > 0 ? `/api/admin/expenses/bills?vendorId=${p.vendorId}&open=1` : null
  );

  if (!detail.data || !p) {
    return (
      <Modal title="Vendor payment" onClose={onClose} wide>
        <Loading error={detail.error} />
      </Modal>
    );
  }
  const allocs = detail.data.allocations;
  const canApply = perms.canPay && p.status === "posted" && Number(p.unallocatedAmount) > 0 && (open.data?.bills.length ?? 0) > 0;

  return (
    <>
      <Modal title={`Payment ${p.paymentNumber}`} icon={<Banknote className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
        <div className="flex gap-2">
          {p.status === "posted" ? <Badge tone="emerald">Posted</Badge> : <Badge tone="red">Reversed</Badge>}
        </div>
        {p.status === "reversed" && (
          <div className="p-3 rounded-lg text-xs bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400">
            <strong>Reversed</strong>
            {p.reversalReason ? `: ${p.reversalReason}` : ""}. The bills it settled are unpaid again.
          </div>
        )}
        <div className="grid md:grid-cols-2 gap-x-6">
          <div>
            <KeyValue k="Vendor" v={p.vendorName} />
            <KeyValue k="Date" v={fmtDate(p.paymentDate)} />
            <KeyValue k="Mode" v={PAY_MODE_LABEL[p.paymentMode]} />
            <KeyValue k="Reference" v={p.reference ?? "—"} mono />
          </div>
          <div>
            <KeyValue k="Amount" v={<strong>{inr(p.amount)}</strong>} mono />
            <KeyValue k="Paid from" v={p.paidFromAccountName ?? "—"} />
            <KeyValue k="Applied to bills" v={inr(p.allocatedAmount)} mono />
            <KeyValue k="Advance (not applied)" v={inr(p.unallocatedAmount)} mono />
          </div>
        </div>
        {p.remarks && <p className="text-xs text-zinc-600 dark:text-zinc-400">{p.remarks}</p>}

        <section className="space-y-2">
          <h3 className="text-xs font-bold">Bills settled</h3>
          {allocs.length === 0 ? (
            <p className="text-[11px] text-zinc-500">Not applied to any bill.</p>
          ) : (
            <TableWrap>
              <tbody>
                {allocs.map((a) => (
                  <tr key={a.id} className={a.reversedAt ? "opacity-50" : ""}>
                    <td className={`${tdCls} font-mono text-[11px]`}>
                      {a.referenceNumber}
                      {a.billNumber && <span className="text-zinc-400"> · {a.billNumber}</span>}
                    </td>
                    <td className={tdCls}>{fmtDate(a.billDate)}</td>
                    <td className={tdCls}>
                      <BillStatusBadge status={a.billStatus} />
                    </td>
                    <td className={`${tdCls} ${numCls}`}>{inr(a.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          {canApply && (
            <Button
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await call(`/api/admin/expenses/payments/${p.id}/allocate`, { body: {} });
                  toast.success("Advance applied to the oldest unpaid bills");
                  detail.reload();
                  open.reload();
                  onChanged();
                } catch (e) {
                  toastError(toast, e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <HandCoins className="w-3.5 h-3.5" /> Apply advance to unpaid bills
            </Button>
          )}
          {perms.canApprove && p.status === "posted" && (
            <Button variant="ghost" className="text-red-600" onClick={() => setReversing(true)} disabled={busy}>
              <Undo2 className="w-3.5 h-3.5" /> Reverse payment
            </Button>
          )}
        </div>
      </Modal>
      {reversing && (
        <ReasonModal
          title="Reverse vendor payment"
          icon={<Undo2 className="w-4 h-4 text-red-600" />}
          intro={
            <>
              Use this for a bounced cheque or a payment entered by mistake. A reversing entry for{" "}
              <strong>{inr(p.amount)}</strong> is posted and the bills it settled become unpaid again.
            </>
          }
          confirmLabel="Reverse payment"
          withDate
          minDate={p.paymentDate}
          today={today}
          onClose={() => setReversing(false)}
          onSubmit={async (reason, date) => {
            await call(`/api/admin/expenses/payments/${p.id}/reverse`, { body: { reason, date } });
            toast.success("Payment reversed");
            setReversing(false);
            detail.reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}
