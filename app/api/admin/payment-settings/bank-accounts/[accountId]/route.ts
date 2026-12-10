import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { updateBankAccount } from "@/lib/services/collections/settings";

const bankSchema = z.object({
  bankName: z.string().trim().min(2).max(128),
  branchName: z.string().trim().max(128).nullish(),
  accountName: z.string().trim().min(2).max(255),
  accountNumber: z.string().trim().min(6).max(24),
  ifscCode: z.string().trim().min(11).max(11),
  accountType: z.enum(["savings", "current"]).optional(),
  isPrimary: z.boolean().optional(),
});

const patchSchema = bankSchema.partial().extend({ isActive: z.boolean().optional() });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const accountId = uuid.parse((await params).accountId);
    const data = patchSchema.parse(await request.json());
    const account = await updateBankAccount(staff.societyId, accountId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.bank_account_updated", entityType: "society_bank_account", entityId: accountId, metadata: { ...data, accountNumber: data.accountNumber ? "changed" : undefined } });
    return Response.json({ success: true, account });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/payment-settings/bank-accounts/[accountId]");
  }
}
