import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { reasonBody } from "@/lib/services/bank/route-helpers";
import { reopenFinancialYear } from "@/lib/services/closing/year-closing";

export async function POST(request: Request, { params }: { params: Promise<{ financialYearId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.close_year");
    const { financialYearId } = await params;
    uuid.parse(financialYearId);
    const { reason } = reasonBody.parse(await request.json());
    const result = await reopenFinancialYear({ societyId: staff.societyId, financialYearId, userId: staff.id, reason });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/year-closing/[id]/reopen");
  }
}
