import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getReceipt } from "@/lib/services/collections/reports";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ receiptId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const receiptId = uuid.parse((await params).receiptId);
    return Response.json(await getReceipt(staff.societyId, receiptId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/receipts/[receiptId]");
  }
}
