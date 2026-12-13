import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { accountTypeSchema, uuid } from "@/lib/accounting/route-schemas";
import { createAccount, listAccounts } from "@/lib/services/accounting/chart-of-accounts";

const createSchema = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(255),
  accountType: accountTypeSchema,
  parentAccountId: uuid.nullish(),
  isGroup: z.boolean().optional(),
  requiresFlat: z.boolean().optional(),
  requiresVendor: z.boolean().optional(),
  requiresFund: z.boolean().optional(),
  cashBankType: z.enum(["cash", "bank"]).nullish(),
});

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const includeInactive = request.nextUrl.searchParams.get("includeInactive") === "true";
    const accounts = await listAccounts(staff.societyId, { includeInactive });
    return Response.json({ accounts });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/accounts");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const data = createSchema.parse(await request.json());
    const account = await createAccount({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, account }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/accounts");
  }
}
