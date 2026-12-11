import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { removeBillAttachment, serveBillAttachment } from "@/lib/services/expenses/attachments";

type Ctx = { params: Promise<{ billId: string; attachmentId: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const p = await params;
    return await serveBillAttachment(staff.societyId, uuid.parse(p.billId), uuid.parse(p.attachmentId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/bills/[billId]/attachments/[attachmentId]");
  }
}

/** Removes a document from a bill that is not posted yet. */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const p = await params;
    await removeBillAttachment({
      billId: uuid.parse(p.billId),
      attachmentId: uuid.parse(p.attachmentId),
      societyId: staff.societyId,
      userId: staff.id,
    });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/expenses/bills/[billId]/attachments/[attachmentId]");
  }
}
