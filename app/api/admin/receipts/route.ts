import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { listReceipts } from "@/lib/services/collections/reports";

const q = z.object({ flatId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() });

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const params = q.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json(await listReceipts({ societyId: staff.societyId, ...params }));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/receipts");
  }
}
