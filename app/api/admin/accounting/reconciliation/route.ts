import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate } from "@/lib/accounting/route-schemas";
import {
  controlAccountReconciliation,
  ledgerIntegrityCheck,
} from "@/lib/services/accounting/reports";

const schema = z.object({ asOf: isoDate });

/** Subledger-vs-control-account reconciliation + whole-ledger integrity check. */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const { asOf } = schema.parse(Object.fromEntries(request.nextUrl.searchParams));
    const [control, integrity] = await Promise.all([
      controlAccountReconciliation({ societyId: staff.societyId, asOf }),
      ledgerIntegrityCheck(staff.societyId),
    ]);
    return Response.json({ control, integrity });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/reconciliation");
  }
}
