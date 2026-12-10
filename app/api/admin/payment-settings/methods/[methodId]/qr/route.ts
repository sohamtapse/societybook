import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getPaymentMethodRow } from "@/lib/services/collections/settings";
import { serveObject } from "@/lib/services/collections/uploads";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ methodId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const methodId = uuid.parse((await params).methodId);
    const m = await getPaymentMethodRow(staff.societyId, methodId);
    if (!m.qrImageObjectKey) return Response.json({ error: "No QR image" }, { status: 404 });
    return serveObject(m.qrImageObjectKey, "upi-qr");
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/payment-settings/methods/[methodId]/qr");
  }
}
