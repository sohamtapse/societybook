import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { createBankAccount } from "@/lib/services/collections/settings";

const bankSchema = z.object({
  bankName: z.string().trim().min(2).max(128),
  branchName: z.string().trim().max(128).nullish(),
  accountName: z.string().trim().min(2).max(255),
  accountNumber: z.string().trim().min(6).max(24),
  ifscCode: z.string().trim().min(11).max(11),
  accountType: z.enum(["savings", "current"]).optional(),
  isPrimary: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = bankSchema.parse(await request.json());
    const account = await createBankAccount(staff.societyId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.bank_account_added", entityType: "society_bank_account", entityId: account.id, metadata: { bank: account.bankName, account: account.accountNumberMasked } });
    return Response.json({ success: true, account }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payment-settings/bank-accounts");
  }
}
