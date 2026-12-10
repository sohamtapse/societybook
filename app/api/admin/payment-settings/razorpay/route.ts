import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { paymentGatewayEvents } from "@/db/schema";
import { getGatewayStatus, removeGateway, saveGateway, setGatewayActive } from "@/lib/services/collections/settings";

const saveSchema = z.object({
  keyId: z.string().trim().min(10).max(64),
  /** Omit to keep the stored secret (secrets are write-only). */
  keySecret: z.string().max(128).nullish(),
  webhookSecret: z.string().max(128).nullish(),
  isActive: z.boolean().optional(),
});

/** Status (never secrets) + the latest webhook events, for troubleshooting. */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const [status, events] = await Promise.all([
      getGatewayStatus(staff.societyId),
      db
        .select({
          id: paymentGatewayEvents.id,
          eventType: paymentGatewayEvents.eventType,
          gatewayOrderId: paymentGatewayEvents.gatewayOrderId,
          gatewayPaymentId: paymentGatewayEvents.gatewayPaymentId,
          processingStatus: paymentGatewayEvents.processingStatus,
          error: paymentGatewayEvents.error,
          receivedAt: paymentGatewayEvents.receivedAt,
        })
        .from(paymentGatewayEvents)
        .where(eq(paymentGatewayEvents.societyId, staff.societyId))
        .orderBy(desc(paymentGatewayEvents.receivedAt))
        .limit(25),
    ]);
    return Response.json({ razorpay: status, events });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/payment-settings/razorpay");
  }
}

export async function PUT(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = saveSchema.parse(await request.json());
    const status = await saveGateway(staff.societyId, staff.id, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.razorpay_saved", entityType: "society_payment_gateway", metadata: { keyId: status.keyIdMasked, mode: status.mode, keySecretChanged: !!data.keySecret, webhookSecretChanged: !!data.webhookSecret, isActive: status.isActive } });
    return Response.json({ success: true, razorpay: status });
  } catch (error) {
    return accountingErrorResponse(error, "PUT /api/admin/payment-settings/razorpay");
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const { isActive } = z.object({ isActive: z.boolean() }).parse(await request.json());
    const status = await setGatewayActive(staff.societyId, staff.id, isActive);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: isActive ? "payment_settings.razorpay_enabled" : "payment_settings.razorpay_disabled", entityType: "society_payment_gateway" });
    return Response.json({ success: true, razorpay: status });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/payment-settings/razorpay");
  }
}

export async function DELETE() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const result = await removeGateway(staff.societyId);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.razorpay_removed", entityType: "society_payment_gateway", metadata: result });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/payment-settings/razorpay");
  }
}
