import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { setPeriodLock } from "@/lib/services/accounting/financial-years";

const schema = z.object({ locked: z.boolean(), reason: z.string().trim().max(1000).optional() });

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> }
) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.approve_entry");
    const { periodId } = await params;
    uuid.parse(periodId);
    const { locked, reason } = schema.parse(await request.json());
    const period = await setPeriodLock({ societyId: staff.societyId, periodId, locked, reason, userId: staff.id });
    return Response.json({ success: true, period });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/periods/[id]/lock");
  }
}
