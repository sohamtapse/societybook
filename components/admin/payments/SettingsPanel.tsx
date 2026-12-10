"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Building,
  CreditCard,
  Pencil,
  PlugZap,
  Plus,
  QrCode,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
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
import { CopyButton, call, errMsg, useLoad, type MethodView } from "@/components/collections/shared";
import type { PayPanelProps } from "./PaymentsClient";

interface BankRow {
  id: string;
  bankName: string;
  branchName: string | null;
  accountName: string;
  accountNumber: string | null;
  accountNumberMasked: string;
  ifscCode: string;
  accountType: "savings" | "current";
  isPrimary: boolean;
  isActive: boolean;
}
interface RazorpayStatus {
  configured: boolean;
  isActive: boolean;
  keyIdMasked: string | null;
  mode: "live" | "test" | null;
  webhookUrl: string;
  webhookEvents: string[];
  encryptionReady: boolean;
  updatedAt: string | null;
}
interface Settings {
  methods: Array<MethodView & { displayOrder: number; isActive: boolean }>;
  bankAccounts: BankRow[];
  razorpay: RazorpayStatus;
}

export function SettingsPanel({ perms }: PayPanelProps) {
  const settings = useLoad<Settings>("/api/admin/payment-settings");
  const [bankEdit, setBankEdit] = useState<BankRow | "new" | null>(null);
  const [methodEdit, setMethodEdit] = useState<Settings["methods"][number] | "new" | null>(null);
  const toast = useToast();
  const askConfirm = useConfirm();

  if (!settings.data) return <Loading error={settings.error} />;
  const { methods, bankAccounts } = settings.data;
  const edit = perms.canConfigure;

  async function removeMethod(m: Settings["methods"][number]) {
    const ok = await askConfirm({
      title: `Remove "${m.label}"?`,
      message: "Residents will no longer see this option. If payments were already made with it, it is hidden instead of deleted.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    try {
      const r = await call<{ outcome: "deleted" | "deactivated" }>(`/api/admin/payment-settings/methods/${m.id}`, { method: "DELETE" });
      toast.success(r.outcome === "deleted" ? "Payment option removed." : "Payment option hidden (it has past payments).");
      settings.reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  }

  return (
    <div className="space-y-6">
      <p className="text-xs text-zinc-500 max-w-3xl">
        Choose how residents can pay maintenance. Money always goes straight to the society&apos;s own UPI ID / bank account /
        Razorpay account — SocietyBook never holds it. UPI and bank transfers are confirmed by your team using the UTR the
        resident submits; Razorpay payments are confirmed automatically.
      </p>

      {/* ------------------------------------------------------------------ methods */}
      <Card className="p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <QrCode className="w-4 h-4" /> UPI &amp; bank transfer options shown to residents
          </h2>
          {edit && (
            <Button onClick={() => setMethodEdit("new")}>
              <Plus className="w-3.5 h-3.5" /> Add option
            </Button>
          )}
        </div>
        {methods.length === 0 ? (
          <p className="text-xs text-zinc-500">
            No options yet. Add your society&apos;s UPI ID / QR code, or a bank account for NEFT/IMPS transfers.
          </p>
        ) : (
          <div className="grid md:grid-cols-2 gap-3">
            {methods.map((m) => (
              <div key={m.id} className={`rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex gap-3 ${m.isActive ? "" : "opacity-50"}`}>
                {m.methodType === "upi_qr" && m.hasQr ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/admin/payment-settings/methods/${m.id}/qr?v=${m.qrVersion}`}
                    alt={`QR code for ${m.label}`}
                    className="w-20 h-20 rounded-lg border border-zinc-200 dark:border-zinc-800 object-contain bg-white shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-lg bg-zinc-100 dark:bg-zinc-900 flex items-center justify-center shrink-0 text-zinc-400">
                    {m.methodType === "upi_qr" ? <QrCode className="w-6 h-6" /> : <Building className="w-6 h-6" />}
                  </div>
                )}
                <div className="min-w-0 flex-1 text-xs space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold">{m.label}</span>
                    <Badge tone={m.methodType === "upi_qr" ? "violet" : "blue"}>{m.methodType === "upi_qr" ? "UPI" : "Bank transfer"}</Badge>
                    {!m.isActive && <Badge>Hidden</Badge>}
                  </div>
                  {m.upiId && <div className="font-mono text-zinc-600 dark:text-zinc-400 break-all">{m.upiId}</div>}
                  {m.payeeName && <div className="text-zinc-500">Payee: {m.payeeName}</div>}
                  {m.bankAccount && (
                    <div className="text-zinc-500">
                      {m.bankAccount.bankName} · {m.bankAccount.accountNumber} · {m.bankAccount.ifscCode}
                    </div>
                  )}
                  {m.instructions && <div className="text-zinc-400 line-clamp-2">{m.instructions}</div>}
                </div>
                {edit && (
                  <div className="flex flex-col gap-1 shrink-0">
                    <Button variant="ghost" onClick={() => setMethodEdit(m)} aria-label={`Edit ${m.label}`}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="ghost" onClick={() => removeMethod(m)} aria-label={`Remove ${m.label}`}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ------------------------------------------------------------------ bank accounts */}
      <Card className="p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Building className="w-4 h-4" /> Society bank accounts
          </h2>
          {edit && (
            <Button variant="secondary" onClick={() => setBankEdit("new")}>
              <Plus className="w-3.5 h-3.5" /> Add bank account
            </Button>
          )}
        </div>
        {bankAccounts.length === 0 ? (
          <p className="text-xs text-zinc-500">No bank accounts added. Add one to offer bank transfer (NEFT/IMPS/RTGS) to residents.</p>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Bank</th>
                <th className={thCls}>Account name</th>
                <th className={thCls}>Account no.</th>
                <th className={thCls}>IFSC</th>
                <th className={thCls}>Type</th>
                <th className={thCls}></th>
                {edit && <th className={thCls}></th>}
              </tr>
            </thead>
            <tbody>
              {bankAccounts.map((b) => (
                <tr key={b.id} className={b.isActive ? "" : "opacity-50"}>
                  <td className={tdCls}>
                    {b.bankName}
                    {b.branchName && <span className="block text-[10px] text-zinc-400">{b.branchName}</span>}
                  </td>
                  <td className={tdCls}>{b.accountName}</td>
                  <td className={`${tdCls} font-mono`}>{b.accountNumber ?? b.accountNumberMasked}</td>
                  <td className={`${tdCls} font-mono`}>{b.ifscCode}</td>
                  <td className={`${tdCls} capitalize`}>{b.accountType}</td>
                  <td className={tdCls}>
                    {b.isPrimary && <Badge tone="emerald">Primary</Badge>} {!b.isActive && <Badge>Inactive</Badge>}
                  </td>
                  {edit && (
                    <td className={`${tdCls} text-right`}>
                      <Button variant="ghost" onClick={() => setBankEdit(b)} aria-label={`Edit ${b.bankName}`}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      {/* ------------------------------------------------------------------ razorpay */}
      {edit ? (
        <RazorpayCard onChanged={settings.reload} />
      ) : (
        <Card className="p-5 text-xs text-zinc-500 flex items-center gap-2">
          <CreditCard className="w-4 h-4" /> Online payments (Razorpay):{" "}
          {settings.data.razorpay.isActive ? <Badge tone="emerald">Enabled</Badge> : <Badge>Not enabled</Badge>}
        </Card>
      )}

      {bankEdit && (
        <BankModal
          bank={bankEdit === "new" ? null : bankEdit}
          onClose={() => setBankEdit(null)}
          onSaved={() => {
            setBankEdit(null);
            settings.reload();
          }}
        />
      )}
      {methodEdit && (
        <MethodModal
          method={methodEdit === "new" ? null : methodEdit}
          bankAccounts={bankAccounts}
          nextOrder={methods.reduce((m, x) => Math.max(m, x.displayOrder), 0) + 10}
          onClose={() => setMethodEdit(null)}
          onSaved={() => {
            setMethodEdit(null);
            settings.reload();
          }}
        />
      )}
    </div>
  );
}

// =============================================================================================== bank

function BankModal({ bank, onClose, onSaved }: { bank: BankRow | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [bankName, setBankName] = useState(bank?.bankName ?? "");
  const [branchName, setBranchName] = useState(bank?.branchName ?? "");
  const [accountName, setAccountName] = useState(bank?.accountName ?? "");
  const [accountNumber, setAccountNumber] = useState(bank?.accountNumber ?? "");
  const [ifsc, setIfsc] = useState(bank?.ifscCode ?? "");
  const [accountType, setAccountType] = useState<"savings" | "current">(bank?.accountType ?? "savings");
  const [isPrimary, setIsPrimary] = useState(bank?.isPrimary ?? false);
  const [isActive, setIsActive] = useState(bank?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const num = accountNumber.replace(/\s+/g, "");
    const code = ifsc.trim().toUpperCase();
    if (bankName.trim().length < 2) return setError("Enter the bank name.");
    if (accountName.trim().length < 2) return setError("Enter the account holder name (as in the bank).");
    if (!/^[0-9]{6,18}$/.test(num)) return setError("Account number must be 6–18 digits.");
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(code)) return setError("IFSC must look like SBIN0001234 (11 characters).");
    setError(null);
    setBusy(true);
    const body = {
      bankName: bankName.trim(),
      branchName: branchName.trim() || null,
      accountName: accountName.trim(),
      accountNumber: num,
      ifscCode: code,
      accountType,
      isPrimary,
      ...(bank ? { isActive } : {}),
    };
    try {
      if (bank) await call(`/api/admin/payment-settings/bank-accounts/${bank.id}`, { method: "PATCH", body });
      else await call("/api/admin/payment-settings/bank-accounts", { body });
      toast.success(bank ? "Bank account updated." : "Bank account added.");
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={bank ? "Edit bank account" : "Add bank account"} icon={<Building className="w-4 h-4" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Bank name">
            <input value={bankName} onChange={(e) => setBankName(e.target.value)} className={inputCls} maxLength={128} placeholder="HDFC Bank" required autoFocus />
          </Field>
          <Field label="Branch (optional)">
            <input value={branchName} onChange={(e) => setBranchName(e.target.value)} className={inputCls} maxLength={128} />
          </Field>
        </div>
        <Field label="Account holder name">
          <input value={accountName} onChange={(e) => setAccountName(e.target.value)} className={inputCls} maxLength={255} placeholder="Green Valley CHS Ltd" required />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Account number">
            <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} inputMode="numeric" className={`${inputCls} font-mono`} maxLength={24} required />
          </Field>
          <Field label="IFSC">
            <input value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} className={`${inputCls} font-mono`} maxLength={11} placeholder="HDFC0001234" required />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Account type">
            <select value={accountType} onChange={(e) => setAccountType(e.target.value as "savings" | "current")} className={inputCls}>
              <option value="savings">Savings</option>
              <option value="current">Current</option>
            </select>
          </Field>
          <div className="space-y-1 pb-1">
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} /> Primary account
            </label>
            {bank && (
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active
              </label>
            )}
          </div>
        </div>
        <p className="text-[11px] text-zinc-500">
          Residents see these details exactly as entered (for bank transfer options), so double-check them against a cheque
          leaf or passbook.
        </p>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {bank ? "Save" : "Add account"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================================== method

const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
const QR_TYPES = ["image/png", "image/jpeg", "image/webp"];

function MethodModal({
  method,
  bankAccounts,
  nextOrder,
  onClose,
  onSaved,
}: {
  method: (MethodView & { displayOrder: number; isActive: boolean }) | null;
  bankAccounts: BankRow[];
  nextOrder: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [type, setType] = useState<"upi_qr" | "bank_transfer">(method?.methodType ?? "upi_qr");
  const [label, setLabel] = useState(method?.label ?? "");
  const [upiId, setUpiId] = useState(method?.upiId ?? "");
  const [payeeName, setPayeeName] = useState(method?.payeeName ?? "");
  const [bankAccountId, setBankAccountId] = useState(method?.bankAccount?.id ?? "");
  const [instructions, setInstructions] = useState(method?.instructions ?? "");
  const [order, setOrder] = useState(String(method?.displayOrder ?? nextOrder));
  const [isActive, setIsActive] = useState(method?.isActive ?? true);
  const [qr, setQr] = useState<File | null>(null);
  const [qrPreview, setQrPreview] = useState<string | null>(null);
  const [removeQr, setRemoveQr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeBanks = bankAccounts.filter((b) => b.isActive || b.id === bankAccountId);
  const hasQrAfter = !!qr || (!!method?.hasQr && !removeQr);

  function pickQr(f: File | null) {
    if (qrPreview) URL.revokeObjectURL(qrPreview);
    setQrPreview(null);
    setQr(null);
    if (!f) return;
    if (!QR_TYPES.includes(f.type)) return setError("QR code must be a PNG, JPG or WebP image.");
    if (f.size > 1024 * 1024) return setError("QR image must be 1 MB or smaller.");
    setError(null);
    setQr(f);
    setRemoveQr(false);
    setQrPreview(URL.createObjectURL(f));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim()) return setError("Enter a label residents will see, e.g. “Society UPI”.");
    const ord = Number(order);
    if (!Number.isInteger(ord) || ord < 0 || ord > 1000) return setError("Display order must be a whole number 0–1000.");
    if (type === "upi_qr") {
      if (upiId.trim() && !UPI_RE.test(upiId.trim())) return setError("UPI ID should look like societyname@okhdfcbank.");
      if (!upiId.trim() && !hasQrAfter) return setError("Add a UPI ID, a QR code image, or both.");
    } else if (!bankAccountId) {
      return setError(bankAccounts.length ? "Choose the bank account." : "Add a bank account first (below), then come back.");
    }
    setError(null);
    setBusy(true);

    const fields: Record<string, string> = {
      label: label.trim(),
      payeeName: payeeName.trim(),
      instructions: instructions.trim(),
      displayOrder: String(ord),
      isActive: String(isActive),
      ...(type === "upi_qr" ? { upiId: upiId.trim() } : { bankAccountId }),
    };
    if (!method) fields.methodType = type;
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (qr) form.append("qr", qr);
    if (removeQr && !qr) form.append("removeQr", "true");

    try {
      if (method) await call(`/api/admin/payment-settings/methods/${method.id}`, { method: "PATCH", form });
      else await call("/api/admin/payment-settings/methods", { form });
      toast.success(method ? "Payment option updated." : "Payment option added.");
      onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={method ? `Edit ${method.label}` : "Add payment option"} icon={<QrCode className="w-4 h-4" />} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {!method && (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["upi_qr", "UPI (ID / QR code)", QrCode],
                ["bank_transfer", "Bank transfer", Building],
              ] as const
            ).map(([id, text, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setType(id)}
                className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer ${
                  type === id ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30" : "border-zinc-200 dark:border-zinc-800"
                }`}
              >
                <Icon className="w-4 h-4" /> {text}
              </button>
            ))}
          </div>
        )}

        <Field label="Label shown to residents">
          <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} maxLength={128} placeholder={type === "upi_qr" ? "Society UPI" : "HDFC current account"} required />
        </Field>

        {type === "upi_qr" ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="UPI ID">
                <input value={upiId} onChange={(e) => setUpiId(e.target.value.trim())} className={`${inputCls} font-mono`} maxLength={255} placeholder="greenvalley@okhdfcbank" />
              </Field>
              <Field label="Payee name (optional)">
                <input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} className={inputCls} maxLength={255} placeholder="Green Valley CHS" />
              </Field>
            </div>
            <div>
              <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">QR code image</div>
              <div className="flex items-center gap-3">
                {qrPreview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qrPreview} alt="New QR code" className="w-20 h-20 rounded-lg border object-contain bg-white" />
                ) : method?.hasQr && !removeQr ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/admin/payment-settings/methods/${method.id}/qr?v=${method.qrVersion}`} alt="Current QR code" className="w-20 h-20 rounded-lg border object-contain bg-white" />
                ) : (
                  <div className="w-20 h-20 rounded-lg bg-zinc-100 dark:bg-zinc-900 flex items-center justify-center text-zinc-400">
                    <QrCode className="w-6 h-6" />
                  </div>
                )}
                <div className="space-y-1.5 text-xs">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 font-semibold cursor-pointer">
                    {method?.hasQr || qr ? "Replace image" : "Upload image"}
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => pickQr(e.target.files?.[0] ?? null)} />
                  </label>
                  {(qr || (method?.hasQr && !removeQr)) && (
                    <button
                      type="button"
                      className="block text-[11px] text-red-600 cursor-pointer"
                      onClick={() => {
                        pickQr(null);
                        if (method?.hasQr) setRemoveQr(true);
                      }}
                    >
                      Remove image
                    </button>
                  )}
                  <p className="text-[10px] text-zinc-400">PNG / JPG / WebP, up to 1 MB. Use the QR from your bank&apos;s merchant / UPI app.</p>
                </div>
              </div>
            </div>
          </>
        ) : (
          <Field label="Bank account">
            <select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} className={inputCls}>
              <option value="">Choose…</option>
              {activeBanks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.bankName} · {b.accountNumber ?? b.accountNumberMasked}
                </option>
              ))}
            </select>
          </Field>
        )}

        <Field label="Instructions for residents (optional)">
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={2}
            maxLength={1000}
            className={inputCls}
            placeholder="e.g. Mention your flat number in the payment note."
          />
        </Field>
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Display order">
            <input value={order} onChange={(e) => setOrder(e.target.value)} inputMode="numeric" className={inputCls} />
          </Field>
          <label className="flex items-center gap-2 text-xs pb-2 cursor-pointer">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Show to residents
          </label>
        </div>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {method ? "Save" : "Add option"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================================== razorpay

interface GatewayEvent {
  id: string;
  eventType: string;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  processingStatus: string;
  error: string | null;
  receivedAt: string;
}

function RazorpayCard({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const rz = useLoad<{ razorpay: RazorpayStatus; events: GatewayEvent[] }>("/api/admin/payment-settings/razorpay");
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<null | "save" | "test" | "toggle" | "remove">(null);
  const [error, setError] = useState<string | null>(null);

  if (!rz.data) return <Loading error={rz.error} />;
  const s = rz.data.razorpay;
  const showForm = !s.configured || editing;

  function refresh() {
    rz.reload();
    onChanged();
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const k = keyId.trim();
    if (!/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/.test(k)) return setError("Key ID should look like rzp_live_XXXXXXXX or rzp_test_XXXXXXXX.");
    if (!s.configured && (!keySecret.trim() || !webhookSecret.trim())) return setError("Enter the key secret and the webhook secret.");
    for (const [n, v] of [["Key secret", keySecret], ["Webhook secret", webhookSecret]] as const) {
      if (v.trim() && (v.trim().length < 8 || v.trim().length > 128)) return setError(`${n} must be 8–128 characters.`);
    }
    setError(null);
    setBusy("save");
    try {
      await call("/api/admin/payment-settings/razorpay", {
        method: "PUT",
        body: {
          keyId: k,
          ...(keySecret.trim() ? { keySecret: keySecret.trim() } : {}),
          ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        },
      });
      setKeySecret("");
      setWebhookSecret("");
      setEditing(false);
      toast.success("Razorpay keys saved. Use “Test connection” to confirm they work.");
      refresh();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    try {
      await call("/api/admin/payment-settings/razorpay/test", { method: "POST" });
      toast.success("Connected to Razorpay successfully.");
    } catch (err) {
      toast.error(`Razorpay test failed: ${errMsg(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function toggle() {
    if (s.isActive) {
      const ok = await askConfirm({
        title: "Turn off online payments?",
        message: "Residents will no longer see the Pay online button. Payments already made are not affected.",
        confirmLabel: "Turn off",
      });
      if (!ok) return;
    }
    setBusy("toggle");
    try {
      await call("/api/admin/payment-settings/razorpay", { method: "PATCH", body: { isActive: !s.isActive } });
      toast.success(s.isActive ? "Online payments turned off." : "Online payments turned on.");
      refresh();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const ok = await askConfirm({
      title: "Remove Razorpay keys?",
      message: "The stored keys are deleted. Residents can no longer pay online until keys are added again.",
      confirmLabel: "Remove keys",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("remove");
    try {
      const r = await call<{ openCheckouts: number }>("/api/admin/payment-settings/razorpay", { method: "DELETE" });
      toast.success(
        r.openCheckouts
          ? `Keys removed. ${r.openCheckouts} unfinished checkout(s) can no longer be checked with Razorpay.`
          : "Razorpay keys removed."
      );
      refresh();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <CreditCard className="w-4 h-4" /> Online payments with Razorpay (optional)
        </h2>
        {s.configured && (
          <div className="flex items-center gap-2">
            {s.mode === "test" ? <Badge tone="amber">Test mode</Badge> : <Badge tone="emerald">Live</Badge>}
            {s.isActive ? <Badge tone="emerald">On</Badge> : <Badge>Off</Badge>}
          </div>
        )}
      </div>
      <p className="text-xs text-zinc-500 max-w-3xl">
        Use your society&apos;s <strong>own</strong> Razorpay account: money settles directly into the society&apos;s bank account
        and Razorpay&apos;s fees are charged to that account. Residents can then pay by UPI, card or net-banking, and receipts are
        issued automatically.
      </p>

      {!s.encryptionReady && (
        <div className="p-3 rounded-lg text-xs bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          The server&apos;s encryption key (PAYMENT_SECRETS_KEY) is not set, so Razorpay secrets cannot be stored safely. Ask
          your platform administrator to configure it.
        </div>
      )}

      {s.configured && !editing && (
        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 p-3 space-y-1">
            <div className="text-[11px] text-zinc-500">Key ID</div>
            <div className="font-mono">{s.keyIdMasked}</div>
            <div className="text-[11px] text-zinc-500 flex items-center gap-1 pt-1">
              <ShieldCheck className="w-3 h-3" /> Secrets are stored encrypted and are never shown again.
            </div>
          </div>
          <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 p-3 space-y-1">
            <div className="text-[11px] text-zinc-500">Webhook URL (add in Razorpay Dashboard → Webhooks)</div>
            <div className="font-mono break-all text-[11px]">{s.webhookUrl}</div>
            <div className="flex items-center gap-2 pt-1">
              <CopyButton value={s.webhookUrl} />
              <span className="text-[10px] text-zinc-400">Events: {s.webhookEvents.join(", ")}</span>
            </div>
          </div>
        </div>
      )}

      {showForm && (
        <form onSubmit={save} className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
          {!s.configured && (
            <ol className="text-[11px] text-zinc-500 list-decimal pl-4 space-y-0.5">
              <li>In the Razorpay Dashboard, open Account &amp; Settings → API Keys and generate a key.</li>
              <li>
                Open Webhooks, add <span className="font-mono">{s.webhookUrl}</span> <CopyButton value={s.webhookUrl} />, choose a
                secret, and tick {s.webhookEvents.join(", ")}.
              </li>
              <li>Paste the Key ID, key secret and webhook secret below.</li>
            </ol>
          )}
          <Field label="Key ID">
            <input
              value={keyId}
              onChange={(e) => setKeyId(e.target.value.trim())}
              className={`${inputCls} font-mono`}
              placeholder={s.keyIdMasked ?? "rzp_live_XXXXXXXXXXXX"}
              autoComplete="off"
              required
            />
          </Field>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Key secret" hint={s.configured ? "Leave blank to keep the saved secret (required if the Key ID changes)." : undefined}>
              <input type="password" value={keySecret} onChange={(e) => setKeySecret(e.target.value)} className={`${inputCls} font-mono`} autoComplete="new-password" />
            </Field>
            <Field label="Webhook secret" hint={s.configured ? "Leave blank to keep the saved secret." : undefined}>
              <input type="password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} className={`${inputCls} font-mono`} autoComplete="new-password" />
            </Field>
          </div>
          <ErrorBanner message={error} />
          <div className="flex justify-end gap-2">
            {s.configured && (
              <Button type="button" variant="ghost" onClick={() => { setEditing(false); setError(null); }}>
                Cancel
              </Button>
            )}
            <Button type="submit" loading={busy === "save"} disabled={!s.encryptionReady}>
              Save keys
            </Button>
          </div>
        </form>
      )}

      {s.configured && !editing && (
        <div className="flex flex-wrap gap-2 justify-end">
          <Button variant="ghost" onClick={remove} loading={busy === "remove"}>
            <Trash2 className="w-3.5 h-3.5" /> Remove
          </Button>
          <Button variant="secondary" onClick={() => { setKeyId(""); setEditing(true); }}>
            <Pencil className="w-3.5 h-3.5" /> Change keys
          </Button>
          <Button variant="secondary" onClick={test} loading={busy === "test"}>
            <PlugZap className="w-3.5 h-3.5" /> Test connection
          </Button>
          <Button variant={s.isActive ? "secondary" : "primary"} onClick={toggle} loading={busy === "toggle"}>
            {s.isActive ? "Turn off" : "Turn on for residents"}
          </Button>
        </div>
      )}

      {rz.data.events.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-zinc-500 font-semibold">Recent Razorpay notifications ({rz.data.events.length})</summary>
          <div className="mt-2">
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Received</th>
                  <th className={thCls}>Event</th>
                  <th className={thCls}>Payment</th>
                  <th className={thCls}>Result</th>
                </tr>
              </thead>
              <tbody>
                {rz.data.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className={`${tdCls} whitespace-nowrap`}>{new Date(ev.receivedAt).toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} font-mono`}>{ev.eventType}</td>
                    <td className={`${tdCls} font-mono text-[11px]`}>{ev.gatewayPaymentId ?? ev.gatewayOrderId ?? "—"}</td>
                    <td className={tdCls}>
                      <Badge tone={ev.processingStatus === "processed" ? "emerald" : ev.processingStatus === "failed" ? "red" : "zinc"}>
                        {ev.processingStatus}
                      </Badge>
                      {ev.error && <span className="block text-[10px] text-red-600">{ev.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </div>
        </details>
      )}
    </Card>
  );
}
