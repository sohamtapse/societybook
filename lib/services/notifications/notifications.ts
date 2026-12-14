import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { flatPortalAccounts, notifications } from "@/db/schema";

/**
 * In-app notifications.
 *
 * - Staff notifications belong to a user *in one society* (a user who works for two societies
 *   sees each society's notifications only while signed in to it).
 * - Resident notifications belong to a flat's portal account.
 * - Sending is best-effort: it runs after the action has committed and never makes the action fail.
 * - Email / SMS / push delivery is not part of this milestone (no provider is configured).
 */

export interface NotificationInput {
  type: string;
  title: string;
  body?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

export type Recipient =
  | { kind: "staff"; societyId: string; userId: string }
  | { kind: "resident"; societyId: string; accountId: string };

const clean = (n: NotificationInput) => ({
  type: n.type.slice(0, 64),
  title: n.title.slice(0, 255),
  body: n.body ? n.body.slice(0, 2000) : null,
  entityType: n.entityType?.slice(0, 64) ?? null,
  entityId: n.entityId ?? null,
});

/** Notifies staff users of one society. Only users with an active membership there receive it. */
export async function notifyStaff(societyId: string, userIds: Array<string | null | undefined>, n: NotificationInput) {
  const ids = [...new Set(userIds.filter((u): u is string => !!u))];
  if (!ids.length) return 0;
  try {
    const res = await db.execute(sql`
      INSERT INTO notifications (society_id, recipient_type, user_id, type, title, body, entity_type, entity_id)
      SELECT DISTINCT ${societyId}::uuid, 'staff', usr.user_id, ${clean(n).type}, ${clean(n).title}, ${clean(n).body},
             ${clean(n).entityType}, ${clean(n).entityId}::uuid
      FROM user_society_roles usr
      JOIN users u ON u.id = usr.user_id AND u.status = 'active'
      WHERE usr.society_id = ${societyId} AND usr.is_active AND usr.user_id IN ${ids}`);
    return res.rowCount ?? 0;
  } catch (e) {
    console.error("notifyStaff failed:", e);
    return 0;
  }
}

/** Notifies the active portal accounts of the given flats (of one society). */
export async function notifyFlats(societyId: string, flatIds: Array<string | null | undefined>, n: NotificationInput) {
  const ids = [...new Set(flatIds.filter((f): f is string => !!f))];
  if (!ids.length) return 0;
  try {
    const res = await db.execute(sql`
      INSERT INTO notifications (society_id, recipient_type, portal_account_id, type, title, body, entity_type, entity_id)
      SELECT ${societyId}::uuid, 'resident', a.id, ${clean(n).type}, ${clean(n).title}, ${clean(n).body},
             ${clean(n).entityType}, ${clean(n).entityId}::uuid
      FROM flat_portal_accounts a
      WHERE a.society_id = ${societyId} AND a.status = 'active' AND a.flat_id IN ${ids}`);
    return res.rowCount ?? 0;
  } catch (e) {
    console.error("notifyFlats failed:", e);
    return 0;
  }
}

function recipientWhere(r: Recipient) {
  return r.kind === "staff"
    ? and(eq(notifications.societyId, r.societyId), eq(notifications.userId, r.userId))
    : and(eq(notifications.societyId, r.societyId), eq(notifications.portalAccountId, r.accountId));
}

export async function listNotifications(
  r: Recipient,
  opts: { unreadOnly?: boolean; limit?: number; before?: string } = {}
) {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const where = and(
    recipientWhere(r),
    opts.unreadOnly ? isNull(notifications.readAt) : undefined,
    opts.before ? lt(notifications.createdAt, new Date(opts.before)) : undefined
  );
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      title: notifications.title,
      body: notifications.body,
      entityType: notifications.entityType,
      entityId: notifications.entityId,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(recipientWhere(r), isNull(notifications.readAt)))) as Array<{ n: number }>;
  return {
    notifications: rows.slice(0, limit),
    unreadCount: Number(n),
    nextBefore: rows.length > limit ? rows[limit - 1].createdAt : null,
  };
}

/** Marks the recipient's own notifications read (the given ids, or all). Others' ids are ignored. */
export async function markNotificationsRead(r: Recipient, ids: string[] | "all") {
  if (ids !== "all" && !ids.length) return 0;
  const res = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(recipientWhere(r), isNull(notifications.readAt), ids === "all" ? undefined : inArray(notifications.id, ids)))
    .returning({ id: notifications.id });
  return res.length;
}

/** Portal account of a flat (for tests and resident lookups). */
export async function portalAccountOfFlat(societyId: string, flatId: string) {
  const [a] = await db
    .select({ id: flatPortalAccounts.id })
    .from(flatPortalAccounts)
    .where(and(eq(flatPortalAccounts.societyId, societyId), eq(flatPortalAccounts.flatId, flatId)))
    .limit(1);
  return a?.id ?? null;
}
