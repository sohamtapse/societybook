import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { ACKNOWLEDGEABLE, closeFinancialYear } from "@/lib/services/closing/year-closing";

const schema = z.object({
  acknowledgements: z.partialRecord(z.enum(ACKNOWLEDGEABLE), z.string().max(1000)).optional(),
  notes: z.string().max(4000).nullish(),
});

export async function POST(request: Request, { params }: { params: Promise<{ financialYearId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.close_year");
    const { financialYearId } = await params;
    uuid.parse(financialYearId);
    const body = schema.parse(await request.json());
    const result = await closeFinancialYear({
      societyId: staff.societyId,
      financialYearId,
      userId: staff.id,
      acknowledgements: body.acknowledgements as Record<string, string> | undefined,
      notes: body.notes ?? null,
    });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/year-closing/[id]/close");
  }
}
