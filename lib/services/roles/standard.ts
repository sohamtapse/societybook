import { inArray } from "drizzle-orm";
import { permissions, rolePermissions } from "@/db/schema";
import type { DbOrTx } from "@/lib/services/accounting/types";

export const AUDITOR_ROLE_NAME = "Read-only Auditor";

/**
 * The auditor role sees the books, reports and schedules and records audit observations. It has no
 * permission that creates, approves or changes any transaction or master.
 */
export const AUDITOR_PERMISSIONS = [
  "accounting.view",
  "accounting.view_balance_sheet",
  "reports.export",
  "expenses.view",
  "funds.view",
  "maintenance.view_all",
  "flats.view",
  "audit.view",
  "audit.observe",
] as const;

/** Standard Maharashtra society roles, created with every new society. */
export const STANDARD_ROLES = [
  { name: "Society Admin", description: "Full society administrative privileges", isSystemAdmin: true },
  { name: "Chairman", description: "Managing committee chairman with approval authorities", isSystemAdmin: false },
  { name: "Secretary", description: "Society secretary managing operations and communications", isSystemAdmin: false },
  { name: "Treasurer", description: "Managing financial records and accounting approvals", isSystemAdmin: false },
  { name: "Accountant", description: "Day-to-day bookkeeper and invoice clerk", isSystemAdmin: false },
  { name: "Committee Member", description: "Managing committee member with review rights", isSystemAdmin: false },
  {
    name: AUDITOR_ROLE_NAME,
    description: "External / internal auditor: read-only access to books and reports, records audit observations",
    isSystemAdmin: false,
  },
];

/** Gives a newly created auditor role its view-only permissions. */
export async function grantAuditorPermissions(conn: DbOrTx, societyId: string, roleId: string) {
  const perms = await conn
    .select({ id: permissions.id })
    .from(permissions)
    .where(inArray(permissions.code, [...AUDITOR_PERMISSIONS]));
  if (!perms.length) return;
  await conn
    .insert(rolePermissions)
    .values(perms.map((p) => ({ societyId, roleId, permissionId: p.id })))
    .onConflictDoNothing();
}

