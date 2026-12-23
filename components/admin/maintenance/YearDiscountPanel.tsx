"use client";

import { useState } from "react";
import { CalendarHeart, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Loading, Modal, inputCls } from "@/components/admin/accounting/ui";
import { useConfirm } from "@/components/ui/confirm";
import { toastError, useToast } from "@/components/ui/toast";
import { call, cleanAmount, errMsg, fmtDate, inr, todayIndia, useLoad } from "@/components/collections/shared";
import { periodLabel } from "@/lib/services/collections/period";
import type { MaintPanelProps } from "./MaintenanceClient";

type DiscountType = "percent" | "fixed" | "months_free";

interface Offer {
  id: string;
  startsOn: string;
  yearLabel: string;
  lastPaymentDate: string;
  discountType: DiscountType;
  value: string;
  isActive: boolean;
  open: boolean;
  givenCount: number;
  givenTotal: string;
  discounts: Array<{ id: string; flatId: string; flatLabel: string; amount: string; createdAt: string; reversed: boolean }>;
}

const plain = (v: string) => v.replace(/\.00$/, "");

function terms(o: { discountType: DiscountType; value: string }) {
  if (o.discountType === "percent") return `${plain(o.value)}% off the year's charges`;
  if (o.discountType === "fixed") return `${inr(o.value)} off`;
  return `${plain(o.value)} month${plain(o.value) === "1" ? "" : "s"} free`;
}

export function YearDiscountPanel({ perms, fyStartMonth }: MaintPanelProps & { fyStartMonth: number }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const { data, error, reload } = useLoad<{ offers: Offer[] }>("/api/admin/maintenance/year-offers");
  const [editing, setEditing] = useState<Offer | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!data) return <Loading error={error} />;

  async function act(o: Offer, run: () => Promise<unknown>, done: string) {
    setBusyId(o.id);
    try {
      await run();
      toast.success(done);
      reload();
    } catch (e) {
      toastError(toast, e, "Couldn't save the change");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(o: Offer) {
    const ok = await askConfirm({ title: `Delete the ${o.yearLabel} discount?`, message: "No member has received it yet.", confirmLabel: "Delete" });
    if (ok) await act(o, () => call(`/api/admin/maintenance/year-offers/${o.id}`, { method: "DELETE" }), "Discount deleted.");
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Optional. Members who clear their dues and pay the whole year by the last date get this discount, however they pay. Bills stay at the
          full amount; the discount is added to the flat&apos;s advance. Choose which charges it counts under Charge heads.
        </p>
        {perms.canConfigure && (
          <Button onClick={() => setEditing("new")}>
            <Plus className="w-3.5 h-3.5" /> Add discount
          </Button>
        )}
      </div>

      {data.offers.length === 0 ? (
        <EmptyState icon={<CalendarHeart className="w-8 h-8" />} title="No full-year discount" hint="Members can still pay ahead; they just don't get a discount." />
      ) : (
        data.offers.map((o) => (
          <Card key={o.id} className="p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-sm font-semibold flex items-center gap-2">
                  {o.yearLabel}
                  {o.open ? <Badge tone="emerald">Open</Badge> : o.isActive ? <Badge>Last date passed</Badge> : <Badge>Off</Badge>}
                </div>
                <div className="text-xs text-zinc-500">
                  {terms(o)} · pay by {fmtDate(o.lastPaymentDate)}
                </div>
              </div>
              {perms.canConfigure && (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    loading={busyId === o.id}
                    onClick={() =>
                      act(
                        o,
                        () => call(`/api/admin/maintenance/year-offers/${o.id}`, { method: "PATCH", body: { isActive: !o.isActive } }),
                        o.isActive ? "Discount turned off. Discounts already given stay." : "Discount turned on."
                      )
                    }
                  >
                    {o.isActive ? "Turn off" : "Turn on"}
                  </Button>
                  <Button variant="ghost" onClick={() => setEditing(o)} aria-label={`Edit ${o.yearLabel}`}>
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                  {o.discounts.length === 0 && (
                    <Button variant="ghost" onClick={() => remove(o)} disabled={busyId === o.id} aria-label={`Delete ${o.yearLabel}`}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
            <div className="text-xs">
              {o.givenCount === 0 ? (
                <span className="text-zinc-500">No flat has received it yet.</span>
              ) : (
                <>
                  Given to {o.givenCount} flat{o.givenCount === 1 ? "" : "s"}, {inr(o.givenTotal)} in all.
                </>
              )}
              {o.discounts.length > 0 && (
                <button
                  onClick={() => setOpenId(openId === o.id ? null : o.id)}
                  aria-expanded={openId === o.id}
                  className="ml-2 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  {openId === o.id ? "Hide flats" : "Show flats"}
                </button>
              )}
            </div>
            {openId === o.id && (
              <ul className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
                {o.discounts.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <span>
                      <span className="font-semibold">{d.flatLabel}</span> <span className="text-zinc-500">{fmtDate(d.createdAt.slice(0, 10))}</span>
                      {d.reversed && <span className="ml-2 text-zinc-500">Taken back (payment reversed)</span>}
                    </span>
                    <span className={`font-mono ${d.reversed ? "line-through text-zinc-400" : ""}`}>{inr(d.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))
      )}

      {editing && (
        <OfferModal
          offer={editing === "new" ? null : editing}
          taken={data.offers.map((o) => Number(o.startsOn.slice(0, 4)))}
          fyStartMonth={fyStartMonth}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function OfferModal({
  offer,
  taken,
  fyStartMonth,
  onClose,
  onSaved,
}: {
  offer: Offer | null;
  taken: number[];
  fyStartMonth: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [y, m] = todayIndia().split("-").map(Number);
  const thisYear = m >= fyStartMonth ? y : y - 1;
  const free = [thisYear, thisYear + 1].filter((v) => !taken.includes(v));
  const startOf = (v: number) => `${v}-${String(fyStartMonth).padStart(2, "0")}-01`;
  const [year, setYear] = useState(free[0] ?? thisYear);
  const startsOn = offer?.startsOn ?? startOf(year);
  const [last, setLast] = useState(offer?.lastPaymentDate ?? "");
  const [type, setType] = useState<DiscountType>(offer?.discountType ?? "percent");
  const [value, setValue] = useState(offer ? plain(offer.value) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const yearEnd = new Date(Date.UTC(Number(startsOn.slice(0, 4)) + 1, Number(startsOn.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const v = cleanAmount(value);
    if (!v) return setError("Enter the discount, e.g. 5.");
    if (!last) return setError("Choose the last date to pay.");
    setError(null);
    setBusy(true);
    const body = { lastPaymentDate: last, discountType: type, value: v };
    try {
      if (offer) await call(`/api/admin/maintenance/year-offers/${offer.id}`, { method: "PATCH", body });
      else await call("/api/admin/maintenance/year-offers", { body: { ...body, startYear: year } });
      toast.success(offer ? "Discount updated." : "Discount added.");
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={offer ? `Edit ${offer.yearLabel} discount` : "Add full-year discount"} icon={<CalendarHeart className="w-4 h-4" />} onClose={onClose}>
      {!offer && free.length === 0 ? (
        <p className="text-sm text-zinc-500">This year and next year already have a discount. Edit those instead.</p>
      ) : (
        <form onSubmit={save} className="space-y-3">
          {!offer && (
            <Field label="Year">
              <select
                value={year}
                onChange={(e) => {
                  setYear(Number(e.target.value));
                  setLast("");
                }}
                className={inputCls}
              >
                {free.map((v) => (
                  <option key={v} value={v}>
                    {periodLabel(v, fyStartMonth, 12)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Discount">
              <select value={type} onChange={(e) => setType(e.target.value as DiscountType)} className={inputCls}>
                <option value="percent">Percentage</option>
                <option value="fixed">Fixed amount per flat</option>
                <option value="months_free">Months free</option>
              </select>
            </Field>
            <Field label={type === "percent" ? "Percent" : type === "fixed" ? "Amount (₹)" : "Months"}>
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                inputMode="decimal"
                className={`${inputCls} font-mono`}
                placeholder={type === "fixed" ? "1000" : type === "percent" ? "5" : "1"}
                required
              />
            </Field>
          </div>
          <Field label="Last date to pay" hint="Money received after this date doesn't count towards the discount.">
            <input type="date" value={last} min={startsOn} max={yearEnd} onChange={(e) => setLast(e.target.value)} className={inputCls} required />
          </Field>
          {offer && offer.givenCount > 0 && <p className="text-[11px] text-zinc-500">Discounts already given don&apos;t change.</p>}
          <ErrorBanner message={error} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {offer ? "Save changes" : "Add discount"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
