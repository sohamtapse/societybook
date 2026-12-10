"use client";

import { useState } from "react";
import { CheckCircle2, Clock, RefreshCw, XCircle } from "lucide-react";
import { Button, Card, EmptyState, Loading, TableWrap, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { MODE_LABEL, fmtDate, inr, useLoad, type PaymentRow } from "@/components/collections/shared";
import { PaymentDetailModal } from "./PaymentDetailModal";
import type { PayPanelProps } from "./PaymentsClient";

type Open = { id: string; action: null | "approve" | "reject" } | null;

export function PendingPanel({ perms, depositAccounts }: PayPanelProps) {
  const pending = useLoad<{ payments: PaymentRow[] }>("/api/admin/payments?status=pending_verification");
  const online = useLoad<{ payments: PaymentRow[] }>("/api/admin/payments?status=initiated&mode=razorpay");
  const [open, setOpen] = useState<Open>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = () => {
    setNow(Date.now());
    pending.reload();
    online.reload();
  };
  // Checkouts younger than 30 minutes are usually still in progress on the resident's phone.
  const staleOnline = (online.data?.payments ?? []).filter((p) => now - Date.parse(p.createdAt) > 30 * 60_000);

  if (!pending.data) return <Loading error={pending.error} />;
  const rows = pending.data.payments;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Residents who paid by UPI or bank transfer submit the UTR here. Match each one with your bank statement, then approve
          (a receipt is issued and the ledger is updated) or reject with a reason the resident will see.
        </p>
        <Button variant="ghost" onClick={reload} loading={pending.loading} aria-label="Refresh">
          {!pending.loading && <RefreshCw className="w-3.5 h-3.5" />} Refresh
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={<CheckCircle2 className="w-8 h-8" />} title="Nothing to verify" hint="New submissions from residents will appear here." />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Submitted</th>
              <th className={thCls}>Flat</th>
              <th className={thCls}>Mode</th>
              <th className={thCls}>Paid on</th>
              <th className={thCls}>UTR / reference</th>
              <th className={`${thCls} text-right`}>Amount</th>
              <th className={thCls}></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                <td className={`${tdCls} whitespace-nowrap text-zinc-500`}>
                  {new Date(p.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                  {p.submittedByType === "staff" && <span className="block text-[10px]">recorded by staff</span>}
                </td>
                <td className={`${tdCls} font-semibold whitespace-nowrap`}>{p.flatLabel}</td>
                <td className={tdCls}>{MODE_LABEL[p.paymentMode]}</td>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(p.paymentDate)}</td>
                <td className={`${tdCls} font-mono`}>
                  {p.utrReference ?? p.chequeNumber ?? "—"}
                </td>
                <td className={`${tdCls} ${numCls} font-semibold`}>{inr(p.amount)}</td>
                <td className={`${tdCls} text-right whitespace-nowrap`}>
                  {perms.canCollect ? (
                    <div className="flex gap-1 justify-end">
                      <Button variant="ghost" onClick={() => setOpen({ id: p.id, action: "reject" })} aria-label={`Reject payment from ${p.flatLabel}`}>
                        <XCircle className="w-3.5 h-3.5" />
                      </Button>
                      <Button variant="secondary" onClick={() => setOpen({ id: p.id, action: null })}>
                        Review
                      </Button>
                    </div>
                  ) : (
                    <Button variant="ghost" onClick={() => setOpen({ id: p.id, action: null })}>
                      View
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {staleOnline.length > 0 && (
        <Card className="p-4 space-y-3">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <Clock className="w-4 h-4" /> Online payments not confirmed
            </h3>
            <p className="text-[11px] text-zinc-500">
              Razorpay checkouts started more than 30 minutes ago that were never confirmed. Usually the resident closed the
              window — but if money was debited, &quot;Check with Razorpay&quot; will confirm it and issue the receipt.
            </p>
          </div>
          <TableWrap>
            <tbody>
              {staleOnline.map((p) => (
                <tr key={p.id}>
                  <td className={`${tdCls} text-zinc-500 whitespace-nowrap`}>{new Date(p.createdAt).toLocaleString("en-IN")}</td>
                  <td className={`${tdCls} font-semibold`}>{p.flatLabel}</td>
                  <td className={`${tdCls} font-mono text-[11px]`}>{p.gatewayOrderId ?? "—"}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(p.amount)}</td>
                  <td className={`${tdCls} text-right`}>
                    <Button variant="ghost" onClick={() => setOpen({ id: p.id, action: null })}>
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
      )}

      {open && (
        <PaymentDetailModal
          key={open.id}
          paymentId={open.id}
          perms={perms}
          depositAccounts={depositAccounts}
          initialAction={open.action}
          onClose={() => setOpen(null)}
          onChanged={reload}
        />
      )}
    </div>
  );
}
