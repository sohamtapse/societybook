import { NextRequest } from "next/server";
import { z } from "zod";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { confirmMatch, ignoreRow, postBankAdjustment, unignoreRow, unmatchRow } from "@/lib/services/bank/matching";
import { dismissSuggestions } from "@/lib/services/bank/reconcile";
import { requireAllPermissions } from "@/lib/services/bank/route-helpers";

const matchBody = z.object({ journalLineIds: z.array(uuid).min(1).max(50) });
const ignoreBody = z.object({ reason: z.string().trim().min(3).max(1000) });
const adjustmentBody = z.object({ counterAccountId: uuid, narration: z.string().trim().max(500).nullish() });

/**
 * Review actions on one statement row:
 *   match {journalLineIds} · unmatch · ignore {reason} · unignore · dismiss (reject suggestions)
 *   adjustment {counterAccountId, narration?} — books a bank-only item (needs accounting.create_entry too)
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ rowId: string; action: string }> }) {
  try {
    const p = await params;
    const action = p.action;
    const staff =
      action === "adjustment"
        ? await requireAllPermissions(["bank.reconcile", "accounting.create_entry"])
        : await requireSocietyStaff(undefined, "bank.reconcile");
    const base = { societyId: staff.societyId, userId: staff.id, statementTransactionId: uuid.parse(p.rowId) };
    const json = async () => (request.headers.get("content-length") === "0" ? {} : await request.json().catch(() => ({})));
    switch (action) {
      case "match":
        return Response.json({ success: true, ...(await confirmMatch({ ...base, ...matchBody.parse(await json()) })) });
      case "unmatch":
        return Response.json({ success: true, ...(await unmatchRow(base)) });
      case "ignore":
        return Response.json({ success: true, ...(await ignoreRow({ ...base, ...ignoreBody.parse(await json()) })) });
      case "unignore":
        return Response.json({ success: true, ...(await unignoreRow(base)) });
      case "dismiss":
        return Response.json({ success: true, ...(await dismissSuggestions(base)) });
      case "adjustment":
        return Response.json(
          { success: true, ...(await postBankAdjustment({ ...base, ...adjustmentBody.parse(await json()) })) },
          { status: 201 }
        );
      default:
        throw new AccountingError("Unknown action", "NOT_FOUND", 404);
    }
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/rows/[rowId]/[action]");
  }
}
