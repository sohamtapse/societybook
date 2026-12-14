import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { listFlatComplaints } from "@/lib/services/complaints/complaints";

/** The signed-in flat's complaints, when the society shows complaint status in the portal (404 otherwise). */
export async function GET() {
  try {
    const resident = await requireResident();
    return Response.json({ success: true, ...(await listFlatComplaints(resident.societyId, resident.flatId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/complaints");
  }
}
