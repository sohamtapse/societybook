import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { getGatewayStatus, listBankAccounts, listPaymentMethods } from "@/lib/services/collections/settings";

/** Everything the "Payment collection" settings screen needs. Secrets are never included. */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const [methods, bankAccounts, razorpay] = await Promise.all([
      listPaymentMethods(staff.societyId),
      listBankAccounts(staff.societyId),
      getGatewayStatus(staff.societyId),
    ]);
    return Response.json({ methods, bankAccounts, razorpay });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/payment-settings");
  }
}
