import { NextRequest } from "next/server";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { discardImport } from "@/lib/services/bank/imports";
import { reasonBody } from "@/lib/services/bank/route-helpers";

/** Discards an import (kept for the audit trail); refused once any of its rows is reconciled. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ importId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile");
    const importId = uuid.parse((await params).importId);
    const { reason } = reasonBody.parse(await request.json());
    return Response.json({ success: true, ...(await discardImport({ societyId: staff.societyId, userId: staff.id, importId, reason })) });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/imports/[importId]/discard");
  }
}
