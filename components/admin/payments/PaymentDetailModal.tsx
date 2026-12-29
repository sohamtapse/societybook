"use client";

import { useState } from "react";
import { CheckCircle2, FileText, Printer, RefreshCw, RotateCcw, XCircle } from "lucide-react";
import { Button, ErrorBanner, Field, Modal, Spinner, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import {
  KeyValue,
  MODE_LABEL,
  PaymentStatusBadge,
  call,
  errMsg,
  fmtDate,
  inr,
  todayIndia,
  useLoad,
  type PaymentRow,
} from "@/components/collections/shared";
import { AUTO_ALLOCATION, AllocationEditor, buildAllocations, useFlatDues, type AllocationState } from "./AllocationEditor";
import type { DepositAccountOpt, PaymentPerms } from "./PaymentsClient";

interface Detail {
  payment: PaymentRow & { flatLabel: string };
  allocations: Array<{
    id: string;
    demandId: string | null;
    demandNumber: string | null;
    periodLabel: string | null;
    amount: string;
    principal: string;
    interest: string;
    type: "payment" | "advance";
    reversed: boolean;
    createdAt: string;
  }>;
  unallocated: string;
  yearDiscount: { amount: string; yearLabel: string } | null;
  receipt: { id: string; receiptNumber: string; receiptDate: string; status: string } | null;
  verifications: Array<{ id: string; decision: string; notes: string | null; verifiedAt: string }>;
}

type Action = null | "approve" | "reject" | "reverse";

export function PaymentDetailModal({
  paymentId,
  perms,
  depositAccounts,
  onClose,
  onChanged,
  initialAction = null,
}: {
  paymentId: string;
  perms: PaymentPerms;
  depositAccounts: DepositAccountOpt[];
  onClose: () => void;
  onChanged: () => void;
  initialAction?: Action;
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const detail = useLoad<Detail>(`/api/admin/payments/${paymentId}`);
  const d = detail.data;
  const [action, setAction] = useState<Action>(initialAction);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // approve / reject
  const [postingDate, setPostingDate] = useState<string | null>(null);
  const [depositAccountId, setDepositAccountId] = useState("");
  const [notes, setNotes] = useState("");
  const [alloc, setAlloc] = useState<AllocationState>(AUTO_ALLOCATION);
  const dues = useFlatDues(action === "approve" && d ? d.payment.flatId : null);
  // reverse
  const [reason, setReason] = useState("");
  const [reversalDate, setReversalDate] = useState(todayIndia());

  const p = d?.payment;
  const isGateway = p?.paymentMode === "razorpay";
  const canVerify = perms.canCollect && p?.status === "pending_verification" && !isGateway;
  const canSync = perms.canCollect && isGateway && (p?.status === "initiated" || p?.status === "failed");
  const canReverse = perms.canReverse && p?.status === "approved";
  const effPosting = postingDate ?? p?.paymentDate ?? todayIndia();

  function done(msg: string) {
    toast.success(msg);
    setAction(null);
    setFormError(null);
    detail.reload();
    onChanged();
  }

  async function approve(e: React.FormEvent) {
    e.preventDefault();
    if (!p) return;
    const built = buildAllocations(alloc, dues.data?.items ?? null, p.amount);
    if (built.error) return setFormError(built.error);
    if (effPosting < p.paymentDate) return setFormError("Posting date cannot be before the payment date.");
    setBusy(true);
    setFormError(null);
    try {
      const r = await call<{ receipt: { receiptNumber: string } | null; advance: string | null; yearDiscount: string | null }>(
        `/api/admin/payments/${p.id}/verify`,
        {
          body: {
            decision: "approve",
            postingDate: effPosting,
            ...(depositAccountId ? { depositAccountId } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
            ...(built.allocations ? { allocations: built.allocations } : {}),
          },
        }
      );
      done(
        `Approved. Receipt ${r.receipt?.receiptNumber ?? ""} issued` +
          (r.advance && r.advance !== "0.00" ? `; ${inr(r.advance)} kept as advance.` : ".") +
          (r.yearDiscount ? ` Full-year discount of ${inr(r.yearDiscount)} given.` : "")
      );
    } catch (err) {
      setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function reject(e: React.FormEvent) {
    e.preventDefault();
    if (!p) return;
    if (!notes.trim()) return setFormError("Tell the resident why (they will see this reason).");
    setBusy(true);
    setFormError(null);
    try {
      await call(`/api/admin/payments/${p.id}/verify`, { body: { decision: "reject", notes: notes.trim() } });
      done("Payment rejected. The resident can see the reason.");
    } catch (err) {
      setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function reverse(e: React.FormEvent) {
    e.preventDefault();
    if (!p) return;
    if (reason.trim().length < 3) return setFormError("Give a reason (at least 3 characters).");
    const ok = await askConfirm({
      title: "Reverse this payment?",
      message: `The receipt will be cancelled and ${inr(p.amount)} will be added back to Flat ${p.flatLabel}'s dues. This cannot be undone.`,
      confirmLabel: "Reverse payment",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setFormError(null);
    try {
      await call(`/api/admin/payments/${p.id}/reverse`, { body: { reason: reason.trim(), reversalDate } });
      done("Payment reversed and receipt cancelled.");
    } catch (err) {
      setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    if (!p) return;
    setBusy(true);
    try {
      const r = await call<{ status: string; confirmed: boolean; gatewayStatus?: string; receiptNumber?: string }>(
        `/api/admin/payments/${p.id}/sync`,
        { method: "POST" }
      );
      if (r.confirmed) done(`Confirmed with Razorpay${r.receiptNumber ? ` — receipt ${r.receiptNumber}` : ""}.`);
      else {
        toast.info(
          r.status === "failed"
            ? "Razorpay reports this payment as failed."
            : `Not captured yet (Razorpay status: ${r.gatewayStatus ?? r.status}).`
        );
        detail.reload();
        onChanged();
      }
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={p ? `Payment · ${inr(p.amount)}` : "Payment"} icon={<FileText className="w-4 h-4" />} onClose={onClose} wide>
      {!d || !p ? (
        detail.error ? <ErrorBanner message={detail.error} /> : <Spinner />
      ) : (
        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-x-6">
            <div>
              <KeyValue k="Flat" v={p.flatLabel} />
              <KeyValue k="Amount" v={<strong>{inr(p.amount)}</strong>} mono />
              <KeyValue k="Mode" v={MODE_LABEL[p.paymentMode] ?? p.paymentMode} />
              <KeyValue k="Paid on" v={fmtDate(p.paymentDate)} />
              {p.utrReference && <KeyValue k="UTR / reference" v={p.utrReference} mono />}
              {p.chequeNumber && <KeyValue k="Cheque no." v={p.chequeNumber} mono />}
              {p.gatewayPaymentId && <KeyValue k="Razorpay payment" v={p.gatewayPaymentId} mono />}
              {p.gatewayOrderId && <KeyValue k="Razorpay order" v={p.gatewayOrderId} mono />}
            </div>
            <div>
              <KeyValue k="Status" v={<PaymentStatusBadge status={p.status} />} />
              <KeyValue k="Submitted by" v={p.submittedByType === "resident" ? "Resident (portal)" : "Staff"} />
              <KeyValue k="Submitted at" v={new Date(p.createdAt).toLocaleString("en-IN")} />
              {p.remarks && <KeyValue k="Remarks" v={p.remarks} />}
              {p.failureReason && <KeyValue k={p.status === "rejected" ? "Rejection reason" : "Failure"} v={p.failureReason} />}
              {p.reversalReason && <KeyValue k="Reversal reason" v={p.reversalReason} />}
              {d.receipt && (
                <KeyValue
                  k="Receipt"
                  v={
                    <a href={`/print/receipt/${d.receipt.id}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline">
                      {d.receipt.receiptNumber}
                      {d.receipt.status === "cancelled" ? " (cancelled)" : ""} <Printer className="w-3 h-3" />
                    </a>
                  }
                />
              )}
            </div>
          </div>

          {d.allocations.length > 0 && (
            <div>
              <h3 className="text-xs font-bold mb-2">Applied to</h3>
              <TableWrap>
                <thead>
                  <tr>
                    <th className={thCls}>Due</th>
                    <th className={thCls}>How</th>
                    <th className={`${thCls} text-right`}>Interest / penalty</th>
                    <th className={`${thCls} text-right`}>Principal</th>
                    <th className={`${thCls} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {d.allocations.map((a) => (
                    <tr key={a.id} className={a.reversed ? "line-through opacity-50" : ""}>
                      <td className={tdCls}>
                        {a.demandNumber ? `${a.demandNumber} · ${a.periodLabel}` : "Previous dues (opening balance)"}
                      </td>
                      <td className={tdCls}>{a.type === "advance" ? "Advance adjusted later" : "At receipt"}</td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.interest)}</td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.principal)}</td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            </div>
          )}
          {d.yearDiscount && (
            <p className="text-[11px] text-zinc-500">
              This payment completed {d.yearDiscount.yearLabel}: a discount of {inr(d.yearDiscount.amount)} was added to the flat&apos;s advance. Reversing the payment takes it back.
            </p>
          )}
          {p.status === "approved" && d.unallocated !== "0.00" && (
            <p className="text-[11px] text-zinc-500">{inr(d.unallocated)}{d.yearDiscount ? " of this payment and its discount" : " of this payment"} is held as an advance for the flat.</p>
          )}

          {d.verifications.length > 0 && (
            <div className="text-[11px] text-zinc-500 space-y-0.5">
              {d.verifications.map((v) => (
                <div key={v.id}>
                  {v.decision === "approved" ? "Approved" : "Rejected"} on {new Date(v.verifiedAt).toLocaleString("en-IN")}
                  {v.notes ? ` — ${v.notes}` : ""}
                </div>
              ))}
            </div>
          )}

          {(canVerify || canSync || canReverse) && (
            <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-3">
              {action === null && (
                <div className="flex flex-wrap gap-2 justify-end">
                  {canSync && (
                    <Button variant="secondary" onClick={sync} loading={busy}>
                      <RefreshCw className="w-3.5 h-3.5" /> Check with Razorpay
                    </Button>
                  )}
                  {canReverse && (
                    <Button variant="secondary" onClick={() => setAction("reverse")}>
                      <RotateCcw className="w-3.5 h-3.5" /> Reverse payment
                    </Button>
                  )}
                  {canVerify && (
                    <>
                      <Button variant="secondary" onClick={() => setAction("reject")}>
                        <XCircle className="w-3.5 h-3.5" /> Reject
                      </Button>
                      <Button onClick={() => setAction("approve")}>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Approve &amp; issue receipt
                      </Button>
                    </>
                  )}
                </div>
              )}

              {action === "approve" && canVerify && (
                <form onSubmit={approve} className="space-y-3">
                  <p className="text-[11px] text-zinc-500">
                    Check that {inr(p.amount)}
                    {p.utrReference ? ` with UTR ${p.utrReference}` : ""} has actually reached the society&apos;s account before
                    approving. Approving posts the receipt to the ledger.
                  </p>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <Field label="Date received in account" hint="Used as the receipt and posting date.">
                      <input type="date" value={effPosting} min={p.paymentDate} max={todayIndia()} onChange={(e) => setPostingDate(e.target.value)} className={inputCls} required />
                    </Field>
                    <Field label="Received into">
                      <select value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)} className={inputCls}>
                        <option value="">Default bank account</option>
                        {depositAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} {a.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <AllocationEditor dues={dues} amount={p.amount} value={alloc} onChange={setAlloc} />
                  <Field label="Note (optional, internal)">
                    <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} maxLength={1000} />
                  </Field>
                  <ErrorBanner message={formError} />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={() => { setAction(null); setFormError(null); }}>
                      Back
                    </Button>
                    <Button type="submit" loading={busy}>
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approve {inr(p.amount)}
                    </Button>
                  </div>
                </form>
              )}

              {action === "reject" && canVerify && (
                <form onSubmit={reject} className="space-y-3">
                  <Field label="Reason (shown to the resident)">
                    <textarea
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      rows={2}
                      maxLength={1000}
                      className={inputCls}
                      autoFocus
                      placeholder="e.g. No credit found for this UTR on the given date"
                    />
                  </Field>
                  <ErrorBanner message={formError} />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={() => { setAction(null); setFormError(null); }}>
                      Back
                    </Button>
                    <Button type="submit" variant="danger" loading={busy}>
                      <XCircle className="w-3.5 h-3.5" /> Reject payment
                    </Button>
                  </div>
                </form>
              )}

              {action === "reverse" && canReverse && (
                <form onSubmit={reverse} className="space-y-3">
                  <p className="text-[11px] text-zinc-500">
                    Use this for a bounced cheque, a refund, or a payment recorded against the wrong flat. Reversal posts mirror
                    entries — the original entries stay in the books for audit.
                  </p>
                  <div className="grid sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <Field label="Reason">
                        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} maxLength={1000} autoFocus placeholder="e.g. Cheque returned unpaid" />
                      </Field>
                    </div>
                    <Field label="Reversal date">
                      <input type="date" value={reversalDate} max={todayIndia()} onChange={(e) => setReversalDate(e.target.value)} className={inputCls} required />
                    </Field>
                  </div>
                  <ErrorBanner message={formError} />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={() => { setAction(null); setFormError(null); }}>
                      Back
                    </Button>
                    <Button type="submit" variant="danger" loading={busy}>
                      <RotateCcw className="w-3.5 h-3.5" /> Reverse payment
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
