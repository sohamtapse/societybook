import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getFlatComplaint } from "@/lib/services/complaints/complaints";

/** One complaint of the signed-in flat, or one raised for everyone: public comments and history only. */
export async function GET(_request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const resident = await requireResident();
    const complaintId = uuid.parse((await params).complaintId);
    return Response.json({ success: true, ...(await getFlatComplaint(resident.societyId, resident.flatId, complaintId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/complaints/[id]");
  }
}
