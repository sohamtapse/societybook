import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { journalEntries } from "@/db/schema";
import { requireSocietyStaff } from "@/lib/auth/context";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { reverseJournalEntry } from "@/lib/services/accounting/posting";
import { logSocietyAction } from "@/lib/audit";

const schema = z.object({
  reason: z.string().min(3).max(500),
  reversalDate: isoDate.optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ entryId: string }> }
) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.approve_entry");
    const { entryId } = await params;
    uuid.parse(entryId);
    const body = schema.parse(await request.json());
    const [source] = await db
      .select({ type: journalEntries.sourceType })
      .from(journalEntries)
      .where(and(eq(journalEntries.societyId, staff.societyId), eq(journalEntries.id, entryId)))
      .limit(1);
    if (source?.type === "year_discount") {
      throw new AccountingError("A full-year discount is taken back by reversing the payment that earned it", "USE_PAYMENT_REVERSAL", 409);
    }
    const { entry } = await reverseJournalEntry({
      societyId: staff.societyId,
      entryId,
      reason: body.reason,
      reversalDate: body.reversalDate,
      userId: staff.id,
    });
    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "accounting.journal.reverse",
      entityType: "journal_entries",
      entityId: entryId,
      metadata: { reversalVoucher: entry.voucherNumber, reason: body.reason },
    });
    return Response.json({ success: true, reversal: entry }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/journals/[id]/reverse");
  }
}
