import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { journalEntries } from "@/db/schema";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { postOpeningBalances } from "@/lib/services/accounting/opening-balances";

const amountRow = <K extends string>(key: K) =>
  z.object({ [key]: uuid, amount: moneyInput } as Record<K, typeof uuid> & { amount: typeof moneyInput });

const schema = z.object({
  financialYearId: uuid,
  autoBalance: z.boolean().optional(),
  lines: z
    .array(
      z.object({
        accountId: uuid,
        debit: moneyInput.optional(),
        credit: moneyInput.optional(),
        flatId: uuid.optional(),
        vendorId: uuid.optional(),
        fundId: uuid.optional(),
        narration: z.string().max(500).optional(),
      })
    )
    .max(500)
    .optional(),
  flatDues: z.array(amountRow("flatId")).max(2000).optional(),
  flatAdvances: z.array(amountRow("flatId")).max(2000).optional(),
  vendorPayables: z.array(amountRow("vendorId")).max(2000).optional(),
  fundBalances: z.array(amountRow("fundId")).max(200).optional(),
});

const asStr = (v: string | number) => String(v);

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const fyId = uuid.parse(request.nextUrl.searchParams.get("financialYearId"));
    const entries = await db
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.societyId, staff.societyId),
          eq(journalEntries.sourceType, "opening_balance"),
          eq(journalEntries.sourceId, fyId)
        )
      );
    return Response.json({ entries });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/opening-balances");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const b = schema.parse(await request.json());
    const result = await postOpeningBalances({
      societyId: staff.societyId,
      userId: staff.id,
      financialYearId: b.financialYearId,
      autoBalance: b.autoBalance,
      lines: b.lines?.map((l) => ({
        ...l,
        debit: l.debit === undefined ? undefined : asStr(l.debit),
        credit: l.credit === undefined ? undefined : asStr(l.credit),
      })),
      flatDues: b.flatDues?.map((r) => ({ flatId: r.flatId as string, amount: asStr(r.amount) })),
      flatAdvances: b.flatAdvances?.map((r) => ({ flatId: r.flatId as string, amount: asStr(r.amount) })),
      vendorPayables: b.vendorPayables?.map((r) => ({ vendorId: r.vendorId as string, amount: asStr(r.amount) })),
      fundBalances: b.fundBalances?.map((r) => ({ fundId: r.fundId as string, amount: asStr(r.amount) })),
    });
    return Response.json(
      { success: true, entry: result.entry, adjustment: result.adjustment },
      { status: 201 }
    );
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/opening-balances");
  }
}
