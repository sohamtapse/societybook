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

interface Head {
  id: string;
  code: string;
  name: string;
  calculationMethod: "fixed_per_flat" | "per_sqft";
  defaultRate: string;
  accountId: string;
  accountCode: string | null;
  accountName: string | null;
  fundId: string | null;
  fundName: string | null;
  displayOrder: number;
  isActive: boolean;
}

export function HeadsPanel({
  perms,
  headAccounts,
  funds,
}: MaintPanelProps & { headAccounts: HeadAccountOpt[]; funds: FundOpt[] }) {
  const { data, error, reload: load } = useLoad<{ heads: Head[] }>("/api/admin/maintenance/heads");
  const heads = data?.heads ?? null;
  const [editing, setEditing] = useState<Head | "new" | null>(null);

  if (!heads) return <Loading error={error} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Charge heads are the lines on every bill — e.g. Maintenance, Sinking fund, Repairs fund, Parking. A head is either a
          fixed amount per flat or a rate per square foot of the flat&apos;s area.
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
                <td className={tdCls}>{h.calculationMethod === "per_sqft" ? "Per sq ft" : "Fixed per flat"}</td>
                <td className={`${tdCls} ${numCls}`}>
                  {inr(h.defaultRate)}
                  {h.calculationMethod === "per_sqft" && <span className="text-zinc-400"> /sq ft</span>}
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

function HeadModal({
  head,
  nextOrder,
  headAccounts,
  funds,
  onClose,
  onSaved,
}: {
  head: Head | null;
  nextOrder: number;
  headAccounts: HeadAccountOpt[];
  funds: FundOpt[];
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
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(rate.trim())) return setError("Rate should be an amount like 2500 or 3.50.");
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
      defaultRate: rate.trim(),
      displayOrder: ord,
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
          };
          if (k === "accountId" || k === "fundId") continue;
          if (before[k] !== v) patch[k] = v;
        }
        if (target !== initialTarget) Object.assign(patch, targetFields);
        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }
        await call(`/api/admin/maintenance/heads/${head.id}`, { method: "PATCH", body: patch });
        toast.success("Charge head updated.");
      } else {
        await call("/api/admin/maintenance/heads", { body: payload });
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
            </select>
          </Field>
          <Field label={method === "per_sqft" ? "Rate per sq ft (₹)" : "Amount per flat (₹)"}>
            <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className={`${inputCls} font-mono`} placeholder={method === "per_sqft" ? "3.50" : "2500"} required />
          </Field>
        </div>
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
