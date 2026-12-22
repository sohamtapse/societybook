import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  complaintCategories,
  complaintComments,
  complaintEvents,
  complaints,
  flats,
  societySettings,
  users,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { AuthorizationError } from "@/lib/auth/context";
import { logSocietyAction } from "@/lib/audit";
import { getFlatLabels, todayIst } from "@/lib/services/collections/common";
import {
  addAttachment,
  getAttachment,
  listAttachments,
  MAX_RESIDENT_FILES,
  removeAttachment,
  RESIDENT_FILE,
  serveAttachment,
} from "@/lib/services/documents/attachments";
import { notifyFlats, notifyStaff } from "@/lib/services/notifications/notifications";

/**
 * Complaints (helpdesk) of a society.
 *
 * Permissions:
 *  - complaints.view     read complaints, comments, history and files
 *  - complaints.create   record a complaint for a flat / common area, edit its details
 *  - complaints.assign   assign / reassign, priority and due date, manage categories
 *  - complaints.resolve  change status (start, hold, resume, resolve, close, reopen)
 *  Commenting and attaching files need any of create / assign / resolve.
 *
 * Status: open → in_progress ⇄ on_hold → resolved → closed; resolved / closed can be reopened.
 * Every change is written to complaint_events (append-only in the database).
 *
 * Residents: when the society shows complaints in the portal, a flat can raise complaints, for
 * staff only or for everyone. It sees its own complaints and those other flats raised for
 * everyone, with public comments and public history only. Staff can hide a complaint from other
 * flats, but can never open up one that was sent to staff only.
 */

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const STATUSES = ["open", "in_progress", "on_hold", "resolved", "closed"] as const;
export const REPORTED_VIA = ["staff", "phone", "walk_in", "email", "whatsapp", "letter", "other"] as const;
export const VISIBILITIES = ["staff", "everyone"] as const;
export const STATUS_ACTIONS = ["start", "hold", "resume", "resolve", "close", "reopen"] as const;
export type Priority = (typeof PRIORITIES)[number];
export type Status = (typeof STATUSES)[number];
export type Visibility = (typeof VISIBILITIES)[number];
export type StatusAction = (typeof STATUS_ACTIONS)[number];

export interface Actor {
  id: string;
  isSystemAdmin?: boolean;
  permissions?: Set<string>;
}
export const can = (a: Actor, p: string) => !!a.isSystemAdmin || !!a.permissions?.has(p);
function need(a: Actor, p: string) {
  if (!can(a, p)) throw new AuthorizationError(`Missing required permission: ${p}`);
}
export const COMPLAINT_WRITE = ["complaints.create", "complaints.assign", "complaints.resolve"];
export const COMPLAINT_ANY = ["complaints.view", ...COMPLAINT_WRITE];
export function needAnyWrite(a: Actor) {
  if (!COMPLAINT_WRITE.some((p) => can(a, p))) {
    throw new AuthorizationError(`Missing required permission: one of ${COMPLAINT_WRITE.join(", ")}`);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Conn = typeof db | Tx;
type Row = typeof complaints.$inferSelect;

const STATUS_LABEL: Record<Status, string> = {
  open: "Open",
  in_progress: "In progress",
  on_hold: "On hold",
  resolved: "Resolved",
  closed: "Closed",
};

async function getRow(conn: Conn, societyId: string, id: string, lock = false): Promise<Row> {
  const q = conn
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, societyId), eq(complaints.id, id)))
    .limit(1);
  const [c] = lock ? await q.for("update") : await q;
  if (!c) throw new AccountingError("Complaint not found", "NOT_FOUND", 404);
  return c;
}

async function assertFlat(conn: Conn, societyId: string, flatId: string) {
  const [f] = await conn
    .select({ id: flats.id })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), eq(flats.id, flatId)))
    .limit(1);
  if (!f) throw new AccountingError("Flat not found", "NOT_FOUND", 404);
}

async function assertCategory(conn: Conn, societyId: string, categoryId: string, mustBeActive = true) {
  const [c] = await conn
    .select()
    .from(complaintCategories)
    .where(and(eq(complaintCategories.societyId, societyId), eq(complaintCategories.id, categoryId)))
    .limit(1);
  if (!c) throw new AccountingError("Category not found", "NOT_FOUND", 404);
  if (mustBeActive && !c.isActive) throw new AccountingError(`Category "${c.name}" is no longer in use`, "INACTIVE_CATEGORY", 422);
  return c;
}

/**
 * Staff who can be assigned: active users with an active membership in this society whose role
 * is the system-admin role or grants complaints.resolve.
 */
export async function listAssignableStaff(societyId: string) {
  const res = await db.execute(sql`
    SELECT DISTINCT u.id, u.full_name
    FROM user_society_roles usr
    JOIN users u ON u.id = usr.user_id AND u.status = 'active'
    JOIN society_roles r ON r.society_id = usr.society_id AND r.id = usr.role_id
    LEFT JOIN role_permissions rp ON rp.society_id = r.society_id AND rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE usr.society_id = ${societyId} AND usr.is_active
      AND (r.is_system_admin OR p.code = 'complaints.resolve')
    ORDER BY u.full_name`);
  return (res.rows as Array<{ id: string; full_name: string }>).map((r) => ({ id: r.id, name: r.full_name }));
}

async function assertAssignee(societyId: string, userId: string) {
  const list = await listAssignableStaff(societyId);
  const u = list.find((x) => x.id === userId);
  if (!u) {
    throw new AccountingError(
      "The assignee must be active staff of this society who can work on complaints (complaints.resolve)",
      "INVALID_ASSIGNEE",
      422
    );
  }
  return u;
}

async function names(ids: Array<string | null | undefined>) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map<string, string>();
  const rows = await db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, uniq));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function event(
  conn: Conn,
  e: { societyId: string; complaintId: string; event: string; from?: string | null; to?: string | null; note?: string | null; internal?: boolean; actorId: string | null }
) {
  await conn.insert(complaintEvents).values({
    societyId: e.societyId,
    complaintId: e.complaintId,
    event: e.event,
    fromStatus: e.from ?? null,
    toStatus: e.to ?? null,
    note: e.note ? e.note.slice(0, 4000) : null,
    isInternal: !!e.internal,
    actorUserId: e.actorId,
  });
}

const residentsSeeComplaints = async (societyId: string) => {
  const [s] = await db
    .select({ v: societySettings.residentComplaintsVisible })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  return s?.v ?? true;
};

const ref = (c: Pick<Row, "complaintNumber" | "title">) => `#${c.complaintNumber} ${c.title}`.slice(0, 200);

// ============================================================================ categories

export async function listCategories(societyId: string, includeInactive = true) {
  return db
    .select()
    .from(complaintCategories)
    .where(and(eq(complaintCategories.societyId, societyId), includeInactive ? undefined : eq(complaintCategories.isActive, true)))
    .orderBy(asc(complaintCategories.sortOrder), asc(complaintCategories.name));
}

export async function createCategory(input: { societyId: string; actor: Actor; name: string; description?: string | null; sortOrder?: number }) {
  need(input.actor, "complaints.assign");
  const name = input.name.trim();
  const [dup] = await db
    .select({ id: complaintCategories.id })
    .from(complaintCategories)
    .where(and(eq(complaintCategories.societyId, input.societyId), sql`lower(${complaintCategories.name}) = lower(${name})`))
    .limit(1);
  if (dup) throw new AccountingError(`A category named "${name}" already exists`, "DUPLICATE", 409);
  const [row] = await db
    .insert(complaintCategories)
    .values({ societyId: input.societyId, name, description: input.description?.trim() || null, sortOrder: input.sortOrder ?? 100 })
    .returning();
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaints.category.create", entityType: "complaint_categories", entityId: row.id, metadata: { name } });
  return row;
}

export async function updateCategory(input: {
  societyId: string;
  actor: Actor;
  categoryId: string;
  name?: string;
  description?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}) {
  need(input.actor, "complaints.assign");
  const c = await assertCategory(db, input.societyId, input.categoryId, false);
  const set: Partial<typeof complaintCategories.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    const [dup] = await db
      .select({ id: complaintCategories.id })
      .from(complaintCategories)
      .where(
        and(
          eq(complaintCategories.societyId, input.societyId),
          sql`lower(${complaintCategories.name}) = lower(${name})`,
          sql`${complaintCategories.id} <> ${c.id}`
        )
      )
      .limit(1);
    if (dup) throw new AccountingError(`A category named "${name}" already exists`, "DUPLICATE", 409);
    set.name = name;
  }
  if (input.description !== undefined) set.description = input.description?.trim() || null;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.sortOrder !== undefined) set.sortOrder = input.sortOrder;
  if (!Object.keys(set).length) return c;
  const [row] = await db
    .update(complaintCategories)
    .set(set)
    .where(and(eq(complaintCategories.societyId, input.societyId), eq(complaintCategories.id, c.id)))
    .returning();
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaints.category.update", entityType: "complaint_categories", entityId: c.id, metadata: { before: { name: c.name, isActive: c.isActive }, changes: set } });
  return row;
}

// ============================================================================ create / edit

export interface ComplaintFields {
  flatId?: string | null;
  categoryId: string;
  title: string;
  description: string;
  priority?: Priority;
  reportedByName?: string | null;
  reportedByPhone?: string | null;
  reportedVia?: (typeof REPORTED_VIA)[number];
  location?: string | null;
  dueDate?: string | null;
  assignedToUserId?: string | null;
}

/** Numbers run 1, 2, 3... per society: holds a per-society lock until the transaction ends. */
async function nextComplaintNumber(tx: Tx, societyId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"complaint-no:" + societyId}, 0))`);
  const [{ next }] = (
    await tx.execute(sql`SELECT COALESCE(MAX(complaint_number), 0) + 1 AS next FROM complaints WHERE society_id = ${societyId}`)
  ).rows as Array<{ next: number }>;
  return Number(next);
}

export async function createComplaint(input: { societyId: string; actor: Actor; data: ComplaintFields }) {
  need(input.actor, "complaints.create");
  const d = input.data;
  const assignee = d.assignedToUserId
    ? (need(input.actor, "complaints.assign"), await assertAssignee(input.societyId, d.assignedToUserId))
    : null;
  const created = await db.transaction(async (tx) => {
    if (d.flatId) await assertFlat(tx, input.societyId, d.flatId);
    const cat = await assertCategory(tx, input.societyId, d.categoryId);
    const next = await nextComplaintNumber(tx, input.societyId);
    const [row] = await tx
      .insert(complaints)
      .values({
        societyId: input.societyId,
        complaintNumber: next,
        flatId: d.flatId ?? null,
        categoryId: cat.id,
        category: cat.name,
        title: d.title.trim(),
        description: d.description.trim(),
        priority: d.priority ?? "medium",
        reportedByName: d.reportedByName?.trim() || null,
        reportedByPhone: d.reportedByPhone?.trim() || null,
        reportedVia: d.reportedVia ?? "staff",
        location: d.location?.trim() || null,
        dueDate: d.dueDate ?? null,
        assignedToUserId: d.assignedToUserId ?? null,
        createdByUserId: input.actor.id,
        updatedByUserId: input.actor.id,
      })
      .returning();
    await event(tx, { societyId: input.societyId, complaintId: row.id, event: "created", to: "open", actorId: input.actor.id });
    if (row.assignedToUserId) {
      await event(tx, { societyId: input.societyId, complaintId: row.id, event: "assigned", note: assignee ? `To ${assignee.name}` : null, internal: true, actorId: input.actor.id });
    }
    return row;
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.create", entityType: "complaints", entityId: created.id, metadata: { number: created.complaintNumber, category: created.category, priority: created.priority, flatId: created.flatId, assignedTo: created.assignedToUserId } });
  if (created.assignedToUserId && created.assignedToUserId !== input.actor.id) {
    await notifyStaff(input.societyId, [created.assignedToUserId], {
      type: "complaint.assigned",
      title: `Complaint assigned to you: ${ref(created)}`,
      body: `Priority ${created.priority}${created.dueDate ? `, due ${created.dueDate}` : ""}.`,
      entityType: "complaint",
      entityId: created.id,
    });
  }
  if (created.flatId && (await residentsSeeComplaints(input.societyId))) {
    await notifyFlats(input.societyId, [created.flatId], {
      type: "complaint.created",
      title: `Complaint #${created.complaintNumber} recorded`,
      body: created.title,
      entityType: "complaint",
      entityId: created.id,
    });
  }
  return created;
}

/** Edits the description fields. Status, assignment and priority have their own actions. */
export async function updateComplaint(input: {
  societyId: string;
  actor: Actor;
  complaintId: string;
  data: Partial<Pick<ComplaintFields, "flatId" | "categoryId" | "title" | "description" | "reportedByName" | "reportedByPhone" | "location">> & { reportedVia?: ComplaintFields["reportedVia"] | "portal" };
}) {
  need(input.actor, "complaints.create");
  const d = input.data;
  const { before, after } = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (c.status === "closed") throw new AccountingError("A closed complaint cannot be edited; reopen it first", "COMPLAINT_CLOSED", 409);
    // The flat that raised a complaint in the portal owns it, so its origin cannot be rewritten.
    if (c.reportedVia === "portal" && d.flatId !== undefined && d.flatId !== c.flatId) {
      throw new AccountingError("The flat of a complaint raised by a resident cannot be changed", "RAISED_BY_RESIDENT", 409);
    }
    if (d.reportedVia !== undefined && d.reportedVia !== c.reportedVia && (d.reportedVia === "portal" || c.reportedVia === "portal")) {
      throw new AccountingError("Complaints raised in the resident portal keep that origin", "RAISED_BY_RESIDENT", 409);
    }
    const set: Partial<typeof complaints.$inferInsert> = { updatedAt: new Date(), updatedByUserId: input.actor.id };
    if (d.flatId !== undefined) {
      if (d.flatId) await assertFlat(tx, input.societyId, d.flatId);
      set.flatId = d.flatId;
    }
    if (d.categoryId !== undefined && d.categoryId !== c.categoryId) {
      const cat = await assertCategory(tx, input.societyId, d.categoryId);
      set.categoryId = cat.id;
      set.category = cat.name;
    }
    if (d.title !== undefined) set.title = d.title.trim();
    if (d.description !== undefined) set.description = d.description.trim();
    if (d.reportedByName !== undefined) set.reportedByName = d.reportedByName?.trim() || null;
    if (d.reportedByPhone !== undefined) set.reportedByPhone = d.reportedByPhone?.trim() || null;
    if (d.reportedVia !== undefined) set.reportedVia = d.reportedVia;
    if (d.location !== undefined) set.location = d.location?.trim() || null;
    const [u] = await tx
      .update(complaints)
      .set(set)
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)))
      .returning();
    const changed = Object.keys(set).filter((k) => !["updatedAt", "updatedByUserId"].includes(k));
    if (changed.length) {
      await event(tx, { societyId: input.societyId, complaintId: c.id, event: "edited", note: `Changed: ${changed.join(", ")}`, internal: true, actorId: input.actor.id });
    }
    return { before: c, after: u };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.update", entityType: "complaints", entityId: before.id, metadata: { number: before.complaintNumber, changes: Object.keys(d) } });
  return after;
}

// ============================================================================ assignment / triage

export async function assignComplaint(input: { societyId: string; actor: Actor; complaintId: string; assignedToUserId: string | null; note?: string | null }) {
  need(input.actor, "complaints.assign");
  const assignee = input.assignedToUserId ? await assertAssignee(input.societyId, input.assignedToUserId) : null;
  const { before, after } = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (c.status === "closed") throw new AccountingError("A closed complaint cannot be reassigned; reopen it first", "COMPLAINT_CLOSED", 409);
    if (c.assignedToUserId === (input.assignedToUserId ?? null)) {
      throw new AccountingError(assignee ? `Already assigned to ${assignee.name}` : "The complaint is not assigned", "NO_CHANGE", 409);
    }
    const [u] = await tx
      .update(complaints)
      .set({ assignedToUserId: input.assignedToUserId, updatedAt: new Date(), updatedByUserId: input.actor.id })
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)))
      .returning();
    await event(tx, {
      societyId: input.societyId,
      complaintId: c.id,
      event: input.assignedToUserId ? (c.assignedToUserId ? "reassigned" : "assigned") : "unassigned",
      note: [assignee ? `To ${assignee.name}` : null, input.note?.trim() || null].filter(Boolean).join(" — ") || null,
      internal: true,
      actorId: input.actor.id,
    });
    return { before: c, after: u };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.assign", entityType: "complaints", entityId: before.id, metadata: { number: before.complaintNumber, from: before.assignedToUserId, to: after.assignedToUserId } });
  if (after.assignedToUserId && after.assignedToUserId !== input.actor.id) {
    await notifyStaff(input.societyId, [after.assignedToUserId], {
      type: "complaint.assigned",
      title: `Complaint assigned to you: ${ref(after)}`,
      body: input.note?.trim() || `Priority ${after.priority}${after.dueDate ? `, due ${after.dueDate}` : ""}.`,
      entityType: "complaint",
      entityId: after.id,
    });
  }
  return after;
}

export async function triageComplaint(input: { societyId: string; actor: Actor; complaintId: string; priority?: Priority; dueDate?: string | null }) {
  need(input.actor, "complaints.assign");
  if (input.priority === undefined && input.dueDate === undefined) throw new AccountingError("Nothing to change", "NO_CHANGE", 400);
  const { before, after } = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (c.status === "closed") throw new AccountingError("A closed complaint cannot be changed; reopen it first", "COMPLAINT_CLOSED", 409);
    const set: Partial<typeof complaints.$inferInsert> = { updatedAt: new Date(), updatedByUserId: input.actor.id };
    const notes: string[] = [];
    if (input.priority !== undefined && input.priority !== c.priority) {
      set.priority = input.priority;
      notes.push(`Priority ${c.priority} → ${input.priority}`);
    }
    if (input.dueDate !== undefined && input.dueDate !== c.dueDate) {
      set.dueDate = input.dueDate;
      notes.push(`Due date ${c.dueDate ?? "none"} → ${input.dueDate ?? "none"}`);
    }
    if (!notes.length) throw new AccountingError("Nothing changed", "NO_CHANGE", 409);
    const [u] = await tx
      .update(complaints)
      .set(set)
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)))
      .returning();
    await event(tx, { societyId: input.societyId, complaintId: c.id, event: "triaged", note: notes.join("; "), internal: true, actorId: input.actor.id });
    return { before: c, after: u };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.triage", entityType: "complaints", entityId: before.id, metadata: { number: before.complaintNumber, priority: [before.priority, after.priority], dueDate: [before.dueDate, after.dueDate] } });
  return after;
}

/**
 * Hides a complaint that a resident raised for everyone from the other flats (e.g. abusive or
 * private content), including the notifications they already received. One way only: the resident
 * decided who may read it, so staff can narrow that but not widen it.
 */
export async function hideComplaintFromResidents(input: { societyId: string; actor: Actor; complaintId: string }) {
  need(input.actor, "complaints.assign");
  const after = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (c.visibility !== "everyone") throw new AccountingError("Other residents cannot see this complaint", "NO_CHANGE", 409);
    const [u] = await tx
      .update(complaints)
      .set({ visibility: "staff", updatedAt: new Date(), updatedByUserId: input.actor.id })
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)))
      .returning();
    await event(tx, { societyId: input.societyId, complaintId: c.id, event: "hidden", actorId: input.actor.id });
    await tx.execute(sql`
      DELETE FROM notifications n USING flat_portal_accounts a
      WHERE n.society_id = ${input.societyId} AND n.entity_type = 'complaint' AND n.entity_id = ${c.id}
        AND a.society_id = n.society_id AND a.id = n.portal_account_id
        AND a.flat_id IS DISTINCT FROM ${c.flatId}::uuid`);
    return u;
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.hide", entityType: "complaints", entityId: after.id, metadata: { number: after.complaintNumber, flatId: after.flatId } });
  if (after.flatId && (await residentsSeeComplaints(input.societyId))) {
    await notifyFlats(input.societyId, [after.flatId], {
      type: "complaint.hidden",
      title: `Complaint #${after.complaintNumber} is now visible to staff only`,
      body: after.title,
      entityType: "complaint",
      entityId: after.id,
    });
  }
  return after;
}

// ============================================================================ status

const TRANSITIONS: Record<StatusAction, { from: Status[]; to: Status; noteRequired: boolean; label: string }> = {
  start: { from: ["open"], to: "in_progress", noteRequired: false, label: "Work started" },
  hold: { from: ["open", "in_progress"], to: "on_hold", noteRequired: true, label: "Put on hold" },
  resume: { from: ["on_hold"], to: "in_progress", noteRequired: false, label: "Work resumed" },
  resolve: { from: ["open", "in_progress", "on_hold"], to: "resolved", noteRequired: true, label: "Resolved" },
  close: { from: ["resolved"], to: "closed", noteRequired: false, label: "Closed" },
  reopen: { from: ["resolved", "closed"], to: "open", noteRequired: true, label: "Reopened" },
};

export async function changeComplaintStatus(input: { societyId: string; actor: Actor; complaintId: string; action: StatusAction; note?: string | null }) {
  need(input.actor, "complaints.resolve");
  const t = TRANSITIONS[input.action];
  const note = input.note?.trim() ?? "";
  if (t.noteRequired && note.length < 3) {
    throw new AccountingError(
      input.action === "resolve" ? "Describe how the complaint was resolved" : input.action === "reopen" ? "Give a reason to reopen" : "Give a reason",
      "NOTE_REQUIRED",
      400
    );
  }
  const { before, after } = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (!t.from.includes(c.status as Status)) {
      throw new AccountingError(
        `Cannot "${input.action}" a complaint that is ${STATUS_LABEL[c.status as Status]?.toLowerCase() ?? c.status}`,
        "INVALID_STATE",
        409
      );
    }
    const now = new Date();
    const set: Partial<typeof complaints.$inferInsert> = { status: t.to, updatedAt: now, updatedByUserId: input.actor.id };
    if (input.action === "resolve") {
      set.resolvedAt = now;
      set.resolutionNotes = note.slice(0, 4000);
    }
    if (input.action === "close") set.closedAt = now;
    if (input.action === "reopen") {
      set.resolvedAt = null;
      set.closedAt = null;
      set.resolutionNotes = null; // the earlier resolution stays in the history (resolve event note)
      set.reopenCount = c.reopenCount + 1;
    }
    const [u] = await tx
      .update(complaints)
      .set(set)
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)))
      .returning();
    await event(tx, { societyId: input.societyId, complaintId: c.id, event: input.action, from: c.status, to: t.to, note: note || null, actorId: input.actor.id });
    return { before: c, after: u };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: `complaint.${input.action}`, entityType: "complaints", entityId: before.id, metadata: { number: before.complaintNumber, from: before.status, to: after.status, note: note || null } });
  // Tell the people involved (not the person who acted).
  const staff = [after.assignedToUserId, after.createdByUserId].filter((u) => u && u !== input.actor.id);
  await notifyStaff(input.societyId, staff, {
    type: `complaint.${input.action}`,
    title: `${t.label}: ${ref(after)}`,
    body: note || null,
    entityType: "complaint",
    entityId: after.id,
  });
  if (after.flatId && (await residentsSeeComplaints(input.societyId))) {
    await notifyFlats(input.societyId, [after.flatId], {
      type: `complaint.${input.action}`,
      title: `Complaint #${after.complaintNumber}: ${STATUS_LABEL[after.status as Status]}`,
      body: input.action === "resolve" || input.action === "reopen" ? note : null,
      entityType: "complaint",
      entityId: after.id,
    });
  }
  return after;
}

// ============================================================================ comments

export async function addComment(input: { societyId: string; actor: Actor; complaintId: string; body: string; isInternal?: boolean }) {
  needAnyWrite(input.actor);
  const body = input.body.trim();
  if (body.length < 1) throw new AccountingError("Write a comment", "EMPTY_COMMENT", 400);
  const { c, comment } = await db.transaction(async (tx) => {
    const c = await getRow(tx, input.societyId, input.complaintId, true);
    if (c.status === "closed") throw new AccountingError("A closed complaint cannot get new comments; reopen it first", "COMPLAINT_CLOSED", 409);
    const [comment] = await tx
      .insert(complaintComments)
      .values({ societyId: input.societyId, complaintId: c.id, authorUserId: input.actor.id, body: body.slice(0, 4000), isInternal: !!input.isInternal })
      .returning();
    await tx
      .update(complaints)
      .set({ updatedAt: new Date() })
      .where(and(eq(complaints.societyId, input.societyId), eq(complaints.id, c.id)));
    return { c, comment };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.comment", entityType: "complaints", entityId: c.id, metadata: { number: c.complaintNumber, commentId: comment.id, internal: comment.isInternal } });
  const staff = [c.assignedToUserId, c.createdByUserId].filter((u) => u && u !== input.actor.id);
  await notifyStaff(input.societyId, staff, {
    type: "complaint.comment",
    title: `New comment on ${ref(c)}`,
    body: comment.body.slice(0, 300),
    entityType: "complaint",
    entityId: c.id,
  });
  if (!comment.isInternal && c.flatId && (await residentsSeeComplaints(input.societyId))) {
    await notifyFlats(input.societyId, [c.flatId], {
      type: "complaint.comment",
      title: `Update on complaint #${c.complaintNumber}`,
      body: comment.body.slice(0, 300),
      entityType: "complaint",
      entityId: c.id,
    });
  }
  return comment;
}

// ============================================================================ read

export interface ListFilters {
  status?: Status[];
  priority?: Priority;
  categoryId?: string;
  flatId?: string;
  assignedTo?: "me" | "unassigned" | string;
  overdue?: boolean;
  q?: string;
  page?: number;
  pageSize?: number;
  sort?: "newest" | "oldest" | "priority" | "due";
}

export async function listComplaints(societyId: string, actor: Actor, f: ListFilters = {}) {
  const pageSize = Math.min(Math.max(f.pageSize ?? 25, 1), 100);
  const page = Math.max(f.page ?? 1, 1);
  const where: Array<SQL | undefined> = [eq(complaints.societyId, societyId)];
  if (f.status?.length) where.push(inArray(complaints.status, f.status));
  if (f.priority) where.push(eq(complaints.priority, f.priority));
  if (f.categoryId) where.push(eq(complaints.categoryId, f.categoryId));
  if (f.flatId) where.push(eq(complaints.flatId, f.flatId));
  if (f.assignedTo === "me") where.push(eq(complaints.assignedToUserId, actor.id));
  else if (f.assignedTo === "unassigned") where.push(isNull(complaints.assignedToUserId));
  else if (f.assignedTo) where.push(eq(complaints.assignedToUserId, f.assignedTo));
  if (f.overdue) {
    where.push(lt(complaints.dueDate, todayIst()));
    where.push(inArray(complaints.status, ["open", "in_progress", "on_hold"]));
  }
  if (f.q?.trim()) {
    const q = `%${f.q.trim().replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    const num = /^#?\d{1,9}$/.test(f.q.trim()) ? Number(f.q.trim().replace("#", "")) : null;
    where.push(
      or(
        ilike(complaints.title, q),
        ilike(complaints.description, q),
        ilike(complaints.reportedByName, q),
        ilike(complaints.location, q),
        num !== null ? eq(complaints.complaintNumber, num) : undefined
      )
    );
  }
  const cond = and(...where);
  const order =
    f.sort === "oldest"
      ? [asc(complaints.createdAt)]
      : f.sort === "priority"
        ? [sql`CASE ${complaints.priority} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`, desc(complaints.createdAt)]
        : f.sort === "due"
          ? [sql`${complaints.dueDate} ASC NULLS LAST`, desc(complaints.createdAt)]
          : [desc(complaints.createdAt)];
  const rows = await db
    .select()
    .from(complaints)
    .where(cond)
    .orderBy(...order)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(complaints).where(cond)) as Array<{ total: number }>;
  const counts = await db.execute(sql`
    SELECT status, count(*)::int AS n,
           count(*) FILTER (WHERE due_date < ${todayIst()} AND status IN ('open','in_progress','on_hold'))::int AS overdue
    FROM complaints WHERE society_id = ${societyId} GROUP BY status`);
  const byStatus: Record<string, number> = { open: 0, in_progress: 0, on_hold: 0, resolved: 0, closed: 0 };
  let overdue = 0;
  for (const r of counts.rows as Array<{ status: string; n: number; overdue: number }>) {
    byStatus[r.status] = Number(r.n);
    overdue += Number(r.overdue);
  }
  const labels = new Map((await getFlatLabels(db, societyId, [...new Set(rows.map((r) => r.flatId).filter((x): x is string => !!x))])).map((f) => [f.id, f.label]));
  const who = await names(rows.map((r) => r.assignedToUserId));
  const today = todayIst();
  return {
    complaints: rows.map((r) => ({
      id: r.id,
      complaintNumber: r.complaintNumber,
      title: r.title,
      category: r.category,
      categoryId: r.categoryId,
      priority: r.priority,
      status: r.status,
      flatId: r.flatId,
      flatLabel: r.flatId ? labels.get(r.flatId) ?? null : null,
      location: r.location,
      reportedByName: r.reportedByName,
      assignedToUserId: r.assignedToUserId,
      assignedTo: r.assignedToUserId ? who.get(r.assignedToUserId) ?? null : null,
      visibility: r.visibility,
      dueDate: r.dueDate,
      overdue: !!r.dueDate && r.dueDate < today && ["open", "in_progress", "on_hold"].includes(r.status),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      resolvedAt: r.resolvedAt,
    })),
    page,
    pageSize,
    total: Number(total),
    counts: { ...byStatus, overdue },
  };
}

export async function getComplaintDetail(societyId: string, complaintId: string, actor: Actor) {
  const c = await getRow(db, societyId, complaintId);
  const [comments, events, files, flat] = await Promise.all([
    db
      .select()
      .from(complaintComments)
      .where(and(eq(complaintComments.societyId, societyId), eq(complaintComments.complaintId, c.id)))
      .orderBy(asc(complaintComments.createdAt)),
    db
      .select()
      .from(complaintEvents)
      .where(and(eq(complaintEvents.societyId, societyId), eq(complaintEvents.complaintId, c.id)))
      .orderBy(asc(complaintEvents.createdAt)),
    listAttachments(societyId, "complaint", [c.id]),
    c.flatId ? getFlatLabels(db, societyId, [c.flatId]) : Promise.resolve([]),
  ]);
  const who = await names([
    c.assignedToUserId,
    c.createdByUserId,
    c.updatedByUserId,
    ...comments.map((x) => x.authorUserId),
    ...events.map((x) => x.actorUserId),
    ...files.map((x) => x.uploadedByUserId),
  ]);
  const open = c.status !== "closed";
  const canWrite = COMPLAINT_WRITE.some((p) => can(actor, p));
  return {
    complaint: {
      ...c,
      flatLabel: flat[0]?.label ?? null,
      assignedTo: c.assignedToUserId ? who.get(c.assignedToUserId) ?? null : null,
      createdBy: c.createdByUserId ? who.get(c.createdByUserId) ?? null : null,
      overdue: !!c.dueDate && c.dueDate < todayIst() && ["open", "in_progress", "on_hold"].includes(c.status),
    },
    comments: comments.map((x) => ({
      id: x.id,
      body: x.body,
      isInternal: x.isInternal,
      author: x.authorUserId ? who.get(x.authorUserId) ?? null : null,
      createdAt: x.createdAt,
    })),
    history: events.map((e) => ({
      id: e.id,
      event: e.event,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      isInternal: e.isInternal,
      actor: e.actorUserId ? who.get(e.actorUserId) ?? null : null,
      createdAt: e.createdAt,
    })),
    attachments: files.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      uploadedBy: a.category === RESIDENT_FILE ? "Resident" : a.uploadedByUserId ? who.get(a.uploadedByUserId) ?? null : null,
      createdAt: a.createdAt,
      canDelete: open && (a.uploadedByUserId === actor.id || can(actor, "complaints.assign")),
    })),
    you: {
      canEdit: open && can(actor, "complaints.create"),
      canAssign: open && can(actor, "complaints.assign"),
      canHide: c.visibility === "everyone" && can(actor, "complaints.assign"),
      canChangeStatus: can(actor, "complaints.resolve"),
      canComment: open && canWrite,
      canAttach: open && canWrite,
      isAssignee: c.assignedToUserId === actor.id,
    },
    allowedActions: (Object.keys(TRANSITIONS) as StatusAction[]).filter((a) => TRANSITIONS[a].from.includes(c.status as Status)),
  };
}

/** Lets the attachment routes check the complaint is in the society and still open. */
export async function complaintForFiles(societyId: string, complaintId: string, forWrite: boolean) {
  const c = await getRow(db, societyId, complaintId);
  if (forWrite && c.status === "closed") throw new AccountingError("The complaint is closed; its files are frozen", "COMPLAINT_CLOSED", 409);
  return c;
}

// ============================================================================ resident view

async function assertResidentsSeeComplaints(societyId: string) {
  if (!(await residentsSeeComplaints(societyId))) {
    throw new AccountingError("Complaints are not available in this society's portal", "NOT_ENABLED", 404);
  }
}

/** Each complaint can notify every flat, so one flat can raise only so many in 24 hours. */
const MAX_RAISED_PER_DAY = 10;

/** Staff who deal with complaints: system admins and holders of complaints.assign / complaints.resolve. */
async function complaintStaff(societyId: string): Promise<string[]> {
  const res = await db.execute(sql`
    SELECT DISTINCT usr.user_id AS id
    FROM user_society_roles usr
    JOIN users u ON u.id = usr.user_id AND u.status = 'active'
    JOIN society_roles r ON r.society_id = usr.society_id AND r.id = usr.role_id
    LEFT JOIN role_permissions rp ON rp.society_id = r.society_id AND rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE usr.society_id = ${societyId} AND usr.is_active
      AND (r.is_system_admin OR p.code IN ('complaints.assign', 'complaints.resolve'))`);
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

/** A resident raises a complaint for their own flat, for staff only or for everyone in the society. */
export async function raiseComplaint(input: {
  societyId: string;
  flatId: string;
  portalAccountId: string;
  data: { categoryId: string; title: string; description: string; location?: string | null; visibility: Visibility };
}) {
  const { societyId, flatId, data: d } = input;
  await assertResidentsSeeComplaints(societyId);
  const created = await db.transaction(async (tx) => {
    const cat = await assertCategory(tx, societyId, d.categoryId);
    // The numbering lock also makes the daily limit safe against parallel requests.
    const next = await nextComplaintNumber(tx, societyId);
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(complaints)
      .where(
        and(
          eq(complaints.societyId, societyId),
          eq(complaints.flatId, flatId),
          eq(complaints.reportedVia, "portal"),
          sql`${complaints.createdAt} > now() - interval '24 hours'`
        )
      );
    if (Number(n) >= MAX_RAISED_PER_DAY) {
      throw new AccountingError(
        `Your flat has raised ${MAX_RAISED_PER_DAY} complaints in the last 24 hours. Please contact the society office`,
        "TOO_MANY_COMPLAINTS",
        429
      );
    }
    const [row] = await tx
      .insert(complaints)
      .values({
        societyId,
        complaintNumber: next,
        flatId,
        categoryId: cat.id,
        category: cat.name,
        title: d.title.trim(),
        description: d.description.trim(),
        location: d.location?.trim() || null,
        reportedVia: "portal",
        visibility: d.visibility,
      })
      .returning();
    await event(tx, { societyId, complaintId: row.id, event: "raised", to: "open", actorId: null });
    return row;
  });
  await logSocietyAction({ societyId, actorType: "resident", actorId: input.portalAccountId, action: "complaint.raise", entityType: "complaints", entityId: created.id, metadata: { number: created.complaintNumber, category: created.category, visibility: created.visibility, flatId } });
  const [flat] = await getFlatLabels(db, societyId, [flatId]);
  const from = `Flat ${flat?.label ?? ""}`.trim();
  await notifyStaff(societyId, await complaintStaff(societyId), {
    type: "complaint.raised",
    title: `New complaint from ${from}: ${ref(created)}`,
    body: created.description.slice(0, 300),
    entityType: "complaint",
    entityId: created.id,
  });
  if (created.visibility === "everyone") {
    const others = await db
      .select({ id: flats.id })
      .from(flats)
      .where(and(eq(flats.societyId, societyId), sql`${flats.id} <> ${flatId}`));
    await notifyFlats(societyId, others.map((f) => f.id), {
      type: "complaint.shared",
      title: `${from} raised a complaint: ${created.title}`,
      body: created.description.slice(0, 300),
      entityType: "complaint",
      entityId: created.id,
    });
  }
  return { id: created.id, complaintNumber: created.complaintNumber, visibility: created.visibility };
}

/**
 * The portal's Complaints tab: the flat's own complaints, those other flats raised for everyone,
 * and the categories a new complaint can use (404 when the society does not show complaints).
 */
export async function listFlatComplaints(societyId: string, flatId: string) {
  await assertResidentsSeeComplaints(societyId);
  const pick = (cond: SQL | undefined, limit: number) =>
    db
      .select({
        id: complaints.id,
        complaintNumber: complaints.complaintNumber,
        flatId: complaints.flatId,
        title: complaints.title,
        category: complaints.category,
        priority: complaints.priority,
        status: complaints.status,
        visibility: complaints.visibility,
        createdAt: complaints.createdAt,
        updatedAt: complaints.updatedAt,
        resolvedAt: complaints.resolvedAt,
        closedAt: complaints.closedAt,
      })
      .from(complaints)
      .where(and(eq(complaints.societyId, societyId), cond))
      .orderBy(desc(complaints.createdAt))
      .limit(limit);
  const [own, shared, categories] = await Promise.all([
    pick(eq(complaints.flatId, flatId), 200),
    pick(and(eq(complaints.visibility, "everyone"), sql`${complaints.flatId} IS DISTINCT FROM ${flatId}::uuid`), 100),
    listCategories(societyId, false),
  ]);
  const flatIds = [...new Set(shared.map((r) => r.flatId).filter((x): x is string => !!x))];
  const labels = new Map((await getFlatLabels(db, societyId, flatIds)).map((f) => [f.id, f.label]));
  const view = ({ flatId: f, ...r }: (typeof own)[number]) => ({ ...r, flatLabel: f && f !== flatId ? labels.get(f) ?? null : null });
  return {
    complaints: own.map(view),
    shared: shared.map(view),
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
  };
}

/** A complaint of the flat, or one raised for everyone: public comments and history only, no staff names, phone or staff files. */
export async function getFlatComplaint(societyId: string, flatId: string, complaintId: string) {
  await assertResidentsSeeComplaints(societyId);
  const [c] = await db
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, societyId), eq(complaints.id, complaintId), or(eq(complaints.flatId, flatId), eq(complaints.visibility, "everyone"))))
    .limit(1);
  if (!c) throw new AccountingError("Complaint not found", "NOT_FOUND", 404);
  const mine = c.flatId === flatId;
  const [flat] = !mine && c.flatId ? await getFlatLabels(db, societyId, [c.flatId]) : [];
  const [files, comments, events] = await Promise.all([
    listAttachments(societyId, "complaint", [c.id]).then((all) => all.filter((a) => a.category === RESIDENT_FILE)),
    db
      .select({ id: complaintComments.id, body: complaintComments.body, createdAt: complaintComments.createdAt })
      .from(complaintComments)
      .where(and(eq(complaintComments.societyId, societyId), eq(complaintComments.complaintId, c.id), eq(complaintComments.isInternal, false)))
      .orderBy(asc(complaintComments.createdAt)),
    db
      .select({ id: complaintEvents.id, event: complaintEvents.event, fromStatus: complaintEvents.fromStatus, toStatus: complaintEvents.toStatus, note: complaintEvents.note, createdAt: complaintEvents.createdAt })
      .from(complaintEvents)
      .where(and(eq(complaintEvents.societyId, societyId), eq(complaintEvents.complaintId, c.id), eq(complaintEvents.isInternal, false)))
      .orderBy(asc(complaintEvents.createdAt)),
  ]);
  return {
    complaint: {
      id: c.id,
      complaintNumber: c.complaintNumber,
      title: c.title,
      description: c.description,
      category: c.category,
      priority: c.priority,
      status: c.status,
      visibility: c.visibility,
      mine,
      flatLabel: flat?.label ?? null,
      location: c.location,
      resolutionNotes: c.resolutionNotes,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      resolvedAt: c.resolvedAt,
      closedAt: c.closedAt,
    },
    comments: comments.map((x) => ({ ...x, author: "Society office" })),
    history: events,
    attachments: files.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes })),
    canAttach: mine && c.status !== "closed" && files.length < MAX_RESIDENT_FILES,
  };
}

/** A resident adds a photo or PDF to a complaint of their own flat. Whoever may read the complaint sees it. */
export async function addFlatComplaintAttachment(input: { societyId: string; flatId: string; portalAccountId: string; complaintId: string; file: File }) {
  const { societyId, flatId } = input;
  const { complaint: c } = await getFlatComplaint(societyId, flatId, input.complaintId);
  if (!c.mine) throw new AccountingError("Complaint not found", "NOT_FOUND", 404);
  if (c.status === "closed") throw new AccountingError("This complaint is closed", "COMPLAINT_CLOSED", 409);
  const a = await addAttachment({ societyId, userId: null, entity: "complaint", entityId: c.id, file: input.file });
  await event(db, { societyId, complaintId: c.id, event: "file_added", note: a.fileName, internal: true, actorId: null });
  await logSocietyAction({ societyId, actorType: "resident", actorId: input.portalAccountId, action: "complaint.attachment.add", entityType: "complaints", entityId: c.id, metadata: { number: c.complaintNumber, attachmentId: a.id, fileName: a.fileName, sizeBytes: a.sizeBytes, originalSizeBytes: a.originalSizeBytes } });
  return { id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes, originalSizeBytes: a.originalSizeBytes, compressed: a.compressed };
}

/** A file a resident attached to a complaint this flat can read. Staff files stay hidden (404). */
export async function serveFlatComplaintAttachment(societyId: string, flatId: string, complaintId: string, attachmentId: string) {
  const { complaint, attachments: files } = await getFlatComplaint(societyId, flatId, complaintId);
  if (!files.some((a) => a.id === attachmentId)) throw new AccountingError("File not found", "NOT_FOUND", 404);
  return serveAttachment(societyId, "complaint", complaint.id, attachmentId);
}

// ============================================================================ files

export async function addComplaintAttachment(input: { societyId: string; actor: Actor; complaintId: string; file: File }) {
  needAnyWrite(input.actor);
  const c = await complaintForFiles(input.societyId, input.complaintId, true);
  const a = await addAttachment({ societyId: input.societyId, userId: input.actor.id, entity: "complaint", entityId: c.id, file: input.file });
  await event(db, { societyId: input.societyId, complaintId: c.id, event: "file_added", note: a.fileName, internal: true, actorId: input.actor.id });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.attachment.add", entityType: "complaints", entityId: c.id, metadata: { number: c.complaintNumber, attachmentId: a.id, fileName: a.fileName, sizeBytes: a.sizeBytes } });
  return a;
}

/** The uploader or a complaints.assign holder can remove a file while the complaint is not closed. */
export async function removeComplaintAttachment(input: { societyId: string; actor: Actor; complaintId: string; attachmentId: string }) {
  needAnyWrite(input.actor);
  const c = await complaintForFiles(input.societyId, input.complaintId, true);
  const a = await getAttachment(input.societyId, "complaint", c.id, input.attachmentId);
  if (a.uploadedByUserId !== input.actor.id && !can(input.actor, "complaints.assign")) {
    throw new AuthorizationError("Only the person who uploaded the file or a complaint manager (complaints.assign) can remove it");
  }
  await removeAttachment(input.societyId, "complaint", c.id, a.id);
  await event(db, { societyId: input.societyId, complaintId: c.id, event: "file_removed", note: a.fileName, internal: true, actorId: input.actor.id });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "complaint.attachment.remove", entityType: "complaints", entityId: c.id, metadata: { number: c.complaintNumber, attachmentId: a.id, fileName: a.fileName } });
}
