import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { updateCategory } from "@/lib/services/complaints/complaints";
import { categoryUpdateBody } from "@/lib/services/complaints/route-schemas";

/** Renames, re-orders or retires (isActive: false) a category (complaints.assign). Categories are never deleted. */
export async function PATCH(request: Request, { params }: { params: Promise<{ categoryId: string }> }) {
  try {
    const staff = await requireAnyPermission(["complaints.assign"]);
    const categoryId = uuid.parse((await params).categoryId);
    const body = categoryUpdateBody.parse(await request.json());
    const category = await updateCategory({ societyId: staff.societyId, actor: staff, categoryId, ...body });
    return Response.json({ success: true, category });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/complaints/categories/[id]");
  }
}
