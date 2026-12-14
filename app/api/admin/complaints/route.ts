import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { COMPLAINT_ANY, createComplaint, listComplaints } from "@/lib/services/complaints/complaints";
import { complaintCreateBody, listQuery, queryObject } from "@/lib/services/complaints/route-schemas";

/** Complaints of the society: filters status (comma list), priority, categoryId, flatId, assignedTo (me|unassigned|userId), overdue, q, page, pageSize, sort. */
export async function GET(request: Request) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_ANY);
    const f = listQuery.parse(queryObject(request.url));
    return Response.json({ success: true, ...(await listComplaints(staff.societyId, staff, f)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/complaints");
  }
}

/** Records a complaint (complaints.create; assigning at the same time also needs complaints.assign). */
export async function POST(request: Request) {
  try {
    const staff = await requireAnyPermission(["complaints.create"]);
    const data = complaintCreateBody.parse(await request.json());
    const complaint = await createComplaint({ societyId: staff.societyId, actor: staff, data });
    return Response.json({ success: true, complaint }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints");
  }
}
