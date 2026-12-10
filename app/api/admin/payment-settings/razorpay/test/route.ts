import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { testGatewayConnection } from "@/lib/services/collections/razorpay";

/** Calls Razorpay with the saved keys to confirm they work. */
export async function POST() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    return Response.json(await testGatewayConnection(staff.societyId));
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payment-settings/razorpay/test");
  }
}
