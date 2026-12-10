import { NextRequest } from "next/server";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getReceipt } from "@/lib/services/collections/reports";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ receiptId: string }> }) {
  try {
    const resident = await requireResident();
    const receiptId = uuid.parse((await params).receiptId);
    return Response.json(await getReceipt(resident.societyId, receiptId, resident.flatId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/receipts/[receiptId]");
  }
}
