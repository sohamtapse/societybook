"use client";

import { useState } from "react";
import { Download, Printer, ReceiptText, RefreshCw } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Loading, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { MODE_LABEL, fmtDate, inr, todayIndia, useLoad, type PaymentMode } from "@/components/collections/shared";
import type { PayPanelProps } from "./PaymentsClient";

interface ReceiptRow {
  id: string;
  receiptNumber: string;
  receiptDate: string;
  amount: string;
  status: "issued" | "cancelled";
  flatId: string;
  flatLabel: string;
  paymentId: string;
  paymentMode: PaymentMode;
  reference: string | null;
}

function csvCell(v: string) {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function ReceiptsPanel({ flats }: PayPanelProps) {
  const today = todayIndia();
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const [flatId, setFlatId] = useState("");

  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (flatId) qs.set("flatId", flatId);
  const valid = !from || !to || from <= to;
  const list = useLoad<{ receipts: ReceiptRow[]; totalIssued: string }>(valid ? `/api/admin/receipts?${qs}` : null);
  const rows = list.data?.receipts;

  function downloadCsv() {
    if (!rows) return;
    const lines = [
      ["Receipt no.", "Date", "Flat", "Mode", "Reference", "Amount", "Status"].join(","),
      ...rows.map((r) =>
        [r.receiptNumber, r.receiptDate, r.flatLabel, MODE_LABEL[r.paymentMode] ?? r.paymentMode, r.reference ?? "", r.amount, r.status]
          .map((v) => csvCell(String(v)))
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `receipts_${from || "start"}_${to || "today"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-40">
            <Field label="From">
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <div className="w-40">
            <Field label="To">
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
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
            <Button variant="secondary" onClick={downloadCsv} disabled={!rows?.length}>
              <Download className="w-3.5 h-3.5" /> CSV
            </Button>
            <Button variant="ghost" onClick={list.reload} loading={list.loading} aria-label="Refresh">
              {!list.loading && <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </Button>
          </div>
        </div>
      </Card>

      {!valid ? (
        <ErrorBanner message="The From date must be on or before the To date." />
      ) : !rows ? (
        <Loading error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<ReceiptText className="w-8 h-8" />} title="No receipts in this period" />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Receipt no.</th>
              <th className={thCls}>Date</th>
              <th className={thCls}>Flat</th>
              <th className={thCls}>Mode</th>
              <th className={thCls}>Reference</th>
              <th className={`${thCls} text-right`}>Amount</th>
              <th className={thCls}></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.status === "cancelled" ? "opacity-60" : ""}>
                <td className={`${tdCls} font-mono whitespace-nowrap`}>
                  {r.receiptNumber}
                  {r.status === "cancelled" && (
                    <span className="ml-1.5">
                      <Badge tone="red">Cancelled</Badge>
                    </span>
                  )}
                </td>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(r.receiptDate)}</td>
                <td className={`${tdCls} whitespace-nowrap`}>{r.flatLabel}</td>
                <td className={tdCls}>{MODE_LABEL[r.paymentMode] ?? r.paymentMode}</td>
                <td className={`${tdCls} font-mono text-[11px]`}>{r.reference ?? "—"}</td>
                <td className={`${tdCls} ${numCls} ${r.status === "cancelled" ? "line-through" : "font-semibold"}`}>{inr(r.amount)}</td>
                <td className={`${tdCls} text-right`}>
                  <a href={`/print/receipt/${r.id}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline">
                    <Printer className="w-3 h-3" /> Print
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold bg-zinc-50 dark:bg-zinc-900">
              <td className={tdCls} colSpan={5}>
                Total issued ({rows.filter((r) => r.status === "issued").length} receipts, cancelled excluded)
              </td>
              <td className={`${tdCls} ${numCls}`}>{inr(list.data!.totalIssued)}</td>
              <td className={tdCls}></td>
            </tr>
          </tfoot>
        </TableWrap>
      )}
    </div>
  );
}
