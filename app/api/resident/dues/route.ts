import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { residentDues } from "@/lib/services/collections/reports";

/** Read-only: the resident's own flat dues, bills and payment history. Flat comes from the session. */
export async function GET() {
  try {
    const resident = await requireResident();
    return Response.json(await residentDues(resident.societyId, resident.flatId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/dues");
  }
}
