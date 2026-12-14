import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { COMPLAINT_ANY, createCategory, listCategories } from "@/lib/services/complaints/complaints";
import { categoryCreateBody } from "@/lib/services/complaints/route-schemas";

/** Complaint categories (?active=true for only those in use). */
export async function GET(request: Request) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_ANY);
    const activeOnly = new URL(request.url).searchParams.get("active") === "true";
    return Response.json({ success: true, categories: await listCategories(staff.societyId, !activeOnly) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/complaints/categories");
  }
}

/** Adds a category (complaints.assign). */
export async function POST(request: Request) {
  try {
    const staff = await requireAnyPermission(["complaints.assign"]);
    const body = categoryCreateBody.parse(await request.json());
    const category = await createCategory({ societyId: staff.societyId, actor: staff, ...body });
    return Response.json({ success: true, category }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/categories");
  }
}
