"use client";

import { useMemo, useState } from "react";
import { Ban, FileStack, RefreshCw, X } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  Spinner,
  TableWrap,
  inputCls,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import {
  KeyValue,
  MODE_LABEL,
  MONTHS,
  PayStateBadge,
  call,
  errMsg,
  fmtDate,
  inr,
  todayIndia,
  useLoad,
  type BillPenalty,
  type Demand,
  type PaymentMode,
} from "@/components/collections/shared";
import { periodLabel } from "@/lib/services/collections/period";
import type { BillsFilter, MaintPanelProps } from "./MaintenanceClient";

interface Run {
  id: string;
  billingYear: number;
  billingMonth: number;
  periodMonths: number;
  demandCount: number;
  totalAmount: string;
  createdAt: string;
}
const EMPTY_RUNS: Run[] = [];

export function BillsPanel({ flats, perms, initialFilter }: MaintPanelProps & { initialFilter: BillsFilter }) {
  const [filter, setFilter] = useState<BillsFilter>(initialFilter);
  const [openId, setOpenId] = useState<string | null>(null);

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const list = useLoad<{ demands: Demand[] }>(`/api/admin/maintenance/demands?${qs}`);
  const demands = list.data?.demands ?? null;
  const { error, loading } = list;
  const runs = useLoad<{ runs: Run[] }>("/api/admin/maintenance/runs").data?.runs ?? EMPTY_RUNS;

  // Years present in billing runs, plus the current year, newest first.
  const years = useMemo(() => {
    const s = new Set<number>(runs.map((r) => r.billingYear));
    s.add(Number(todayIndia().slice(0, 4)));
    if (filter.billingYear) s.add(filter.billingYear);
    return [...s].sort((a, b) => b - a);
  }, [runs, filter.billingYear]);

  const totals = useMemo(() => {
    const sum = (k: "totalAmount" | "paidAmount" | "balance") =>
      (demands ?? [])
        .filter((d) => d.payState !== "cancelled")
        .reduce((s, d) => s + BigInt(d[k].replace(".", "")), BigInt(0));
    const fmt = (p: bigint) => `${p / BigInt(100)}.${String(p % BigInt(100)).padStart(2, "0")}`;
    return { total: fmt(sum("totalAmount")), paid: fmt(sum("paidAmount")), balance: fmt(sum("balance")) };
  }, [demands]);

  const set = (patch: Partial<BillsFilter>) => setFilter((f) => ({ ...f, ...patch }));
  const runLabel = filter.runId ? runs.find((r) => r.id === filter.runId) : null;
  const anyFilter = Object.values(filter).some((v) => v !== undefined && v !== "");

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-52">
            <Field label="Flat">
              <select value={filter.flatId ?? ""} onChange={(e) => set({ flatId: e.target.value || undefined })} className={inputCls}>
                <option value="">All flats</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-32">
            <Field label="Month">
              <select
                value={filter.billingMonth ?? ""}
                onChange={(e) => set({ billingMonth: e.target.value ? Number(e.target.value) : undefined })}
                className={inputCls}
              >
                <option value="">Any</option>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-24">
            <Field label="Year">
              <select
                value={filter.billingYear ?? ""}
                onChange={(e) => set({ billingYear: e.target.value ? Number(e.target.value) : undefined })}
                className={inputCls}
              >
                <option value="">Any</option>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-40">
            <Field label="Status">
              <select value={filter.payState ?? ""} onChange={(e) => set({ payState: e.target.value || undefined })} className={inputCls}>
                <option value="">All</option>
                <option value="outstanding">Outstanding (unpaid + part paid)</option>
                <option value="unpaid">Unpaid</option>
                <option value="partially_paid">Part paid</option>
                <option value="paid">Paid</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </Field>
          </div>
          <div className="flex gap-1 ml-auto">
            {anyFilter && (
              <Button variant="ghost" onClick={() => setFilter({})}>
                <X className="w-3.5 h-3.5" /> Clear
              </Button>
            )}
            <Button variant="ghost" onClick={list.reload} loading={loading} aria-label="Refresh">
              {!loading && <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </Button>
          </div>
        </div>
        {runLabel && (
          <div className="text-[11px] text-zinc-500 flex items-center gap-2">
            Showing bills from the run for {periodLabel(runLabel.billingYear, runLabel.billingMonth, runLabel.periodMonths)}
            <button className="underline cursor-pointer" onClick={() => set({ runId: undefined })}>
              show all
            </button>
          </div>
        )}
      </Card>

      {!demands ? (
        <Loading error={error} />
      ) : demands.length === 0 ? (
        <EmptyState
          icon={<FileStack className="w-8 h-8" />}
          title="No bills found"
          hint={anyFilter ? "Try clearing the filters." : perms.canGenerate ? "Generate bills from the Generate bills tab." : undefined}
        />
      ) : (
        <>
          <ErrorBanner message={error} />
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Bill no.</th>
                <th className={thCls}>Flat</th>
                <th className={thCls}>Period</th>
                <th className={thCls}>Due date</th>
                <th className={`${thCls} text-right`}>Amount</th>
                <th className={`${thCls} text-right`}>Paid</th>
                <th className={`${thCls} text-right`}>Balance</th>
                <th className={thCls}>Status</th>
              </tr>
            </thead>
            <tbody>
              {demands.map((d) => (
                <tr
                  key={d.id}
                  onClick={() => setOpenId(d.id)}
                  className={`cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${d.payState === "cancelled" ? "opacity-60" : ""}`}
                >
                  <td className={`${tdCls} font-mono whitespace-nowrap`}>
                    <button className="hover:underline cursor-pointer" onClick={() => setOpenId(d.id)}>
                      {d.demandNumber}
                    </button>
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{d.flatLabel}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>
                    {d.periodLabel}
                    {d.billType === "supplementary" && (
                      <span className="ml-1.5" title={d.extraReason ?? undefined}>
                        <Badge tone="violet">Extra</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(d.dueDate)}</td>
                  <td className={`${tdCls} ${numCls}`}>
                    {inr(d.totalAmount)}
                    {d.penaltyAmount !== "0.00" && <span className="block text-[10px] text-zinc-500">incl. {inr(d.penaltyAmount)} penalty</span>}
                  </td>
                  <td className={`${tdCls} ${numCls}`}>{inr(d.paidAmount)}</td>
                  <td className={`${tdCls} ${numCls} font-semibold`}>{inr(d.balance)}</td>
                  <td className={tdCls}>
                    <PayStateBadge state={d.payState} overdue={d.overdue} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold bg-zinc-50 dark:bg-zinc-900">
                <td className={tdCls} colSpan={4}>
                  {demands.length} bill{demands.length === 1 ? "" : "s"} (excluding cancelled)
                </td>
                <td className={`${tdCls} ${numCls}`}>{inr(totals.total)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(totals.paid)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(totals.balance)}</td>
                <td className={tdCls}></td>
              </tr>
            </tfoot>
          </TableWrap>
        </>
      )}

      {openId && (
        <BillDetailModal
          demandId={openId}
          canCancel={perms.canGenerate}
          onClose={() => setOpenId(null)}
          onChanged={list.reload}
        />
      )}
    </div>
  );
}

interface DemandDetail {
  demand: Demand;
  penalties: BillPenalty[];
  items: Array<{
    id: string;
    headId: string;
    description: string;
    amount: string;
    /** How the line was worked out (null on bills issued before this was recorded). */
    calculationMethod: string | null;
    rate: string | null;
    quantity: string | null;
    unitTypeName: string | null;
  }>;
  allocations: Array<{
    id: string;
    paymentId: string;
    amount: string;
    principal: string;
    interest: string;
    type: "payment" | "advance";
    reversedAt: string | null;
    createdAt: string;
    paymentDate: string;
    paymentMode: PaymentMode;
  }>;
}

function BillDetailModal({
  demandId,
  canCancel,
  onClose,
  onChanged,
}: {
  demandId: string;
  canCancel: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const detail = useLoad<DemandDetail>(`/api/admin/maintenance/demands/${demandId}`);
  const d = detail.data ?? null;
  const error = detail.error;
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelDate, setCancelDate] = useState(todayIndia());
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Penalties being removed: one, or all of the bill's.
  const [removing, setRemoving] = useState<BillPenalty[] | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);
  const livePenalties = d?.penalties.filter((p) => !p.waivedAt) ?? [];

  async function submitRemove(e: React.FormEvent) {
    e.preventDefault();
    if (!removing) return;
    if (removeReason.trim().length < 3) return setRemoveError("Please give a reason (at least 3 characters).");
    setBusy(true);
    setRemoveError(null);
    try {
      const r = await call<{ removed: string }>(`/api/admin/maintenance/demands/${demandId}/penalties/remove`, {
        body: { reason: removeReason.trim(), penaltyIds: removing.map((p) => p.id) },
      });
      toast.success(`Late penalty of ${inr(r.removed)} removed.`);
      setRemoving(null);
      setRemoveReason("");
      detail.reload();
      onChanged();
    } catch (e) {
      setRemoveError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const activeAllocs = d?.allocations.filter((a) => !a.reversedAt) ?? [];
  const cancellable = d && d.demand.status !== "cancelled" && activeAllocs.length === 0;

  async function submitCancel(e: React.FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setFormError("Please give a reason (at least 3 characters).");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const r = await call<{ voucherNumber: string }>(`/api/admin/maintenance/demands/${demandId}/cancel`, {
        body: { reason: reason.trim(), cancelDate },
      });
      toast.success(`Bill cancelled. Correction entry ${r.voucherNumber} posted.`);
      setCancelling(false);
      detail.reload();
      onChanged();
    } catch (e) {
      setFormError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={d ? `Bill ${d.demand.demandNumber}` : "Bill"} icon={<FileStack className="w-4 h-4" />} onClose={onClose} wide>
      {!d ? (
        error ? <ErrorBanner message={error} /> : <Spinner />
      ) : (
        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-x-6">
            <div>
              <KeyValue k="Flat" v={d.demand.flatLabel} />
              <KeyValue
                k="Period"
                v={
                  <span className="inline-flex items-center gap-1.5">
                    {d.demand.periodLabel}
                    {d.demand.billType === "supplementary" && <Badge tone="violet">Extra bill</Badge>}
                  </span>
                }
              />
              {d.demand.billType === "supplementary" && d.demand.extraReason && <KeyValue k="Reason" v={d.demand.extraReason} />}
              <KeyValue k="Bill date" v={fmtDate(d.demand.billDate)} />
              <KeyValue k="Due date" v={fmtDate(d.demand.dueDate)} />
            </div>
            <div>
              <KeyValue k="Status" v={<PayStateBadge state={d.demand.payState} overdue={d.demand.overdue} />} />
              <KeyValue k="Bill amount" v={inr(d.demand.totalAmount)} mono />
              <KeyValue k="Paid" v={inr(d.demand.paidAmount)} mono />
              <KeyValue k="Balance" v={<strong>{inr(d.demand.balance)}</strong>} mono />
            </div>
          </div>

          {d.demand.cancelReason && (
            <div className="p-3 rounded-lg text-xs bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400">
              <strong>Cancelled:</strong> {d.demand.cancelReason}
            </div>
          )}

          <div>
            <h3 className="text-xs font-bold mb-2">Charges</h3>
            <TableWrap>
              <tbody>
                {d.items.map((it) => (
                  <tr key={it.id}>
                    <td className={tdCls}>
                      {it.description}
                      {(basisText(it) || d.demand.periodMonths > 1) && (
                        <span className="block text-[10px] text-zinc-500">
                          {[basisText(it), d.demand.periodMonths > 1 ? `${d.demand.periodMonths} months` : ""].filter(Boolean).join(" × ")}
                        </span>
                      )}
                    </td>
                    <td className={`${tdCls} ${numCls}`}>{inr(it.amount)}</td>
                  </tr>
                ))}
                {d.demand.interestAmount !== "0.00" && (
                  <tr>
                    <td className={tdCls}>Interest on overdue dues</td>
                    <td className={`${tdCls} ${numCls}`}>{inr(d.demand.interestAmount)}</td>
                  </tr>
                )}
                {d.penalties.map((p) => (
                  <tr key={p.id}>
                    <td className={tdCls}>
                      <span className={p.waivedAt ? "line-through opacity-60" : ""}>Late penalty, {p.monthLabel}</span>
                      <span className="block text-[10px] text-zinc-500">
                        {p.type === "percent" ? `${Number(p.value)}% of ${inr(p.unpaid)} unpaid` : `${inr(p.unpaid)} was unpaid`} · added {fmtDate(p.chargedOn)}
                        {p.waivedAt && ` · removed: ${p.waiveReason}`}
                      </span>
                    </td>
                    <td className={`${tdCls} ${numCls}`}>
                      <span className={p.waivedAt ? "line-through opacity-60" : ""}>{inr(p.amount)}</span>
                      {canCancel && !p.waivedAt && d.demand.status !== "cancelled" && (
                        <button
                          type="button"
                          aria-label={`Remove penalty for ${p.monthLabel}`}
                          onClick={() => {
                            setRemoveError(null);
                            setRemoving([p]);
                          }}
                          className="block ml-auto text-[10px] font-sans font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                <tr className="font-semibold bg-zinc-50 dark:bg-zinc-900">
                  <td className={tdCls}>Total</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(d.demand.totalAmount)}</td>
                </tr>
              </tbody>
            </TableWrap>
          </div>

          {removing && (
            <form onSubmit={submitRemove} className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
              <p className="text-xs">
                Remove the late penalty for <strong>{removing.map((p) => p.monthLabel).join(", ")}</strong>? A correction entry is posted, and that
                month is not charged again.
              </p>
              <Field label="Reason (the resident can see it)">
                <input value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} className={inputCls} maxLength={1000} required autoFocus placeholder="e.g. Paid on time, cheque was entered late" />
              </Field>
              <ErrorBanner message={removeError} />
              <div className="flex flex-wrap gap-2 justify-end">
                {livePenalties.length > removing.length && (
                  <Button type="button" variant="ghost" onClick={() => setRemoving(livePenalties)}>
                    Select all {livePenalties.length} months
                  </Button>
                )}
                <Button type="button" variant="ghost" onClick={() => setRemoving(null)}>
                  Keep penalty
                </Button>
                <Button type="submit" variant="danger" loading={busy}>
                  Remove penalty
                </Button>
              </div>
            </form>
          )}

          <div>
            <h3 className="text-xs font-bold mb-2">Payments applied</h3>
            {d.allocations.length === 0 ? (
              <p className="text-xs text-zinc-500">No payments applied to this bill yet.</p>
            ) : (
              <TableWrap>
                <thead>
                  <tr>
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Source</th>
                    <th className={`${thCls} text-right`}>Interest / penalty</th>
                    <th className={`${thCls} text-right`}>Principal</th>
                    <th className={`${thCls} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {d.allocations.map((a) => (
                    <tr key={a.id} className={a.reversedAt ? "line-through opacity-50" : ""}>
                      <td className={tdCls}>{fmtDate(a.paymentDate)}</td>
                      <td className={tdCls}>
                        {a.type === "advance" ? "Advance adjusted" : MODE_LABEL[a.paymentMode] ?? a.paymentMode}
                        {a.reversedAt && <span className="ml-1 text-[10px] no-underline">(reversed)</span>}
                      </td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.interest)}</td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.principal)}</td>
                      <td className={`${tdCls} ${numCls}`}>{inr(a.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </div>

          {canCancel && d.demand.status !== "cancelled" && (
            <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4">
              {!cancellable ? (
                <p className="text-[11px] text-zinc-500">
                  This bill has payments applied. To cancel it, first reverse those payments from Payments &amp; Receipts.
                </p>
              ) : !cancelling ? (
                <Button variant="secondary" onClick={() => setCancelling(true)}>
                  <Ban className="w-3.5 h-3.5" /> Cancel this bill
                </Button>
              ) : (
                <form onSubmit={submitCancel} className="space-y-3">
                  <p className="text-[11px] text-zinc-500">
                    Cancelling posts a correction entry that reverses this bill in the ledger. The bill itself stays on record,
                    marked cancelled. You can then generate a fresh bill for this flat and period.
                  </p>
                  <div className="grid sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <Field label="Reason">
                        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} maxLength={1000} required autoFocus placeholder="e.g. Wrong area used for this flat" />
                      </Field>
                    </div>
                    <Field label="Cancellation date">
                      <input type="date" value={cancelDate} min={d.demand.billDate} max={todayIndia()} onChange={(e) => setCancelDate(e.target.value)} className={inputCls} required />
                    </Field>
                  </div>
                  <ErrorBanner message={formError} />
                  <div className="flex gap-2 justify-end">
                    <Button type="button" variant="ghost" onClick={() => setCancelling(false)}>
                      Keep bill
                    </Button>
                    <Button type="submit" variant="danger" loading={busy}>
                      Cancel bill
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

/** "2BHK rate", "850 sq ft × ₹3.50" or "Fixed per flat" for a bill line (empty for older bills). */
function basisText(it: { calculationMethod: string | null; rate: string | null; quantity: string | null; unitTypeName: string | null }) {
  if (it.calculationMethod === "per_unit_type") return `${it.unitTypeName ?? "Unit type"} rate`;
  if (it.calculationMethod === "per_sqft" && it.quantity && it.rate) return `${it.quantity} sq ft × ${inr(it.rate)}`;
  if (it.calculationMethod === "fixed_per_flat") return "Fixed per flat";
  if (it.calculationMethod === "unit_override") return "Special amount for this unit";
  return "";
}
