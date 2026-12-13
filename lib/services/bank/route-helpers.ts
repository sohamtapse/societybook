import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { AuthorizationError, requireSocietyStaff } from "@/lib/auth/context";

/** Read-only bank reconciliation views: reconcilers, approvers and auditors (audit.view). */
export const BANK_VIEW = ["bank.reconcile", "bank.reconcile_approve", "audit.view"] as const;

type Staff = Awaited<ReturnType<typeof requireSocietyStaff>>;

/** Society staff holding at least one of the permissions. */
export async function requireAnyPermission(perms: readonly string[]): Promise<Staff> {
  const staff = await requireSocietyStaff();
  if (!staff.isSystemAdmin && !perms.some((p) => staff.permissions?.has(p))) {
    throw new AuthorizationError(`Missing required permission: one of ${perms.join(", ")}`);
  }
  return staff;
}

/** Society staff holding every one of the permissions. */
export async function requireAllPermissions(perms: readonly string[]): Promise<Staff> {
  const staff = await requireSocietyStaff();
  const missing = perms.filter((p) => !staff.isSystemAdmin && !staff.permissions?.has(p));
  if (missing.length) throw new AuthorizationError(`Missing required permission: ${missing.join(", ")}`);
  return staff;
}

export async function staffName(userId: string) {
  const res = await db.execute(sql`SELECT full_name FROM users WHERE id = ${userId}`);
  return ((res.rows[0] as { full_name?: string } | undefined)?.full_name ?? null) as string | null;
}

export const reasonBody = z.object({ reason: z.string().trim().min(3).max(1000) });
export const moneyString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .pipe(z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, "Must be an amount with at most 2 decimals"));
export const formatParam = z.enum(["json", "csv", "xlsx", "pdf"]).default("json");
