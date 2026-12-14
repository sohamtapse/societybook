"use client";

import { useState } from "react";
import { Pencil, Plus, Tags } from "lucide-react";
import { Badge, Button, EmptyState, ErrorBanner, Field, Loading, Modal, TableWrap, inputCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { call, errMsg } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import type { ComplaintsCtx } from "./ComplaintsClient";
import type { Category } from "./types";

/** Complaint categories. Anyone with a complaints permission sees them; complaints.assign manages them. */
export function CategoriesPanel(ctx: ComplaintsCtx & { loaded: boolean; loadError: string | null }) {
  const { categories, perms, reloadCategories, loaded, loadError } = ctx;
  const toast = useToast();
  const [editing, setEditing] = useState<Category | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function toggle(c: Category) {
    setBusy(c.id);
    try {
      await call(`/api/admin/complaints/categories/${c.id}`, { method: "PATCH", body: { isActive: !c.isActive } });
      toast.success(c.isActive ? `"${c.name}" is no longer offered for new complaints` : `"${c.name}" is in use again`);
      reloadCategories();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  if (!loaded) return <Loading error={loadError} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-500 max-w-xl">
          Categories group complaints for reports and filtering. A category that is not in use stays on old complaints but is
          not offered for new ones.
        </p>
        {perms.canAssign && (
          <Button onClick={() => setEditing("new")}>
            <Plus className="w-3.5 h-3.5" /> Add category
          </Button>
        )}
      </div>
      {categories.length === 0 ? (
        <EmptyState icon={<Tags className="w-8 h-8" />} title="No categories yet" hint={perms.canAssign ? "Add one to start recording complaints." : undefined} />
      ) : (
        <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Name</th>
                <th className={thCls}>Description</th>
                <th className={thCls}>Order</th>
                <th className={thCls}>Status</th>
                {perms.canAssign && <th className={thCls} />}
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id} className={c.isActive ? "" : "opacity-60"}>
                  <td className={`${tdCls} font-semibold`}>{c.name}</td>
                  <td className={`${tdCls} text-zinc-500`}>{c.description ?? "—"}</td>
                  <td className={`${tdCls} font-mono`}>{c.sortOrder}</td>
                  <td className={tdCls}>{c.isActive ? <Badge tone="emerald">In use</Badge> : <Badge>Not in use</Badge>}</td>
                  {perms.canAssign && (
                    <td className={`${tdCls} text-right whitespace-nowrap`}>
                      <Button variant="ghost" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button variant="ghost" onClick={() => toggle(c)} loading={busy === c.id} disabled={!!busy}>
                        {c.isActive ? "Stop using" : "Use again"}
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
        </TableWrap>
      )}
      {editing && (
        <CategoryModal
          category={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reloadCategories();
          }}
        />
      )}
    </div>
  );
}

function CategoryModal({ category, onClose, onSaved }: { category: Category | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(category?.name ?? "");
  const [description, setDescription] = useState(category?.description ?? "");
  const [sortOrder, setSortOrder] = useState(String(category?.sortOrder ?? 100));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const order = Number(sortOrder);
    if (name.trim().length < 2) return setError("The name needs at least 2 characters");
    if (!Number.isInteger(order) || order < 0 || order > 10000) return setError("Order must be a whole number from 0 to 10000");
    setSaving(true);
    setError(null);
    try {
      const body = { name: name.trim(), description: description.trim() || null, sortOrder: order };
      if (category) await call(`/api/admin/complaints/categories/${category.id}`, { method: "PATCH", body });
      else await call("/api/admin/complaints/categories", { body });
      toast.success(category ? "Category saved" : "Category added");
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={category ? "Edit category" : "Add category"} icon={<Tags className="w-4 h-4 text-emerald-600" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <ErrorBanner message={error} />
        <Field label="Name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required autoFocus />
        </Field>
        <Field label="Description (optional)">
          <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </Field>
        <Field label="Order" hint="Lower numbers are listed first.">
          <input className={inputCls} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} inputMode="numeric" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
