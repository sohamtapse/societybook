"use client";

import { useMemo, useState } from "react";
import { Home, Pencil, Plus, Store, Trash2 } from "lucide-react";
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
import { call, errMsg, useLoad } from "@/components/collections/shared";
import type { MaintPanelProps } from "./MaintenanceClient";

export interface UnitType {
  id: string;
  code: string;
  name: string;
  usage: "residential" | "commercial";
  displayOrder: number;
  isActive: boolean;
  unitCount: number;
}
interface Unit {
  id: string;
  label: string;
  unitTypeId: string | null;
  areaSqFt: string | null;
}

export const USAGE_LABEL = { residential: "Residential", commercial: "Commercial" } as const;

/**
 * Unit types (1BHK, 2BHK, Shop - Small, ...) and which units have them. Charge heads set to
 * "Per unit type" bill each unit at its type's rate.
 */
export function UnitTypesPanel({ perms }: MaintPanelProps) {
  const { data, error, reload } = useLoad<{ unitTypes: UnitType[]; units: Unit[] }>("/api/admin/maintenance/unit-types");
  const [editing, setEditing] = useState<UnitType | "new" | null>(null);
  const toast = useToast();
  const askConfirm = useConfirm();

  if (!data) return <Loading error={error} />;
  const { unitTypes, units } = data;
  const unassigned = units.filter((u) => !u.unitTypeId).length;

  async function remove(t: UnitType) {
    const ok = await askConfirm({
      title: `Delete ${t.name}?`,
      message: "Its rates on charge heads are removed too. Bills already issued are not changed.",
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await call(`/api/admin/maintenance/unit-types/${t.id}`, { method: "DELETE" });
      toast.success(`${t.name} deleted.`);
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-2xl">
          Unit types group flats and shops that pay the same amount — e.g. 1BHK, 2BHK, 3BHK, Shop – Small. A charge head set to
          <strong> Per unit type</strong> bills each unit at its type&apos;s rate. Each type is residential or commercial.
        </p>
        {perms.canConfigure && (
          <Button onClick={() => setEditing("new")}>
            <Plus className="w-3.5 h-3.5" /> Add unit type
          </Button>
        )}
      </div>

      {unitTypes.length === 0 ? (
        <EmptyState
          icon={<Home className="w-8 h-8" />}
          title="No unit types yet"
          hint={perms.canConfigure ? "Add types such as 1BHK, 2BHK or Shop – Small, then assign them to units below." : "Ask an admin to add unit types."}
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Name</th>
              <th className={thCls}>Usage</th>
              <th className={`${thCls} text-right`}>Units</th>
              <th className={thCls}>Status</th>
              {perms.canConfigure && <th className={thCls}></th>}
            </tr>
          </thead>
          <tbody>
            {unitTypes.map((t) => (
              <tr key={t.id} className={t.isActive ? "" : "opacity-50"}>
                <td className={`${tdCls} font-mono`}>{t.code}</td>
                <td className={`${tdCls} font-semibold`}>{t.name}</td>
                <td className={tdCls}>
                  {t.usage === "commercial" ? (
                    <Badge tone="violet">
                      <Store className="w-3 h-3 inline -mt-0.5 mr-0.5" /> Commercial
                    </Badge>
                  ) : (
                    <Badge tone="blue">
                      <Home className="w-3 h-3 inline -mt-0.5 mr-0.5" /> Residential
                    </Badge>
                  )}
                </td>
                <td className={`${tdCls} text-right font-mono tabular-nums`}>{t.unitCount}</td>
                <td className={tdCls}>{t.isActive ? <Badge tone="emerald">Active</Badge> : <Badge>Inactive</Badge>}</td>
                {perms.canConfigure && (
                  <td className={`${tdCls} text-right whitespace-nowrap`}>
                    <Button variant="ghost" onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    {t.unitCount === 0 && (
                      <Button variant="ghost" onClick={() => remove(t)} aria-label={`Delete ${t.name}`}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {unitTypes.length > 0 && (
        <AssignSection
          unitTypes={unitTypes}
          units={units}
          unassigned={unassigned}
          canConfigure={perms.canConfigure}
          onSaved={reload}
        />
      )}

      {editing && (
        <UnitTypeModal
          type={editing === "new" ? null : editing}
          nextOrder={unitTypes.reduce((m, t) => Math.max(m, t.displayOrder), 0) + 10}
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

function AssignSection({
  unitTypes,
  units,
  unassigned,
  canConfigure,
  onSaved,
}: {
  unitTypes: UnitType[];
  units: Unit[];
  unassigned: number;
  canConfigure: boolean;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [filter, setFilter] = useState<string>("all"); // all | none | <typeId>
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const typeName = useMemo(() => new Map(unitTypes.map((t) => [t.id, t.name])), [unitTypes]);

  const shown = units.filter(
    (u) =>
      (filter === "all" || (filter === "none" ? !u.unitTypeId : u.unitTypeId === filter)) &&
      (!q.trim() || u.label.toLowerCase().includes(q.trim().toLowerCase()))
  );
  const allShownPicked = shown.length > 0 && shown.every((u) => picked.has(u.id));

  function toggleAll() {
    setPicked((p) => {
      const n = new Set(p);
      if (allShownPicked) shown.forEach((u) => n.delete(u.id));
      else shown.forEach((u) => n.add(u.id));
      return n;
    });
  }

  async function apply() {
    if (!picked.size || !target) return;
    setBusy(true);
    try {
      const r = await call<{ updated: number }>("/api/admin/maintenance/unit-types/assign", {
        body: { flatIds: [...picked], unitTypeId: target === "clear" ? null : target },
      });
      toast.success(target === "clear" ? `Type cleared on ${r.updated} unit(s).` : `${typeName.get(target)} set on ${r.updated} unit(s).`);
      setPicked(new Set());
      onSaved();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Units and their type</h3>
          <p className="text-[11px] text-zinc-500">
            {unassigned > 0 ? (
              <span className="text-amber-700 dark:text-amber-400 font-semibold">{unassigned} unit(s) have no type yet.</span>
            ) : (
              "Every unit has a type."
            )}{" "}
            A changed type applies to bills generated from now on; issued bills keep the type they were billed with.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <select value={filter} onChange={(e) => setFilter(e.target.value)} className={`${inputCls} w-auto`} aria-label="Show units">
          <option value="all">All units ({units.length})</option>
          <option value="none">No type ({unassigned})</option>
          {unitTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.unitCount})
            </option>
          ))}
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search unit…" className={`${inputCls} w-48`} aria-label="Search unit" />
        {canConfigure && (
          <div className="flex flex-wrap gap-2 items-center sm:ml-auto">
            <span className="text-[11px] text-zinc-500">{picked.size} selected — set type to</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)} className={`${inputCls} w-auto`} aria-label="Set type to">
              <option value="">Choose…</option>
              {unitTypes
                .filter((t) => t.isActive)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              <option value="clear">— No type —</option>
            </select>
            <Button onClick={apply} loading={busy} disabled={!picked.size || !target}>
              Apply
            </Button>
          </div>
        )}
      </div>
      <TableWrap>
        <thead>
          <tr>
            {canConfigure && (
              <th className={`${thCls} w-8`}>
                <input type="checkbox" checked={allShownPicked} onChange={toggleAll} aria-label="Select all shown units" />
              </th>
            )}
            <th className={thCls}>Unit</th>
            <th className={thCls}>Type</th>
            <th className={`${thCls} text-right`}>Area (sq ft)</th>
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr>
              <td colSpan={4} className={`${tdCls} text-center text-zinc-400 italic`}>
                No units match.
              </td>
            </tr>
          )}
          {shown.map((u) => (
            <tr key={u.id}>
              {canConfigure && (
                <td className={tdCls}>
                  <input
                    type="checkbox"
                    checked={picked.has(u.id)}
                    onChange={() =>
                      setPicked((p) => {
                        const n = new Set(p);
                        if (n.has(u.id)) n.delete(u.id);
                        else n.add(u.id);
                        return n;
                      })
                    }
                    aria-label={`Select ${u.label}`}
                  />
                </td>
              )}
              <td className={`${tdCls} font-semibold`}>{u.label}</td>
              <td className={tdCls}>
                {u.unitTypeId ? typeName.get(u.unitTypeId) : <span className="text-amber-700 dark:text-amber-400 text-[11px]">Not set</span>}
              </td>
              <td className={`${tdCls} text-right font-mono tabular-nums text-zinc-500`}>{u.areaSqFt ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </section>
  );
}

function UnitTypeModal({
  type,
  nextOrder,
  onClose,
  onSaved,
}: {
  type: UnitType | null;
  nextOrder: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [code, setCode] = useState(type?.code ?? "");
  const [name, setName] = useState(type?.name ?? "");
  const [usage, setUsage] = useState<UnitType["usage"]>(type?.usage ?? "residential");
  const [order, setOrder] = useState(String(type?.displayOrder ?? nextOrder));
  const [isActive, setIsActive] = useState(type?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(c)) return setError("Code: letters, digits, - or _ only (max 32), e.g. 2BHK or SHOP-S.");
    if (!name.trim()) return setError("Enter a name.");
    const ord = Number(order);
    if (!Number.isInteger(ord) || ord < 0 || ord > 1000) return setError("Display order must be a whole number 0–1000.");
    setError(null);
    setBusy(true);
    const payload = { code: c, name: name.trim(), usage, displayOrder: ord, ...(type ? { isActive } : {}) };
    try {
      if (type) {
        await call(`/api/admin/maintenance/unit-types/${type.id}`, { method: "PATCH", body: payload });
        toast.success("Unit type updated.");
      } else {
        await call("/api/admin/maintenance/unit-types", { body: payload });
        toast.success("Unit type added.");
      }
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={type ? `Edit ${type.name}` : "Add unit type"} icon={<Home className="w-4 h-4" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Code">
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} className={`${inputCls} font-mono`} maxLength={32} placeholder="2BHK" required autoFocus={!type} />
          </Field>
          <div className="col-span-2">
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={64} placeholder="2 BHK flat" required />
            </Field>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Usage" hint="Shops and offices are commercial.">
            <select value={usage} onChange={(e) => setUsage(e.target.value as UnitType["usage"])} className={inputCls}>
              <option value="residential">Residential</option>
              <option value="commercial">Commercial</option>
            </select>
          </Field>
          <Field label="Display order" hint="Lower comes first.">
            <input value={order} onChange={(e) => setOrder(e.target.value)} inputMode="numeric" className={inputCls} />
          </Field>
        </div>
        {type && (
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active (can be given to units)
          </label>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {type ? "Save changes" : "Add unit type"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
