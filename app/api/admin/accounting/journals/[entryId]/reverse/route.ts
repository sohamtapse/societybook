import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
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
