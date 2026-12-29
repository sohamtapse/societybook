"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  Home,
  IndianRupee,
  LogOut,
  Megaphone,
  MessageSquareWarning,
  Printer,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { Button, Modal, Spinner } from "@/components/admin/accounting/ui";
import { flashToast, toastError, useToast } from "@/components/ui/toast";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  ApiError,
  MODE_LABEL,
  PayStateBadge,
  call,
  errMsg,
  PaymentStatusBadge,
  fmtDate,
  inr,
  useLoad,
  type BillPenalty,
  type Demand,
  type MethodView,
  type PaymentRow,
} from "@/components/collections/shared";
import type { PayAhead } from "@/components/collections/PayAheadChoices";
import { PaySheet } from "./PaySheet";
import { NotificationBell, type NotificationItem } from "@/components/notifications/NotificationBell";
import { MeetingBanner } from "@/components/meetings/MeetingBanner";
import { ResidentMeetings } from "./ResidentMeetings";
import { ResidentNotices } from "./ResidentNotices";
import { ResidentComplaints, type ResidentComplaintList } from "./ResidentComplaints";

const LOGIN = "/resident-login";

export interface Dues {
  flat: { id: string; label: string; flatNumber: string; wingName: string | null; buildingName: string | null; ownerName: string | null };
  accountingReady: boolean;
  summary: { maintenanceDue: string; interestDue: string; advance: string; net: string; payable: string; overdue: string } | null;
  /** How far the flat has paid, and what paying ahead costs. */
  payAhead: PayAhead | null;
  demands: Demand[];
  payments: PaymentRow[];
}
export interface PayOptions {
  methods: MethodView[];
  razorpay: { enabled: true; keyId: string } | { enabled: false };
}

const isPos = (v: string | undefined | null) => !!v && !v.startsWith("-") && v !== "0.00";

export function ResidentPortal({ societyName }: { societyName: string }) {
  const toast = useToast();
  const dues = useLoad<Dues>("/api/resident/dues", LOGIN);
  const options = useLoad<PayOptions>("/api/resident/payment-options", LOGIN);
  const [paying, setPaying] = useState(false);
  const [openBill, setOpenBill] = useState<string | null>(null);
  const [showAllBills, setShowAllBills] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [view, setView] = useState<"home" | "notices" | "complaints">("home");
  const [noticeId, setNoticeId] = useState<string | null>(null);
  const [meetingId, setMeetingId] = useState<string | null>(null);
  const [complaintId, setComplaintId] = useState<string | null>(null);
  // Complaints of the flat and those shared by other flats. The society may turn this off (NOT_ENABLED): then the tab is hidden.
  const [complaints, setComplaints] = useState<{
    enabled: boolean | null;
    data?: ResidentComplaintList;
    error: string | null;
  }>({ enabled: null, error: null });
  const [complaintsNonce, setComplaintsNonce] = useState(0);
  useEffect(() => {
    let off = false;
    call<ResidentComplaintList>("/api/resident/complaints", { loginPath: LOGIN }).then(
      (data) => !off && setComplaints({ enabled: true, data, error: null }),
      (e) =>
        !off &&
        setComplaints((old) =>
          e instanceof ApiError && e.code === "NOT_ENABLED" ? { enabled: false, error: null } : { ...old, enabled: true, error: errMsg(e) }
        )
    );
    return () => {
      off = true;
    };
  }, [complaintsNonce]);

  function openNotification(n: NotificationItem) {
    if (n.entityType === "notice" && n.entityId) {
      setView("notices");
      setNoticeId(n.entityId);
    } else if (n.entityType === "meeting" && n.entityId) {
      openMeeting(n.entityId);
    } else if (n.entityType === "complaint" && n.entityId && complaints.enabled !== false) {
      setView("complaints");
      setComplaintId(n.entityId);
      setComplaintsNonce((x) => x + 1);
    } else {
      setView("home");
      dues.reload();
    }
  }

  function openMeeting(id: string) {
    setView("notices");
    setMeetingId(id);
  }

  async function logout() {
    setSigningOut(true);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error("Couldn't sign you out. Please try again.");
    } catch (err) {
      toastError(toast, err, "Couldn't sign you out. Please try again.");
      setSigningOut(false);
      return;
    }
    flashToast("success", "You have been signed out.");
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard navigation drops all client state on purpose
    window.location.href = LOGIN;
  }

  const refresh = () => {
    dues.reload();
    options.reload();
  };

  const d = dues.data;
  const s = d?.summary;
  const pending = d?.payments.filter((p) => p.status === "pending_verification") ?? [];
  const pendingTotal = pending.reduce((sum, p) => sum + BigInt(p.amount.replace(".", "")), BigInt(0));
  const bills = d ? (showAllBills ? d.demands : d.demands.slice(0, 6)) : [];
  const hasAnyOption = !!options.data && (options.data.razorpay.enabled || options.data.methods.length > 0);

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <header className="sticky top-0 z-30 border-b border-zinc-200 dark:border-zinc-800 bg-white/90 dark:bg-zinc-950/90 backdrop-blur">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-bold truncate flex items-center gap-1.5">
              <Home className="w-4 h-4 text-emerald-600 shrink-0" />
              {societyName}
            </div>
            {d && (
              <div className="text-[11px] text-zinc-500 truncate">
                Flat {d.flat.label}
                {d.flat.ownerName ? ` · ${d.flat.ownerName}` : ""}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <NotificationBell base="/api/resident/notifications" loginPath={LOGIN} onOpen={openNotification} />
            <ThemeToggle />
            <Button variant="ghost" onClick={logout} loading={signingOut} aria-label="Sign out">
              {!signingOut && <LogOut className="w-4 h-4" />}
              <span className="hidden sm:inline">Sign out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-5 space-y-5">
        <MeetingBanner base="/api/resident/meetings" loginPath={LOGIN} onOpen={openMeeting} />
        <nav aria-label="Portal sections" className="flex gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900">
          {(
            [
              { id: "home", label: "Dues & payments", icon: Wallet },
              { id: "notices", label: "Notices", icon: Megaphone },
              ...(complaints.enabled !== false ? [{ id: "complaints", label: "Complaints", icon: MessageSquareWarning }] : []),
            ] as Array<{ id: typeof view; label: string; icon: typeof Wallet }>
          ).map((t) => {
            const Icon = t.icon;
            const on = view === t.id;
            return (
              <button
                key={t.id}
                onClick={() => {
                  setView(t.id);
                  if (t.id === "complaints") setComplaintsNonce((x) => x + 1);
                }}
                aria-current={on ? "page" : undefined}
                className={`flex-auto min-w-0 inline-flex items-center justify-center gap-1.5 px-1 py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  on ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs" : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0 max-[359px]:hidden" />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </nav>

        {view === "notices" && <ResidentMeetings loginPath={LOGIN} openId={meetingId} onOpen={setMeetingId} />}
        {view === "notices" && <ResidentNotices loginPath={LOGIN} openId={noticeId} onOpen={setNoticeId} />}
        {view === "complaints" && complaints.enabled !== false && (
          <ResidentComplaints list={complaints} loginPath={LOGIN} openId={complaintId} onOpen={setComplaintId} onChanged={() => setComplaintsNonce((x) => x + 1)} />
        )}

        {view === "home" && (<>
        {!d ? (
          dues.error ? (
            <div className="p-6 rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-400 space-y-3 text-center">
              <div>{dues.error}</div>
              <Button variant="secondary" onClick={refresh}>
                Try again
              </Button>
            </div>
          ) : (
            <Spinner label="Loading your account…" />
          )
        ) : !d.accountingReady || !s ? (
          <div className="p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 text-sm text-zinc-600 dark:text-zinc-400 text-center">
            Your society hasn&apos;t started online billing yet. Your dues and receipts will appear here once it does.
          </div>
        ) : (
          <>
            {/* ---------------------------------------------------------------- summary */}
            <section className="rounded-3xl p-5 bg-gradient-to-br from-zinc-900 to-zinc-800 dark:from-zinc-900 dark:to-zinc-950 text-white shadow-lg border border-zinc-800">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-xs text-zinc-400 font-medium">{isPos(s.payable) ? "Amount due" : "Your balance"}</div>
                  <div className="text-3xl font-bold font-mono tabular-nums mt-1">
                    {isPos(s.payable) ? inr(s.payable) : isPos(s.advance) ? inr(s.advance) : inr("0.00")}
                  </div>
                  <div className="mt-1 text-xs">
                    {isPos(s.payable) ? (
                      isPos(s.overdue) ? (
                        <span className="inline-flex items-center gap-1 text-amber-300">
                          <AlertTriangle className="w-3.5 h-3.5" /> {inr(s.overdue)} is overdue
                        </span>
                      ) : (
                        <span className="text-zinc-400">Nothing overdue</span>
                      )
                    ) : isPos(s.advance) ? (
                      <span className="text-emerald-300">Advance — will be used for your next bills</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5" /> All paid up
                      </span>
                    )}
                  </div>
                </div>
                <button onClick={refresh} aria-label="Refresh" className="p-2 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer">
                  <RefreshCw className={`w-4 h-4 ${dues.loading ? "animate-spin" : ""}`} />
                </button>
              </div>

              {d.payAhead?.paidUpTo && <div className="mt-2 text-xs text-zinc-300">Paid up to {d.payAhead.paidUpTo}</div>}
              {d.payAhead?.discounts.map((x) => (
                <div key={x.yearLabel} className="mt-1 text-xs text-emerald-300">
                  Full-year discount for {x.yearLabel}: {inr(x.amount)}
                </div>
              ))}
              {d.payAhead?.yearOffer && (
                <div className="mt-1 text-xs text-emerald-300">
                  Pay the full year by {fmtDate(d.payAhead.yearOffer.lastPaymentDate)} and save {inr(d.payAhead.yearOffer.discount)}
                </div>
              )}

              {(isPos(s.interestDue) || isPos(s.advance)) && isPos(s.payable) && (
                <div className="mt-4 grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <div className="text-zinc-400">Maintenance</div>
                    <div className="font-mono">{inr(s.maintenanceDue)}</div>
                  </div>
                  <div>
                    <div className="text-zinc-400">Interest / penalty</div>
                    <div className="font-mono">{inr(s.interestDue)}</div>
                  </div>
                  <div>
                    <div className="text-zinc-400">Less advance</div>
                    <div className="font-mono">{inr(s.advance)}</div>
                  </div>
                </div>
              )}

              {pending.length > 0 && (
                <div className="mt-4 p-2.5 rounded-xl bg-amber-500/15 text-amber-200 text-xs flex items-start gap-2">
                  <Clock className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {inr(`${pendingTotal / BigInt(100)}.${String(pendingTotal % BigInt(100)).padStart(2, "0")}`)} you reported paying
                    is being verified by the society office. It will be deducted once approved.
                  </span>
                </div>
              )}

              <div className="mt-5">
                {options.data ? (
                  hasAnyOption ? (
                    <button
                      onClick={() => setPaying(true)}
                      className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <IndianRupee className="w-4 h-4" />
                      {isPos(s.payable) ? `Pay ${inr(s.payable)}` : "Make a payment"}
                    </button>
                  ) : (
                    <p className="text-xs text-zinc-400 text-center">
                      Online payment options aren&apos;t set up yet. Please pay at the society office.
                    </p>
                  )
                ) : options.error ? (
                  <p className="text-xs text-red-300 text-center">Couldn&apos;t load payment options. {options.error}</p>
                ) : null}
              </div>
            </section>

            {/* ---------------------------------------------------------------- bills */}
            <section className="space-y-2">
              <h2 className="text-sm font-bold flex items-center gap-1.5 px-1">
                <FileText className="w-4 h-4" /> Bills
              </h2>
              {d.demands.length === 0 ? (
                <p className="text-xs text-zinc-500 px-1">No bills yet.</p>
              ) : (
                <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
                  {bills.map((b) => (
                    <button
                      key={b.id}
                      onClick={() => setOpenBill(b.id)}
                      className={`w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer ${b.payState === "cancelled" ? "opacity-60" : ""}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold">
                          {b.periodLabel}
                          {b.billType === "supplementary" && <span className="ml-1.5 text-[10px] font-semibold text-violet-700 dark:text-violet-400">Extra bill</span>}
                        </div>
                        {b.billType === "supplementary" && b.extraReason && (
                          <div className="text-[11px] text-zinc-600 dark:text-zinc-400 truncate">{b.extraReason}</div>
                        )}
                        <div className="text-[11px] text-zinc-500">
                          {b.demandNumber} · due {fmtDate(b.dueDate)}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-mono font-semibold">{inr(b.payState === "partially_paid" ? b.balance : b.totalAmount)}</div>
                        {b.penaltyAmount !== "0.00" && b.payState !== "cancelled" && (
                          <div className="text-[10px] text-amber-700 dark:text-amber-400">incl. {inr(b.penaltyAmount)} late penalty</div>
                        )}
                        <div className="mt-0.5">
                          <PayStateBadge state={b.payState} overdue={b.overdue} />
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
                    </button>
                  ))}
                  {d.demands.length > 6 && !showAllBills && (
                    <button onClick={() => setShowAllBills(true)} className="w-full py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 cursor-pointer">
                      Show all {d.demands.length} bills
                    </button>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {/* ---------------------------------------------------------------- payments */}
        {d && d.payments.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold flex items-center gap-1.5 px-1">
              <Wallet className="w-4 h-4" /> Payments &amp; receipts
            </h2>
            <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
              {d.payments.map((p) => (
                <div key={p.id} className="px-4 py-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold font-mono">{inr(p.amount)}</div>
                      <div className="text-[11px] text-zinc-500">
                        {MODE_LABEL[p.paymentMode]} · {fmtDate(p.paymentDate)}
                        {p.utrReference ? ` · UTR ${p.utrReference}` : ""}
                      </div>
                    </div>
                    <PaymentStatusBadge status={p.status} />
                  </div>
                  {p.status === "rejected" && p.failureReason && (
                    <div className="text-[11px] p-2 rounded-lg bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400">
                      Not accepted: {p.failureReason}
                    </div>
                  )}
                  {p.status === "failed" && (
                    <div className="text-[11px] text-zinc-500">Payment didn&apos;t go through{p.failureReason ? `: ${p.failureReason}` : ""}. No money was taken for this attempt.</div>
                  )}
                  {p.status === "reversed" && (
                    <div className="text-[11px] text-zinc-500">This payment was reversed{p.reversalReason ? `: ${p.reversalReason}` : ""}.</div>
                  )}
                  <div className="flex flex-wrap gap-3 text-[11px] font-semibold">
                    {p.receiptId && (
                      <a href={`/print/receipt/${p.receiptId}?portal=resident`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                        <Printer className="w-3 h-3" /> Receipt {p.receiptNumber}
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="text-[11px] text-zinc-400 text-center pt-2">
          Amounts are from your society&apos;s accounts. For any mismatch, contact the society office.
        </p>
        </>)}
      </main>

      {paying && d?.summary && options.data && (
        <PaySheet
          payable={d.summary.payable}
          payAhead={d.payAhead}
          flatLabel={d.flat.label}
          options={options.data}
          onClose={() => setPaying(false)}
          // Keep the sheet open (it shows the result screen); just refresh the dues behind it.
          onDone={dues.reload}
        />
      )}
      {openBill && <BillModal demandId={openBill} onClose={() => setOpenBill(null)} />}
    </div>
  );
}

interface BillDetail {
  demand: Demand;
  penalties: BillPenalty[];
  items: Array<{ id: string; description: string; amount: string }>;
  allocations: Array<{ id: string; amount: string; type: string; reversedAt: string | null; paymentDate: string; paymentMode: keyof typeof MODE_LABEL }>;
}

function BillModal({ demandId, onClose }: { demandId: string; onClose: () => void }) {
  const { data, error } = useLoad<BillDetail>(`/api/resident/demands/${demandId}`, LOGIN);
  return (
    <Modal
      title={data ? `${data.demand.periodLabel} ${data.demand.billType === "supplementary" ? "extra bill" : "bill"}` : "Bill"}
      icon={<FileText className="w-4 h-4" />}
      onClose={onClose}
    >
      {!data ? (
        error ? <p className="text-xs text-red-600">{error}</p> : <Spinner />
      ) : (
        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>
              {data.demand.demandNumber} · billed {fmtDate(data.demand.billDate)}
            </span>
            <PayStateBadge state={data.demand.payState} overdue={data.demand.overdue} />
          </div>
          {data.demand.billType === "supplementary" && data.demand.extraReason && (
            <div className="p-2.5 rounded-xl text-xs bg-violet-50 dark:bg-violet-950/30 text-violet-800 dark:text-violet-300">
              Extra bill: {data.demand.extraReason}
            </div>
          )}
          {data.demand.periodMonths > 1 && <p className="text-xs text-zinc-500">Charges for {data.demand.periodMonths} months together.</p>}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
            {data.items.map((it) => (
              <div key={it.id} className="flex justify-between px-3 py-2 text-xs">
                <span>{it.description}</span>
                <span className="font-mono">{inr(it.amount)}</span>
              </div>
            ))}
            {data.demand.interestAmount !== "0.00" && (
              <div className="flex justify-between px-3 py-2 text-xs">
                <span>Interest on overdue dues</span>
                <span className="font-mono">{inr(data.demand.interestAmount)}</span>
              </div>
            )}
            {data.penalties.map((p) => (
              <div key={p.id} className="flex justify-between gap-3 px-3 py-2 text-xs">
                <span>
                  <span className={p.waivedAt ? "line-through opacity-60" : ""}>Late penalty, {p.monthLabel}</span>
                  {p.waivedAt && <span className="block text-[11px] text-emerald-700 dark:text-emerald-400">Removed: {p.waiveReason}</span>}
                </span>
                <span className={`font-mono ${p.waivedAt ? "line-through opacity-60" : ""}`}>{inr(p.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between px-3 py-2 text-xs font-bold">
              <span>Total</span>
              <span className="font-mono">{inr(data.demand.totalAmount)}</span>
            </div>
          </div>
          <div className="text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-zinc-500">Due date</span>
              <span>{fmtDate(data.demand.dueDate)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Paid</span>
              <span className="font-mono">{inr(data.demand.paidAmount)}</span>
            </div>
            <div className="flex justify-between font-semibold">
              <span>Balance</span>
              <span className="font-mono">{inr(data.demand.balance)}</span>
            </div>
          </div>
          {data.allocations.filter((a) => !a.reversedAt).length > 0 && (
            <div className="text-[11px] text-zinc-500 space-y-0.5">
              {data.allocations
                .filter((a) => !a.reversedAt)
                .map((a) => (
                  <div key={a.id}>
                    {inr(a.amount)} {a.type === "advance" ? "from your advance" : `paid by ${MODE_LABEL[a.paymentMode] ?? a.paymentMode} on ${fmtDate(a.paymentDate)}`}
                  </div>
                ))}
            </div>
          )}
          {data.demand.cancelReason && <p className="text-xs text-zinc-500">This bill was cancelled: {data.demand.cancelReason}</p>}
        </div>
      )}
    </Modal>
  );
}
