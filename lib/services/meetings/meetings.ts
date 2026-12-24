import { createHash } from "node:crypto";
import { and, asc, desc, eq, min, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { flats, meetingInvitees, meetingPlans, meetings, users } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { AuthorizationError } from "@/lib/auth/context";
import { logSocietyAction } from "@/lib/audit";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import { notifyFlats, notifyStaff } from "@/lib/services/notifications/notifications";
import {
  DEFAULT_REMIND_DAYS,
  daysBetween,
  nextOccurrence,
  nowIndia,
  whenWhere,
  type Frequency,
  type MeetingAudience,
  type RepeatBy,
} from "./schedule";

/**
 * Society meetings and their in-app reminders.
 *
 *  - meetings.manage  schedule, change, cancel and close meetings, choose who is reminded, write
 *                     agendas and minutes
 *  - meetings.view    read all meetings (manage implies view)
 *  - everyone else sees only the meetings they are reminded of
 *
 * Who is reminded: society admins always. The audience adds chosen staff, all staff, or all staff
 * and residents.
 *
 * There is no background job. A schedule's next meeting is created, and each person's bell
 * notification written, when somebody of the society opens the app; unique indexes make sure both
 * happen once however many people are online. "Now" is a parameter for the tests.
 */

export interface Actor {
  id: string;
  isSystemAdmin?: boolean;
  permissions?: Set<string>;
}
const can = (a: Actor, p: string) => !!a.isSystemAdmin || !!a.permissions?.has(p);
export const canManageMeetings = (a: Actor) => can(a, "meetings.manage");
export const canViewAllMeetings = (a: Actor) => canManageMeetings(a) || can(a, "meetings.view");
function needManage(a: Actor) {
  if (!canManageMeetings(a)) throw new AuthorizationError("Missing required permission: meetings.manage");
}

const MAX_ACTIVE_PLANS = 20;

type Meeting = typeof meetings.$inferSelect;
const hm = (t: string) => t.slice(0, 5);
const startOf = (m: { meetingDate: string; startTime: string }) => `${m.meetingDate} ${hm(m.startTime)}`;
/** meeting_date + start_time as an SQL timestamp (India time). */
const startSql = sql`(${meetings.meetingDate} + ${meetings.startTime})`;

const notFound = () => new AccountingError("Meeting not found", "NOT_FOUND", 404);

async function lockMeeting(tx: DbTx, societyId: string, id: string): Promise<Meeting> {
  const [m] = await tx
    .select()
    .from(meetings)
    .where(and(eq(meetings.societyId, societyId), eq(meetings.id, id)))
    .for("update");
  if (!m) throw notFound();
  return m;
}

function checkTimes(startTime: string, endTime: string | null | undefined) {
  if (endTime && hm(endTime) <= hm(startTime)) {
    throw new AccountingError("The end time must be after the start time", "INVALID_TIME", 422);
  }
}
function checkFuture(date: string, startTime: string, now: string) {
  if (`${date} ${hm(startTime)}` <= now) {
    throw new AccountingError("The meeting's date and time have already passed", "DATE_PASSED", 422);
  }
  if (daysBetween(now.slice(0, 10), date) > 5 * 366) {
    throw new AccountingError("Choose a date within the next 5 years", "DATE_TOO_FAR", 422);
  }
}

async function activeStaff(conn: DbOrTx, societyId: string) {
  const res = await conn.execute(sql`
    SELECT u.id, u.full_name AS name, bool_or(r.is_system_admin) AS "isAdmin", string_agg(DISTINCT r.name, ', ') AS roles
    FROM user_society_roles usr
    JOIN users u ON u.id = usr.user_id AND u.status = 'active'
    JOIN society_roles r ON r.society_id = usr.society_id AND r.id = usr.role_id
    WHERE usr.society_id = ${societyId} AND usr.is_active
    GROUP BY u.id, u.full_name ORDER BY u.full_name, u.id`);
  return res.rows as Array<{ id: string; name: string; isAdmin: boolean; roles: string }>;
}

/** Staff that can be chosen for a meeting. */
export async function listMeetingStaff(societyId: string, actor: Actor) {
  needManage(actor);
  return activeStaff(db, societyId);
}

/** The chosen people: all must be active staff of this society. */
async function checkInvitees(conn: DbOrTx, societyId: string, audience: MeetingAudience, ids: string[] | undefined) {
  if (audience !== "chosen") return [];
  const unique = [...new Set(ids ?? [])];
  if (!unique.length) throw new AccountingError("Choose at least one person", "NO_INVITEES", 422);
  const active = new Set((await activeStaff(conn, societyId)).map((u) => u.id));
  if (unique.some((id) => !active.has(id))) {
    throw new AccountingError("Everyone chosen must be active staff of this society", "INVALID_INVITEE", 422);
  }
  return unique;
}

const ofMeeting = (societyId: string, meetingId: string) =>
  and(eq(meetingInvitees.societyId, societyId), eq(meetingInvitees.meetingId, meetingId));

async function getInvitees(conn: DbOrTx, societyId: string, meetingId: string) {
  const rows = await conn.select({ id: meetingInvitees.userId }).from(meetingInvitees).where(ofMeeting(societyId, meetingId));
  return rows.map((r) => r.id);
}

async function setInvitees(tx: DbTx, societyId: string, meetingId: string, userIds: string[]) {
  await tx.delete(meetingInvitees).where(ofMeeting(societyId, meetingId));
  if (userIds.length) await tx.insert(meetingInvitees).values(userIds.map((userId) => ({ societyId, meetingId, userId })));
}

/** Tells everyone the meeting is for, except the person who made the change. */
async function tellEveryone(m: Meeting, actorId: string, type: string, title: string, body: string) {
  const staff = await activeStaff(db, m.societyId);
  const all = m.audience === "staff" || m.audience === "everyone";
  const chosen = m.audience === "chosen" ? await getInvitees(db, m.societyId, m.id) : [];
  const ids = [...staff.filter((u) => all || u.isAdmin).map((u) => u.id), ...chosen];
  const message = { type, title, body, entityType: "meeting", entityId: m.id };
  await notifyStaff(m.societyId, ids.filter((id) => id !== actorId), message);
  if (m.audience === "everyone") {
    const rows = await db.select({ id: flats.id }).from(flats).where(eq(flats.societyId, m.societyId));
    await notifyFlats(m.societyId, rows.map((f) => f.id), message);
  }
}

async function tellIfMoved(before: Meeting, after: Meeting, actorId: string) {
  if (whenWhere(before) === whenWhere(after)) return;
  await tellEveryone(
    after,
    actorId,
    "meeting.changed",
    `Meeting changed: ${after.title}`,
    `Now on ${whenWhere(after)}. It was on ${whenWhere(before)}.`
  );
}

// ============================================================================ schedules

const isDuplicate = (e: unknown) => {
  for (let c = e as { code?: string; cause?: unknown } | undefined; c; c = c.cause as typeof c) {
    if (c.code === "23505") return true;
  }
  return false;
};

/** The schedule's meeting that is still to come. */
const upcomingOf = (societyId: string, planId: string, now: string) =>
  and(
    eq(meetings.societyId, societyId),
    eq(meetings.planId, planId),
    eq(meetings.status, "scheduled"),
    sql`${startSql} > ${now}::timestamp`
  );

/**
 * Every active schedule has one meeting still to come. Missing ones are created with the schedule's
 * time and place, and with the people chosen for its previous meeting.
 */
export async function ensureUpcoming(societyId: string, now = nowIndia()) {
  const due = await db.execute(sql`
    SELECT p.id FROM meeting_plans p
    WHERE p.society_id = ${societyId} AND p.is_active AND NOT EXISTS (
      SELECT 1 FROM meetings m WHERE m.society_id = p.society_id AND m.plan_id = p.id
        AND m.status = 'scheduled' AND (m.meeting_date + m.start_time) > ${now}::timestamp)`);
  for (const { id } of due.rows as Array<{ id: string }>) await createNext(societyId, id, now);
}

async function createNext(societyId: string, planId: string, now: string) {
  await db.transaction(async (tx) => {
    const [plan] = await tx
      .select()
      .from(meetingPlans)
      .where(and(eq(meetingPlans.societyId, societyId), eq(meetingPlans.id, planId)))
      .for("update");
    if (!plan?.isActive) return;
    const [there] = await tx.select({ id: meetings.id }).from(meetings).where(upcomingOf(societyId, planId, now)).limit(1);
    if (there) return; // someone else created it a moment ago
    const [previous] = await tx
      .select()
      .from(meetings)
      .where(and(eq(meetings.societyId, societyId), eq(meetings.planId, planId)))
      .orderBy(desc(meetings.occurrenceDate))
      .limit(1);
    const date = nextOccurrence({ ...plan, repeatBy: plan.repeatBy as RepeatBy }, previous?.occurrenceDate ?? null, now);
    let audience = (previous?.audience ?? "admins") as MeetingAudience;
    let invitees: string[] = [];
    if (previous && audience === "chosen") {
      const active = new Set((await activeStaff(tx, societyId)).map((u) => u.id));
      invitees = (await getInvitees(tx, societyId, previous.id)).filter((id) => active.has(id));
      if (!invitees.length) audience = "admins"; // everyone chosen has left
    }
    const [m] = await tx
      .insert(meetings)
      .values({
        societyId,
        planId,
        occurrenceDate: date,
        meetingDate: date,
        title: plan.title,
        startTime: plan.startTime,
        endTime: plan.endTime,
        venue: plan.venue,
        remindDays: plan.remindDays,
        audience,
      })
      .returning();
    await setInvitees(tx, societyId, m.id, invitees);
  });
}

export interface MeetingFields {
  title: string;
  meetingDate: string;
  startTime: string;
  endTime?: string | null;
  venue: string;
  remindDays?: number;
  audience: MeetingAudience;
  inviteeIds?: string[];
  agenda?: string | null;
  repeat?: { frequencyMonths: Frequency; repeatBy: RepeatBy };
}

/** Schedules a single meeting, or a repeating one (its schedule and first meeting). */
export async function createMeeting(input: { societyId: string; actor: Actor; data: MeetingFields }, now = nowIndia()) {
  needManage(input.actor);
  const { societyId, actor, data: d } = input;
  checkTimes(d.startTime, d.endTime);
  checkFuture(d.meetingDate, d.startTime, now);
  const details = {
    title: d.title,
    startTime: d.startTime,
    endTime: d.endTime ?? null,
    venue: d.venue,
    remindDays: d.remindDays ?? DEFAULT_REMIND_DAYS,
    createdByUserId: actor.id,
    updatedByUserId: actor.id,
  };
  const meeting = await db.transaction(async (tx) => {
    const invitees = await checkInvitees(tx, societyId, d.audience, d.inviteeIds);
    let planId: string | null = null;
    if (d.repeat) {
      const n = await tx.$count(meetingPlans, and(eq(meetingPlans.societyId, societyId), eq(meetingPlans.isActive, true)));
      if (n >= MAX_ACTIVE_PLANS) {
        throw new AccountingError(`At most ${MAX_ACTIVE_PLANS} repeating meetings. Stop one first`, "TOO_MANY_PLANS", 409);
      }
      const [plan] = await tx
        .insert(meetingPlans)
        .values({ societyId, ...details, ...d.repeat, anchorDate: d.meetingDate })
        .returning({ id: meetingPlans.id });
      planId = plan.id;
    }
    const [m] = await tx
      .insert(meetings)
      .values({
        societyId,
        ...details,
        planId,
        occurrenceDate: planId ? d.meetingDate : null,
        meetingDate: d.meetingDate,
        audience: d.audience,
        agenda: d.agenda || null,
      })
      .returning();
    await setInvitees(tx, societyId, m.id, invitees);
    return m;
  });
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: actor.id,
    action: "meeting.create",
    entityType: "meetings",
    entityId: meeting.id,
    metadata: { title: meeting.title, date: meeting.meetingDate, audience: meeting.audience, everyMonths: d.repeat?.frequencyMonths ?? null },
  });
  return meeting;
}

export interface PlanChanges {
  title?: string;
  startTime?: string;
  endTime?: string | null;
  venue?: string;
  remindDays?: number;
  frequencyMonths?: Frequency;
  repeatBy?: RepeatBy;
  /** Date of the next meeting; the repetition is counted from it. */
  nextDate?: string;
  isActive?: boolean;
}

/**
 * Changes a schedule and, with it, its next meeting (everyone is told when its date, time or place
 * changes). Stopping a schedule keeps the meeting already planned; cancel that one separately.
 */
export async function updatePlan(input: { societyId: string; actor: Actor; planId: string; data: PlanChanges }, now = nowIndia()) {
  needManage(input.actor);
  const { societyId, actor, planId, data } = input;
  const { nextDate, isActive, frequencyMonths, repeatBy, ...details } = data;
  const thisPlan = and(eq(meetingPlans.societyId, societyId), eq(meetingPlans.id, planId));
  let result: { plan: typeof meetingPlans.$inferSelect; before: Meeting | null; after: Meeting | null };
  try {
    result = await db.transaction(async (tx) => {
      const [old] = await tx.select().from(meetingPlans).where(thisPlan).for("update");
      if (!old) throw new AccountingError("Repeating meeting not found", "NOT_FOUND", 404);
      const startTime = details.startTime ?? old.startTime;
      checkTimes(startTime, details.endTime !== undefined ? details.endTime : old.endTime);
      if (nextDate) checkFuture(nextDate, startTime, now);
      const stamp = { updatedAt: new Date(), updatedByUserId: actor.id };
      const [plan] = await tx
        .update(meetingPlans)
        .set({ ...details, frequencyMonths, repeatBy, isActive, anchorDate: nextDate, ...stamp })
        .where(thisPlan)
        .returning();
      const [next] = await tx
        .select()
        .from(meetings)
        .where(upcomingOf(societyId, planId, now))
        .orderBy(asc(meetings.meetingDate))
        .limit(1)
        .for("update");
      if (!next || (!nextDate && !Object.keys(details).length)) return { plan, before: null, after: null };
      const start = details.startTime ?? next.startTime;
      checkTimes(start, details.endTime !== undefined ? details.endTime : next.endTime);
      checkFuture(nextDate ?? next.meetingDate, start, now);
      const [after] = await tx
        .update(meetings)
        .set({ ...details, meetingDate: nextDate, occurrenceDate: nextDate, ...stamp })
        .where(and(eq(meetings.societyId, societyId), eq(meetings.id, next.id)))
        .returning();
      return { plan, before: next, after };
    });
  } catch (e) {
    if (isDuplicate(e)) throw new AccountingError("This repeating meeting already has a meeting on that date", "DUPLICATE_DATE", 409);
    throw e;
  }
  await ensureUpcoming(societyId, now);
  if (result.before && result.after) await tellIfMoved(result.before, result.after, actor.id);
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: actor.id,
    action: "meeting_plan.update",
    entityType: "meeting_plans",
    entityId: planId,
    metadata: { title: result.plan.title, changes: Object.keys(data), isActive: result.plan.isActive },
  });
  return result.plan;
}

// ============================================================================ one meeting

export type MeetingChanges = Partial<Omit<MeetingFields, "repeat">> & { minutes?: string | null; shareMinutes?: boolean };
const AFTER_HELD = ["agenda", "minutes", "shareMinutes"];

/** Changes one meeting. A held meeting takes only its agenda and minutes; a cancelled one nothing. */
export async function updateMeeting(input: { societyId: string; actor: Actor; meetingId: string; data: MeetingChanges }, now = nowIndia()) {
  needManage(input.actor);
  const { societyId, actor, meetingId, data } = input;
  const { inviteeIds, ...set } = data;
  const { before, after } = await db.transaction(async (tx) => {
    const m = await lockMeeting(tx, societyId, meetingId);
    if (m.status === "cancelled") throw new AccountingError("A cancelled meeting cannot be changed", "MEETING_CANCELLED", 409);
    if (m.status === "held" && Object.keys(data).some((k) => !AFTER_HELD.includes(k))) {
      throw new AccountingError("This meeting was held: only its agenda and minutes can be changed", "MEETING_HELD", 409);
    }
    if (m.status === "scheduled" && (data.minutes !== undefined || data.shareMinutes !== undefined)) {
      throw new AccountingError("Mark the meeting as held before writing its minutes", "NOT_HELD", 409);
    }
    const date = data.meetingDate ?? m.meetingDate;
    const startTime = data.startTime ?? m.startTime;
    checkTimes(startTime, data.endTime !== undefined ? data.endTime : m.endTime);
    if (`${date} ${hm(startTime)}` !== startOf(m)) checkFuture(date, startTime, now);
    if (data.audience !== undefined || inviteeIds !== undefined) {
      const audience = (data.audience ?? m.audience) as MeetingAudience;
      const ids = inviteeIds ?? (await getInvitees(tx, societyId, m.id));
      await setInvitees(tx, societyId, m.id, await checkInvitees(tx, societyId, audience, ids));
    }
    const [u] = await tx
      .update(meetings)
      .set({ ...set, updatedAt: new Date(), updatedByUserId: actor.id })
      .where(and(eq(meetings.societyId, societyId), eq(meetings.id, m.id)))
      .returning();
    return { before: m, after: u };
  });
  await tellIfMoved(before, after, actor.id);
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: actor.id,
    action: "meeting.update",
    entityType: "meetings",
    entityId: meetingId,
    metadata: { title: after.title, changes: Object.keys(data), dateBefore: before.meetingDate, date: after.meetingDate },
  });
  return after;
}

export type MeetingAction = "held" | "cancel" | "reopen";
const STATUS_AFTER = { held: "held", cancel: "cancelled", reopen: "scheduled" } as const;

/** held: it took place. cancel: it will not, or did not. reopen: undoes "held" marked by mistake. */
export async function changeMeetingStatus(
  input: { societyId: string; actor: Actor; meetingId: string; action: MeetingAction; reason?: string },
  now = nowIndia()
) {
  needManage(input.actor);
  const { societyId, actor, meetingId, action } = input;
  const after = await db.transaction(async (tx) => {
    const m = await lockMeeting(tx, societyId, meetingId);
    if (m.status !== (action === "reopen" ? "held" : "scheduled")) {
      const msg = action === "reopen" ? "Only a held meeting can be reopened" : `This meeting is already ${m.status}`;
      throw new AccountingError(msg, "INVALID_STATE", 409);
    }
    if (action === "held" && startOf(m) > now) throw new AccountingError("This meeting has not started yet", "NOT_STARTED", 409);
    const closing = action !== "reopen";
    const [u] = await tx
      .update(meetings)
      .set({
        status: STATUS_AFTER[action],
        closedAt: closing ? new Date() : null,
        closedByUserId: closing ? actor.id : null,
        cancelReason: action === "cancel" ? input.reason || null : null,
        updatedAt: new Date(),
        updatedByUserId: actor.id,
      })
      .where(and(eq(meetings.societyId, societyId), eq(meetings.id, m.id)))
      .returning();
    return u;
  });
  await ensureUpcoming(societyId, now);
  // Nobody needs to hear that a meeting whose time has passed is cancelled.
  if (action === "cancel" && startOf(after) > now) {
    const reason = after.cancelReason ? ` Reason: ${after.cancelReason}` : "";
    await tellEveryone(after, actor.id, "meeting.cancelled", `Meeting cancelled: ${after.title}`, `It was planned for ${whenWhere(after)}.${reason}`);
  }
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: actor.id,
    action: `meeting.${action}`,
    entityType: "meetings",
    entityId: meetingId,
    metadata: { title: after.title, date: after.meetingDate, reason: after.cancelReason },
  });
  return after;
}

// ============================================================================ reading

export type Viewer = { kind: "staff"; actor: Actor } | { kind: "resident"; accountId: string };

/** The meetings this person is reminded of (undefined = all of them: society admins). */
function invited(v: Viewer): SQL | undefined {
  if (v.kind === "resident") return eq(meetings.audience, "everyone");
  if (v.actor.isSystemAdmin) return undefined;
  return sql`(${meetings.audience} IN ('staff', 'everyone') OR (${meetings.audience} = 'chosen' AND EXISTS (
    SELECT 1 FROM meeting_invitees i
    WHERE i.society_id = ${meetings.societyId} AND i.meeting_id = ${meetings.id} AND i.user_id = ${v.actor.id})))`;
}
const seesAll = (v: Viewer) => v.kind === "staff" && canViewAllMeetings(v.actor);

/** Those who are only invited stop seeing a meeting nobody closed once its day is over. */
const visible = (societyId: string, v: Viewer, now: string) =>
  seesAll(v)
    ? eq(meetings.societyId, societyId)
    : and(
        eq(meetings.societyId, societyId),
        invited(v),
        sql`(${meetings.status} <> 'scheduled' OR ${meetings.meetingDate} >= ${now.slice(0, 10)}::date)`
      );

function view(m: Meeting, v: Viewer, now: string) {
  const all = seesAll(v);
  return {
    id: m.id,
    title: m.title,
    meetingDate: m.meetingDate,
    startTime: hm(m.startTime),
    endTime: m.endTime ? hm(m.endTime) : null,
    venue: m.venue,
    status: m.status as "scheduled" | "held" | "cancelled",
    started: startOf(m) <= now,
    daysLeft: daysBetween(now.slice(0, 10), m.meetingDate),
    agenda: m.agenda,
    minutes: all || m.shareMinutes ? m.minutes : null,
    cancelReason: m.cancelReason,
    ...(all
      ? { planId: m.planId, audience: m.audience as MeetingAudience, remindDays: m.remindDays, shareMinutes: m.shareMinutes }
      : {}),
  };
}

export async function listMeetings(
  societyId: string,
  viewer: Viewer,
  f: { scope?: "upcoming" | "past"; page?: number; pageSize?: number } = {},
  now = nowIndia()
) {
  await ensureUpcoming(societyId, now);
  const pageSize = Math.min(Math.max(f.pageSize ?? 25, 1), 100);
  const page = Math.max(f.page ?? 1, 1);
  const past = f.scope === "past";
  const where = and(visible(societyId, viewer, now), past ? sql`${meetings.status} <> 'scheduled'` : eq(meetings.status, "scheduled"));
  const order = past ? desc : asc;
  const [rows, total] = await Promise.all([
    db
      .select()
      .from(meetings)
      .where(where)
      .orderBy(order(meetings.meetingDate), order(meetings.startTime), asc(meetings.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.$count(meetings, where),
  ]);
  return { meetings: rows.map((m) => view(m, viewer, now)), page, pageSize, total };
}

/** The society's repeating meetings (for those who may see all meetings). */
export async function listPlans(societyId: string, now = nowIndia()) {
  const [rows, next] = await Promise.all([
    db
      .select()
      .from(meetingPlans)
      .where(eq(meetingPlans.societyId, societyId))
      .orderBy(desc(meetingPlans.isActive), asc(meetingPlans.title), asc(meetingPlans.id)),
    db
      .select({ planId: meetings.planId, date: min(meetings.meetingDate) })
      .from(meetings)
      .where(and(eq(meetings.societyId, societyId), eq(meetings.status, "scheduled"), sql`${startSql} > ${now}::timestamp`))
      .groupBy(meetings.planId),
  ]);
  return rows.map((p) => ({
    id: p.id,
    title: p.title,
    frequencyMonths: p.frequencyMonths as Frequency,
    repeatBy: p.repeatBy as RepeatBy,
    anchorDate: p.anchorDate,
    startTime: hm(p.startTime),
    endTime: p.endTime ? hm(p.endTime) : null,
    venue: p.venue,
    remindDays: p.remindDays,
    isActive: p.isActive,
    nextDate: next.find((n) => n.planId === p.id)?.date ?? null,
  }));
}

export async function getMeeting(societyId: string, viewer: Viewer, meetingId: string, now = nowIndia()) {
  const [m] = await db
    .select()
    .from(meetings)
    .where(and(visible(societyId, viewer, now), eq(meetings.id, meetingId)))
    .limit(1);
  if (!m) throw notFound();
  if (!seesAll(viewer)) return { meeting: view(m, viewer, now) };
  const invitees = await db
    .select({ id: users.id, name: users.fullName })
    .from(meetingInvitees)
    .innerJoin(users, eq(users.id, meetingInvitees.userId))
    .where(ofMeeting(societyId, m.id))
    .orderBy(asc(users.fullName));
  return { meeting: { ...view(m, viewer, now), invitees } };
}

// ============================================================================ reminders

/** Identifies one login (not reversible): a reminder closed in it shows again after the next login. */
export const loginKeyOf = (sessionId: string | undefined) =>
  createHash("sha256").update(sessionId ?? "").digest("hex").slice(0, 16);

/**
 * What to show this person now: meetings within their reminder days, and, for managers, meetings
 * whose time has passed and that nobody marked as held or cancelled. Also puts each reminder in the
 * person's notification bell, once per meeting date.
 */
export async function getReminders(societyId: string, viewer: Viewer, now = nowIndia()) {
  await ensureUpcoming(societyId, now);
  const today = now.slice(0, 10);
  const manager = viewer.kind === "staff" && canManageMeetings(viewer.actor);
  const scheduled = and(eq(meetings.societyId, societyId), eq(meetings.status, "scheduled"));
  const [due, open] = await Promise.all([
    db
      .select()
      .from(meetings)
      .where(
        and(
          scheduled,
          invited(viewer),
          sql`${meetings.meetingDate} >= ${today}::date`,
          sql`${meetings.meetingDate} - ${meetings.remindDays} <= ${today}::date`,
          // Once it has started, managers are asked whether it was held instead (below).
          manager ? sql`${startSql} > ${now}::timestamp` : undefined
        )
      )
      .orderBy(asc(meetings.meetingDate), asc(meetings.startTime))
      .limit(10),
    manager
      ? db
          .select()
          .from(meetings)
          .where(and(scheduled, sql`${startSql} <= ${now}::timestamp`))
          .orderBy(asc(meetings.meetingDate), asc(meetings.startTime))
          .limit(5)
      : [],
  ]);
  const newNotifications = await ringBell(societyId, viewer, due);
  return { reminders: due.map((m) => view(m, viewer, now)), toConfirm: open.map((m) => view(m, viewer, now)), newNotifications };
}

/** Best effort, like every notification: the banner still shows if this fails. */
async function ringBell(societyId: string, viewer: Viewer, due: Meeting[]): Promise<number> {
  if (!due.length) return 0;
  const who =
    viewer.kind === "staff" ? sql`'staff', ${viewer.actor.id}::uuid, NULL::uuid` : sql`'resident', NULL::uuid, ${viewer.accountId}::uuid`;
  const rows = due.map(
    (m) => sql`(${societyId}::uuid, ${who}, 'meeting.reminder', ${`Meeting reminder: ${m.title}`}, ${whenWhere(m)},
      'meeting', ${m.id}::uuid, ${`meeting:${m.id}:${m.meetingDate}`})`
  );
  try {
    const res = await db.execute(sql`
      INSERT INTO notifications (society_id, recipient_type, user_id, portal_account_id, type, title, body, entity_type, entity_id, dedupe_key)
      VALUES ${sql.join(rows, sql`, `)} ON CONFLICT DO NOTHING`);
    return res.rowCount ?? 0;
  } catch (e) {
    console.error("meeting reminder notification failed:", e);
    return 0;
  }
}
