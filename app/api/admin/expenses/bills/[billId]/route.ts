import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse, AccountingError } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { deleteObjectQuietly } from "@/lib/services/collections/uploads";
import { deleteBill, getBillDetail, updateBill } from "@/lib/services/expenses/bills";
import { updateBillSchema } from "@/lib/services/expenses/route-schemas";

type Ctx = { params: Promise<{ billId: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const billId = uuid.parse((await params).billId);
    const detail = await getBillDetail(staff.societyId, billId);
    if (!detail) throw new AccountingError("Bill not found", "NOT_FOUND", 404);
    return Response.json(detail);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/bills/[billId]");
  }
}

/** Edits a draft or rejected bill (it returns to draft). */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const billId = uuid.parse((await params).billId);
    const data = updateBillSchema.parse(await request.json());
    const bill = await updateBill({ ...data, billId, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, bill });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/expenses/bills/[billId]");
  }
}

/** Deletes a draft or rejected bill and its documents. Posted bills are cancelled, never deleted. */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const billId = uuid.parse((await params).billId);
    const keys = await deleteBill({ billId, societyId: staff.societyId, userId: staff.id });
    await Promise.all(keys.map((k) => deleteObjectQuietly(k)));
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/expenses/bills/[billId]");
  }
}
