"use client";

import { useMemo, useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { FolderTree, ListTree, Pencil, Plus, Search, Shield } from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import {
  api,
  Badge,
  Button,
  Field,
  inputCls,
  Modal,
  TableWrap,
  tdCls,
  thCls,
  TYPE_TONE,
  type Account,
} from "./ui";

const TYPES: Account["accountType"][] = ["asset", "liability", "equity", "income", "expense"];

/** Depth-first order so children sit under their parent group. */
function treeOrder(accounts: Account[]) {
  const byParent = new Map<string | null, Account[]>();
  for (const a of accounts) {
    const k = a.parentAccountId;
    byParent.set(k, [...(byParent.get(k) ?? []), a]);
  }
  for (const list of byParent.values()) list.sort((x, y) => x.code.localeCompare(y.code));
  const ids = new Set(accounts.map((a) => a.id));
  const out: Array<{ a: Account; depth: number }> = [];
  const walk = (parent: string | null, depth: number) => {
    for (const a of byParent.get(parent) ?? []) {
      out.push({ a, depth });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  // orphans (parent filtered out) at root level
  for (const a of accounts) if (a.parentAccountId && !ids.has(a.parentAccountId) && !out.some((o) => o.a.id === a.id)) out.push({ a, depth: 0 });
  return out;
}

export function AccountsPanel({ data, perms, refresh }: PanelProps) {
  const [q, setQ] = useState("");
  const [type, setType] = useState<"" | Account["accountType"]>("");
  const [showInactive, setShowInactive] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const filtered = data.accounts.filter(
      (a) =>
        (showInactive || a.isActive) &&
        (!type || a.accountType === type) &&
        (!term || a.name.toLowerCase().includes(term) || a.code.toLowerCase().includes(term))
    );
    // when searching show a flat list; otherwise the tree
    return term ? filtered.sort((a, b) => a.code.localeCompare(b.code)).map((a) => ({ a, depth: 0 })) : treeOrder(filtered);
  }, [data.accounts, q, type, showInactive]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              className={`${inputCls} pl-8`}
              placeholder="Search code or name"
              aria-label="Search accounts"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <select className={`${inputCls} w-36`} aria-label="Account type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="">All types</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 pb-2">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Show inactive
          </label>
        </div>
        {perms.canManageSetup && (
          <Button onClick={() => setAdding(true)}>
            <Plus className="w-4 h-4" /> Add account
          </Button>
        )}
      </div>

      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Account</th>
            <th className={thCls}>Type</th>
            <th className={thCls}>Tracks</th>
            <th className={thCls} aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ a, depth }) => (
            <tr key={a.id} className={`hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${a.isActive ? "" : "opacity-50"}`}>
              <td className={tdCls}>
                <div className="flex items-center gap-2" style={{ paddingLeft: depth * 18 }}>
                  {a.isGroup ? <FolderTree className="w-3.5 h-3.5 text-zinc-400 shrink-0" /> : <span className="w-3.5 shrink-0" />}
                  <span className="font-mono text-zinc-400">{a.code}</span>
                  <span className={a.isGroup ? "font-bold" : ""}>{a.name}</span>
                  {a.isSystemAccount && (
                    <span title="System account: used by automatic postings">
                      <Shield className="w-3 h-3 text-zinc-400" />
                    </span>
                  )}
                  {!a.isActive && <Badge>inactive</Badge>}
                </div>
              </td>
              <td className={tdCls}>
                <Badge tone={TYPE_TONE[a.accountType]}>{a.accountType}</Badge>
              </td>
              <td className={tdCls}>
                <div className="flex gap-1">
                  {a.isGroup && <Badge>group</Badge>}
                  {a.requiresFlat && <Badge tone="blue">per flat</Badge>}
                  {a.requiresVendor && <Badge tone="violet">per vendor</Badge>}
                  {a.requiresFund && <Badge tone="amber">per fund</Badge>}
                  {a.cashBankType === "cash" && <Badge tone="emerald">cash book</Badge>}
                  {a.cashBankType === "bank" && <Badge tone="emerald">bank book</Badge>}
                </div>
              </td>
              <td className={`${tdCls} text-right`}>
                {perms.canManageSetup && (
                  <button
                    onClick={() => setEditing(a)}
                    aria-label={`Edit ${a.name}`}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={4} className={`${tdCls} text-center text-zinc-400 py-6`}>
                No accounts match.
              </td>
            </tr>
          )}
        </tbody>
      </TableWrap>
      <p className="text-[11px] text-zinc-400">
        <Shield className="w-3 h-3 inline -mt-0.5" /> System accounts are used by automatic postings (demands, receipts,
        bills) and cannot be deactivated. &quot;Per flat / vendor / fund&quot; accounts require that party on every entry.
      </p>

      {adding && (
        <AddAccountModal
          accounts={data.accounts}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await refresh(["accounts"]);
          }}
        />
      )}
      {editing && (
        <EditAccountModal
          account={editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await refresh(["accounts"]);
          }}
        />
      )}
    </div>
  );
}

function AddAccountModal({
  accounts,
  onClose,
  onDone,
}: {
  accounts: Account[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const [form, setForm] = useState({
    code: "",
    name: "",
    accountType: "expense" as Account["accountType"],
    parentAccountId: "",
    isGroup: false,
    tracks: "" as "" | "flat" | "vendor" | "fund",
    book: "" as "" | "cash" | "bank",
  });
  const canBeBook = form.accountType === "asset" && !form.isGroup && form.tracks === "";
  const [loading, setLoading] = useState(false);

  const groups = accounts.filter((a) => a.isGroup && a.isActive && a.accountType === form.accountType);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      await api("/api/admin/accounting/accounts", {
        method: "POST",
        body: {
          code: form.code.trim(),
          name: form.name.trim(),
          accountType: form.accountType,
          parentAccountId: form.parentAccountId || null,
          isGroup: form.isGroup,
          requiresFlat: !form.isGroup && form.tracks === "flat",
          requiresVendor: !form.isGroup && form.tracks === "vendor",
          requiresFund: !form.isGroup && form.tracks === "fund",
          cashBankType: canBeBook && form.book ? form.book : null,
        },
      });
      toast.success(`Account ${form.code.trim()} added`);
      await onDone();
    } catch (err) {
      toastError(toast, err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="Add account" icon={<ListTree className="w-5 h-5 text-emerald-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-[110px_1fr] gap-3">
          <Field label="Code *">
            <input
              required
              maxLength={32}
              pattern="[A-Za-z0-9][A-Za-z0-9._\-]*"
              className={`${inputCls} font-mono`}
              placeholder="5110"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
            />
          </Field>
          <Field label="Name *">
            <input
              required
              maxLength={255}
              className={inputCls}
              placeholder="e.g. Lift Maintenance"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
        </div>
        <Field label="Type *">
          <select
            className={inputCls}
            value={form.accountType}
            onChange={(e) => setForm({ ...form, accountType: e.target.value as Account["accountType"], parentAccountId: "" })}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Parent group">
          <select className={inputCls} value={form.parentAccountId} onChange={(e) => setForm({ ...form, parentAccountId: e.target.value })}>
            <option value="">(top level)</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.code} · {g.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
          <input type="checkbox" checked={form.isGroup} onChange={(e) => setForm({ ...form, isGroup: e.target.checked, tracks: "" })} />
          This is a group (heading only, entries cannot be posted to it)
        </label>
        {!form.isGroup && (
          <Field label="Track balances per…" hint="Every entry on this account will then need that flat / vendor / fund.">
            <select className={inputCls} value={form.tracks} onChange={(e) => setForm({ ...form, tracks: e.target.value as typeof form.tracks })}>
              <option value="">Nothing (normal account)</option>
              <option value="flat">Flat (e.g. receivables, advances)</option>
              <option value="vendor">Vendor (e.g. creditors)</option>
              <option value="fund">Fund (e.g. sinking fund)</option>
            </select>
          </Field>
        )}
        {canBeBook && (
          <Field label="Cash / bank book" hint="Bank ledgers appear in the bank book and can be reconciled with bank statements.">
            <select className={inputCls} value={form.book} onChange={(e) => setForm({ ...form, book: e.target.value as typeof form.book })}>
              <option value="">No (ordinary asset)</option>
              <option value="cash">Cash book (cash in hand, petty cash)</option>
              <option value="bank">Bank book (a bank account)</option>
            </select>
          </Field>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading}>
            Save account
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditAccountModal({
  account,
  onClose,
  onDone,
}: {
  account: Account;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState(account.name);
  const [isActive, setIsActive] = useState(account.isActive);
  const [book, setBook] = useState<"" | "cash" | "bank">(account.cashBankType ?? "");
  const [loading, setLoading] = useState(false);
  const canBeBook =
    account.accountType === "asset" && !account.isGroup && !account.requiresFlat && !account.requiresVendor && !account.requiresFund;
  // The system Cash in Hand / Bank Account ledgers always stay in their book.
  const bookFixed = account.systemKey === "cash" || account.systemKey === "bank";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const body: Record<string, unknown> = {};
      if (name.trim() !== account.name) body.name = name.trim();
      if (isActive !== account.isActive) body.isActive = isActive;
      if (canBeBook && !bookFixed && book !== (account.cashBankType ?? "")) body.cashBankType = book || null;
      if (Object.keys(body).length === 0) return onClose();
      await api(`/api/admin/accounting/accounts/${account.id}`, { method: "PATCH", body });
      toast.success("Account updated");
      await onDone();
    } catch (err) {
      toastError(toast, err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title={`Edit ${account.code}`} icon={<Pencil className="w-5 h-5 text-emerald-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Name">
          <input required maxLength={255} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <label className={`flex items-center gap-2 text-xs ${account.isSystemAccount ? "text-zinc-400" : "text-zinc-700 dark:text-zinc-300"}`}>
          <input
            type="checkbox"
            checked={isActive}
            disabled={account.isSystemAccount}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          Active {account.isSystemAccount && "(system accounts are always active)"}
        </label>
        {canBeBook && (
          <Field
            label="Cash / bank book"
            hint={
              bookFixed
                ? "This system ledger always stays in its book."
                : "A bank ledger with imported bank statements cannot be changed."
            }
          >
            <select className={inputCls} value={book} disabled={bookFixed} onChange={(e) => setBook(e.target.value as typeof book)}>
              <option value="">No (ordinary asset)</option>
              <option value="cash">Cash book</option>
              <option value="bank">Bank book</option>
            </select>
          </Field>
        )}
        <p className="text-[11px] text-zinc-400">
          Code, type and flat / vendor / fund tracking are fixed once created so existing entries stay consistent.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
