import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { updateAccount } from "@/lib/services/accounting/chart-of-accounts";

const patchSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    isActive: z.boolean().optional(),
    requiresFlat: z.boolean().optional(),
    requiresVendor: z.boolean().optional(),
    requiresFund: z.boolean().optional(),
    cashBankType: z.enum(["cash", "bank"]).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, "No fields to update");

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const { accountId } = await params;
    uuid.parse(accountId);
    const data = patchSchema.parse(await request.json());
    const account = await updateAccount({
      ...data,
      societyId: staff.societyId,
      accountId,
      userId: staff.id,
    });
    return Response.json({ success: true, account });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/accounting/accounts/[accountId]");
  }
}
