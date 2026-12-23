"use client";

import { useState } from "react";
import { CheckCircle2, HandCoins, Printer } from "lucide-react";
import { Button, Card, ErrorBanner, Field, inputCls } from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import { call, cleanAmount, errMsg, inr, newIdempotencyKey, todayIndia } from "@/components/collections/shared";
import { PayAheadChoices } from "@/components/collections/PayAheadChoices";
import { AUTO_ALLOCATION, AllocationEditor, buildAllocations, useFlatDues, type AllocationState } from "./AllocationEditor";
import type { PayPanelProps } from "./PaymentsClient";

type StaffMode = "cash" | "cheque" | "upi" | "bank_transfer";
const MODES: Array<{ id: StaffMode; label: string }> = [
  { id: "cash", label: "Cash" },
  { id: "cheque", label: "Cheque" },
  { id: "upi", label: "UPI" },
  { id: "bank_transfer", label: "Bank transfer (NEFT/IMPS/RTGS)" },
];

interface Result {
  replay: boolean;
  payment: { id: string; amount: string; status: string };
  receipt: { id: string; receiptNumber: string } | null;
  advance: string | null;
  yearDiscount: string | null;
}

export function RecordPanel({ flats, depositAccounts }: PayPanelProps) {
  const toast = useToast();
  const today = todayIndia();
  const [flatId, setFlatId] = useState("");
  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(today);
  const [mode, setMode] = useState<StaffMode>("cash");
  const [utr, setUtr] = useState("");
  const [cheque, setCheque] = useState("");
  const [depositAccountId, setDepositAccountId] = useState("");
  const [remarks, setRemarks] = useState("");
  const [approveNow, setApproveNow] = useState(true);
  const [postingDate, setPostingDate] = useState<string | null>(null);
  const [alloc, setAlloc] = useState<AllocationState>(AUTO_ALLOCATION);
  // One key per exact payment entered: a double-click or a retry after a network error reuses it, so the
  // payment can't be recorded twice; editing any field makes it a different payment with a new key.
  const [idem, setIdem] = useState<{ sig: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const dues = useFlatDues(flatId || null);
  const amt = cleanAmount(amount);
  // Cheques clear later: they're normally posted on the clearing date, which can't be before the cheque date.
  const effPosting = postingDate && postingDate >= paymentDate ? postingDate : paymentDate;

  function reset() {
    setFlatId("");
    setAmount("");
    setUtr("");
    setCheque("");
    setRemarks("");
    setPostingDate(null);
    setAlloc(AUTO_ALLOCATION);
    setIdem(null);
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!flatId) return setError("Choose the flat.");
    if (!amt) return setError("Enter a valid amount (e.g. 2500 or 2500.50).");
    if (paymentDate > today) return setError("Payment date cannot be in the future.");
    if ((mode === "upi" || mode === "bank_transfer") && !/^[A-Za-z0-9/-]{6,35}$/.test(utr.trim().replace(/\s+/g, ""))) {
      return setError("Enter the UTR / transaction reference (6–35 letters or digits).");
    }
    if (mode === "cheque" && !/^[0-9A-Za-z-]{3,32}$/.test(cheque.trim())) return setError("Enter the cheque number.");
    const built = approveNow ? buildAllocations(alloc, dues.data?.items ?? null, amt) : {};
    if (built.error) return setError(built.error);
    setError(null);
    const payload = {
      flatId,
      amount: amt,
      paymentDate,
      mode,
      ...(mode === "upi" || mode === "bank_transfer" ? { utrReference: utr.trim() } : {}),
      ...(mode === "cheque" ? { chequeNumber: cheque.trim() } : {}),
      ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
      ...(depositAccountId ? { depositAccountId } : {}),
      approveNow,
      ...(approveNow ? { postingDate: effPosting } : {}),
      ...(built.allocations ? { allocations: built.allocations } : {}),
    };
    const sig = JSON.stringify(payload);
    const key = idem && idem.sig === sig ? idem.key : newIdempotencyKey("staffpay");
    setIdem({ sig, key });
    setBusy(true);
    try {
      const r = await call<Result>("/api/admin/payments", { headers: { "Idempotency-Key": key }, body: payload });
      setResult(r);
      toast.success(
        r.replay
          ? "This payment was already recorded (no duplicate created)."
          : r.receipt
            ? `Payment recorded. Receipt ${r.receipt.receiptNumber} issued.`
            : "Payment recorded and waiting for verification."
      );
      reset();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const flatLabel = (id: string) => flats.find((f) => f.id === id)?.label ?? "";

  return (
    <div className="space-y-4 max-w-3xl">
      {result && (
        <Card className="p-4 border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-800 dark:text-emerald-300">
            <div className="space-y-0.5">
              <div className="font-semibold text-sm flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> {inr(result.payment.amount)} recorded
                {result.receipt ? ` · receipt ${result.receipt.receiptNumber}` : " · awaiting verification"}
              </div>
              {result.advance && result.advance !== "0.00" && <div>{inr(result.advance)} was more than the dues and is kept as an advance.</div>}
              {result.yearDiscount && <div>Full year paid: {inr(result.yearDiscount)} discount added to the flat&apos;s advance.</div>}
            </div>
            {result.receipt && (
              <a
                href={`/print/receipt/${result.receipt.id}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-zinc-950 text-white dark:bg-white dark:text-zinc-950"
              >
                <Printer className="w-3.5 h-3.5" /> Print receipt
              </a>
            )}
          </div>
        </Card>
      )}

      <Card className="p-5">
        <form onSubmit={submit} className="space-y-4">
          <div className="grid sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <Field label="Flat">
                <select
                  value={flatId}
                  onChange={(e) => {
                    setFlatId(e.target.value);
                    setAlloc(AUTO_ALLOCATION);
                  }}
                  className={inputCls}
                  required
                >
                  <option value="">Choose a flat…</option>
                  {flats.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Amount (₹)">
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="2500" className={`${inputCls} font-mono`} required />
            </Field>
          </div>

          {flatId && dues.data && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">
                {dues.data.payAhead.paidUpTo ? `Paid up to ${dues.data.payAhead.paidUpTo}.` : "Not paid up to any month yet."}
                {dues.data.payAhead.discounts.map((x) => ` ${x.yearLabel} discount of ${inr(x.amount)} already given.`).join("")}
              </p>
              <PayAheadChoices payAhead={dues.data.payAhead} amount={amt} onPick={setAmount} />
            </div>
          )}

          <div className="grid sm:grid-cols-3 gap-3">
            <Field label="Received by">
              <select value={mode} onChange={(e) => setMode(e.target.value as StaffMode)} className={inputCls}>
                {MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={mode === "cheque" ? "Cheque date" : "Payment date"}>
              <input type="date" value={paymentDate} max={today} onChange={(e) => setPaymentDate(e.target.value)} className={inputCls} required />
            </Field>
            {mode === "cheque" ? (
              <Field label="Cheque number">
                <input value={cheque} onChange={(e) => setCheque(e.target.value)} className={`${inputCls} font-mono`} maxLength={32} placeholder="000123" />
              </Field>
            ) : mode === "cash" ? (
              <div />
            ) : (
              <Field label="UTR / transaction ref.">
                <input value={utr} onChange={(e) => setUtr(e.target.value.toUpperCase())} className={`${inputCls} font-mono`} maxLength={35} placeholder="412345678901" />
              </Field>
            )}
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Received into">
              <select value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)} className={inputCls}>
                <option value="">{mode === "cash" ? "Default cash account" : "Default bank account"}</option>
                {depositAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Remarks (optional)">
              <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputCls} maxLength={1000} placeholder={mode === "cheque" ? "Bank / branch of the cheque" : ""} />
            </Field>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-3">
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={approveNow} onChange={(e) => setApproveNow(e.target.checked)} className="mt-0.5" />
              <span>
                <span className="font-semibold">Approve and issue the receipt now</span>
                <span className="block text-[11px] text-zinc-500">
                  Untick to leave it in &quot;To verify&quot; so a second person approves it (e.g. after the cheque clears).
                </span>
              </span>
            </label>
            {approveNow && (
              <>
                <div className="w-56">
                  <Field label={mode === "cheque" ? "Clearing / posting date" : "Posting date"}>
                    <input type="date" value={effPosting} min={paymentDate} max={today} onChange={(e) => setPostingDate(e.target.value)} className={inputCls} />
                  </Field>
                </div>
                {flatId ? (
                  <AllocationEditor dues={dues} amount={amt} value={alloc} onChange={setAlloc} />
                ) : (
                  <p className="text-[11px] text-zinc-500">Choose a flat to see its dues.</p>
                )}
              </>
            )}
          </div>

          <ErrorBanner message={error} />
          <div className="flex justify-end">
            <Button type="submit" loading={busy}>
              <HandCoins className="w-3.5 h-3.5" />
              {approveNow ? "Record & issue receipt" : "Record for verification"}
              {amt && flatId ? ` · ${inr(amt)} from ${flatLabel(flatId)}` : ""}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
