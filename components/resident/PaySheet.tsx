"use client";

import { useState } from "react";
import {
  ArrowLeft,
  Building,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  IndianRupee,
  Printer,
  QrCode,
  Smartphone,
} from "lucide-react";
import { Button, ErrorBanner, Field, Modal, inputCls } from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import { ApiError, CopyButton, call, cleanAmount, errMsg, inr, newIdempotencyKey, todayIndia, type MethodView } from "@/components/collections/shared";
import { PayAheadChoices, type PayAhead } from "@/components/collections/PayAheadChoices";
import type { PayOptions } from "./ResidentPortal";

const LOGIN = "/resident-login";

// ------------------------------------------------------------------ Razorpay Checkout (loaded on demand)
interface RazorpayResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
interface RazorpayInstance {
  open: () => void;
  on: (event: "payment.failed", cb: (r: { error?: { description?: string } }) => void) => void;
}
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

let razorpayScript: Promise<void> | null = null;
function loadRazorpay(): Promise<void> {
  if (typeof window !== "undefined" && window.Razorpay) return Promise.resolve();
  if (!razorpayScript) {
    razorpayScript = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://checkout.razorpay.com/v1/checkout.js";
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        razorpayScript = null;
        s.remove();
        reject(new Error("Couldn't load the Razorpay payment window. Check your internet connection and try again."));
      };
      document.head.appendChild(s);
    });
  }
  return razorpayScript;
}

interface Checkout {
  paymentId: string;
  orderId: string;
  keyId: string;
  amount: string;
  amountPaise: number;
  currency: string;
  name: string;
  description: string;
}

type Step =
  | { kind: "choose" }
  | { kind: "method"; method: MethodView }
  | { kind: "submit"; method: MethodView }
  | { kind: "done"; title: string; body: string; receiptId?: string | null; receiptNumber?: string | null; pending?: boolean };

export function PaySheet({
  payable,
  payAhead,
  flatLabel,
  options,
  onClose,
  onDone,
}: {
  payable: string;
  payAhead: PayAhead | null;
  flatLabel: string;
  options: PayOptions;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [amount, setAmount] = useState(payable !== "0.00" && !payable.startsWith("-") ? payable : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rzpKey, setRzpKey] = useState<{ amount: string; key: string } | null>(null);
  const amt = cleanAmount(amount);

  const upiMethods = options.methods.filter((m) => m.methodType === "upi_qr");
  const bankMethods = options.methods.filter((m) => m.methodType === "bank_transfer");

  function finish(s: Extract<Step, { kind: "done" }>) {
    setStep(s);
    onDone();
  }

  // ---------------------------------------------------------------- online (Razorpay)
  async function payOnline() {
    if (!amt) return setError("Enter the amount you want to pay.");
    if (Number(amt) < 1) return setError("The minimum online payment is ₹1.");
    setError(null);
    setBusy(true);
    try {
      await loadRazorpay();
      // Same amount => same key => the server hands back the same open order instead of creating another.
      let key = rzpKey && rzpKey.amount === amt ? rzpKey.key : newIdempotencyKey("rzp");
      let checkout: Checkout;
      try {
        checkout = (await call<{ checkout: Checkout }>("/api/resident/payments/razorpay/order", { body: { amount: amt, idempotencyKey: key }, loginPath: LOGIN })).checkout;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "IDEMPOTENCY_CONFLICT")) throw e;
        key = newIdempotencyKey("rzp"); // the earlier checkout finished or failed: start a fresh one
        checkout = (await call<{ checkout: Checkout }>("/api/resident/payments/razorpay/order", { body: { amount: amt, idempotencyKey: key }, loginPath: LOGIN })).checkout;
      }
      setRzpKey({ amount: amt, key });
      if (!window.Razorpay) throw new Error("Razorpay did not load. Please try again.");

      const rzp = new window.Razorpay({
        key: checkout.keyId,
        amount: checkout.amountPaise,
        currency: checkout.currency,
        name: checkout.name,
        description: checkout.description,
        order_id: checkout.orderId,
        notes: { flat: flatLabel },
        theme: { color: "#10b981" },
        handler: async (resp: RazorpayResponse) => {
          setBusy(true);
          try {
            const r = await call<{ confirmed: boolean; receiptId?: string; receiptNumber?: string; gatewayStatus?: string }>(
              "/api/resident/payments/razorpay/verify",
              { body: resp, loginPath: LOGIN }
            );
            setRzpKey(null);
            finish(
              r.confirmed
                ? {
                    kind: "done",
                    title: `${inr(checkout.amount)} paid`,
                    body: "Thank you! Your payment is confirmed and your dues are updated.",
                    receiptId: r.receiptId,
                    receiptNumber: r.receiptNumber,
                  }
                : {
                    kind: "done",
                    pending: true,
                    title: "Payment received — confirming",
                    body: "Razorpay has your payment and is completing it. Your receipt will appear here within a few minutes.",
                  }
            );
          } catch (e) {
            // Money may have been taken: the webhook / office sync will still confirm it. Never ask to pay again.
            finish({
              kind: "done",
              pending: true,
              title: "Payment made — confirmation delayed",
              body: `We couldn't confirm it just now (${errMsg(e)}). Don't pay again: it will be confirmed automatically, or the society office can check it. Razorpay payment ID: ${resp.razorpay_payment_id}`,
            });
          } finally {
            setBusy(false);
          }
        },
        modal: {
          ondismiss: () => setBusy(false),
        },
      });
      rzp.on("payment.failed", (r) => {
        toast.error(r.error?.description ? `Payment failed: ${r.error.description}` : "Payment failed. No money was taken; you can try again.");
      });
      rzp.open();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------- render
  const title =
    step.kind === "choose"
      ? "Pay maintenance"
      : step.kind === "method"
        ? step.method.label
        : step.kind === "submit"
          ? "Submit payment details"
          : "Payment";

  return (
    <Modal title={title} icon={<IndianRupee className="w-4 h-4" />} onClose={busy ? () => undefined : onClose}>
      {step.kind === "done" ? (
        <div className="text-center space-y-3 py-2">
          {step.pending ? <Clock className="w-12 h-12 mx-auto text-amber-500" /> : <CheckCircle2 className="w-12 h-12 mx-auto text-emerald-500" />}
          <div className="text-lg font-bold">{step.title}</div>
          <p className="text-sm text-zinc-500">{step.body}</p>
          {step.receiptId && (
            <a
              href={`/print/receipt/${step.receiptId}?portal=resident`}
              target="_blank"
              rel="noopener"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400"
            >
              <Printer className="w-4 h-4" /> View receipt {step.receiptNumber}
            </a>
          )}
          <div>
            <Button onClick={onClose} className="w-full mt-2">
              Done
            </Button>
          </div>
        </div>
      ) : step.kind === "submit" ? (
        <SubmitReference method={step.method} amount={amount} onBack={() => setStep({ kind: "method", method: step.method })} onSubmitted={finish} />
      ) : step.kind === "method" ? (
        <MethodDetails
          method={step.method}
          amount={amt}
          flatLabel={flatLabel}
          onBack={() => setStep({ kind: "choose" })}
          onPaid={() => setStep({ kind: "submit", method: step.method })}
        />
      ) : (
        <div className="space-y-4">
          <Field label="Amount (₹)" hint={payable !== "0.00" && !payable.startsWith("-") ? `Your current dues are ${inr(payable)}. You can pay part, or more (kept as advance).` : "You have no dues right now; anything you pay is kept as an advance."}>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder="0.00"
              className={`${inputCls} text-lg font-mono py-2.5`}
              aria-label="Amount"
            />
          </Field>
          {payAhead && <PayAheadChoices payAhead={payAhead} amount={amt} onPick={setAmount} />}
          <ErrorBanner message={error} />

          <div className="space-y-2">
            {options.razorpay.enabled && (
              <OptionRow
                icon={<CreditCard className="w-5 h-5" />}
                title="Pay online"
                subtitle="UPI, card or net-banking via Razorpay · confirmed instantly"
                onClick={payOnline}
                loading={busy}
                highlight
              />
            )}
            {upiMethods.map((m) => (
              <OptionRow
                key={m.id}
                icon={<QrCode className="w-5 h-5" />}
                title={m.label}
                subtitle={`Scan QR / UPI ID${m.upiId ? ` · ${m.upiId}` : ""} · verified by the office`}
                onClick={() => {
                  if (!amt) return setError("Enter the amount you want to pay.");
                  setError(null);
                  setStep({ kind: "method", method: m });
                }}
                disabled={busy}
              />
            ))}
            {bankMethods.map((m) => (
              <OptionRow
                key={m.id}
                icon={<Building className="w-5 h-5" />}
                title={m.label}
                subtitle={`Bank transfer (NEFT / IMPS / RTGS)${m.bankAccount ? ` · ${m.bankAccount.bankName}` : ""} · verified by the office`}
                onClick={() => {
                  if (!amt) return setError("Enter the amount you want to pay.");
                  setError(null);
                  setStep({ kind: "method", method: m });
                }}
                disabled={busy}
              />
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

function OptionRow({
  icon,
  title,
  subtitle,
  onClick,
  loading,
  disabled,
  highlight,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
  highlight?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      className={`w-full text-left p-3.5 rounded-xl border flex items-center gap-3 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
        highlight
          ? "border-emerald-500/60 bg-emerald-50 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50"
          : "border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900"
      }`}
    >
      <span className={`shrink-0 ${highlight ? "text-emerald-600" : "text-zinc-500"}`}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{loading ? "Opening secure payment…" : title}</span>
        <span className="block text-[11px] text-zinc-500 truncate">{subtitle}</span>
      </span>
      <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
    </button>
  );
}

function upiLink(m: MethodView, amount: string | null, flatLabel: string) {
  if (!m.upiId) return null;
  const q = new URLSearchParams({ pa: m.upiId, pn: m.payeeName || m.label, cu: "INR", tn: `Maintenance Flat ${flatLabel}`.slice(0, 50) });
  if (amount) q.set("am", amount);
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`;
}

function MethodDetails({
  method,
  amount,
  flatLabel,
  onBack,
  onPaid,
}: {
  method: MethodView;
  amount: string | null;
  flatLabel: string;
  onBack: () => void;
  onPaid: () => void;
}) {
  const link = method.methodType === "upi_qr" ? upiLink(method, amount, flatLabel) : null;
  const b = method.bankAccount;
  return (
    <div className="space-y-4">
      <div className="text-center">
        <div className="text-xs text-zinc-500">Amount to pay</div>
        <div className="text-2xl font-bold font-mono">{amount ? inr(amount) : "—"}</div>
      </div>

      {method.methodType === "upi_qr" ? (
        <div className="space-y-3">
          {method.hasQr && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/resident/payment-methods/${method.id}/qr?v=${method.qrVersion}`}
              alt={`UPI QR code for ${method.label}`}
              className="mx-auto w-56 h-56 object-contain rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white p-2"
            />
          )}
          {method.upiId && (
            <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900">
              <div className="min-w-0">
                <div className="text-[11px] text-zinc-500">UPI ID{method.payeeName ? ` · ${method.payeeName}` : ""}</div>
                <div className="font-mono text-sm break-all">{method.upiId}</div>
              </div>
              <CopyButton value={method.upiId} />
            </div>
          )}
          {link && (
            <a
              href={link}
              className="sm:hidden w-full py-2.5 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Smartphone className="w-4 h-4" /> Open UPI app
            </a>
          )}
          <p className="text-[11px] text-zinc-500 text-center">
            {method.hasQr ? "Scan with any UPI app (GPay, PhonePe, Paytm, BHIM…)" : "Pay to this UPI ID from any UPI app"}
            {amount ? ` and enter ${inr(amount)}` : ""}. Add “Flat {flatLabel}” in the note.
          </p>
        </div>
      ) : b ? (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 text-sm">
          {(
            [
              ["Account name", b.accountName],
              ["Account number", b.accountNumber],
              ["IFSC", b.ifscCode],
              ["Bank", `${b.bankName}${b.branchName ? `, ${b.branchName}` : ""}`],
              ["Account type", b.accountType === "current" ? "Current" : "Savings"],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[11px] text-zinc-500">{k}</div>
                <div className={`break-all ${k === "Account number" || k === "IFSC" ? "font-mono" : ""}`}>{v}</div>
              </div>
              {(k === "Account number" || k === "IFSC" || k === "Account name") && <CopyButton value={v} />}
            </div>
          ))}
        </div>
      ) : null}

      {method.instructions && <p className="text-xs p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300">{method.instructions}</p>}

      <div className="rounded-xl bg-zinc-50 dark:bg-zinc-900 p-3 text-[11px] text-zinc-600 dark:text-zinc-400">
        After paying, tap below and enter the <strong>UTR / transaction reference</strong> from your payment app or bank SMS. The
        society office checks it against the bank statement and then issues your receipt.
      </div>

      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </Button>
        <Button onClick={onPaid} className="flex-1 py-2.5">
          I&apos;ve paid — enter UTR
        </Button>
      </div>
    </div>
  );
}

function SubmitReference({
  method,
  amount: initialAmount,
  onBack,
  onSubmitted,
}: {
  method: MethodView;
  amount: string;
  onBack: () => void;
  onSubmitted: (s: { kind: "done"; title: string; body: string; pending: boolean }) => void;
}) {
  const today = todayIndia();
  const [amount, setAmount] = useState(initialAmount);
  const [paymentDate, setPaymentDate] = useState(today);
  const [utr, setUtr] = useState("");
  const [remarks, setRemarks] = useState("");
  const [idem, setIdem] = useState<{ sig: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const amt = cleanAmount(amount);
    const ref = utr.trim().toUpperCase().replace(/\s+/g, "");
    if (!amt) return setError("Enter the amount you paid.");
    if (!paymentDate || paymentDate > today) return setError("Payment date cannot be in the future.");
    if (!/^[A-Z0-9/-]{6,35}$/.test(ref)) {
      return setError("Enter the UTR / transaction reference exactly as shown in your app (6–35 letters or digits, e.g. 412345678901).");
    }
    setError(null);
    const body = {
      amount: amt,
      paymentDate,
      mode: method.methodType === "upi_qr" ? "upi" : "bank_transfer",
      paymentMethodId: method.id,
      utrReference: ref,
      remarks: remarks.trim(),
    };
    // Re-submitting the same details (e.g. after a network error) must not create a second entry.
    const sig = JSON.stringify(body);
    const key = idem && idem.sig === sig ? idem.key : newIdempotencyKey("utr");
    setIdem({ sig, key });
    setBusy(true);
    try {
      await call("/api/resident/payments", { method: "POST", body, headers: { "Idempotency-Key": key }, loginPath: LOGIN });
      onSubmitted({
        kind: "done",
        pending: true,
        title: "Submitted for verification",
        body: `The society office will check UTR ${ref} for ${inr(amt)} and issue your receipt. You'll see the status under Payments & receipts.`,
      });
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount paid (₹)">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={`${inputCls} font-mono`} required />
        </Field>
        <Field label="Date paid">
          <input type="date" value={paymentDate} max={today} onChange={(e) => setPaymentDate(e.target.value)} className={inputCls} required />
        </Field>
      </div>
      <Field label="UTR / transaction reference" hint="12-digit UPI reference (UTR) or bank transaction ID from your app / SMS.">
        <input
          value={utr}
          onChange={(e) => setUtr(e.target.value.toUpperCase())}
          className={`${inputCls} font-mono text-sm py-2.5`}
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
          placeholder="412345678901"
          required
          autoFocus
        />
      </Field>
      <Field label="Note (optional)">
        <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputCls} maxLength={500} />
      </Field>
      <ErrorBanner message={error} />
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </Button>
        <Button type="submit" loading={busy} className="flex-1 py-2.5">
          Submit for verification
        </Button>
      </div>
    </form>
  );
}
