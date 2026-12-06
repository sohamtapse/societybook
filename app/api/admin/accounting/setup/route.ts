import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { seedChartOfAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { createFinancialYear, listFinancialYears } from "@/lib/services/accounting/financial-years";
import { db } from "@/db";
import { financialYears } from "@/db/schema";
import { eq } from "drizzle-orm";

const schema = z.object({
  /** Calendar year in which the financial year starts, e.g. 2026 => 2026-27 (April start). */
  startYear: z.number().int().min(1990).max(2200).optional(),
});

/** One-click accounting setup: seeds the default chart of accounts and creates the first financial year. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const body = request.headers.get("content-length") === "0" ? {} : await request.json().catch(() => ({}));
    const { startYear } = schema.parse(body);

    const coa = await seedChartOfAccounts(staff.societyId, staff.id);

    const existing = await db
      .select({ id: financialYears.id })
      .from(financialYears)
      .where(eq(financialYears.societyId, staff.societyId))
      .limit(1);
    let createdYear = null;
    if (existing.length === 0) {
      // Indian FY: Apr–Mar. Before April the running FY started last calendar year.
      const now = new Date();
      const defaultStart = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
      createdYear = await createFinancialYear({
        societyId: staff.societyId,
        startYear: startYear ?? defaultStart,
        makeCurrent: true,
        userId: staff.id,
      });
    }
    return Response.json(
      { success: true, chartOfAccounts: coa, financialYear: createdYear, financialYears: (await listFinancialYears(staff.societyId)).length },
      { status: 201 }
    );
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/setup");
  }
}
