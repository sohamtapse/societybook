import { NextRequest } from "next/server";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getDemandDetail } from "@/lib/services/collections/billing";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ demandId: string }> }) {
  try {
    const resident = await requireResident();
    const demandId = uuid.parse((await params).demandId);
    return Response.json(await getDemandDetail(resident.societyId, demandId, resident.flatId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/demands/[demandId]");
  }
}
