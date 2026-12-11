"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, FileSpreadsheet, MinusCircle, PiggyBank, Plus, PlusCircle, Undo2 } from "lucide-react";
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
import { call, cleanAmount, errMsg, fmtDate, inr, newIdempotencyKey, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import type { ExpensesContext } from "./ExpensesClient";
import { ReasonModal } from "./dialogs";
import { FUND_TXN_LABEL, FUND_TYPE_LABEL, accountLabel, type FundRow, type FundTxnRow, type FundTxnType } from "./types";

interface Statement {
  fund: { id: string; code: string; name: string; fundType: string };
  from: string | null;
  to: string;
  openingBalance: string;
  totalInflow: string;
  totalOutflow: string;
  closingBalance: string;
  lines: Array<{
    date: string;
    voucherNumber: string;
    description: string;
    sourceType: string;
    entryStatus: string;
    inflow: string;
    outflow: string;
    balance: string;
  }>;
}

const TXN_TONE: Record<FundTxnType, "emerald" | "amber" | "blue"> = {
  contribution: "emerald",
  utilization: "amber",
  transfer: "blue",
};

export function FundsPanel(ctx: ExpensesContext) {
  const { perms, today } = ctx;
  const toast = useToast();
  const router = useRouter();
  const funds = useLoad<{ funds: FundRow[] }>("/api/admin/funds");
  const [fundFilter, setFundFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const qs = new URLSearchParams({ limit: "500" });
  if (fundFilter) qs.set("fundId", fundFilter);
  if (typeFilter) qs.set("type", typeFilter);
  const txns = useLoad<{ transactions: FundTxnRow[] }>(`/api/admin/funds/transactions?${qs}`);
  const [recording, setRecording] = useState<{ type: FundTxnType; fundId?: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [statementFor, setStatementFor] = useState<FundRow | null>(null);
  const [reversing, setReversing] = useState<FundTxnRow | null>(null);

  const reloadAll = () => {
    funds.reload();
    txns.reload();
  };
  const list = funds.data?.funds ?? [];
  const active = list.filter((f) => f.isActive);
  const total = list.reduce((s, f) => s + Math.round(Number(f.balance) * 100), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h2 className="text-sm font-bold text-zinc-950 dark:text-white">Society funds</h2>
          <p className="text-[11px] text-zinc-500">
            Balances come straight from the ledger. Total held: <strong className="font-mono">{inr((total / 100).toFixed(2))}</strong>
          </p>
        </div>
        {perms.canManageFunds && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setCreating(true)}>
              <Plus className="w-3.5 h-3.5" /> New fund
            </Button>
            <Button onClick={() => setRecording({ type: "contribution" })} disabled={!active.length}>
              <PlusCircle className="w-3.5 h-3.5" /> Record movement
            </Button>
          </div>
        )}
      </div>

      {!funds.data ? (
        <Loading error={funds.error} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={<PiggyBank className="w-8 h-8" />}
          title="No funds yet"
          hint={perms.canManageFunds ? "Create the sinking fund, repairs fund and any reserve fund the society keeps." : undefined}
        />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {list.map((f) => (
            <Card key={f.id} className={`p-4 space-y-3 ${f.isActive ? "" : "opacity-60"}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-zinc-950 dark:text-white">{f.name}</div>
                  <div className="text-[11px] text-zinc-500">
                    {FUND_TYPE_LABEL[f.fundType] ?? f.fundType} · <span className="font-mono">{f.code}</span>
                  </div>
                </div>
                {!f.isActive && <Badge tone="zinc">Inactive</Badge>}
              </div>
              <div>
                <div className={`text-xl font-bold font-mono tabular-nums ${Number(f.balance) < 0 ? "text-red-600" : ""}`}>
                  {inr(f.balance)}
                </div>
                <div className="text-[11px] text-zinc-500">
                  In {inr(f.totalCredits)} · Out {inr(f.totalDebits)}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  Ledger: {f.controlAccountName ? accountLabel({ code: f.controlAccountCode, name: f.controlAccountName }) : "not set"}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button variant="ghost" onClick={() => setStatementFor(f)}>
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Statement
                </Button>
                {perms.canManageFunds && f.isActive && f.controlAccountId && (
                  <>
                    <Button variant="ghost" onClick={() => setRecording({ type: "contribution", fundId: f.id })}>
                      <PlusCircle className="w-3.5 h-3.5" /> Add
                    </Button>
                    <Button variant="ghost" onClick={() => setRecording({ type: "utilization", fundId: f.id })}>
                      <MinusCircle className="w-3.5 h-3.5" /> Use
                    </Button>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <h2 className="text-sm font-bold text-zinc-950 dark:text-white mr-auto">Fund movements</h2>
          <div className="w-48">
            <Field label="Fund">
              <select value={fundFilter} onChange={(e) => setFundFilter(e.target.value)} className={inputCls}>
                <option value="">All funds</option>
                {list.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-40">
            <Field label="Type">
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={inputCls}>
                <option value="">All</option>
                <option value="contribution">Contributions</option>
                <option value="utilization">Utilizations</option>
                <option value="transfer">Transfers</option>
              </select>
            </Field>
          </div>
        </div>
        {!txns.data ? (
          <Loading error={txns.error} />
        ) : txns.data.transactions.length === 0 ? (
          <p className="text-xs text-zinc-500">
            No fund movements recorded here. (Bills charged to a fund appear in that fund&apos;s statement.)
          </p>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>No.</th>
                <th className={thCls}>Date</th>
                <th className={thCls}>Type</th>
                <th className={thCls}>Fund</th>
                <th className={thCls}>Other side</th>
                <th className={thCls}>Description</th>
                <th className={`${thCls} text-right`}>Amount</th>
                {perms.canManageFunds && <th className={thCls} />}
              </tr>
            </thead>
            <tbody>
              {txns.data.transactions.map((t) => (
                <tr key={t.id} className={t.status === "reversed" ? "opacity-60" : ""}>
                  <td className={`${tdCls} font-mono text-[11px]`}>{t.transactionNumber ?? "—"}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(t.transactionDate)}</td>
                  <td className={tdCls}>
                    <Badge tone={TXN_TONE[t.transactionType]}>{FUND_TXN_LABEL[t.transactionType]}</Badge>
                    {t.status === "reversed" && (
                      <div className="mt-0.5">
                        <Badge tone="red">Reversed</Badge>
                      </div>
                    )}
                  </td>
                  <td className={tdCls}>{t.fundName}</td>
                  <td className={tdCls}>
                    {t.transactionType === "transfer"
                      ? `→ ${t.toFundName}`
                      : accountLabel({ code: t.counterAccountCode, name: t.counterAccountName })}
                  </td>
                  <td className={tdCls}>
                    {t.description}
                    {t.reference && <div className="text-[11px] text-zinc-400 font-mono">{t.reference}</div>}
                    {t.status === "reversed" && t.reversalReason && (
                      <div className="text-[11px] text-red-600">Reversed: {t.reversalReason}</div>
                    )}
                  </td>
                  <td className={`${tdCls} ${numCls} ${t.status === "reversed" ? "line-through" : ""}`}>{inr(t.amount)}</td>
                  {perms.canManageFunds && (
                    <td className={`${tdCls} text-right`}>
                      {t.status === "posted" && (
                        <button
                          onClick={() => setReversing(t)}
                          className="p-1.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                          aria-label={`Reverse ${t.transactionNumber ?? "movement"}`}
                          title="Reverse"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>

      {creating && (
        <CreateFundModal
          ctx={ctx}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            funds.reload();
            // Bill and movement forms read the fund list from the server page: refresh it.
            router.refresh();
          }}
        />
      )}
      {recording && funds.data && (
        <FundTxnModal
          ctx={ctx}
          funds={active.filter((f) => f.controlAccountId)}
          initial={recording}
          onClose={() => setRecording(null)}
          onDone={() => {
            setRecording(null);
            reloadAll();
          }}
        />
      )}
      {statementFor && <StatementModal fund={statementFor} ctx={ctx} onClose={() => setStatementFor(null)} />}
      {reversing && (
        <ReasonModal
          title={`Reverse ${reversing.transactionNumber ?? "fund movement"}`}
          icon={<Undo2 className="w-4 h-4 text-red-600" />}
          intro={
            <>
              A reversing entry for <strong>{inr(reversing.amount)}</strong> is posted. The fund that received the money must
              still hold it.
            </>
          }
          confirmLabel="Reverse"
          withDate
          minDate={reversing.transactionDate}
          today={today}
          onClose={() => setReversing(null)}
          onSubmit={async (reason, date) => {
            await call(`/api/admin/funds/transactions/${reversing.id}/reverse`, { body: { reason, date } });
            toast.success("Fund movement reversed");
            setReversing(null);
            reloadAll();
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ create fund

function CreateFundModal({ ctx, onClose, onCreated }: { ctx: ExpensesContext; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [fundType, setFundType] = useState("sinking");
  const [controlAccountId, setControlAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = /^[A-Za-z0-9_-]{1,32}$/.test(code.trim()) && !!name.trim() && !!controlAccountId;

  return (
    <Modal title="New fund" icon={<PiggyBank className="w-4 h-4 text-emerald-600" />} onClose={busy ? () => {} : onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          setError(null);
          try {
            await call("/api/admin/funds", { body: { code: code.trim(), name: name.trim(), fundType, controlAccountId } });
            toast.success("Fund created");
            onCreated();
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <div className="grid grid-cols-3 gap-3">
          <Field label="Code *">
            <input value={code} maxLength={32} onChange={(e) => setCode(e.target.value)} placeholder="SINK" className={inputCls} />
          </Field>
          <div className="col-span-2">
            <Field label="Name *">
              <input value={name} maxLength={255} onChange={(e) => setName(e.target.value)} placeholder="Sinking Fund" className={inputCls} />
            </Field>
          </div>
        </div>
        <Field label="Type *">
          <select value={fundType} onChange={(e) => setFundType(e.target.value)} className={inputCls}>
            {Object.entries(FUND_TYPE_LABEL).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Ledger (control account) *" hint="The fund's balance is the balance of this ledger for the fund.">
          <select value={controlAccountId} onChange={(e) => setControlAccountId(e.target.value)} className={inputCls}>
            <option value="">Choose…</option>
            {ctx.fundControlAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </select>
          {ctx.fundControlAccounts.length === 0 && (
            <span className="text-[11px] text-red-600">
              No fund ledger exists. Add a liability ledger marked “requires fund” in Accounting first.
            </span>
          )}
        </Field>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!ok}>
            Create fund
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ contribution / utilization / transfer

function FundTxnModal({
  ctx,
  funds,
  initial,
  onClose,
  onDone,
}: {
  ctx: ExpensesContext;
  funds: FundRow[];
  initial: { type: FundTxnType; fundId?: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const { today, counterAccounts } = ctx;
  const toast = useToast();
  const [type, setType] = useState<FundTxnType>(initial.type);
  const [fundId, setFundId] = useState(initial.fundId ?? funds[0]?.id ?? "");
  const [toFundId, setToFundId] = useState("");
  const [counterId, setCounterId] = useState(() => counterAccounts.find((a) => a.systemKey === "bank")?.id ?? "");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useState(() => newIdempotencyKey("fund"));

  const fund = funds.find((f) => f.id === fundId);
  const amt = cleanAmount(amount);
  // Exclude the fund's own control ledger from the "other side" list.
  const counters = counterAccounts.filter((a) => a.id !== fund?.controlAccountId);
  const outflow = type !== "contribution";
  const problems: string[] = [];
  if (!fundId) problems.push("Choose the fund.");
  if (!amt) problems.push("Enter the amount.");
  if (!date || date > today) problems.push("Date cannot be in the future.");
  if (!description.trim()) problems.push("Enter a description.");
  if (type === "transfer" && !toFundId) problems.push("Choose the fund receiving the money.");
  if (type === "transfer" && toFundId === fundId) problems.push("Choose two different funds.");
  if (type !== "transfer" && !counterId) problems.push(type === "contribution" ? "Choose where the money came from." : "Choose what it was spent on / paid from.");
  if (outflow && fund && amt && Number(amt) > Number(fund.balance))
    problems.push(`The fund holds only ${inr(fund.balance)}.`);

  return (
    <Modal title="Record fund movement" icon={<PiggyBank className="w-4 h-4 text-emerald-600" />} onClose={busy ? () => {} : onClose} wide>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (problems.length || busy) return;
          setBusy(true);
          setError(null);
          try {
            const res = await call<{ replay: boolean }>("/api/admin/funds/transactions", {
              body: {
                transactionType: type,
                fundId,
                amount: amt,
                transactionDate: date,
                counterAccountId: type === "transfer" ? null : counterId,
                toFundId: type === "transfer" ? toFundId : null,
                description: description.trim(),
                reference: reference.trim() || null,
                idempotencyKey: idemKey,
              },
            });
            toast.success(res.replay ? "Already recorded" : `${FUND_TXN_LABEL[type]} posted`);
            onDone();
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ["contribution", PlusCircle, "Money into the fund", "e.g. sinking fund collected, interest earned"],
              ["utilization", MinusCircle, "Money used from the fund", "e.g. repairs paid out of the repairs fund"],
              ["transfer", ArrowRightLeft, "Move between funds", "As resolved by the general body"],
            ] as const
          ).map(([id, Icon, label, hint]) => (
            <button
              type="button"
              key={id}
              onClick={() => setType(id)}
              className={`text-left p-3 rounded-xl border cursor-pointer ${
                type === id ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30" : "border-zinc-200 dark:border-zinc-800"
              }`}
            >
              <div className="text-xs font-bold flex items-center gap-1.5">
                <Icon className="w-3.5 h-3.5" /> {label}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5">{hint}</div>
            </button>
          ))}
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <Field label={type === "transfer" ? "From fund *" : "Fund *"}>
            <select value={fundId} onChange={(e) => setFundId(e.target.value)} className={inputCls}>
              <option value="">Choose…</option>
              {funds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({inr(f.balance)})
                </option>
              ))}
            </select>
          </Field>
          {type === "transfer" ? (
            <Field label="To fund *">
              <select value={toFundId} onChange={(e) => setToFundId(e.target.value)} className={inputCls}>
                <option value="">Choose…</option>
                {funds
                  .filter((f) => f.id !== fundId)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
              </select>
            </Field>
          ) : (
            <Field label={type === "contribution" ? "Received into / from *" : "Spent on / paid from *"}>
              <select value={counterId} onChange={(e) => setCounterId(e.target.value)} className={inputCls}>
                <option value="">Choose…</option>
                {(["asset", "income", "expense", "liability", "equity"] as const).map((t) => {
                  const opts = counters.filter((a) => a.accountType === t);
                  if (!opts.length) return null;
                  return (
                    <optgroup key={t} label={t[0].toUpperCase() + t.slice(1)}>
                      {opts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {accountLabel(a)}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </Field>
          )}
          <Field label="Date *">
            <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Amount (₹) *">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={inputCls} />
          </Field>
          <Field label="Reference">
            <input value={reference} maxLength={64} onChange={(e) => setReference(e.target.value)} placeholder="Resolution / cheque no." className={inputCls} />
          </Field>
        </div>
        <Field label="Description *">
          <input value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} className={inputCls} />
        </Field>
        <p className="text-[11px] text-zinc-500">
          {type === "contribution" && "Posts: Dr the chosen account / Cr the fund ledger."}
          {type === "utilization" && "Posts: Dr the fund ledger / Cr the chosen account. To pay a vendor from a fund, enter a bill charged to the fund instead."}
          {type === "transfer" && "Posts: Dr the source fund / Cr the receiving fund."}
        </p>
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
            Post
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ statement

function StatementModal({ fund, ctx, onClose }: { fund: FundRow; ctx: ExpensesContext; onClose: () => void }) {
  const [from, setFrom] = useState(ctx.fyStart ?? "");
  const [to, setTo] = useState(ctx.today);
  const ok = !!to && (!from || from <= to);
  const qs = new URLSearchParams({ to });
  if (from) qs.set("from", from);
  const st = useLoad<Statement>(ok ? `/api/admin/funds/${fund.id}/statement?${qs}` : null);
  const s = st.data;

  return (
    <Modal title={`${fund.name} — statement`} icon={<FileSpreadsheet className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      <div className="flex flex-wrap items-end gap-2 print:hidden">
        <div className="w-40">
          <Field label="From">
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <div className="w-40">
          <Field label="To">
            <input type="date" value={to} max={ctx.today} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          </Field>
        </div>
      </div>
      {!ok ? (
        <p className="text-xs text-red-600">The start date must be on or before the end date.</p>
      ) : !s ? (
        <Loading error={st.error} />
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            {(
              [
                ["Opening", s.openingBalance],
                ["Money in", s.totalInflow],
                ["Money out", s.totalOutflow],
                ["Closing", s.closingBalance],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
                <div className="text-[10px] uppercase tracking-wide text-zinc-500 font-semibold">{k}</div>
                <div className="font-mono font-bold mt-0.5">{inr(v)}</div>
              </div>
            ))}
          </div>
          {s.lines.length === 0 ? (
            <p className="text-xs text-zinc-500">No movements in this period.</p>
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Voucher</th>
                  <th className={thCls}>Particulars</th>
                  <th className={`${thCls} text-right`}>In</th>
                  <th className={`${thCls} text-right`}>Out</th>
                  <th className={`${thCls} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l, i) => (
                  <tr key={`${l.voucherNumber}-${i}`}>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(l.date)}</td>
                    <td className={`${tdCls} font-mono text-[11px]`}>{l.voucherNumber}</td>
                    <td className={tdCls}>{l.description}</td>
                    <td className={`${tdCls} ${numCls}`}>{Number(l.inflow) ? inr(l.inflow) : ""}</td>
                    <td className={`${tdCls} ${numCls}`}>{Number(l.outflow) ? inr(l.outflow) : ""}</td>
                    <td className={`${tdCls} ${numCls}`}>{inr(l.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          <div className="flex justify-end print:hidden">
            <Button variant="secondary" onClick={() => window.print()}>
              Print
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
