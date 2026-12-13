import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireSocietyStaff } from "@/lib/auth/context";
import { listAuditorCandidates } from "@/lib/services/audit/audits";

/** Staff of this society who can be named as an audit's auditor. */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.manage");
    return Response.json({ auditors: await listAuditorCandidates(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/audit/auditors");
  }
}
