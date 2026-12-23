"use client";

import { useMemo, useState } from "react";
import { BadgePercent, Pencil, Plus, Trash2 } from "lucide-react";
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
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { call, errMsg, fmtDate, inr, useLoad } from "@/components/collections/shared";
import type { MaintPanelProps } from "./MaintenanceClient";

interface Override {
  id: string;
  headId: string;
  headName: string;
  headActive: boolean;
  flatId: string;
  flatLabel: string;
  unitTypeName: string | null;
  amount: string;
  reason: string;
  normalAmount: string | null;
  normalText: string;
  updatedAt: string;
}
interface UnitOpt {
  id: string;
  label: string;
  unitTypeName: string | null;
}
interface HeadOpt {
  id: string;
  name: string;
  isActive: boolean;
}

/**
 * Special amounts: one unit pays a different amount on one charge head (a committee decision).
 * Billing uses it in place of the head's normal amount; 0 means not charged to that unit.
 */
export function SpecialAmountsPanel({ perms }: MaintPanelProps) {
  const { data, error, reload } = useLoad<{ overrides: Override[]; units: UnitOpt[]; heads: HeadOpt[] }>(
    "/api/admin/maintenance/special-amounts"
  );
  const [editing, setEditing] = useState<Override | "new" | null>(null);
  const [q, setQ] = useState("");
  const toast = useToast();
  const askConfirm = useConfirm();

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const all = data?.overrides ?? [];
    return s ? all.filter((o) => `${o.flatLabel} ${o.headName} ${o.reason}`.toLowerCase().includes(s)) : all;
  }, [data, q]);

  if (!data) return <Loading error={error} />;

  async function remove(o: Override) {
    const ok = await askConfirm({
      title: `Remove the special amount for ${o.flatLabel}?`,
      message: `From the next bill, ${o.flatLabel} pays the normal amount on "${o.headName}" (${
        o.normalAmount !== null ? inr(o.normalAmount) : o.normalText
      }). Bills already issued are not changed.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await call(`/api/admin/maintenance/special-amounts/${o.id}`, { method: "DELETE" });
      toast.success("Special amount removed.");
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          When the committee agrees that one unit pays a different amount on a charge head — e.g. Flat 304 pays ₹2,500 maintenance, or
          Shop 3 pays more because it also uses the terrace — set it here. Bills use it instead of the normal amount;{" "}
          <strong>0 means the head is not charged</strong> to that unit. Bills already issued never change.
        </p>
        {perms.canConfigure && (
          <Button onClick={() => setEditing("new")} disabled={!data.heads.length || !data.units.length}>
            <Plus className="w-3.5 h-3.5" /> Add special amount
          </Button>
        )}
      </div>

      {data.overrides.length === 0 ? (
        <EmptyState
          icon={<BadgePercent className="w-8 h-8" />}
          title="No special amounts"
          hint="Every unit pays the normal amount of each charge head."
        />
      ) : (
        <>
          {data.overrides.length > 8 && (
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search unit, head or reason" className={`${inputCls} max-w-xs`} />
          )}
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Unit</th>
                <th className={thCls}>Charge head</th>
                <th className={`${thCls} text-right`}>Normal amount</th>
                <th className={`${thCls} text-right`}>Special amount</th>
                <th className={thCls}>Reason</th>
                <th className={thCls}>Updated</th>
                {perms.canConfigure && <th className={thCls}></th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id}>
                  <td className={tdCls}>
                    <div className="font-semibold">{o.flatLabel}</div>
                    {o.unitTypeName && <div className="text-[11px] text-zinc-500">{o.unitTypeName}</div>}
                  </td>
                  <td className={tdCls}>
                    {o.headName} {!o.headActive && <Badge>Inactive head</Badge>}
                  </td>
                  <td className={`${tdCls} text-right font-mono tabular-nums text-zinc-500`}>
                    {o.normalAmount !== null ? inr(o.normalAmount) : <span className="font-sans text-xs">{o.normalText}</span>}
                  </td>
                  <td className={`${tdCls} text-right font-mono tabular-nums font-semibold`}>
                    {Number(o.amount) === 0 ? <Badge tone="amber">Not charged</Badge> : inr(o.amount)}
                  </td>
                  <td className={`${tdCls} text-xs max-w-xs`}>{o.reason}</td>
                  <td className={`${tdCls} text-xs whitespace-nowrap`}>{fmtDate(o.updatedAt)}</td>
                  {perms.canConfigure && (
                    <td className={`${tdCls} text-right whitespace-nowrap`}>
                      <Button variant="ghost" onClick={() => setEditing(o)} aria-label={`Edit special amount for ${o.flatLabel}`}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button variant="ghost" onClick={() => remove(o)} aria-label={`Remove special amount for ${o.flatLabel}`}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </>
      )}

      {editing && (
        <OverrideModal
          override={editing === "new" ? null : editing}
          units={data.units}
          heads={data.heads}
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

function OverrideModal({
  override,
  units,
  heads,
  onClose,
  onSaved,
}: {
  override: Override | null;
  units: UnitOpt[];
  heads: HeadOpt[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [flatId, setFlatId] = useState(override?.flatId ?? "");
  const [headId, setHeadId] = useState(override?.headId ?? heads.find((h) => h.isActive)?.id ?? "");
  const [amount, setAmount] = useState(override?.amount ?? "");
  const [reason, setReason] = useState(override?.reason ?? "");
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unitChoices = useMemo(() => {
    const s = find.trim().toLowerCase();
    return s ? units.filter((u) => u.id === flatId || `${u.label} ${u.unitTypeName ?? ""}`.toLowerCase().includes(s)) : units;
  }, [units, find, flatId]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!flatId) return setError("Choose the unit.");
    if (!headId) return setError("Choose the charge head.");
    if (!/^\d+(\.\d{1,2})?$/.test(amount.trim())) return setError("Enter the amount in rupees (0 or more, up to 2 decimals).");
    if (reason.trim().length < 3) return setError("Give the reason, e.g. the committee decision and its date.");
    setError(null);
    setBusy(true);
    try {
      await call("/api/admin/maintenance/special-amounts", {
        method: "PUT",
        body: { flatId, headId, amount: amount.trim(), reason: reason.trim() },
      });
      toast.success(override ? "Special amount updated." : "Special amount saved. It applies from the next bill.");
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={override ? `Special amount · ${override.flatLabel}` : "Add special amount"}
      icon={<BadgePercent className="w-4 h-4" />}
      onClose={onClose}
    >
      <form onSubmit={save} className="space-y-3">
        {override ? (
          <div className="text-xs text-zinc-600 dark:text-zinc-400">
            <strong>{override.flatLabel}</strong> on <strong>{override.headName}</strong> · normal amount{" "}
            {override.normalAmount !== null ? inr(override.normalAmount) : override.normalText}
          </div>
        ) : (
          <>
            <Field label="Unit">
              {units.length > 15 && (
                <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a unit" className={`${inputCls} mb-1.5`} />
              )}
              <select value={flatId} onChange={(e) => setFlatId(e.target.value)} className={inputCls} required>
                <option value="">Choose a unit…</option>
                {unitChoices.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                    {u.unitTypeName ? ` (${u.unitTypeName})` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Charge head" hint="If this unit already has a special amount on this head, it is replaced.">
              <select value={headId} onChange={(e) => setHeadId(e.target.value)} className={inputCls} required>
                <option value="">Choose a head…</option>
                {heads.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                    {h.isActive ? "" : " (inactive)"}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        <Field label="Special amount (₹ per month)" hint="0 = this head is not charged to this unit.">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={`${inputCls} font-mono`} placeholder="2500" required autoFocus={!!override} />
        </Field>
        <Field label="Reason" hint="Kept with the special amount and in the audit log, e.g. “Committee resolution 12 Mar 2026”.">
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} rows={2} maxLength={500} required />
        </Field>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
