import { NextRequest } from "next/server";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getPaymentMethodRow } from "@/lib/services/collections/settings";
import { serveObject } from "@/lib/services/collections/uploads";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ methodId: string }> }) {
  try {
    const resident = await requireResident();
    const methodId = uuid.parse((await params).methodId);
    const m = await getPaymentMethodRow(resident.societyId, methodId);
    if (!m.isActive || !m.qrImageObjectKey) return Response.json({ error: "No QR image" }, { status: 404 });
    return serveObject(m.qrImageObjectKey, "upi-qr");
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/payment-methods/[methodId]/qr");
  }
}
