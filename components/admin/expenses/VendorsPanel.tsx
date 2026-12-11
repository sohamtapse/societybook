"use client";

import { useMemo, useState } from "react";
import { Banknote, FileText, Pencil, Plus, Power, Store } from "lucide-react";
import {
  Badge,
  Button,
  Card,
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
import { KeyValue, call, errMsg, fmtDate, inr, useLoad } from "@/components/collections/shared";
import { toastError, useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import type { ExpensesContext } from "./ExpensesClient";
import { BillDetailModal, BillFormModal, BillStatusBadge } from "./BillsPanel";
import { PayVendorModal, PaymentDetailModal } from "./PaymentsPanel";
import { PAY_MODE_LABEL, accountLabel, type BillRow, type VendorPaymentRow, type VendorRow } from "./types";

interface VendorDetail {
  vendor: Omit<VendorRow, "ledgerBalance" | "outstandingBills" | "openBillCount" | "overdueAmount" | "unallocatedPayments">;
  balance: Pick<VendorRow, "ledgerBalance" | "outstandingBills" | "openBillCount" | "overdueAmount" | "unallocatedPayments"> | null;
  bills: BillRow[];
  payments: VendorPaymentRow[];
  ledger: {
    opening: { amount: string; side: "Dr" | "Cr" };
    closing: { amount: string; side: "Dr" | "Cr" };
    totalDebit: string;
    totalCredit: string;
    truncated?: boolean;
    lines: Array<{
      lineId: string;
      voucherNumber: string;
      entryDate: string;
      description: string;
      narration: string | null;
      entryStatus: string;
      debit: string;
      credit: string;
      balance: string;
      balanceSide: "Dr" | "Cr";
    }>;
  };
}

/** Payable shown with a side: positive = we owe the vendor, negative = advance with the vendor. */
function Payable({ v }: { v: string }) {
  const n = Number(v);
  if (n === 0) return <span className="text-zinc-400">—</span>;
  if (n < 0) return <span className="text-amber-600">{inr((-n).toFixed(2))} adv</span>;
  return <span className="font-semibold">{inr(v)}</span>;
}

export function VendorsPanel(ctx: ExpensesContext) {
  const { perms } = ctx;
  const toast = useToast();
  const askConfirm = useConfirm();
  const [showInactive, setShowInactive] = useState(false);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<VendorRow | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useLoad<{ vendors: VendorRow[] }>(`/api/admin/expenses/vendors${showInactive ? "?includeInactive=1" : ""}`);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = list.data?.vendors ?? [];
    if (!q) return all;
    return all.filter((v) =>
      [v.name, v.code, v.contactPerson, v.phone, v.gstin].filter(Boolean).some((x) => String(x).toLowerCase().includes(q))
    );
  }, [list.data, search]);

  async function toggleActive(v: VendorRow) {
    if (v.isActive) {
      const ok = await askConfirm({
        title: `Deactivate ${v.name}?`,
        message:
          Number(v.ledgerBalance) !== 0
            ? "This vendor still has a balance. Existing bills and payments stay, but no new bills or payments can be entered until reactivated."
            : "No new bills or payments can be entered for an inactive vendor. History is kept.",
        confirmLabel: "Deactivate",
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await call(`/api/admin/expenses/vendors/${v.id}`, { method: "PATCH", body: { isActive: !v.isActive } });
      toast.success(v.isActive ? "Vendor deactivated" : "Vendor reactivated");
      list.reload();
    } catch (e) {
      toastError(toast, e);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Field label="Search">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, code, phone, GSTIN…" className={inputCls} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 pb-2 cursor-pointer">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Show inactive
        </label>
        {perms.canCreate && (
          <Button className="ml-auto" onClick={() => setEditing("new")}>
            <Plus className="w-3.5 h-3.5" /> Add vendor
          </Button>
        )}
      </Card>

      {!list.data ? (
        <Loading error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Store className="w-8 h-8" />}
          title={search ? "No vendors match" : "No vendors yet"}
          hint={perms.canCreate && !search ? "Add the electricity board, security agency, lift AMC and others you pay." : undefined}
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Vendor</th>
              <th className={thCls}>Contact</th>
              <th className={`${thCls} text-right`}>Open bills</th>
              <th className={`${thCls} text-right`}>Overdue</th>
              <th className={`${thCls} text-right`}>Payable</th>
              {perms.canCreate && <th className={thCls} />}
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className={`hover:bg-zinc-50 dark:hover:bg-zinc-900 ${v.isActive ? "" : "opacity-60"}`}>
                <td className={`${tdCls} cursor-pointer`} onClick={() => setOpenId(v.id)}>
                  <div className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline">{v.name}</div>
                  <div className="text-[11px] text-zinc-400 font-mono">
                    {v.code}
                    {v.gstin ? ` · GSTIN ${v.gstin}` : ""}
                  </div>
                  {!v.isActive && <Badge tone="zinc">Inactive</Badge>}
                </td>
                <td className={tdCls}>
                  {v.contactPerson && <div>{v.contactPerson}</div>}
                  <div className="text-[11px] text-zinc-400">{[v.phone, v.email].filter(Boolean).join(" · ") || "—"}</div>
                </td>
                <td className={`${tdCls} ${numCls}`}>
                  {v.openBillCount ? (
                    <>
                      {inr(v.outstandingBills)}
                      <div className="text-[11px] text-zinc-400">{v.openBillCount} bill{v.openBillCount === 1 ? "" : "s"}</div>
                    </>
                  ) : (
                    <span className="text-zinc-400">—</span>
                  )}
                </td>
                <td className={`${tdCls} ${numCls} ${Number(v.overdueAmount) > 0 ? "text-red-600 dark:text-red-400 font-semibold" : "text-zinc-400"}`}>
                  {Number(v.overdueAmount) > 0 ? inr(v.overdueAmount) : "—"}
                </td>
                <td className={`${tdCls} ${numCls}`}>
                  <Payable v={v.ledgerBalance} />
                </td>
                {perms.canCreate && (
                  <td className={`${tdCls} whitespace-nowrap text-right`}>
                    <button
                      onClick={() => setEditing(v)}
                      className="p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                      aria-label={`Edit ${v.name}`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => toggleActive(v)}
                      className={`p-1.5 cursor-pointer ${v.isActive ? "text-zinc-400 hover:text-red-600" : "text-emerald-600"}`}
                      aria-label={v.isActive ? `Deactivate ${v.name}` : `Reactivate ${v.name}`}
                      title={v.isActive ? "Deactivate" : "Reactivate"}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {editing && (
        <VendorFormModal
          ctx={ctx}
          existing={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
      {openId && (
        <VendorDetailModal
          ctx={ctx}
          vendorId={openId}
          vendors={list.data?.vendors ?? []}
          onClose={() => setOpenId(null)}
          onChanged={list.reload}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ add / edit

const UP = (s: string) => s.trim().toUpperCase();

function VendorFormModal({
  ctx,
  existing,
  onClose,
  onSaved,
}: {
  ctx: ExpensesContext;
  existing?: VendorRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    code: existing?.code ?? "",
    name: existing?.name ?? "",
    contactPerson: existing?.contactPerson ?? "",
    phone: existing?.phone ?? "",
    email: existing?.email ?? "",
    gstin: existing?.gstin ?? "",
    pan: existing?.pan ?? "",
    address: existing?.address ?? "",
    bankAccountName: existing?.bankAccountName ?? "",
    bankAccountNumber: existing?.bankAccountNumber ?? "",
    bankIfsc: existing?.bankIfsc ?? "",
    upiId: existing?.upiId ?? "",
    defaultAccountId: existing?.defaultAccountId ?? "",
    notes: existing?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  const problems: string[] = [];
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(f.code.trim())) problems.push("Code: 1–32 letters, digits, - or _.");
  if (!f.name.trim()) problems.push("Enter the vendor name.");
  if (f.gstin.trim() && !/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/.test(UP(f.gstin))) problems.push("GSTIN must be 15 characters, e.g. 27ABCDE1234F1Z5.");
  if (f.upiId.trim() && !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,64}$/.test(f.upiId.trim())) problems.push("UPI ID must look like name@bank.");
  if (f.bankAccountNumber.trim() && !/^[0-9A-Za-z]{6,34}$/.test(f.bankAccountNumber.replace(/\s/g, ""))) problems.push("Account number: 6–34 letters or digits.");
  if (f.pan.trim() && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(UP(f.pan))) problems.push("PAN must look like ABCDE1234F.");
  if (f.bankIfsc.trim() && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(UP(f.bankIfsc))) problems.push("IFSC must look like HDFC0001234.");
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) problems.push("Email looks invalid.");

  async function save() {
    if (problems.length || busy) return;
    setBusy(true);
    setError(null);
    const opt = (s: string) => s.trim() || null;
    const body = {
      code: f.code.trim(),
      name: f.name.trim(),
      contactPerson: opt(f.contactPerson),
      phone: opt(f.phone),
      email: opt(f.email),
      gstin: f.gstin.trim() ? UP(f.gstin) : null,
      pan: f.pan.trim() ? UP(f.pan) : null,
      address: opt(f.address),
      bankAccountName: opt(f.bankAccountName),
      bankAccountNumber: opt(f.bankAccountNumber.replace(/\s/g, "")),
      bankIfsc: f.bankIfsc.trim() ? UP(f.bankIfsc) : null,
      upiId: opt(f.upiId),
      defaultAccountId: f.defaultAccountId || null,
      notes: opt(f.notes),
    };
    try {
      if (existing) await call(`/api/admin/expenses/vendors/${existing.id}`, { method: "PATCH", body });
      else await call("/api/admin/expenses/vendors", { body });
      toast.success(existing ? "Vendor updated" : "Vendor added");
      onSaved();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={existing ? `Edit ${existing.name}` : "Add vendor"} icon={<Store className="w-4 h-4 text-emerald-600" />} onClose={busy ? () => {} : onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Code *" hint="Short unique code, e.g. MSEB">
            <input value={f.code} maxLength={32} onChange={set("code")} className={inputCls} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Name *">
              <input value={f.name} maxLength={255} onChange={set("name")} className={inputCls} />
            </Field>
          </div>
          <Field label="Contact person">
            <input value={f.contactPerson} maxLength={255} onChange={set("contactPerson")} className={inputCls} />
          </Field>
          <Field label="Phone">
            <input value={f.phone} maxLength={32} onChange={set("phone")} className={inputCls} />
          </Field>
          <Field label="Email">
            <input type="email" value={f.email} maxLength={255} onChange={set("email")} className={inputCls} />
          </Field>
          <Field label="GSTIN">
            <input value={f.gstin} maxLength={15} onChange={set("gstin")} className={`${inputCls} uppercase`} />
          </Field>
          <Field label="PAN">
            <input value={f.pan} maxLength={10} onChange={set("pan")} className={`${inputCls} uppercase`} />
          </Field>
          <Field label="Default expense category" hint="Pre-filled on new bills">
            <select value={f.defaultAccountId} onChange={set("defaultAccountId")} className={inputCls}>
              <option value="">None</option>
              {ctx.expenseAccounts
                .filter((a) => !a.requiresFund)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        <Field label="Address">
          <textarea rows={2} value={f.address} maxLength={1000} onChange={set("address")} className={inputCls} />
        </Field>
        <div className="grid sm:grid-cols-4 gap-3 p-3 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700">
          <Field label="Bank account name">
            <input value={f.bankAccountName} maxLength={255} onChange={set("bankAccountName")} className={inputCls} />
          </Field>
          <Field label="Account number">
            <input value={f.bankAccountNumber} maxLength={34} onChange={set("bankAccountNumber")} className={inputCls} />
          </Field>
          <Field label="IFSC">
            <input value={f.bankIfsc} maxLength={11} onChange={set("bankIfsc")} className={`${inputCls} uppercase`} />
          </Field>
          <Field label="UPI ID">
            <input value={f.upiId} maxLength={128} onChange={set("upiId")} className={inputCls} />
          </Field>
        </div>
        <Field label="Notes">
          <textarea rows={2} value={f.notes} maxLength={2000} onChange={set("notes")} className={inputCls} />
        </Field>
        {problems.length > 0 && (
          <ul className="text-[11px] text-zinc-500 list-disc pl-4 space-y-0.5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={problems.length > 0}>
            {existing ? "Save changes" : "Add vendor"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ vendor detail

function VendorDetailModal({
  ctx,
  vendorId,
  vendors,
  onClose,
  onChanged,
}: {
  ctx: ExpensesContext;
  vendorId: string;
  vendors: VendorRow[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { perms } = ctx;
  const [tab, setTab] = useState<"bills" | "payments" | "ledger">("bills");
  const [sub, setSub] = useState<{ kind: "bill" | "payment"; id: string } | { kind: "newBill" | "pay" } | null>(null);
  const detail = useLoad<VendorDetail>(`/api/admin/expenses/vendors/${vendorId}`);
  const refresh = () => {
    detail.reload();
    onChanged();
  };

  const d = detail.data;
  if (!d) {
    return (
      <Modal title="Vendor" onClose={onClose} wide>
        <Loading error={detail.error} />
      </Modal>
    );
  }
  const v = d.vendor;
  const bal = d.balance;

  // Child dialogs replace this one while open, so only one modal is on screen at a time.
  if (sub?.kind === "bill")
    return <BillDetailModal ctx={ctx} billId={sub.id} vendors={vendors} onClose={() => setSub(null)} onChanged={refresh} />;
  if (sub?.kind === "payment")
    return <PaymentDetailModal ctx={ctx} paymentId={sub.id} onClose={() => setSub(null)} onChanged={refresh} />;
  if (sub?.kind === "newBill")
    return (
      <BillFormModal
        ctx={ctx}
        vendors={vendors}
        presetVendorId={v.id}
        onClose={() => setSub(null)}
        onSaved={(b) => {
          refresh();
          setSub({ kind: "bill", id: b.id });
        }}
      />
    );
  if (sub?.kind === "pay")
    return (
      <PayVendorModal
        ctx={ctx}
        vendors={vendors}
        presetVendorId={v.id}
        onClose={() => setSub(null)}
        onPaid={(id) => {
          refresh();
          setSub({ kind: "payment", id });
        }}
      />
    );

  return (
    <Modal title={v.name} icon={<Store className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      <div className="flex flex-wrap gap-2 items-center">
        <Badge tone="zinc">{v.code}</Badge>
        {!v.isActive && <Badge tone="red">Inactive</Badge>}
        <div className="ml-auto flex gap-2">
          {perms.canCreate && v.isActive && (
            <Button variant="secondary" onClick={() => setSub({ kind: "newBill" })}>
              <FileText className="w-3.5 h-3.5" /> New bill
            </Button>
          )}
          {perms.canPay && v.isActive && (
            <Button onClick={() => setSub({ kind: "pay" })}>
              <Banknote className="w-3.5 h-3.5" /> Pay
            </Button>
          )}
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-x-6">
        <div>
          <KeyValue k="Contact" v={[v.contactPerson, v.phone, v.email].filter(Boolean).join(" · ") || "—"} />
          <KeyValue k="GSTIN / PAN" v={[v.gstin, v.pan].filter(Boolean).join(" · ") || "—"} mono />
          <KeyValue
            k="Bank"
            v={v.bankAccountNumber ? `${v.bankAccountName ?? ""} ${v.bankAccountNumber} · ${v.bankIfsc ?? ""}`.trim() : "—"}
            mono
          />
          <KeyValue k="UPI" v={v.upiId ?? "—"} mono />
          {v.address && <KeyValue k="Address" v={v.address} />}
        </div>
        <div>
          <KeyValue k="Payable (ledger)" v={bal ? <Payable v={bal.ledgerBalance} /> : "—"} mono />
          <KeyValue k="Unpaid bills" v={bal ? `${inr(bal.outstandingBills)} (${bal.openBillCount})` : "—"} mono />
          <KeyValue k="Overdue" v={bal ? inr(bal.overdueAmount) : "—"} mono />
          <KeyValue k="Advance not yet applied" v={bal ? inr(bal.unallocatedPayments) : "—"} mono />
          {v.notes && <KeyValue k="Notes" v={v.notes} />}
        </div>
      </div>

      <div className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {(
          [
            ["bills", `Bills (${d.bills.length})`],
            ["payments", `Payments (${d.payments.length})`],
            ["ledger", "Ledger"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-xs font-semibold border-b-2 -mb-px cursor-pointer ${
              tab === id ? "border-emerald-600 text-zinc-950 dark:text-white" : "border-transparent text-zinc-500"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "bills" &&
        (d.bills.length === 0 ? (
          <p className="text-xs text-zinc-500">No bills.</p>
        ) : (
          <TableWrap>
            <tbody>
              {d.bills.map((b) => (
                <tr key={b.id} onClick={() => setSub({ kind: "bill", id: b.id })} className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900">
                  <td className={`${tdCls} font-mono text-[11px]`}>
                    {b.referenceNumber ?? "—"}
                    {b.billNumber && <span className="text-zinc-400"> · {b.billNumber}</span>}
                  </td>
                  <td className={tdCls}>{fmtDate(b.billDate)}</td>
                  <td className={tdCls}>
                    <BillStatusBadge status={b.status} />
                  </td>
                  <td className={`${tdCls} ${numCls}`}>{inr(b.totalAmount)}</td>
                  <td className={`${tdCls} ${numCls} text-zinc-500`}>
                    {["approved", "partially_paid"].includes(b.status) ? `${inr(b.outstanding)} due` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        ))}

      {tab === "payments" &&
        (d.payments.length === 0 ? (
          <p className="text-xs text-zinc-500">No payments.</p>
        ) : (
          <TableWrap>
            <tbody>
              {d.payments.map((p) => (
                <tr key={p.id} onClick={() => setSub({ kind: "payment", id: p.id })} className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900">
                  <td className={`${tdCls} font-mono text-[11px]`}>{p.paymentNumber}</td>
                  <td className={tdCls}>{fmtDate(p.paymentDate)}</td>
                  <td className={tdCls}>{PAY_MODE_LABEL[p.paymentMode]}</td>
                  <td className={tdCls}>{p.status === "reversed" && <Badge tone="red">Reversed</Badge>}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(p.amount)}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        ))}

      {tab === "ledger" && (
        <div className="space-y-2">
          <div className="text-[11px] text-zinc-500 flex flex-wrap gap-x-4">
            <span>
              Opening {inr(d.ledger.opening.amount)} {d.ledger.opening.side}
            </span>
            <span>
              Closing <strong>{inr(d.ledger.closing.amount)} {d.ledger.closing.side}</strong>
            </span>
            <span>Cr = we owe the vendor · Dr = advance with the vendor</span>
          </div>
          {d.ledger.lines.length === 0 ? (
            <p className="text-xs text-zinc-500">No ledger entries.</p>
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Voucher</th>
                  <th className={thCls}>Particulars</th>
                  <th className={`${thCls} text-right`}>Debit</th>
                  <th className={`${thCls} text-right`}>Credit</th>
                  <th className={`${thCls} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {d.ledger.lines.map((l) => (
                  <tr key={l.lineId}>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(l.entryDate)}</td>
                    <td className={`${tdCls} font-mono text-[11px]`}>{l.voucherNumber}</td>
                    <td className={tdCls}>{l.narration || l.description}</td>
                    <td className={`${tdCls} ${numCls}`}>{Number(l.debit) ? inr(l.debit) : ""}</td>
                    <td className={`${tdCls} ${numCls}`}>{Number(l.credit) ? inr(l.credit) : ""}</td>
                    <td className={`${tdCls} ${numCls}`}>
                      {inr(l.balance)} {l.balanceSide}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          {d.ledger.truncated && <p className="text-[11px] text-amber-600">Only the first entries are shown.</p>}
        </div>
      )}
    </Modal>
  );
}
