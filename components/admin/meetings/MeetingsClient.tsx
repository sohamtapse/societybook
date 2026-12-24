"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Check, ChevronLeft, ChevronRight, Pencil, Plus, Repeat, RotateCcw, XCircle } from "lucide-react";
import { Badge, Button, EmptyState, ErrorBanner, Field, Loading, Modal, Spinner, TableWrap, inputCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { MEETINGS_CHANGED, meetingsChanged, type MeetingItem } from "@/components/meetings/MeetingBanner";
import { TextBlock } from "@/components/resident/ResidentMeetings";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { AUDIENCE_LABEL, fmtDay, fmtTimes, inDays, repeatLabel, type Frequency, type MeetingAudience, type RepeatBy } from "@/lib/services/meetings/schedule";
import { MeetingForm, type FormMode, type FormValues } from "./MeetingForm";

/** The last four are sent only to those who may see all meetings. */
type Row = MeetingItem & { planId?: string | null; audience?: MeetingAudience; remindDays?: number; shareMinutes?: boolean };
interface Plan {
  id: string;
  title: string;
  frequencyMonths: Frequency;
  repeatBy: RepeatBy;
  anchorDate: string;
  startTime: string;
  endTime: string | null;
  venue: string;
  remindDays: number;
  isActive: boolean;
  nextDate: string | null;
}
interface ListResponse {
  meetings: Row[];
  total: number;
  plans: Plan[];
  you: { canManage: boolean; canViewAll: boolean };
}
type Detail = Row & { invitees?: Array<{ id: string; name: string }> };

const PAGE_SIZE = 25;
const API = "/api/admin/meetings";
const hashMeeting = () => /meeting=([0-9a-f]{8}-[0-9a-f-]{27})/i.exec(window.location.hash)?.[1] ?? null;

function StatusBadge({ m }: { m: Row }) {
  if (m.status === "held") return <Badge tone="emerald">Held</Badge>;
  if (m.status === "cancelled") return <Badge tone="red">Cancelled</Badge>;
  if (m.started) return <Badge tone="amber">Was it held?</Badge>;
  return <Badge tone="blue">{inDays(m.daysLeft)}</Badge>;
}

export function MeetingsClient({ today }: { today: string }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [scope, setScope] = useState<"upcoming" | "past">("upcoming");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ mode: FormMode; values?: FormValues } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useLoad<ListResponse>(`${API}?scope=${scope}&page=${page}&pageSize=${PAGE_SIZE}`);
  const { reload } = list;
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  useEffect(() => {
    const sync = () => setOpenId(hashMeeting());
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener(MEETINGS_CHANGED, reload);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener(MEETINGS_CHANGED, reload);
    };
  }, [reload]);

  const open = useCallback((id: string) => {
    history.replaceState(null, "", `#meeting=${id}`);
    setOpenId(id);
  }, []);
  const close = useCallback(() => {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    setOpenId(null);
  }, []);

  async function setActive(p: Plan, isActive: boolean) {
    const ok = await askConfirm({
      title: isActive ? "Start repeating again?" : "Stop repeating this meeting?",
      message: isActive
        ? "The next meeting is planned by the same rule as before."
        : p.nextDate
          ? `No more meetings are planned after this. The one on ${fmtDay(p.nextDate)} stays: open it to cancel it.`
          : "No more meetings are planned after this.",
      confirmLabel: isActive ? "Start again" : "Stop repeating",
      tone: isActive ? "default" : "danger",
    });
    if (!ok) return;
    try {
      await call(`${API}/plans/${p.id}`, { method: "PATCH", body: { isActive } });
      toast.success(isActive ? "Repeating again" : "Stopped");
    } catch (e) {
      toast.error(errMsg(e));
    }
    meetingsChanged();
  }

  const editPlan = (p: Plan) =>
    setForm({
      mode: { kind: "plan", id: p.id },
      values: {
        title: p.title,
        date: p.nextDate ?? "",
        startTime: p.startTime,
        endTime: p.endTime ?? "",
        venue: p.venue,
        remindDays: p.remindDays,
        frequency: p.frequencyMonths,
        repeatBy: p.repeatBy,
        audience: "admins",
        inviteeIds: [],
        agenda: "",
      },
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Meetings</h1>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1 max-w-2xl">
            Society meetings, with reminders inside SocietyBook from the days before until the meeting.
            {data?.you.canManage && " Society admins are always reminded; you choose who else is."}
          </p>
        </div>
        {data?.you.canManage && (
          <Button onClick={() => setForm({ mode: { kind: "create" } })}>
            <Plus className="w-3.5 h-3.5" /> Schedule a meeting
          </Button>
        )}
      </div>

      <div className="flex gap-1.5">
        {(["upcoming", "past"] as const).map((s) => (
          <button
            key={s}
            onClick={() => {
              setScope(s);
              setPage(1);
            }}
            aria-pressed={scope === s}
            className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
              scope === s
                ? "bg-zinc-950 text-white border-zinc-950 dark:bg-white dark:text-zinc-950 dark:border-white"
                : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400"
            }`}
          >
            {s === "upcoming" ? "Upcoming" : "Past"}
          </button>
        ))}
      </div>

      {!data ? (
        <Loading error={list.error} />
      ) : (
        <>
          {data.meetings.length === 0 ? (
            <EmptyState
              icon={<CalendarClock className="w-8 h-8" />}
              title={scope === "past" ? "No past meetings" : "No meetings planned"}
              hint={data.you.canManage && scope === "upcoming" ? "Schedule one and choose how often it repeats." : undefined}
            />
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Meeting</th>
                  <th className={thCls}>Date and time</th>
                  <th className={thCls}>Place</th>
                  {data.you.canViewAll && <th className={thCls}>Reminder to</th>}
                  <th className={thCls}>Status</th>
                </tr>
              </thead>
              <tbody className={list.loading ? "opacity-60" : ""}>
                {data.meetings.map((m) => (
                  <tr
                    key={m.id}
                    onClick={() => open(m.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open(m.id))}
                    tabIndex={0}
                    className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/60 focus:outline-none focus:bg-zinc-50 dark:focus:bg-zinc-900/60"
                  >
                    <td className={tdCls}>
                      <div className="font-semibold max-w-xs break-words flex items-center gap-1.5">
                        {m.planId && <Repeat className="w-3 h-3 text-zinc-400 shrink-0" aria-label="Repeats" />}
                        {m.title}
                      </div>
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      <div>{fmtDay(m.meetingDate)}</div>
                      <div className="text-zinc-500">{fmtTimes(m.startTime, m.endTime)}</div>
                    </td>
                    <td className={tdCls}>
                      <div className="max-w-48 break-words">{m.venue}</div>
                    </td>
                    {data.you.canViewAll && <td className={tdCls}>{m.audience ? AUDIENCE_LABEL[m.audience] : "—"}</td>}
                    <td className={tdCls}>
                      <StatusBadge m={m} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-1 text-xs text-zinc-500">
              <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                <ChevronLeft className="w-4 h-4" />
              </Button>
              Page {page} of {pages}
              <Button variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          )}

          {scope === "upcoming" && data.plans.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-bold flex items-center gap-1.5">
                <Repeat className="w-4 h-4" /> Repeating meetings
              </h2>
              <ul className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 divide-y divide-zinc-100 dark:divide-zinc-800">
                {data.plans.map((p) => (
                  <li key={p.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
                    <div className={`flex-1 min-w-52 ${p.isActive ? "" : "opacity-60"}`}>
                      <div className="text-xs font-semibold break-words flex items-center gap-2">
                        {p.title} {!p.isActive && <Badge>Stopped</Badge>}
                      </div>
                      <div className="text-[11px] text-zinc-500 break-words">
                        {repeatLabel(p.anchorDate, p.frequencyMonths, p.repeatBy)}, {fmtTimes(p.startTime, p.endTime)}, {p.venue}. Reminder from {p.remindDays}{" "}
                        day{p.remindDays === 1 ? "" : "s"} before.
                      </div>
                    </div>
                    {data.you.canManage && (
                      <div className="flex gap-2">
                        {p.isActive && (
                          <Button variant="secondary" onClick={() => editPlan(p)}>
                            <Pencil className="w-3.5 h-3.5" /> Change
                          </Button>
                        )}
                        <Button variant="ghost" onClick={() => setActive(p, !p.isActive)}>
                          {p.isActive ? "Stop" : "Start again"}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {openId && (
        <MeetingModal
          key={openId}
          id={openId}
          canManage={!!data?.you.canManage}
          onClose={close}
          onEdit={(m) =>
            setForm({
              mode: { kind: "meeting", id: m.id, repeating: !!m.planId },
              values: {
                title: m.title,
                date: m.meetingDate,
                startTime: m.startTime,
                endTime: m.endTime ?? "",
                venue: m.venue,
                remindDays: m.remindDays ?? 7,
                frequency: 0,
                repeatBy: "date",
                audience: m.audience ?? "admins",
                inviteeIds: m.invitees?.map((i) => i.id) ?? [],
                agenda: m.agenda ?? "",
              },
            })
          }
        />
      )}
      {form && (
        <MeetingForm
          mode={form.mode}
          values={form.values}
          today={today}
          onClose={() => setForm(null)}
          onSaved={(id) => {
            setForm(null);
            meetingsChanged();
            if (id) open(id);
          }}
        />
      )}
    </div>
  );
}

function MeetingModal({ id, canManage, onClose, onEdit }: { id: string; canManage: boolean; onClose: () => void; onEdit: (m: Detail) => void }) {
  const toast = useToast();
  const det = useLoad<{ meeting: Detail }>(`${API}/${id}`);
  const { reload } = det;
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const m = det.data?.meeting;

  useEffect(() => {
    window.addEventListener(MEETINGS_CHANGED, reload);
    return () => window.removeEventListener(MEETINGS_CHANGED, reload);
  }, [reload]);

  async function act(key: string, path: string, init: { method?: string; body: unknown }, ok: string) {
    setBusy(key);
    try {
      await call(`${API}/${id}${path}`, init);
      toast.success(ok);
      setCancelling(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
      meetingsChanged(); // also refreshes this window, the list and the banner
    }
  }
  const status = (action: "held" | "cancel" | "reopen", ok: string) =>
    act(action, "/status", { body: { action, ...(action === "cancel" && reason.trim() ? { reason: reason.trim() } : {}) } }, ok);

  return (
    <Modal title={m?.title ?? "Meeting"} icon={<CalendarClock className="w-4 h-4 text-emerald-600 shrink-0" />} onClose={onClose} wide>
      {!m ? (
        det.error ? <ErrorBanner message={det.error === "Meeting not found" ? "This meeting is no longer available to you." : det.error} /> : <Spinner />
      ) : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge m={m} />
            {m.planId && <Badge>Repeats</Badge>}
          </div>
          <div className="space-y-0.5">
            <div className="font-semibold">
              {fmtDay(m.meetingDate)}, {fmtTimes(m.startTime, m.endTime)}
            </div>
            <div className="text-xs text-zinc-500 break-words">{m.venue}</div>
            {m.cancelReason && <div className="text-xs text-zinc-500 break-words">Reason: {m.cancelReason}</div>}
          </div>
          {m.audience && (
            <p className="text-xs text-zinc-500 break-words">
              Reminder from {m.remindDays} day{m.remindDays === 1 ? "" : "s"} before to: {AUDIENCE_LABEL[m.audience]}
              {m.audience === "chosen" && m.invitees?.length ? ` (${m.invitees.map((i) => i.name).join(", ")})` : ""}
              {m.audience === "admins" ? "." : ". Society admins always get it."}
            </p>
          )}

          {canManage && m.status === "scheduled" && !cancelling && (
            <div className="flex flex-wrap gap-2">
              {m.started && (
                <Button onClick={() => status("held", "Marked as held")} loading={busy === "held"} disabled={!!busy}>
                  <Check className="w-3.5 h-3.5" /> It was held
                </Button>
              )}
              <Button variant="secondary" onClick={() => onEdit(m)} disabled={!!busy}>
                <Pencil className="w-3.5 h-3.5" /> {m.started ? "Move to another date" : "Change"}
              </Button>
              <Button variant="ghost" className="text-red-600" onClick={() => setCancelling(true)} disabled={!!busy}>
                <XCircle className="w-3.5 h-3.5" /> Cancel meeting
              </Button>
            </div>
          )}
          {canManage && m.status === "scheduled" && cancelling && (
            <form
              className="space-y-3 p-3 rounded-xl border border-red-200 dark:border-red-900"
              onSubmit={(e) => {
                e.preventDefault();
                void status("cancel", "Meeting cancelled");
              }}
            >
              <Field
                label="Reason (optional)"
                hint={`${m.started ? "" : "Everyone the meeting is for is told in the app. "}${m.planId ? "Later meetings still take place." : ""}`.trim()}
              >
                <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" variant="danger" loading={busy === "cancel"}>
                  Cancel this meeting
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCancelling(false)} disabled={!!busy}>
                  Keep it
                </Button>
              </div>
            </form>
          )}

          {canManage && m.status === "held" ? (
            <>
              <TextBlock title="Agenda" text={m.agenda} />
              <MinutesForm key={`${m.minutes}|${m.shareMinutes}`} m={m} busy={busy} onSave={(body) => act("minutes", "", { method: "PATCH", body }, "Minutes saved")} />
              <Button variant="ghost" onClick={() => status("reopen", "Undone")} loading={busy === "reopen"} disabled={!!busy}>
                <RotateCcw className="w-3.5 h-3.5" /> Not held after all? Undo
              </Button>
            </>
          ) : (
            <>
              <TextBlock title="Agenda" text={m.agenda} />
              <TextBlock title="Minutes" text={m.minutes} />
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function MinutesForm({ m, busy, onSave }: { m: Detail; busy: string | null; onSave: (body: { minutes: string | null; shareMinutes: boolean }) => void }) {
  const [minutes, setMinutes] = useState(m.minutes ?? "");
  const [share, setShare] = useState(!!m.shareMinutes);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ minutes: minutes.trim() || null, shareMinutes: share });
      }}
    >
      <Field label="Minutes and decisions">
        <textarea className={`${inputCls} min-h-40`} value={minutes} onChange={(e) => setMinutes(e.target.value)} maxLength={20000} />
      </Field>
      <label className="flex items-center gap-2 text-xs cursor-pointer">
        <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
        Let everyone the meeting was for read the minutes
      </label>
      <Button type="submit" loading={busy === "minutes"} disabled={!!busy}>
        Save minutes
      </Button>
    </form>
  );
}
