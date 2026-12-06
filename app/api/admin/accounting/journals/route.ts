import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, journalLineSchema } from "@/lib/accounting/route-schemas";
import { postJournalEntry } from "@/lib/services/accounting/posting";
import { journalRegister } from "@/lib/services/accounting/reports";
import { logSocietyAction } from "@/lib/audit";

const manualJournalSchema = z.object({
  entryDate: isoDate,
  description: z.string().min(1).max(2000),
  idempotencyKey: z.string().min(1).max(128).optional(),
  lines: z.array(journalLineSchema).min(2).max(500),
});

const listSchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  sourceType: z.string().max(64).optional(),
  status: z.enum(["draft", "pending_approval", "posted", "reversed"]).optional(),
  withLines: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** Journal register */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const p = listSchema.parse(Object.fromEntries(request.nextUrl.searchParams));
    const result = await journalRegister({
      societyId: staff.societyId,
      ...p,
      withLines: p.withLines === "true",
    });
    return Response.json(result);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/journals");
  }
}

/** Post a manual journal entry (society id always comes from the session, never the body). */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.create_entry");
    const body = manualJournalSchema.parse(await request.json());
    const idempotencyKey =
      request.headers.get("idempotency-key") ?? body.idempotencyKey ?? `manual:${randomUUID()}`;

    const { entry, idempotentReplay } = await postJournalEntry({
      societyId: staff.societyId,
      entryDate: body.entryDate,
      description: body.description,
      sourceType: "manual",
      idempotencyKey: `manual:${idempotencyKey}`.slice(0, 128),
      createdByUserId: staff.id,
      lines: body.lines,
    });

    if (!idempotentReplay) {
      await logSocietyAction({
        societyId: staff.societyId,
        actorType: "staff",
        actorId: staff.id,
        action: "accounting.journal.post",
        entityType: "journal_entries",
        entityId: entry.id,
        metadata: { voucher: entry.voucherNumber, lines: entry.lines.length },
      });
    }
    return Response.json(
      { success: true, idempotentReplay, entry },
      { status: idempotentReplay ? 200 : 201 }
    );
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/journals");
  }
}
