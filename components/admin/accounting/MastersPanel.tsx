"use client";

import { useState } from "react";
import { PiggyBank, Plus, Truck } from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import {
  api,
  Badge,
  Button,
  Card,
  ErrorBanner,
  errMsg,
  Field,
  inputCls,
  Modal,
  TableWrap,
  tdCls,
  thCls,
} from "./ui";

export function MastersPanel({ data, perms, refresh, goTo }: PanelProps) {
  const [vendorOpen, setVendorOpen] = useState(false);
  const [fundOpen, setFundOpen] = useState(false);
  const accName = (id: string | null) => {
    const a = data.accounts.find((x) => x.id === id);
    return a ? `${a.code} · ${a.name}` : "—";
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-zinc-950 dark:text-white flex items-center gap-2">
              <Truck className="w-4 h-4 text-violet-600" /> Vendors
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">Suppliers and service providers. Payables are tracked per vendor.</p>
          </div>
          {perms.canManageSetup && (
            <Button variant="secondary" onClick={() => setVendorOpen(true)}>
              <Plus className="w-3.5 h-3.5" /> Vendor
            </Button>
          )}
        </div>
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Name</th>
              <th className={thCls}>GSTIN</th>
            </tr>
          </thead>
          <tbody>
            {data.vendors.map((v) => (
              <tr
                key={v.id}
                className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60 cursor-pointer"
                onClick={() => goTo("ledger", { kind: "vendor", id: v.id })}
                title="Open vendor ledger"
              >
                <td className={`${tdCls} font-mono`}>{v.code}</td>
                <td className={tdCls}>
                  {v.name} {!v.isActive && <Badge>inactive</Badge>}
                  {v.phone && <div className="text-[11px] text-zinc-400">{v.phone}</div>}
                </td>
                <td className={`${tdCls} font-mono text-zinc-500`}>{v.gstin ?? "—"}</td>
              </tr>
            ))}
            {data.vendors.length === 0 && (
              <tr>
                <td colSpan={3} className={`${tdCls} text-center text-zinc-400 py-6`}>
                  No vendors yet.
                </td>
              </tr>
            )}
          </tbody>
        </TableWrap>
      </Card>

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-zinc-950 dark:text-white flex items-center gap-2">
              <PiggyBank className="w-4 h-4 text-amber-600" /> Funds
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">Sinking, repairs, reserve and other earmarked funds.</p>
          </div>
          {perms.canManageSetup && (
            <Button variant="secondary" onClick={() => setFundOpen(true)}>
              <Plus className="w-3.5 h-3.5" /> Fund
            </Button>
          )}
        </div>
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Name</th>
              <th className={thCls}>Account</th>
            </tr>
          </thead>
          <tbody>
            {data.funds.map((f) => (
              <tr
                key={f.id}
                className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60 cursor-pointer"
                onClick={() => goTo("ledger", { kind: "fund", id: f.id })}
                title="Open fund ledger"
              >
                <td className={`${tdCls} font-mono`}>{f.code}</td>
                <td className={tdCls}>
                  {f.name} <Badge tone="amber">{f.fundType}</Badge>
                </td>
                <td className={`${tdCls} text-zinc-500`}>{accName(f.controlAccountId)}</td>
              </tr>
            ))}
            {data.funds.length === 0 && (
              <tr>
                <td colSpan={3} className={`${tdCls} text-center text-zinc-400 py-6`}>
                  No funds yet. Add your sinking / repairs / reserve funds.
                </td>
              </tr>
            )}
          </tbody>
        </TableWrap>
      </Card>

      {vendorOpen && (
        <VendorModal
          onClose={() => setVendorOpen(false)}
          onDone={async () => {
            setVendorOpen(false);
            await refresh(["vendors"]);
          }}
        />
      )}
      {fundOpen && (
        <FundModal
          data={data}
          onClose={() => setFundOpen(false)}
          onDone={async () => {
            setFundOpen(false);
            await refresh(["funds"]);
          }}
        />
      )}
    </div>
  );
}

function VendorModal({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ code: "", name: "", contactPerson: "", phone: "", email: "", gstin: "", pan: "", address: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, v.trim()]));
      await api("/api/admin/accounting/vendors", { method: "POST", body });
      await onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="Add vendor" icon={<Truck className="w-5 h-5 text-violet-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <ErrorBanner message={error} />
        <div className="grid grid-cols-[120px_1fr] gap-3">
          <Field label="Code *">
            <input required pattern="[A-Za-z0-9_\-]{1,32}" className={`${inputCls} font-mono uppercase`} placeholder="ELEC1" value={f.code} onChange={set("code")} />
          </Field>
          <Field label="Name *">
            <input required maxLength={255} className={inputCls} placeholder="Raju Electricals" value={f.name} onChange={set("name")} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Contact person">
            <input maxLength={255} className={inputCls} value={f.contactPerson} onChange={set("contactPerson")} />
          </Field>
          <Field label="Phone">
            <input maxLength={32} className={inputCls} value={f.phone} onChange={set("phone")} />
          </Field>
          <Field label="Email">
            <input type="email" maxLength={255} className={inputCls} value={f.email} onChange={set("email")} />
          </Field>
          <Field label="GSTIN">
            <input maxLength={32} className={`${inputCls} font-mono uppercase`} value={f.gstin} onChange={set("gstin")} />
          </Field>
          <Field label="PAN">
            <input maxLength={16} className={`${inputCls} font-mono uppercase`} value={f.pan} onChange={set("pan")} />
          </Field>
        </div>
        <Field label="Address">
          <textarea rows={2} maxLength={1000} className={inputCls} value={f.address} onChange={set("address")} />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading}>
            Save vendor
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function FundModal({ data, onClose, onDone }: { data: PanelProps["data"]; onClose: () => void; onDone: () => Promise<void> }) {
  const fundAccounts = data.accounts.filter((a) => a.requiresFund && !a.isGroup && a.isActive);
  const [f, setF] = useState({ code: "", name: "", fundType: "sinking", controlAccountId: fundAccounts[0]?.id ?? "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await api("/api/admin/accounting/funds", { method: "POST", body: { ...f, code: f.code.trim(), name: f.name.trim() } });
      await onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  }

  // pick the matching template account when the fund type changes
  const suggest = (fundType: string) => {
    const key = { sinking: "sinking_fund", repairs: "repairs_fund", reserve: "reserve_fund" }[fundType];
    return fundAccounts.find((a) => a.systemKey === key)?.id ?? f.controlAccountId;
  };

  return (
    <Modal title="Add fund" icon={<PiggyBank className="w-5 h-5 text-amber-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <ErrorBanner message={error} />
        {fundAccounts.length === 0 && (
          <ErrorBanner message="No fund account exists. Add an account that tracks balances per fund first." />
        )}
        <div className="grid grid-cols-[120px_1fr] gap-3">
          <Field label="Code *">
            <input required pattern="[A-Za-z0-9_\-]{1,32}" className={`${inputCls} font-mono uppercase`} placeholder="SINK" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
          </Field>
          <Field label="Name *">
            <input required maxLength={255} className={inputCls} placeholder="Sinking Fund" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
        </div>
        <Field label="Fund type">
          <select
            className={inputCls}
            value={f.fundType}
            onChange={(e) => setF({ ...f, fundType: e.target.value, controlAccountId: suggest(e.target.value) })}
          >
            <option value="sinking">Sinking</option>
            <option value="repairs">Repairs &amp; maintenance</option>
            <option value="reserve">Reserve</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="Ledger account *" hint="Fund balances are held in this account, tracked per fund.">
          <select required className={inputCls} value={f.controlAccountId} onChange={(e) => setF({ ...f, controlAccountId: e.target.value })}>
            {fundAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading} disabled={!f.controlAccountId}>
            Save fund
          </Button>
        </div>
      </form>
    </Modal>
  );
}
