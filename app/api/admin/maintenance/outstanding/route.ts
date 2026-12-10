import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate } from "@/lib/accounting/route-schemas";
import { collectionSummary, flatOutstanding } from "@/lib/services/collections/reports";

const q = z.object({ asOf: isoDate.optional() });

/** Flat-wise dues / advances derived from journal lines, plus this month's collection summary. */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const { asOf } = q.parse(Object.fromEntries(request.nextUrl.searchParams));
    const [outstanding, summary] = await Promise.all([
      flatOutstanding({ societyId: staff.societyId, asOf }),
      collectionSummary(staff.societyId),
    ]);
    return Response.json({ ...outstanding, summary });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/outstanding");
  }
}
