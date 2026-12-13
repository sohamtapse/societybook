import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  attachments,
  auditObservationEvents,
  auditObservations,
  auditSessions,
  financialYears,
  journalEntries,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { logSocietyAction } from "@/lib/audit";
import { AuthorizationError } from "@/lib/auth/context";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";

/**
 * Audit module: audit sessions (one audit of one financial year), the auditor's observations,
 * the society's rectification responses and the auditor's verification. Every change to an
 * observation is written to its append-only history (audit_observation_events).
 *
 * Who does what:
 *   audit.view    – see everything in the module
 *   audit.manage  – create / edit / close / reopen audits, upload audit documents
 *   audit.observe – the auditor: raise and edit observations, verify rectifications, submit the audit.
 *                   When an audit names a registered auditor, only that user can act as its auditor.
 *   audit.rectify – respond to an observation with what was done to rectify it
 */

export interface Actor {
  id: string;
  isSystemAdmin?: boolean;
  permissions?: Set<string>;
}

export const AUDIT_TYPES = ["statutory", "internal", "concurrent", "special"] as const;
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;

export function can(actor: Actor, perm: string) {
  return !!actor.isSystemAdmin || !!actor.permissions?.has(perm);
}
function need(actor: Actor, perm: string) {
  if (!can(actor, perm)) throw new AuthorizationError(`Missing required permission: ${perm}`);
}

type Session = typeof auditSessions.$inferSelect;

/** Acting as this audit's auditor: audit.observe, and the named auditor when one is assigned. */
export function assertAuditor(session: Session, actor: Actor) {
  need(actor, "audit.observe");
  if (session.auditorUserId && session.auditorUserId !== actor.id) {
    throw new AuthorizationError("Only the auditor assigned to this audit can do this");
  }
}
export function isAuditorOf(session: Session, actor: Actor) {
  return can(actor, "audit.observe") && (!session.auditorUserId || session.auditorUserId === actor.id);
}

export async function getSession(conn: DbOrTx, societyId: string, sessionId: string, forUpdate = false) {
  const q = conn
    .select()
    .from(auditSessions)
    .where(and(eq(auditSessions.societyId, societyId), eq(auditSessions.id, sessionId)))
    .limit(1);
  const [s] = forUpdate ? await q.for("update") : await q;
  if (!s) throw new AccountingError("Audit not found", "NOT_FOUND", 404);
  return s;
}

async function getObservation(conn: DbOrTx, societyId: string, observationId: string, forUpdate = false) {
  const q = conn
    .select()
    .from(auditObservations)
    .where(and(eq(auditObservations.societyId, societyId), eq(auditObservations.id, observationId)))
    .limit(1);
  const [o] = forUpdate ? await q.for("update") : await q;
  if (!o) throw new AccountingError("Observation not found", "NOT_FOUND", 404);
  return o;
}

/** Staff of THIS society who can act as auditors (hold audit.observe through an active role). */
export async function listAuditorCandidates(societyId: string) {
  const res = await db.execute(sql`
    SELECT DISTINCT u.id, u.full_name
    FROM user_society_roles usr
    JOIN users u ON u.id = usr.user_id
    JOIN society_roles r ON r.society_id = usr.society_id AND r.id = usr.role_id
    LEFT JOIN role_permissions rp ON rp.society_id = r.society_id AND rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE usr.society_id = ${societyId} AND usr.is_active AND u.status = 'active'
      AND (r.is_system_admin OR p.code = 'audit.observe')
    ORDER BY u.full_name`);
  return (res.rows as Array<{ id: string; full_name: string }>).map((r) => ({ id: r.id, name: r.full_name }));
}

async function assertAuditorCandidate(societyId: string, userId: string) {
  const ok = (await listAuditorCandidates(societyId)).some((c) => c.id === userId);
  if (!ok) {
    throw new AccountingError(
      "The auditor must be an active staff member of this society with the audit.observe permission",
      "INVALID_AUDITOR",
      422
    );
  }
}

async function assertFinancialYear(conn: DbOrTx, societyId: string, financialYearId: string) {
  const [fy] = await conn
    .select({ id: financialYears.id, label: financialYears.label })
    .from(financialYears)
    .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, financialYearId)))
    .limit(1);
  if (!fy) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
  return fy;
}

async function assertJournalEntry(conn: DbOrTx, societyId: string, entryId: string) {
  const [je] = await conn
    .select({ id: journalEntries.id, voucherNumber: journalEntries.voucherNumber })
    .from(journalEntries)
    .where(and(eq(journalEntries.societyId, societyId), eq(journalEntries.id, entryId)))
    .limit(1);
  if (!je) throw new AccountingError("Voucher not found", "NOT_FOUND", 404);
  return je;
}

function assertDate(v: string | null | undefined, name: string) {
  if (v && !isValidIsoDate(v)) throw new AccountingError(`${name} must be YYYY-MM-DD`, "INVALID_DATE", 400);
}

async function addEvent(
  tx: DbTx,
  o: { societyId: string; observationId: string; event: string; from?: string | null; to?: string | null; note?: string | null; actorId: string }
) {
  await tx.insert(auditObservationEvents).values({
    societyId: o.societyId,
    observationId: o.observationId,
    event: o.event,
    fromStatus: o.from ?? null,
    toStatus: o.to ?? null,
    note: o.note ? o.note.slice(0, 4000) : null,
    actorUserId: o.actorId,
  });
}

// ============================================================================ sessions

export interface SessionFields {
  financialYearId: string;
  auditType: (typeof AUDIT_TYPES)[number];
  title?: string | null;
  scope?: string | null;
  auditorName: string;
  auditorFirm?: string | null;
  auditorUserId?: string | null;
}

export async function createAuditSession(input: SessionFields & { societyId: string; actor: Actor }) {
  need(input.actor, "audit.manage");
  const fy = await assertFinancialYear(db, input.societyId, input.financialYearId);
  if (input.auditorUserId) await assertAuditorCandidate(input.societyId, input.auditorUserId);
  const [s] = await db
    .insert(auditSessions)
    .values({
      societyId: input.societyId,
      financialYearId: fy.id,
      auditType: input.auditType,
      title: input.title?.trim() || `${input.auditType[0].toUpperCase()}${input.auditType.slice(1)} audit ${fy.label}`,
      scope: input.scope?.trim() || null,
      auditorName: input.auditorName.trim(),
      auditorFirm: input.auditorFirm?.trim() || null,
      auditorUserId: input.auditorUserId ?? null,
      createdByUserId: input.actor.id,
      status: "in_progress",
    })
    .returning();
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.session.create",
    entityType: "audit_sessions",
    entityId: s.id,
    metadata: { financialYear: fy.label, auditType: s.auditType, auditorName: s.auditorName },
  });
  return s;
}

export async function updateAuditSession(input: {
  societyId: string;
  actor: Actor;
  sessionId: string;
  fields: Partial<Omit<SessionFields, "financialYearId">>;
}) {
  need(input.actor, "audit.manage");
  const f = input.fields;
  if (f.auditorUserId) await assertAuditorCandidate(input.societyId, f.auditorUserId);
  const updated = await db.transaction(async (tx) => {
    const s = await getSession(tx, input.societyId, input.sessionId, true);
    if (s.status === "closed") throw new AccountingError("A closed audit cannot be changed", "AUDIT_CLOSED", 409);
    const [u] = await tx
      .update(auditSessions)
      .set({
        ...(f.auditType ? { auditType: f.auditType } : {}),
        ...(f.title !== undefined ? { title: f.title?.trim() || s.title } : {}),
        ...(f.scope !== undefined ? { scope: f.scope?.trim() || null } : {}),
        ...(f.auditorName ? { auditorName: f.auditorName.trim() } : {}),
        ...(f.auditorFirm !== undefined ? { auditorFirm: f.auditorFirm?.trim() || null } : {}),
        ...(f.auditorUserId !== undefined ? { auditorUserId: f.auditorUserId } : {}),
      })
      .where(and(eq(auditSessions.societyId, input.societyId), eq(auditSessions.id, s.id)))
      .returning();
    return u;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.session.update",
    entityType: "audit_sessions",
    entityId: updated.id,
    metadata: { fields: Object.keys(f) },
  });
  return updated;
}

/**
 * submit (auditor): in_progress → submitted, once the auditor has finished.
 * close (audit.manage): submitted → closed; the audit and its documents are then frozen.
 * reopen (audit.manage, reason required): submitted / closed → in_progress.
 */
export async function changeSessionStatus(input: {
  societyId: string;
  actor: Actor;
  sessionId: string;
  action: "submit" | "close" | "reopen";
  reason?: string | null;
}) {
  const updated = await db.transaction(async (tx) => {
    const s = await getSession(tx, input.societyId, input.sessionId, true);
    const now = new Date();
    let set: Partial<typeof auditSessions.$inferInsert>;
    if (input.action === "submit") {
      assertAuditor(s, input.actor);
      if (s.status !== "in_progress") throw new AccountingError("Only an audit in progress can be submitted", "INVALID_STATE", 409);
      set = { status: "submitted", submittedAt: now };
    } else if (input.action === "close") {
      need(input.actor, "audit.manage");
      if (s.status !== "submitted") throw new AccountingError("Only a submitted audit can be closed", "INVALID_STATE", 409);
      set = { status: "closed", completedAt: now };
    } else {
      need(input.actor, "audit.manage");
      const reason = input.reason?.trim() ?? "";
      if (reason.length < 3) throw new AccountingError("A reason is required to reopen an audit", "REASON_REQUIRED", 400);
      if (s.status === "in_progress") throw new AccountingError("The audit is already in progress", "INVALID_STATE", 409);
      set = { status: "in_progress", reopenedAt: now, reopenReason: reason.slice(0, 1000), completedAt: null };
    }
    const [u] = await tx
      .update(auditSessions)
      .set(set)
      .where(and(eq(auditSessions.societyId, input.societyId), eq(auditSessions.id, s.id)))
      .returning();
    return { before: s.status, after: u };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: `audit.session.${input.action}`,
    entityType: "audit_sessions",
    entityId: input.sessionId,
    metadata: { from: updated.before, to: updated.after.status, ...(input.reason ? { reason: input.reason.trim() } : {}) },
  });
  return updated.after;
}

async function names(ids: Array<string | null | undefined>) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map<string, string>();
  const res = await db.execute(sql`SELECT id, full_name FROM users WHERE id IN (${sql.join(uniq.map((i) => sql`${i}`), sql`, `)})`);
  return new Map((res.rows as Array<{ id: string; full_name: string }>).map((r) => [r.id, r.full_name]));
}

export async function listAuditSessions(societyId: string, filter: { financialYearId?: string } = {}) {
  const res = await db.execute(sql`
    SELECT s.id, s.financial_year_id, fy.label AS fy_label, s.audit_type, s.title, s.auditor_name, s.auditor_firm,
           s.auditor_user_id, s.status, s.started_at, s.submitted_at, s.completed_at,
           COUNT(o.id)::int AS observations,
           COUNT(o.id) FILTER (WHERE o.rectification_status = 'open')::int AS open,
           COUNT(o.id) FILTER (WHERE o.rectification_status = 'in_review')::int AS in_review,
           COUNT(o.id) FILTER (WHERE o.rectification_status = 'rectified')::int AS rectified
    FROM audit_sessions s
    JOIN financial_years fy ON fy.society_id = s.society_id AND fy.id = s.financial_year_id
    LEFT JOIN audit_observations o ON o.society_id = s.society_id AND o.audit_session_id = s.id
    WHERE s.society_id = ${societyId} ${filter.financialYearId ? sql`AND s.financial_year_id = ${filter.financialYearId}` : sql``}
    GROUP BY s.id, fy.label, fy.start_date
    ORDER BY fy.start_date DESC, s.started_at DESC`);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    financialYearId: String(r.financial_year_id),
    financialYear: String(r.fy_label),
    auditType: String(r.audit_type),
    title: (r.title as string | null) ?? null,
    auditorName: String(r.auditor_name),
    auditorFirm: (r.auditor_firm as string | null) ?? null,
    auditorUserId: (r.auditor_user_id as string | null) ?? null,
    status: String(r.status),
    startedAt: r.started_at,
    submittedAt: r.submitted_at ?? null,
    completedAt: r.completed_at ?? null,
    counts: {
      total: Number(r.observations),
      open: Number(r.open),
      inReview: Number(r.in_review),
      rectified: Number(r.rectified),
    },
  }));
}

/** One audit with its observations and documents. `actor` decides the "you can …" flags. */
export async function getAuditSessionDetail(societyId: string, sessionId: string, actor: Actor) {
  const s = await getSession(db, societyId, sessionId);
  const fy = await assertFinancialYear(db, societyId, s.financialYearId);
  const obs = await db
    .select({ o: auditObservations, voucherNumber: journalEntries.voucherNumber })
    .from(auditObservations)
    .leftJoin(
      journalEntries,
      and(eq(journalEntries.societyId, auditObservations.societyId), eq(journalEntries.id, auditObservations.journalEntryId))
    )
    .where(and(eq(auditObservations.societyId, societyId), eq(auditObservations.auditSessionId, s.id)))
    .orderBy(asc(auditObservations.observationNumber));
  const obsIds = obs.map((r) => r.o.id);
  const docs = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.societyId, societyId),
        obsIds.length
          ? sql`((${attachments.entityType} = 'audit_session' AND ${attachments.entityId} = ${s.id}) OR (${attachments.entityType} = 'audit_observation' AND ${inArray(attachments.entityId, obsIds)}))`
          : and(eq(attachments.entityType, "audit_session"), eq(attachments.entityId, s.id))
      )
    )
    .orderBy(desc(attachments.createdAt));
  const who = await names([
    s.auditorUserId,
    s.createdByUserId,
    ...obs.flatMap((r) => [r.o.raisedByUserId, r.o.respondedByUserId, r.o.verifiedByUserId]),
    ...docs.map((d) => d.uploadedByUserId),
  ]);
  const auditor = isAuditorOf(s, actor);
  const open = s.status !== "closed";
  const doc = (d: (typeof docs)[number]) => ({
    id: d.id,
    fileName: d.fileName,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    category: d.category,
    uploadedBy: d.uploadedByUserId ? who.get(d.uploadedByUserId) ?? null : null,
    createdAt: d.createdAt,
    canDelete: open && (d.uploadedByUserId === actor.id || can(actor, "audit.manage")),
  });
  return {
    session: {
      ...s,
      financialYear: fy.label,
      auditorUser: s.auditorUserId ? who.get(s.auditorUserId) ?? null : null,
      createdBy: s.createdByUserId ? who.get(s.createdByUserId) ?? null : null,
    },
    observations: obs.map(({ o, voucherNumber }) => ({
      ...o,
      voucherNumber: voucherNumber ?? null,
      raisedBy: o.raisedByUserId ? who.get(o.raisedByUserId) ?? null : null,
      respondedBy: o.respondedByUserId ? who.get(o.respondedByUserId) ?? null : null,
      verifiedBy: o.verifiedByUserId ? who.get(o.verifiedByUserId) ?? null : null,
      documents: docs.filter((d) => d.entityType === "audit_observation" && d.entityId === o.id).map(doc),
    })),
    documents: docs.filter((d) => d.entityType === "audit_session").map(doc),
    you: {
      isAuditor: auditor,
      canManage: can(actor, "audit.manage"),
      canRectify: can(actor, "audit.rectify"),
      canObserve: auditor && s.status === "in_progress",
    },
  };
}

// ============================================================================ observations

export interface ObservationFields {
  title: string;
  description: string;
  severity: (typeof SEVERITIES)[number];
  category?: string | null;
  referenceText?: string | null;
  journalEntryId?: string | null;
  dueDate?: string | null;
}

export async function createObservation(input: ObservationFields & { societyId: string; actor: Actor; sessionId: string }) {
  assertDate(input.dueDate, "dueDate");
  if (input.journalEntryId) await assertJournalEntry(db, input.societyId, input.journalEntryId);
  const created = await db.transaction(async (tx) => {
    const s = await getSession(tx, input.societyId, input.sessionId, true);
    assertAuditor(s, input.actor);
    if (s.status !== "in_progress") throw new AccountingError("Observations can be raised only while the audit is in progress", "INVALID_STATE", 409);
    const number = s.nextObservationNumber;
    await tx
      .update(auditSessions)
      .set({ nextObservationNumber: number + 1 })
      .where(and(eq(auditSessions.societyId, input.societyId), eq(auditSessions.id, s.id)));
    const [o] = await tx
      .insert(auditObservations)
      .values({
        societyId: input.societyId,
        auditSessionId: s.id,
        observationNumber: number,
        title: input.title.trim(),
        description: input.description.trim(),
        severity: input.severity,
        category: input.category?.trim() || null,
        referenceText: input.referenceText?.trim() || null,
        journalEntryId: input.journalEntryId ?? null,
        dueDate: input.dueDate ?? null,
        raisedByUserId: input.actor.id,
        rectificationStatus: "open",
      })
      .returning();
    await addEvent(tx, { societyId: input.societyId, observationId: o.id, event: "raised", to: "open", actorId: input.actor.id });
    return o;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.observation.raise",
    entityType: "audit_observations",
    entityId: created.id,
    metadata: { sessionId: input.sessionId, number: created.observationNumber, severity: created.severity },
  });
  return created;
}

/** The auditor edits an observation that is still open, while the audit is in progress. */
export async function updateObservation(input: {
  societyId: string;
  actor: Actor;
  observationId: string;
  fields: Partial<ObservationFields>;
}) {
  const f = input.fields;
  assertDate(f.dueDate, "dueDate");
  if (f.journalEntryId) await assertJournalEntry(db, input.societyId, f.journalEntryId);
  const updated = await db.transaction(async (tx) => {
    const o = await getObservation(tx, input.societyId, input.observationId, true);
    const s = await getSession(tx, input.societyId, o.auditSessionId);
    assertAuditor(s, input.actor);
    if (s.status !== "in_progress") throw new AccountingError("The audit is not in progress", "INVALID_STATE", 409);
    if (o.rectificationStatus !== "open") throw new AccountingError("Only an open observation can be edited", "INVALID_STATE", 409);
    const [u] = await tx
      .update(auditObservations)
      .set({
        ...(f.title ? { title: f.title.trim() } : {}),
        ...(f.description ? { description: f.description.trim() } : {}),
        ...(f.severity ? { severity: f.severity } : {}),
        ...(f.category !== undefined ? { category: f.category?.trim() || null } : {}),
        ...(f.referenceText !== undefined ? { referenceText: f.referenceText?.trim() || null } : {}),
        ...(f.journalEntryId !== undefined ? { journalEntryId: f.journalEntryId } : {}),
        ...(f.dueDate !== undefined ? { dueDate: f.dueDate } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(auditObservations.societyId, input.societyId), eq(auditObservations.id, o.id)))
      .returning();
    await addEvent(tx, {
      societyId: input.societyId,
      observationId: o.id,
      event: "edited",
      note: `Changed: ${Object.keys(f).join(", ")}`,
      actorId: input.actor.id,
    });
    return u;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.observation.edit",
    entityType: "audit_observations",
    entityId: updated.id,
    metadata: { fields: Object.keys(f) },
  });
  return updated;
}

/** The society answers an open observation with what it did: open → in_review. */
export async function respondToObservation(input: {
  societyId: string;
  actor: Actor;
  observationId: string;
  response: string;
}) {
  need(input.actor, "audit.rectify");
  const response = input.response?.trim() ?? "";
  if (response.length < 3) throw new AccountingError("Describe the rectification", "RESPONSE_REQUIRED", 400);
  const updated = await db.transaction(async (tx) => {
    const o = await getObservation(tx, input.societyId, input.observationId, true);
    const s = await getSession(tx, input.societyId, o.auditSessionId);
    if (s.status === "closed") throw new AccountingError("The audit is closed", "AUDIT_CLOSED", 409);
    if (o.rectificationStatus !== "open") {
      throw new AccountingError("Only an open observation can be answered", "INVALID_STATE", 409);
    }
    const [u] = await tx
      .update(auditObservations)
      .set({
        rectificationStatus: "in_review",
        rectificationNotes: response.slice(0, 8000),
        respondedByUserId: input.actor.id,
        respondedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(auditObservations.societyId, input.societyId), eq(auditObservations.id, o.id)))
      .returning();
    await addEvent(tx, {
      societyId: input.societyId,
      observationId: o.id,
      event: "responded",
      from: "open",
      to: "in_review",
      note: response,
      actorId: input.actor.id,
    });
    return u;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.observation.respond",
    entityType: "audit_observations",
    entityId: updated.id,
  });
  return updated;
}

/** The auditor accepts the rectification (→ rectified) or returns it with remarks (→ open). */
export async function verifyObservation(input: {
  societyId: string;
  actor: Actor;
  observationId: string;
  decision: "accept" | "return";
  remarks?: string | null;
}) {
  const remarks = input.remarks?.trim() ?? "";
  if (input.decision === "return" && remarks.length < 3) {
    throw new AccountingError("Say why the rectification is not accepted", "REMARKS_REQUIRED", 400);
  }
  const updated = await db.transaction(async (tx) => {
    const o = await getObservation(tx, input.societyId, input.observationId, true);
    const s = await getSession(tx, input.societyId, o.auditSessionId);
    assertAuditor(s, input.actor);
    if (s.status === "closed") throw new AccountingError("The audit is closed", "AUDIT_CLOSED", 409);
    if (o.rectificationStatus !== "in_review") {
      throw new AccountingError("Only an observation awaiting review can be verified", "INVALID_STATE", 409);
    }
    const to = input.decision === "accept" ? "rectified" : "open";
    const [u] = await tx
      .update(auditObservations)
      .set({
        rectificationStatus: to,
        auditorRemarks: remarks ? remarks.slice(0, 8000) : o.auditorRemarks,
        verifiedByUserId: input.decision === "accept" ? input.actor.id : null,
        verifiedAt: input.decision === "accept" ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(and(eq(auditObservations.societyId, input.societyId), eq(auditObservations.id, o.id)))
      .returning();
    await addEvent(tx, {
      societyId: input.societyId,
      observationId: o.id,
      event: input.decision === "accept" ? "accepted" : "returned",
      from: "in_review",
      to,
      note: remarks || null,
      actorId: input.actor.id,
    });
    return u;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: `audit.observation.${input.decision === "accept" ? "accept" : "return"}`,
    entityType: "audit_observations",
    entityId: updated.id,
  });
  return updated;
}

export async function observationHistory(societyId: string, observationId: string) {
  const o = await getObservation(db, societyId, observationId);
  const events = await db
    .select()
    .from(auditObservationEvents)
    .where(and(eq(auditObservationEvents.societyId, societyId), eq(auditObservationEvents.observationId, o.id)))
    .orderBy(asc(auditObservationEvents.createdAt));
  const who = await names(events.map((e) => e.actorUserId));
  return {
    observation: o,
    events: events.map((e) => ({
      id: e.id,
      event: e.event,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      actor: e.actorUserId ? who.get(e.actorUserId) ?? null : null,
      createdAt: e.createdAt,
    })),
  };
}

/** Observations of a society (optionally one audit / year / status), for the observations report. */
export async function observationsReport(params: { societyId: string; financialYearId?: string; sessionId?: string; status?: string }) {
  const res = await db.execute(sql`
    SELECT o.id, o.observation_number, o.title, o.description, o.severity, o.category, o.reference_text,
           o.rectification_status, o.rectification_notes, o.auditor_remarks, o.due_date::text AS due_date,
           o.created_at, o.responded_at, o.verified_at,
           s.id AS session_id, s.title AS session_title, s.audit_type, s.auditor_name, s.status AS session_status,
           fy.label AS fy_label, je.voucher_number
    FROM audit_observations o
    JOIN audit_sessions s ON s.society_id = o.society_id AND s.id = o.audit_session_id
    JOIN financial_years fy ON fy.society_id = s.society_id AND fy.id = s.financial_year_id
    LEFT JOIN journal_entries je ON je.society_id = o.society_id AND je.id = o.journal_entry_id
    WHERE o.society_id = ${params.societyId}
      ${params.financialYearId ? sql`AND s.financial_year_id = ${params.financialYearId}` : sql``}
      ${params.sessionId ? sql`AND s.id = ${params.sessionId}` : sql``}
      ${params.status ? sql`AND o.rectification_status = ${params.status}` : sql``}
    ORDER BY fy.start_date DESC, s.started_at, o.observation_number`);
  const rows = (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    number: Number(r.observation_number),
    title: String(r.title),
    description: String(r.description),
    severity: String(r.severity),
    category: (r.category as string | null) ?? null,
    reference: (r.reference_text as string | null) ?? (r.voucher_number as string | null) ?? null,
    voucherNumber: (r.voucher_number as string | null) ?? null,
    status: String(r.rectification_status),
    rectification: (r.rectification_notes as string | null) ?? null,
    auditorRemarks: (r.auditor_remarks as string | null) ?? null,
    dueDate: (r.due_date as string | null) ?? null,
    raisedAt: r.created_at,
    sessionId: String(r.session_id),
    session: (r.session_title as string | null) ?? String(r.audit_type),
    auditorName: String(r.auditor_name),
    sessionStatus: String(r.session_status),
    financialYear: String(r.fy_label),
  }));
  const count = (st: string) => rows.filter((r) => r.status === st).length;
  return {
    rows,
    summary: {
      total: rows.length,
      open: count("open"),
      inReview: count("in_review"),
      rectified: count("rectified"),
      highOrCritical: rows.filter((r) => (r.severity === "high" || r.severity === "critical") && r.status !== "rectified").length,
    },
  };
}

/** Any audit role may open the module; each action checks its own permission. */
export const AUDIT_ANY = ["audit.view", "audit.manage", "audit.observe", "audit.rectify"] as const;
