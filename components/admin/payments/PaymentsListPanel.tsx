"use client";

import { useState } from "react";
import { ListChecks, RefreshCw, X } from "lucide-react";
import { Button, Card, EmptyState, ErrorBanner, Field, Loading, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { MODE_LABEL, PaymentStatusBadge, fmtDate, inr, useLoad, type PaymentRow } from "@/components/collections/shared";
import { PaymentDetailModal } from "./PaymentDetailModal";
import type { PayPanelProps } from "./PaymentsClient";

export function PaymentsListPanel({ flats, perms, depositAccounts }: PayPanelProps) {
  const [status, setStatus] = useState("");
  const [mode, setMode] = useState("");
  const [flatId, setFlatId] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const qs = new URLSearchParams();
  if (status) qs.set("status", status);
  if (mode) qs.set("mode", mode);
  if (flatId) qs.set("flatId", flatId);
  const list = useLoad<{ payments: PaymentRow[] }>(`/api/admin/payments?${qs}`);
  const rows = list.data?.payments;
  const anyFilter = !!(status || mode || flatId);

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-44">
            <Field label="Status">
              <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
                <option value="">All</option>
                <option value="pending_verification">Awaiting verification</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="reversed">Reversed</option>
                <option value="initiated">Online checkout started</option>
                <option value="failed">Failed</option>
              </select>
            </Field>
          </div>
          <div className="w-40">
            <Field label="Mode">
              <select value={mode} onChange={(e) => setMode(e.target.value)} className={inputCls}>
                <option value="">All</option>
                {Object.entries(MODE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-52">
            <Field label="Flat">
              <select value={flatId} onChange={(e) => setFlatId(e.target.value)} className={inputCls}>
                <option value="">All flats</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex gap-1 ml-auto">
            {anyFilter && (
              <Button variant="ghost" onClick={() => { setStatus(""); setMode(""); setFlatId(""); }}>
                <X className="w-3.5 h-3.5" /> Clear
              </Button>
            )}
            <Button variant="ghost" onClick={list.reload} loading={list.loading} aria-label="Refresh">
              {!list.loading && <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </Button>
          </div>
        </div>
      </Card>

      {!rows ? (
        <Loading error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<ListChecks className="w-8 h-8" />} title="No payments found" hint={anyFilter ? "Try clearing the filters." : undefined} />
      ) : (
        <>
          <ErrorBanner message={list.error} />
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Paid on</th>
                <th className={thCls}>Flat</th>
                <th className={thCls}>Mode</th>
                <th className={thCls}>Reference</th>
                <th className={`${thCls} text-right`}>Amount</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} onClick={() => setOpenId(p.id)} className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                  <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(p.paymentDate)}</td>
                  <td className={`${tdCls} font-semibold whitespace-nowrap`}>{p.flatLabel}</td>
                  <td className={tdCls}>{MODE_LABEL[p.paymentMode]}</td>
                  <td className={`${tdCls} font-mono text-[11px]`}>
                    {p.utrReference ?? p.chequeNumber ?? p.gatewayPaymentId ?? "—"}
                  </td>
                  <td className={`${tdCls} ${numCls} font-semibold`}>{inr(p.amount)}</td>
                  <td className={tdCls}>
                    <PaymentStatusBadge status={p.status} />
                  </td>
                  <td className={`${tdCls} font-mono text-[11px] whitespace-nowrap`}>
                    {p.receiptId ? (
                      <a
                        href={`/print/receipt/${p.receiptId}`}
                        target="_blank"
                        rel="noopener"
                        onClick={(e) => e.stopPropagation()}
                        className={`hover:underline ${p.receiptStatus === "cancelled" ? "line-through text-zinc-400" : "text-emerald-700 dark:text-emerald-400"}`}
                      >
                        {p.receiptNumber}
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          {rows.length >= 200 && <p className="text-[11px] text-zinc-400">Showing the latest 200. Use the filters to narrow down.</p>}
        </>
      )}

      {openId && (
        <PaymentDetailModal
          key={openId}
          paymentId={openId}
          perms={perms}
          depositAccounts={depositAccounts}
          onClose={() => setOpenId(null)}
          onChanged={list.reload}
        />
      )}
    </div>
  );
}
