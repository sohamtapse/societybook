import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { listFlatComplaints, raiseComplaint } from "@/lib/services/complaints/complaints";
import { residentComplaintBody } from "@/lib/services/complaints/route-schemas";

/** The signed-in flat's complaints and those raised for everyone, when the society shows complaint status in the portal (404 otherwise). */
export async function GET() {
  try {
    const resident = await requireResident();
    return Response.json({ success: true, ...(await listFlatComplaints(resident.societyId, resident.flatId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/complaints");
  }
}

/** Raises a complaint for the signed-in flat. visibility: "staff" (staff only) or "everyone" (all flats too). */
export async function POST(request: Request) {
  try {
    const resident = await requireResident();
    const data = residentComplaintBody.parse(await request.json());
    const complaint = await raiseComplaint({
      societyId: resident.societyId,
      flatId: resident.flatId,
      portalAccountId: resident.id,
      data,
    });
    return Response.json({ success: true, complaint }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/complaints");
  }
}
