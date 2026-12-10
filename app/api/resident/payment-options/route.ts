import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { getGatewayRow, listPaymentMethods } from "@/lib/services/collections/settings";

/** Only the methods this society has enabled. Razorpay key_id is public by design; secrets never leave the server. */
export async function GET() {
  try {
    const resident = await requireResident();
    const [methods, gateway] = await Promise.all([
      listPaymentMethods(resident.societyId, { activeOnly: true }),
      getGatewayRow(resident.societyId),
    ]);
    return Response.json({
      methods: methods.map((m) => ({
        id: m.id,
        methodType: m.methodType,
        label: m.label,
        upiId: m.upiId,
        payeeName: m.payeeName,
        hasQr: m.hasQr,
        qrVersion: m.qrVersion,
        instructions: m.instructions,
        bankAccount: m.bankAccount,
      })),
      razorpay: gateway?.isActive ? { enabled: true, keyId: gateway.keyId } : { enabled: false },
    });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/payment-options");
  }
}
