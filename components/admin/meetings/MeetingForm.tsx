"use client";

import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { Button, ErrorBanner, Field, Modal, Spinner, inputCls } from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast } from "@/components/ui/toast";
import {
  AUDIENCES,
  AUDIENCE_LABEL,
  DEFAULT_REMIND_DAYS,
  FREQUENCIES,
  FREQUENCY_LABEL,
  MAX_REMIND_DAYS,
  repeatLabel,
  type Frequency,
  type MeetingAudience,
  type RepeatBy,
} from "@/lib/services/meetings/schedule";

export interface FormValues {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  venue: string;
  remindDays: number;
  frequency: Frequency | 0;
  repeatBy: RepeatBy;
  audience: MeetingAudience;
  inviteeIds: string[];
  agenda: string;
}

const EMPTY: FormValues = {
  title: "Society meeting",
  date: "",
  startTime: "11:00",
  endTime: "",
  venue: "",
  remindDays: DEFAULT_REMIND_DAYS,
  frequency: 1,
  repeatBy: "weekday",
  audience: "admins",
  inviteeIds: [],
  agenda: "",
};

/** create: a new meeting. meeting: this one meeting. plan: the schedule and its next meeting. */
export type FormMode = { kind: "create" } | { kind: "meeting"; id: string; repeating: boolean } | { kind: "plan"; id: string };

interface StaffOption {
  id: string;
  name: string;
  isAdmin: boolean;
  roles: string;
}

export function MeetingForm({
  mode,
  values,
  today,
  onClose,
  onSaved,
}: {
  mode: FormMode;
  values?: FormValues;
  today: string;
  onClose: () => void;
  onSaved: (meetingId: string | null) => void;
}) {
  const toast = useToast();
  const start = values ?? EMPTY;
  const [v, setV] = useState<FormValues>(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const staff = useLoad<{ staff: StaffOption[] }>(v.audience === "chosen" && mode.kind !== "plan" ? "/api/admin/meetings/staff" : null);
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => setV((o) => ({ ...o, [k]: val }));

  const isPlan = mode.kind === "plan";
  const repeats = isPlan || (mode.kind === "create" && v.frequency !== 0);
  const others = staff.data?.staff.filter((s) => !s.isAdmin) ?? [];

  async function save() {
    setError(null);
    if (v.title.trim().length < 3) return setError("Write a title (at least 3 characters)");
    if (!v.date || !v.startTime) return setError("Choose the date and time");
    if (v.endTime && v.endTime <= v.startTime) return setError("The end time must be after the start time");
    if (v.venue.trim().length < 2) return setError("Write where the meeting is held");
    if (!Number.isInteger(v.remindDays) || v.remindDays < 1 || v.remindDays > MAX_REMIND_DAYS) {
      return setError(`Remind between 1 and ${MAX_REMIND_DAYS} days before`);
    }
    // Someone chosen earlier may no longer be staff: they are not in the list, so leave them out.
    const inviteeIds = v.inviteeIds.filter((id) => !staff.data || staff.data.staff.some((x) => x.id === id));
    if (!isPlan && v.audience === "chosen" && inviteeIds.length === 0) return setError("Choose at least one person");

    const place = { title: v.title.trim(), startTime: v.startTime, endTime: v.endTime || null, venue: v.venue.trim(), remindDays: v.remindDays };
    const people = { audience: v.audience, inviteeIds: v.audience === "chosen" ? inviteeIds : [] };
    // For changes, only what is different is sent.
    const before: Record<string, unknown> = { ...start, endTime: start.endTime || null, agenda: start.agenda || null };
    const changed = (o: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(o).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(before[k])));

    setSaving(true);
    try {
      if (mode.kind === "create") {
        const r = await call<{ meeting: { id: string } }>("/api/admin/meetings", {
          body: {
            ...place,
            ...people,
            meetingDate: v.date,
            agenda: v.agenda.trim() || null,
            ...(v.frequency ? { repeat: { frequencyMonths: v.frequency, repeatBy: v.repeatBy } } : {}),
          },
        });
        toast.success("Meeting scheduled");
        return onSaved(r.meeting.id);
      }
      const dateKey = isPlan ? "nextDate" : "meetingDate";
      const body = {
        ...changed(place),
        ...(v.date !== start.date ? { [dateKey]: v.date } : {}),
        ...(isPlan
          ? {
              ...(v.frequency !== start.frequency ? { frequencyMonths: v.frequency } : {}),
              ...(v.repeatBy !== start.repeatBy ? { repeatBy: v.repeatBy } : {}),
            }
          : {
              ...(Object.keys(changed(people)).length ? people : {}),
              ...changed({ agenda: v.agenda.trim() || null }),
            }),
      };
      if (Object.keys(body).length === 0) return onClose();
      await call(isPlan ? `/api/admin/meetings/plans/${mode.id}` : `/api/admin/meetings/${mode.id}`, { method: "PATCH", body });
      toast.success("Saved");
      onSaved(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  const title = mode.kind === "create" ? "Schedule a meeting" : isPlan ? "Change repeating meeting" : "Change this meeting";
  return (
    <Modal title={title} icon={<CalendarClock className="w-4 h-4 text-emerald-600" />} onClose={onClose} wide>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <ErrorBanner message={error} />
        {mode.kind === "meeting" && mode.repeating && (
          <p className="text-[11px] text-zinc-500">
            The date, time and place change for this meeting only. The people you choose are also used for the next one.
          </p>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Title">
            <input className={inputCls} value={v.title} onChange={(e) => set("title", e.target.value)} maxLength={200} required />
          </Field>
          <Field label="Place">
            <input className={inputCls} value={v.venue} onChange={(e) => set("venue", e.target.value)} maxLength={255} placeholder="e.g. Clubhouse" required />
          </Field>
        </div>
        <div className="grid sm:grid-cols-4 gap-3">
          <Field label={mode.kind === "create" ? (repeats ? "First meeting on" : "Date") : isPlan ? "Next meeting on" : "Date"}>
            <input type="date" className={inputCls} value={v.date} min={start.date && start.date < today ? undefined : today} onChange={(e) => set("date", e.target.value)} required />
          </Field>
          <Field label="Starts at">
            <input type="time" className={inputCls} value={v.startTime} onChange={(e) => set("startTime", e.target.value)} required />
          </Field>
          <Field label="Ends at (optional)">
            <input type="time" className={inputCls} value={v.endTime} onChange={(e) => set("endTime", e.target.value)} />
          </Field>
          <Field label="Remind from (days before)">
            <input
              type="number"
              className={inputCls}
              value={Number.isNaN(v.remindDays) ? "" : v.remindDays}
              min={1}
              max={MAX_REMIND_DAYS}
              onChange={(e) => set("remindDays", e.target.valueAsNumber)}
              required
            />
          </Field>
        </div>

        {mode.kind !== "meeting" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Repeats">
              <select className={inputCls} value={v.frequency} onChange={(e) => set("frequency", Number(e.target.value) as Frequency | 0)}>
                {!isPlan && <option value={0}>Does not repeat</option>}
                {FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {FREQUENCY_LABEL[f]}
                  </option>
                ))}
              </select>
            </Field>
            {repeats && v.frequency !== 0 && (
              <Field label="On" hint={v.date ? undefined : "Choose the date first."}>
                <select className={inputCls} value={v.repeatBy} onChange={(e) => set("repeatBy", e.target.value as RepeatBy)} disabled={!v.date}>
                  <option value="weekday">{v.date ? repeatLabel(v.date, v.frequency, "weekday") : "The same weekday"}</option>
                  <option value="date">{v.date ? repeatLabel(v.date, v.frequency, "date") : "The same date"}</option>
                </select>
              </Field>
            )}
          </div>
        )}

        {!isPlan && (
          <>
            <Field label="Who gets the reminder" hint="Society admins always get it. Reminders appear only inside SocietyBook.">
              <select className={inputCls} value={v.audience} onChange={(e) => set("audience", e.target.value as MeetingAudience)}>
                {AUDIENCES.map((a) => (
                  <option key={a} value={a}>
                    {AUDIENCE_LABEL[a]}
                  </option>
                ))}
              </select>
            </Field>
            {v.audience === "chosen" &&
              (!staff.data ? (
                staff.error ? <ErrorBanner message={staff.error} /> : <Spinner />
              ) : others.length === 0 ? (
                <p className="text-[11px] text-zinc-500">There are no other staff yet. Add them in Staff &amp; Roles.</p>
              ) : (
                <fieldset className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 max-h-48 overflow-y-auto grid sm:grid-cols-2 gap-2">
                  <legend className="px-1 text-xs font-semibold">People</legend>
                  {others.map((s) => (
                    <label key={s.id} className="flex items-start gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={v.inviteeIds.includes(s.id)}
                        onChange={(e) => set("inviteeIds", e.target.checked ? [...v.inviteeIds, s.id] : v.inviteeIds.filter((x) => x !== s.id))}
                      />
                      <span className="min-w-0">
                        <span className="font-semibold break-words">{s.name}</span>
                        <span className="block text-[11px] text-zinc-500">{s.roles}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ))}
            <Field label="Agenda (optional)" hint="Everyone who gets the reminder can read it.">
              <textarea className={`${inputCls} min-h-28`} value={v.agenda} onChange={(e) => set("agenda", e.target.value)} maxLength={20000} />
            </Field>
          </>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            {mode.kind === "create" ? "Schedule" : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
