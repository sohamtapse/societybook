import { and, eq, gt, inArray, lte, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { societies, subscriptions } from "@/db/schema";
import { logPlatformAction } from "@/lib/audit";

/**
 * Marks subscriptions whose period has ended as expired and suspends their societies, unless the
 * society has another subscription that is still running. Extending the date on the platform
 * Societies page brings a society back.
 *
 * Runs from `npm run maintenance` (daily) and when the platform Societies page is opened.
 * `onlySocietyIds` limits it to some societies (used by the tests).
 */
export async function reconcileExpiredSubscriptions(onlySocietyIds?: string[]) {
  const now = new Date();
  const suspended = await db.transaction(async (tx) => {
    // The date is checked in the update itself, so a renewal made at the same moment is not lost.
    const expired = await tx
      .update(subscriptions)
      .set({ status: "expired", updatedAt: now })
      .where(
        and(
          eq(subscriptions.status, "active"),
          lte(subscriptions.expiresAt, now),
          onlySocietyIds ? inArray(subscriptions.societyId, onlySocietyIds) : undefined
        )
      )
      .returning({ societyId: subscriptions.societyId });
    if (!expired.length) return [];
    const running = tx
      .select({ id: subscriptions.societyId })
      .from(subscriptions)
      .where(and(eq(subscriptions.status, "active"), gt(subscriptions.expiresAt, now)));
    return tx
      .update(societies)
      .set({ status: "suspended", updatedAt: now })
      .where(
        and(
          inArray(societies.id, [...new Set(expired.map((s) => s.societyId))]),
          eq(societies.status, "active"),
          notInArray(societies.id, running)
        )
      )
      .returning({ id: societies.id, code: societies.code });
  });
  for (const s of suspended) {
    await logPlatformAction({
      societyId: s.id,
      action: "society.suspend_expired",
      entityType: "societies",
      entityId: s.id,
      metadata: { code: s.code, reason: "subscription period ended" },
    });
  }
  return { suspended };
}
