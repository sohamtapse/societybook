"use client";

import { useState } from "react";
import { Layers, Pencil, Plus } from "lucide-react";
import {
  Badge,
  Button,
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
import { useToast } from "@/components/ui/toast";
import { call, errMsg, inr, useLoad } from "@/components/collections/shared";
import type { FundOpt, HeadAccountOpt, MaintPanelProps } from "./MaintenanceClient";
import type { UnitType } from "./UnitTypesPanel";

interface Head {
  id: string;
  code: string;
  name: string;
  calculationMethod: "fixed_per_flat" | "per_sqft" | "per_unit_type";
  defaultRate: string;
  /** For per_unit_type heads: rate per type (null = not charged for that type). */
  typeRates: Array<{ unitTypeId: string; rate: string | null }>;
  accountId: string;
  accountCode: string | null;
  accountName: string | null;
  fundId: string | null;
  fundName: string | null;
  displayOrder: number;
  isActive: boolean;
  payAhead: boolean;
  yearDiscount: boolean;
}

export function HeadsPanel({
  perms,
  headAccounts,
  funds,
}: MaintPanelProps & { headAccounts: HeadAccountOpt[]; funds: FundOpt[] }) {
  const { data, error, reload: load } = useLoad<{ heads: Head[] }>("/api/admin/maintenance/heads");
  const types = useLoad<{ unitTypes: UnitType[] }>("/api/admin/maintenance/unit-types");
  const heads = data?.heads ?? null;
  const unitTypes = types.data?.unitTypes ?? null;
  const [editing, setEditing] = useState<Head | "new" | null>(null);

  if (!heads || !unitTypes) return <Loading error={error ?? types.error} />;
  const typeName = new Map(unitTypes.map((t) => [t.id, t.name]));

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Charge heads are the lines on every bill — e.g. Maintenance, Sinking fund, Repairs fund, Parking. A head is either a
          fixed amount per flat, a rate per square foot of the flat&apos;s area, or an amount per unit type (1BHK, 2BHK, Shop…).
        </p>
        {perms.canConfigure && (
          <Button onClick={() => setEditing("new")}>
            <Plus className="w-3.5 h-3.5" /> Add charge head
          </Button>
        )}
      </div>

      {heads.length === 0 ? (
        <EmptyState icon={<Layers className="w-8 h-8" />} title="No charge heads yet" hint={perms.canConfigure ? "Add your first head to start billing." : "Ask an admin to add charge heads."} />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Name</th>
              <th className={thCls}>Method</th>
              <th className={`${thCls} text-right`}>Rate</th>
              <th className={thCls}>Credited to</th>
              <th className={thCls}>Status</th>
              {perms.canConfigure && <th className={thCls}></th>}
            </tr>
          </thead>
          <tbody>
            {heads.map((h) => (
              <tr key={h.id} className={h.isActive ? "" : "opacity-50"}>
                <td className={`${tdCls} font-mono`}>{h.code}</td>
                <td className={`${tdCls} font-semibold`}>{h.name}</td>
                <td className={tdCls}>{METHOD_LABEL[h.calculationMethod]}</td>
                <td className={`${tdCls} ${h.calculationMethod === "per_unit_type" ? "text-right" : numCls}`}>
                  {h.calculationMethod === "per_unit_type" ? (
                    <TypeRatesSummary head={h} unitTypes={unitTypes} typeName={typeName} />
                  ) : (
                    <>
                      {inr(h.defaultRate)}
                      {h.calculationMethod === "per_sqft" && <span className="text-zinc-400"> /sq ft</span>}
                    </>
                  )}
                </td>
                <td className={`${tdCls} text-zinc-500`}>
                  {h.accountCode} {h.accountName}
                  {h.fundName && <span className="block text-[10px]">Fund: {h.fundName}</span>}
                </td>
                <td className={tdCls}>{h.isActive ? <Badge tone="emerald">Active</Badge> : <Badge>Inactive</Badge>}</td>
                {perms.canConfigure && (
                  <td className={`${tdCls} text-right`}>
                    <Button variant="ghost" onClick={() => setEditing(h)} aria-label={`Edit ${h.name}`}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {editing && (
        <HeadModal
          head={editing === "new" ? null : editing}
          nextOrder={heads.reduce((m, h) => Math.max(m, h.displayOrder), 0) + 10}
          headAccounts={headAccounts}
          funds={funds}
          unitTypes={unitTypes}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

const METHOD_LABEL: Record<Head["calculationMethod"], string> = {
  fixed_per_flat: "Fixed per flat",
  per_sqft: "Per sq ft",
  per_unit_type: "Per unit type",
};

/** "1BHK 2,000 · 2BHK 2,800 · Shop – Small n/a", with a warning for types that have no rate. */
function TypeRatesSummary({ head, unitTypes, typeName }: { head: Head; unitTypes: UnitType[]; typeName: Map<string, string> }) {
  const set = new Map(head.typeRates.map((r) => [r.unitTypeId, r.rate]));
  const missing = unitTypes.filter((t) => t.isActive && !set.has(t.id)).length;
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      {head.typeRates.map((r) => (
        <span key={r.unitTypeId} className="text-[11px] whitespace-nowrap">
          <span className="text-zinc-500">{typeName.get(r.unitTypeId)}</span>{" "}
          <span className="font-mono tabular-nums">{r.rate === null ? "not charged" : inr(r.rate)}</span>
        </span>
      ))}
      {missing > 0 && <span className="text-[10px] text-amber-700 dark:text-amber-400">{missing} type(s) without a rate</span>}
    </span>
  );
}

type RateMode = "rate" | "na" | "unset";

/** The head's saved rates in the grid's order (to detect whether the grid changed). */
function sortedRates(rates: Head["typeRates"], unitTypes: UnitType[]) {
  const by = new Map(rates.map((r) => [r.unitTypeId, r.rate]));
  return unitTypes.filter((t) => by.has(t.id)).map((t) => ({ unitTypeId: t.id, rate: by.get(t.id) ?? null }));
}

function HeadModal({
  head,
  nextOrder,
  headAccounts,
  funds,
  unitTypes,
  onClose,
  onSaved,
}: {
  head: Head | null;
  nextOrder: number;
  headAccounts: HeadAccountOpt[];
  funds: FundOpt[];
  unitTypes: UnitType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const defaultIncome = headAccounts.find((a) => a.systemKey === "maintenance_income");
  // "Credited to": the default maintenance income account, another income/liability ledger, or a fund.
  const initialTarget = head?.fundId
    ? `fund:${head.fundId}`
    : head && head.accountId !== defaultIncome?.id
      ? `acc:${head.accountId}`
      : "default";
  const [code, setCode] = useState(head?.code ?? "");
  const [name, setName] = useState(head?.name ?? "");
  const [method, setMethod] = useState<Head["calculationMethod"]>(head?.calculationMethod ?? "fixed_per_flat");
  const [rate, setRate] = useState(head?.defaultRate ?? "");
  const [target, setTarget] = useState(initialTarget);
  const [order, setOrder] = useState(String(head?.displayOrder ?? nextOrder));
  const [isActive, setIsActive] = useState(head?.isActive ?? true);
  const [payAhead, setPayAhead] = useState(head?.payAhead ?? true);
  const [yearDiscount, setYearDiscount] = useState(head?.yearDiscount ?? true);
  // Per-unit-type grid: for every type, an amount, "not charged" or "not set".
  const initialGrid = (): Record<string, { mode: RateMode; value: string }> => {
    const byType = new Map((head?.typeRates ?? []).map((r) => [r.unitTypeId, r.rate]));
    return Object.fromEntries(
      unitTypes.map((t) => {
        if (!byType.has(t.id)) return [t.id, { mode: "unset" as RateMode, value: "" }];
        const r = byType.get(t.id);
        return [t.id, r === null || r === undefined ? { mode: "na" as RateMode, value: "" } : { mode: "rate" as RateMode, value: r }];
      })
    );
  };
  const [grid, setGrid] = useState(initialGrid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fund-tracking accounts are chosen through their fund, not directly.
  const plainAccounts = headAccounts.filter((a) => !a.requiresFund);
  const usableFunds = funds.filter((f) => f.controlAccountId);
  // The head's current target may since have been deactivated: still show it so the form isn't misleading.
  const missingCurrent =
    head && initialTarget !== "default"
      ? initialTarget.startsWith("fund:")
        ? !usableFunds.some((f) => `fund:${f.id}` === initialTarget)
        : !plainAccounts.some((a) => `acc:${a.id}` === initialTarget)
      : false;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(c)) return setError("Code: letters, digits, - or _ only (max 32), e.g. MAINT.");
    if (!name.trim()) return setError("Enter a name.");
    const byType = method === "per_unit_type";
    if (!byType && !/^\d{1,10}(\.\d{1,2})?$/.test(String(rate).trim())) return setError("Rate should be an amount like 2500 or 3.50.");
    const typeRates: Array<{ unitTypeId: string; rate: string | null }> = [];
    if (byType) {
      if (!unitTypes.length) return setError("Add unit types first (Maintenance → Unit types).");
      for (const t of unitTypes) {
        const g = grid[t.id];
        if (g.mode === "na") typeRates.push({ unitTypeId: t.id, rate: null });
        else if (g.mode === "rate") {
          if (!/^\d{1,10}(\.\d{1,2})?$/.test(g.value.trim())) return setError(`${t.name}: enter an amount like 2500, or choose "Not charged".`);
          typeRates.push({ unitTypeId: t.id, rate: g.value.trim() });
        }
      }
      if (!typeRates.some((r) => r.rate !== null)) return setError("Enter an amount for at least one unit type.");
    }
    const ord = Number(order);
    if (!Number.isInteger(ord) || ord < 0 || ord > 1000) return setError("Display order must be a whole number 0–1000.");
    setError(null);
    setBusy(true);

    const targetFields =
      target === "default"
        ? head
          ? { accountId: defaultIncome?.id ?? null, fundId: null }
          : {}
        : target.startsWith("fund:")
          ? { fundId: target.slice(5), accountId: null }
          : { accountId: target.slice(4), fundId: null };
    const payload = {
      code: c,
      name: name.trim(),
      calculationMethod: method,
      // A per-unit-type head takes its amounts from the grid; its single rate is not used.
      defaultRate: byType ? (head ? head.defaultRate : "0") : String(rate).trim(),
      displayOrder: ord,
      payAhead,
      yearDiscount,
      ...targetFields,
      ...(head ? { isActive } : {}),
    };
    try {
      if (head) {
        // Only send what changed, so an unchanged target is not re-validated needlessly.
        const patch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(payload)) {
          const before: Record<string, unknown> = {
            code: head.code,
            name: head.name,
            calculationMethod: head.calculationMethod,
            defaultRate: head.defaultRate,
            displayOrder: head.displayOrder,
            isActive: head.isActive,
            payAhead: head.payAhead,
            yearDiscount: head.yearDiscount,
          };
          if (k === "accountId" || k === "fundId") continue;
          if (before[k] !== v) patch[k] = v;
        }
        if (target !== initialTarget) Object.assign(patch, targetFields);
        if (byType && JSON.stringify(typeRates) !== JSON.stringify(sortedRates(head.typeRates, unitTypes))) patch.typeRates = typeRates;
        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }
        await call(`/api/admin/maintenance/heads/${head.id}`, { method: "PATCH", body: patch });
        toast.success("Charge head updated.");
      } else {
        await call("/api/admin/maintenance/heads", { body: byType ? { ...payload, typeRates } : payload });
        toast.success("Charge head added.");
      }
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={head ? `Edit ${head.name}` : "Add charge head"} icon={<Layers className="w-4 h-4" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Code">
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} className={`${inputCls} font-mono`} maxLength={32} placeholder="MAINT" required autoFocus={!head} />
          </Field>
          <div className="col-span-2">
            <Field label="Name (shown on bills)">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={128} placeholder="Maintenance charges" required />
            </Field>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Calculation">
            <select value={method} onChange={(e) => setMethod(e.target.value as Head["calculationMethod"])} className={inputCls}>
              <option value="fixed_per_flat">Fixed amount per flat</option>
              <option value="per_sqft">Rate per sq ft of area</option>
              <option value="per_unit_type">Amount per unit type (1BHK, 2BHK, Shop…)</option>
            </select>
          </Field>
          {method !== "per_unit_type" && (
            <Field label={method === "per_sqft" ? "Rate per sq ft (₹)" : "Amount per flat (₹)"}>
              <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className={`${inputCls} font-mono`} placeholder={method === "per_sqft" ? "3.50" : "2500"} required />
            </Field>
          )}
        </div>
        {method === "per_unit_type" && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">Amount per unit type (₹ per month)</div>
            {unitTypes.length === 0 ? (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">No unit types yet. Add them under Maintenance → Unit types first.</p>
            ) : (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {unitTypes.map((t) => {
                  const g = grid[t.id] ?? { mode: "unset" as RateMode, value: "" };
                  const set = (patch: Partial<typeof g>) => setGrid((x) => ({ ...x, [t.id]: { ...g, ...patch } }));
                  return (
                    <div key={t.id} className={`flex items-center gap-2 px-3 py-1.5 ${t.isActive ? "" : "opacity-60"}`}>
                      <span className="flex-1 text-xs">
                        {t.name}
                        <span className="ml-1.5 text-[10px] text-zinc-400">{t.usage === "commercial" ? "Commercial" : "Residential"}</span>
                      </span>
                      <select
                        value={g.mode}
                        onChange={(e) => set({ mode: e.target.value as RateMode })}
                        className={`${inputCls} w-36 py-1`}
                        aria-label={`${t.name}: how it is charged`}
                      >
                        <option value="rate">Amount</option>
                        <option value="na">Not charged</option>
                        <option value="unset">Not set</option>
                      </select>
                      <input
                        value={g.mode === "rate" ? g.value : ""}
                        onChange={(e) => set({ value: e.target.value, mode: "rate" })}
                        disabled={g.mode !== "rate"}
                        inputMode="decimal"
                        placeholder={g.mode === "na" ? "—" : g.mode === "unset" ? "not set" : "2500"}
                        className={`${inputCls} w-28 py-1 font-mono text-right disabled:opacity-50`}
                        aria-label={`${t.name}: amount`}
                      />
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[10px] text-zinc-500">
              &quot;Not charged&quot; leaves the head off that type&apos;s bills. Units whose type is &quot;Not set&quot; are skipped when bills are generated, with the reason shown — they are never billed ₹0 by mistake.
            </p>
          </div>
        )}
        <Field label="Credited to" hint="Where the billed amount is recorded in the books. Funds (e.g. sinking fund) keep their own balance.">
          <select value={target} onChange={(e) => setTarget(e.target.value)} className={inputCls}>
            <option value="default">
              {defaultIncome ? `${defaultIncome.code} ${defaultIncome.name} (default)` : "Maintenance income (default)"}
            </option>
            {missingCurrent && head && (
              <option value={initialTarget}>
                {head.fundName ? `Fund: ${head.fundName}` : `${head.accountCode ?? ""} ${head.accountName ?? "Current account"}`} (current)
              </option>
            )}
            <optgroup label="Ledger accounts">
              {plainAccounts
                .filter((a) => a.id !== defaultIncome?.id)
                .map((a) => (
                  <option key={a.id} value={`acc:${a.id}`}>
                    {a.code} {a.name}
                  </option>
                ))}
            </optgroup>
            {usableFunds.length > 0 && (
              <optgroup label="Funds">
                {usableFunds.map((f) => (
                  <option key={f.id} value={`fund:${f.id}`}>
                    {f.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Display order" hint="Lower comes first on the bill.">
            <input value={order} onChange={(e) => setOrder(e.target.value)} inputMode="numeric" className={inputCls} />
          </Field>
          {head && (
            <label className="flex items-center gap-2 text-xs pb-6 cursor-pointer">
              <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active (included in new bills)
            </label>
          )}
        </div>
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2 text-xs">
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="checkbox" checked={payAhead} onChange={(e) => setPayAhead(e.target.checked)} className="mt-0.5" />
            <span>
              Include when members pay ahead
              <span className="block text-[11px] text-zinc-500">Untick for charges that change every time, like water.</span>
            </span>
          </label>
          <label className={`flex items-start gap-2 ${payAhead ? "cursor-pointer" : "opacity-50"}`}>
            <input type="checkbox" checked={payAhead && yearDiscount} disabled={!payAhead} onChange={(e) => setYearDiscount(e.target.checked)} className="mt-0.5" />
            <span>Count in the full-year discount, if the society gives one</span>
          </label>
        </div>
        {head && (
          <p className="text-[11px] text-zinc-500">Changes apply to bills generated from now on. Bills already issued are never changed.</p>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {head ? "Save changes" : "Add head"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
