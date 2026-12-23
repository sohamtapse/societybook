import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { deleteOffer, updateOffer } from "@/lib/services/collections/year-discount";

const schema = z
  .object({
    lastPaymentDate: isoDate,
    discountType: z.enum(["percent", "fixed", "months_free"]),
    value: moneyInput,
    isActive: z.boolean(),
  })
  .partial()
  .strict();

type Ctx = { params: Promise<{ offerId: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const offerId = uuid.parse((await params).offerId);
    const data = schema.parse(await request.json());
    const offer = await updateOffer(staff.societyId, offerId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.year_offer_updated", entityType: "maintenance_year_offer", entityId: offerId, metadata: data });
    return Response.json({ success: true, offer });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/maintenance/year-offers/[offerId]");
  }
}

/** Only an offer nobody has used; otherwise turn it off. */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const offerId = uuid.parse((await params).offerId);
    const offer = await deleteOffer(staff.societyId, offerId);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.year_offer_deleted", entityType: "maintenance_year_offer", entityId: offerId, metadata: { startsOn: offer.startsOn } });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/maintenance/year-offers/[offerId]");
  }
}
