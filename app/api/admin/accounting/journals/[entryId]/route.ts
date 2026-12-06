import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse, AccountingError } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { db } from "@/db";
import { loadJournalEntry } from "@/lib/services/accounting/posting";

export async function GET(_req: Request, { params }: { params: Promise<{ entryId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const { entryId } = await params;
    uuid.parse(entryId);
    // society scoped: another society's entry id simply returns 404
    const entry = await loadJournalEntry(db, staff.societyId, entryId);
    if (!entry) throw new AccountingError("Journal entry not found", "NOT_FOUND", 404);
    return Response.json({ entry });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/journals/[id]");
  }
}
