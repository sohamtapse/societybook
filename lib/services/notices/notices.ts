import { and, desc, eq, ilike, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { notices, users } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { AuthorizationError } from "@/lib/auth/context";
import { logSocietyAction } from "@/lib/audit";
import { todayIst } from "@/lib/services/collections/common";
import {
  addAttachment,
  getAttachment,
  listAttachments,
  removeAttachment,
  serveAttachment,
} from "@/lib/services/documents/attachments";
import { notifyFlats, notifyStaff } from "@/lib/services/notifications/notifications";

/**
 * Society notices.
 *
 *  - notices.manage  write drafts, publish, edit, archive, delete drafts, attach files
 *  - notices.view    read all notices in the admin area (manage implies view)
 *
 * Life cycle: draft → published → archived. A draft that was never published can be deleted; a
 * published notice is never deleted, only archived. The audience is fixed once published because
 * notifications have gone out. Residents see published, unarchived, unexpired notices addressed to
 * everyone or to their flat's occupancy (owners / tenants, by an occupancy active today);
 * staff-only notices never reach the portal.
 */

export const AUDIENCES = ["all", "owners", "tenants", "staff"] as const;
export const CATEGORIES = ["general", "meeting", "maintenance", "event", "emergency", "financial"] as const;
export type Audience = (typeof AUDIENCES)[number];
export type NoticeCategory = (typeof CATEGORIES)[number];
export const NOTICE_ANY = ["notices.view", "notices.manage"];

export interface Actor {
  id: string;
  isSystemAdmin?: boolean;
  permissions?: Set<string>;
}
const can = (a: Actor, p: string) => !!a.isSystemAdmin || !!a.permissions?.has(p);
function needManage(a: Actor) {
  if (!can(a, "notices.manage")) throw new AuthorizationError("Missing required permission: notices.manage");
}

type Row = typeof notices.$inferSelect;
export type NoticeState = "draft" | "published" | "archived";
export const stateOf = (n: Pick<Row, "isPublished" | "archivedAt">): NoticeState =>
  n.archivedAt ? "archived" : n.isPublished ? "published" : "draft";

async function getRow(societyId: string, id: string, lock = false, conn: Pick<typeof db, "select"> = db): Promise<Row> {
  const q = conn
    .select()
    .from(notices)
    .where(and(eq(notices.societyId, societyId), eq(notices.id, id)))
    .limit(1);
  const [n] = lock ? await q.for("update") : await q;
  if (!n) throw new AccountingError("Notice not found", "NOT_FOUND", 404);
  return n;
}

function checkExpiry(expiresOn: string | null | undefined) {
  if (expiresOn && expiresOn < todayIst()) {
    throw new AccountingError("The expiry date is in the past", "INVALID_EXPIRY", 422);
  }
}

/** SQL condition: the flat has an occupancy of one of the types that is active today. */
function occupancyMatch(flatIdSql: SQL, types: string[]) {
  const today = todayIst();
  return sql`EXISTS (SELECT 1 FROM flat_occupancies o
    WHERE o.society_id = ${notices.societyId} AND o.flat_id = ${flatIdSql}
      AND o.occupancy_type IN ${types}
      AND o.start_date <= ${today} AND (o.end_date IS NULL OR o.end_date >= ${today}))`;
}
const OWNER_TYPES = ["primary_owner", "co_owner"];
const TENANT_TYPES = ["tenant"];

/** Flats that a notice for this audience reaches (residents only; "staff" reaches no flat). */
async function flatsForAudience(societyId: string, audience: Audience): Promise<string[]> {
  if (audience === "staff") return [];
  const today = todayIst();
  const types = audience === "owners" ? OWNER_TYPES : audience === "tenants" ? TENANT_TYPES : null;
  const res = types
    ? await db.execute(sql`
        SELECT DISTINCT o.flat_id AS id FROM flat_occupancies o
        WHERE o.society_id = ${societyId} AND o.occupancy_type IN ${types}
          AND o.start_date <= ${today} AND (o.end_date IS NULL OR o.end_date >= ${today})`)
    : await db.execute(sql`SELECT id FROM flats WHERE society_id = ${societyId}`);
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

async function activeStaff(societyId: string): Promise<string[]> {
  const res = await db.execute(sql`
    SELECT DISTINCT usr.user_id AS id FROM user_society_roles usr
    JOIN users u ON u.id = usr.user_id AND u.status = 'active'
    WHERE usr.society_id = ${societyId} AND usr.is_active`);
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

// ============================================================================ staff side

export interface NoticeFields {
  title: string;
  body: string;
  audience?: Audience;
  category?: NoticeCategory;
  isPinned?: boolean;
  expiresOn?: string | null;
}

export async function createNotice(input: { societyId: string; actor: Actor; data: NoticeFields; publish?: boolean }) {
  needManage(input.actor);
  checkExpiry(input.data.expiresOn);
  const [row] = await db
    .insert(notices)
    .values({
      societyId: input.societyId,
      title: input.data.title.trim(),
      body: input.data.body.trim(),
      audience: input.data.audience ?? "all",
      category: input.data.category ?? "general",
      isPinned: input.data.isPinned ?? false,
      expiresOn: input.data.expiresOn ?? null,
      createdByUserId: input.actor.id,
      updatedByUserId: input.actor.id,
    })
    .returning();
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.create", entityType: "notices", entityId: row.id, metadata: { title: row.title, audience: row.audience } });
  if (input.publish) return (await publishNotice({ societyId: input.societyId, actor: input.actor, noticeId: row.id })).notice;
  return row;
}

export async function updateNotice(input: { societyId: string; actor: Actor; noticeId: string; data: Partial<NoticeFields> }) {
  needManage(input.actor);
  const d = input.data;
  if (d.expiresOn !== undefined) checkExpiry(d.expiresOn);
  const { before, after } = await db.transaction(async (tx) => {
    const n = await getRow(input.societyId, input.noticeId, true, tx);
    const state = stateOf(n);
    if (state === "archived") throw new AccountingError("An archived notice cannot be edited", "NOTICE_ARCHIVED", 409);
    if (state === "published" && d.audience !== undefined && d.audience !== n.audience) {
      throw new AccountingError("The audience of a published notice cannot change; archive it and publish a new one", "AUDIENCE_LOCKED", 409);
    }
    const set: Partial<typeof notices.$inferInsert> = { updatedAt: new Date(), updatedByUserId: input.actor.id };
    if (d.title !== undefined) set.title = d.title.trim();
    if (d.body !== undefined) set.body = d.body.trim();
    if (d.audience !== undefined) set.audience = d.audience;
    if (d.category !== undefined) set.category = d.category;
    if (d.isPinned !== undefined) set.isPinned = d.isPinned;
    if (d.expiresOn !== undefined) set.expiresOn = d.expiresOn;
    const [u] = await tx
      .update(notices)
      .set(set)
      .where(and(eq(notices.societyId, input.societyId), eq(notices.id, n.id)))
      .returning();
    return { before: n, after: u };
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.update", entityType: "notices", entityId: before.id, metadata: { state: stateOf(before), changes: Object.keys(d), titleBefore: before.title } });
  return after;
}

export async function publishNotice(input: { societyId: string; actor: Actor; noticeId: string }) {
  needManage(input.actor);
  const notice = await db.transaction(async (tx) => {
    const n = await getRow(input.societyId, input.noticeId, true, tx);
    if (stateOf(n) !== "draft") throw new AccountingError("Only a draft can be published", "INVALID_STATE", 409);
    checkExpiry(n.expiresOn);
    const now = new Date();
    const [u] = await tx
      .update(notices)
      .set({ isPublished: true, publishedAt: now, publishedByUserId: input.actor.id, updatedAt: now, updatedByUserId: input.actor.id })
      .where(and(eq(notices.societyId, input.societyId), eq(notices.id, n.id)))
      .returning();
    return u;
  });
  const audience = notice.audience as Audience;
  const flatIds = await flatsForAudience(input.societyId, audience);
  const message = {
    type: "notice.published",
    title: `Notice: ${notice.title}`.slice(0, 200),
    body: notice.body.slice(0, 300),
    entityType: "notice",
    entityId: notice.id,
  };
  const residents = flatIds.length ? await notifyFlats(input.societyId, flatIds, message) : 0;
  const staff = await notifyStaff(input.societyId, (await activeStaff(input.societyId)).filter((u) => u !== input.actor.id), message);
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.publish", entityType: "notices", entityId: notice.id, metadata: { title: notice.title, audience, residentAccountsNotified: residents, staffNotified: staff } });
  return { notice, notified: { residentAccounts: residents, staff } };
}

export async function archiveNotice(input: { societyId: string; actor: Actor; noticeId: string }) {
  needManage(input.actor);
  const notice = await db.transaction(async (tx) => {
    const n = await getRow(input.societyId, input.noticeId, true, tx);
    if (stateOf(n) !== "published") throw new AccountingError("Only a published notice can be archived", "INVALID_STATE", 409);
    const now = new Date();
    const [u] = await tx
      .update(notices)
      .set({ archivedAt: now, isPinned: false, updatedAt: now, updatedByUserId: input.actor.id })
      .where(and(eq(notices.societyId, input.societyId), eq(notices.id, n.id)))
      .returning();
    return u;
  });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.archive", entityType: "notices", entityId: notice.id, metadata: { title: notice.title } });
  return notice;
}

/** Only a draft that was never published can be deleted (its files go with it). */
export async function deleteDraftNotice(input: { societyId: string; actor: Actor; noticeId: string }) {
  needManage(input.actor);
  const n = await getRow(input.societyId, input.noticeId);
  if (stateOf(n) !== "draft" || n.publishedAt) {
    throw new AccountingError("Published notices cannot be deleted; archive them instead", "INVALID_STATE", 409);
  }
  for (const a of await listAttachments(input.societyId, "notice", [n.id])) {
    await removeAttachment(input.societyId, "notice", n.id, a.id);
  }
  const deleted = await db
    .delete(notices)
    .where(and(eq(notices.societyId, input.societyId), eq(notices.id, n.id), eq(notices.isPublished, false)))
    .returning({ id: notices.id });
  if (!deleted.length) throw new AccountingError("The notice was published meanwhile", "INVALID_STATE", 409);
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.delete_draft", entityType: "notices", entityId: n.id, metadata: { title: n.title } });
}

export async function listNoticesForStaff(
  societyId: string,
  f: { state?: NoticeState | "all"; q?: string; page?: number; pageSize?: number } = {}
) {
  const pageSize = Math.min(Math.max(f.pageSize ?? 25, 1), 100);
  const page = Math.max(f.page ?? 1, 1);
  const where: Array<SQL | undefined> = [eq(notices.societyId, societyId)];
  if (f.state === "draft") where.push(eq(notices.isPublished, false));
  if (f.state === "published") where.push(and(eq(notices.isPublished, true), isNull(notices.archivedAt)));
  if (f.state === "archived") where.push(isNotNull(notices.archivedAt));
  if (f.q?.trim()) {
    const q = `%${f.q.trim().replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    where.push(or(ilike(notices.title, q), ilike(notices.body, q)));
  }
  const cond = and(...where);
  const rows = await db
    .select({
      id: notices.id,
      title: notices.title,
      audience: notices.audience,
      category: notices.category,
      isPinned: notices.isPinned,
      isPublished: notices.isPublished,
      publishedAt: notices.publishedAt,
      archivedAt: notices.archivedAt,
      expiresOn: notices.expiresOn,
      createdAt: notices.createdAt,
      updatedAt: notices.updatedAt,
    })
    .from(notices)
    .where(cond)
    .orderBy(desc(notices.isPinned), sql`${notices.publishedAt} DESC NULLS FIRST`, desc(notices.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(notices).where(cond);
  const today = todayIst();
  return {
    notices: rows.map((r) => ({ ...r, state: stateOf(r), expired: !!r.expiresOn && r.expiresOn < today })),
    page,
    pageSize,
    total: Number(total),
  };
}

export async function getNoticeForStaff(societyId: string, noticeId: string, actor: Actor) {
  const n = await getRow(societyId, noticeId);
  const files = await listAttachments(societyId, "notice", [n.id]);
  const ids = [...new Set([n.createdByUserId, n.publishedByUserId, n.updatedByUserId].filter((x): x is string => !!x))];
  const who = new Map(
    ids.length
      ? (await db.select({ id: users.id, name: users.fullName }).from(users).where(sql`${users.id} IN ${ids}`)).map((u) => [u.id, u.name])
      : []
  );
  const state = stateOf(n);
  const manage = can(actor, "notices.manage");
  return {
    notice: {
      ...n,
      state,
      expired: !!n.expiresOn && n.expiresOn < todayIst(),
      createdBy: n.createdByUserId ? who.get(n.createdByUserId) ?? null : null,
      publishedBy: n.publishedByUserId ? who.get(n.publishedByUserId) ?? null : null,
      updatedBy: n.updatedByUserId ? who.get(n.updatedByUserId) ?? null : null,
    },
    attachments: files.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes, createdAt: a.createdAt })),
    you: {
      canEdit: manage && state !== "archived",
      canPublish: manage && state === "draft",
      canArchive: manage && state === "published",
      canDelete: manage && state === "draft",
      canAttach: manage && state !== "archived",
    },
  };
}

export async function addNoticeAttachment(input: { societyId: string; actor: Actor; noticeId: string; file: File }) {
  needManage(input.actor);
  const n = await getRow(input.societyId, input.noticeId);
  if (stateOf(n) === "archived") throw new AccountingError("An archived notice cannot be changed", "NOTICE_ARCHIVED", 409);
  const a = await addAttachment({ societyId: input.societyId, userId: input.actor.id, entity: "notice", entityId: n.id, file: input.file });
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.attachment.add", entityType: "notices", entityId: n.id, metadata: { attachmentId: a.id, fileName: a.fileName } });
  return a;
}

export async function removeNoticeAttachment(input: { societyId: string; actor: Actor; noticeId: string; attachmentId: string }) {
  needManage(input.actor);
  const n = await getRow(input.societyId, input.noticeId);
  if (stateOf(n) === "archived") throw new AccountingError("An archived notice cannot be changed", "NOTICE_ARCHIVED", 409);
  const a = await getAttachment(input.societyId, "notice", n.id, input.attachmentId);
  await removeAttachment(input.societyId, "notice", n.id, a.id);
  await logSocietyAction({ societyId: input.societyId, actorType: "staff", actorId: input.actor.id, action: "notice.attachment.remove", entityType: "notices", entityId: n.id, metadata: { attachmentId: a.id, fileName: a.fileName } });
}

export async function serveNoticeAttachmentForStaff(societyId: string, noticeId: string, attachmentId: string) {
  const n = await getRow(societyId, noticeId);
  return serveAttachment(societyId, "notice", n.id, attachmentId);
}

// ============================================================================ resident side

/** Notices visible to a flat today: published, unarchived, unexpired, audience all or matching its occupancy. */
function residentVisible(societyId: string, flatId: string) {
  const today = todayIst();
  return and(
    eq(notices.societyId, societyId),
    eq(notices.isPublished, true),
    isNull(notices.archivedAt),
    or(isNull(notices.expiresOn), sql`${notices.expiresOn} >= ${today}`),
    or(
      eq(notices.audience, "all"),
      and(eq(notices.audience, "owners"), occupancyMatch(sql`${flatId}::uuid`, OWNER_TYPES)),
      and(eq(notices.audience, "tenants"), occupancyMatch(sql`${flatId}::uuid`, TENANT_TYPES))
    )
  );
}

export async function listNoticesForFlat(societyId: string, flatId: string, f: { page?: number; pageSize?: number } = {}) {
  const pageSize = Math.min(Math.max(f.pageSize ?? 20, 1), 50);
  const page = Math.max(f.page ?? 1, 1);
  const cond = residentVisible(societyId, flatId);
  const rows = await db
    .select({
      id: notices.id,
      title: notices.title,
      body: notices.body,
      category: notices.category,
      isPinned: notices.isPinned,
      publishedAt: notices.publishedAt,
      expiresOn: notices.expiresOn,
    })
    .from(notices)
    .where(cond)
    .orderBy(desc(notices.isPinned), desc(notices.publishedAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(notices).where(cond);
  const files = await listAttachments(societyId, "notice", rows.map((r) => r.id));
  return {
    notices: rows.map((r) => ({
      ...r,
      attachments: files.filter((a) => a.entityId === r.id).map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes })),
    })),
    page,
    pageSize,
    total: Number(total),
  };
}

export async function getNoticeForFlat(societyId: string, flatId: string, noticeId: string) {
  const [n] = await db
    .select({
      id: notices.id,
      title: notices.title,
      body: notices.body,
      category: notices.category,
      isPinned: notices.isPinned,
      publishedAt: notices.publishedAt,
      expiresOn: notices.expiresOn,
    })
    .from(notices)
    .where(and(residentVisible(societyId, flatId), eq(notices.id, noticeId)))
    .limit(1);
  if (!n) throw new AccountingError("Notice not found", "NOT_FOUND", 404);
  const files = await listAttachments(societyId, "notice", [n.id]);
  return {
    notice: n,
    attachments: files.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes })),
  };
}

export async function serveNoticeAttachmentForFlat(societyId: string, flatId: string, noticeId: string, attachmentId: string) {
  const { notice } = await getNoticeForFlat(societyId, flatId, noticeId);
  return serveAttachment(societyId, "notice", notice.id, attachmentId);
}
