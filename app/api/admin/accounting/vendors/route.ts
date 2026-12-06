import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { createVendor, listVendors } from "@/lib/services/accounting/masters";

const schema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  name: z.string().min(1).max(255),
  contactPerson: z.string().max(255).optional(),
  phone: z.string().max(32).optional(),
  email: z.string().email().max(255).optional(),
  gstin: z.string().max(32).optional(),
  pan: z.string().max(16).optional(),
  address: z.string().max(1000).optional(),
});

export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    return Response.json({ vendors: await listVendors(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/vendors");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const data = schema.parse(await request.json());
    const vendor = await createVendor({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, vendor }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/vendors");
  }
}
