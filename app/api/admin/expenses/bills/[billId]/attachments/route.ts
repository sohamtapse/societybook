import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse, AccountingError } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { addBillAttachment } from "@/lib/services/expenses/attachments";

/**
 * Uploads a supporting document (multipart field "file"): a PDF up to 5 MB, stored as uploaded, or a
 * PNG / JPG / WEBP photo up to 15 MB, which is resized and stored as compressed WebP.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const billId = uuid.parse((await params).billId);
    const form = await request.formData().catch(() => {
      throw new AccountingError("Send the document as multipart/form-data", "INVALID_FILE", 400);
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("Attach a file in the 'file' field", "INVALID_FILE", 400);
    const attachment = await addBillAttachment({ billId, file, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, attachment }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills/[billId]/attachments");
  }
}
