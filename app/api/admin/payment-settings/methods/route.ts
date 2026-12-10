import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { createPaymentMethod } from "@/lib/services/collections/settings";
import { MAX_QR_BYTES, deleteObjectQuietly, putObject, qrKey, readUpload } from "@/lib/services/collections/uploads";

const methodSchema = z.object({
  methodType: z.enum(["upi_qr", "bank_transfer"]),
  label: z.string().trim().min(1).max(128),
  upiId: z.string().trim().max(255).nullish(),
  payeeName: z.string().trim().max(255).nullish(),
  bankAccountId: uuid.nullish(),
  instructions: z.string().trim().max(1000).nullish(),
  displayOrder: z.number().int().min(0).max(1000).optional(),
  isActive: z.boolean().optional(),
});

/** Accepts JSON, or multipart/form-data (fields + optional "qr" image file). */
async function readMethodBody(request: NextRequest): Promise<{ data: Record<string, unknown>; qr: File | null; removeQr: boolean }> {
  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const data: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) {
      if (k === "qr" || typeof v !== "string") continue;
      if (k === "displayOrder") data[k] = Number(v);
      else if (k === "isActive") data[k] = v === "true";
      else data[k] = v === "" ? null : v;
    }
    const qr = form.get("qr");
    return { data, qr: qr instanceof File && qr.size > 0 ? qr : null, removeQr: form.get("removeQr") === "true" };
  }
  const json = (await request.json()) as Record<string, unknown>;
  return { data: json, qr: null, removeQr: json?.removeQr === true };
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const { data, qr } = await readMethodBody(request);
    const input = methodSchema.parse(data);
    const id = randomUUID();
    let key: string | null = null;
    if (qr) {
      if (input.methodType !== "upi_qr") return Response.json({ error: "Only UPI methods take a QR image" }, { status: 400 });
      const file = await readUpload(qr, { maxBytes: MAX_QR_BYTES, label: "QR image" });
      key = qrKey(staff.societyId, id, file.kind);
      await putObject(key, file.bytes, file.contentType);
    }
    let method;
    try {
      method = await createPaymentMethod(staff.societyId, input, { id, qrObjectKey: key });
    } catch (err) {
      await deleteObjectQuietly(key); // not saved -> don't leave the uploaded image behind
      throw err;
    }
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.method_added", entityType: "society_payment_method", entityId: method.id, metadata: { type: method.methodType, label: method.label, upiId: method.upiId, qr: !!key } });
    return Response.json({ success: true, method }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payment-settings/methods");
  }
}
