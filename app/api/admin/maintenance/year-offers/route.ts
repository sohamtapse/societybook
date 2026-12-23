import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { createOffer, listOffers } from "@/lib/services/collections/year-discount";

const schema = z
  .object({
    startYear: z.number().int().min(2000).max(2100),
    lastPaymentDate: isoDate,
    discountType: z.enum(["percent", "fixed", "months_free"]),
    value: moneyInput,
    isActive: z.boolean().optional(),
  })
  .strict();

/** Full-year discounts of this society, with the flats that received each. */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    return Response.json({ offers: await listOffers(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/year-offers");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = schema.parse(await request.json());
    const offer = await createOffer(staff.societyId, staff.id, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.year_offer_created", entityType: "maintenance_year_offer", entityId: offer.id, metadata: data });
    return Response.json({ success: true, offer }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/year-offers");
  }
}
