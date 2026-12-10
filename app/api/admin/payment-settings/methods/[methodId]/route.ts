import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { deletePaymentMethod, getPaymentMethodRow, updatePaymentMethod } from "@/lib/services/collections/settings";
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

const patchSchema = methodSchema.omit({ methodType: true }).partial();

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ methodId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const methodId = uuid.parse((await params).methodId);
    const { data, qr, removeQr } = await readMethodBody(request);
    const input = patchSchema.parse(data);
    const current = await getPaymentMethodRow(staff.societyId, methodId);
    let key: string | null | undefined = undefined;
    if (qr) {
      if (current.methodType !== "upi_qr") return Response.json({ error: "Only UPI methods take a QR image" }, { status: 400 });
      const file = await readUpload(qr, { maxBytes: MAX_QR_BYTES, label: "QR image" });
      key = qrKey(staff.societyId, methodId, file.kind);
      await putObject(key, file.bytes, file.contentType);
    } else if (removeQr) {
      key = null;
    }
    let method;
    try {
      method = await updatePaymentMethod(staff.societyId, methodId, input, { qrObjectKey: key });
    } catch (err) {
      if (key) await deleteObjectQuietly(key); // new image not saved -> remove it
      throw err;
    }
    // Keep exactly one QR file per method: the replaced / removed image is deleted.
    if (key !== undefined && current.qrImageObjectKey && current.qrImageObjectKey !== key) {
      await deleteObjectQuietly(current.qrImageObjectKey);
    }
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment_settings.method_updated", entityType: "society_payment_method", entityId: methodId, metadata: { ...input, qr: qr ? "replaced" : removeQr ? "removed" : undefined } });
    return Response.json({ success: true, method });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/payment-settings/methods/[methodId]");
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ methodId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const methodId = uuid.parse((await params).methodId);
    const current = await getPaymentMethodRow(staff.societyId, methodId);
    const outcome = await deletePaymentMethod(staff.societyId, methodId);
    // A deactivated method (payments refer to it) keeps its QR so it can be turned back on.
    if (outcome === "deleted") await deleteObjectQuietly(current.qrImageObjectKey);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: `payment_settings.method_${outcome}`, entityType: "society_payment_method", entityId: methodId });
    return Response.json({ success: true, outcome });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/payment-settings/methods/[methodId]");
  }
}
