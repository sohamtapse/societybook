import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { attachments, bills } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { storage } from "@/lib/storage";
import { deleteObjectQuietly, putObject } from "@/lib/services/collections/uploads";

/**
 * Supporting documents for bills (vendor invoice scans / photos / PDFs).
 * The type is decided from the file's magic bytes, never from the browser-supplied type.
 * Documents of a posted bill are part of the audit trail: they can be added but not removed.
 * Photos are compressed on upload (see compressBillImage); PDFs are stored exactly as uploaded.
 */

/** PDFs are stored as uploaded, so they keep the tighter limit. */
export const MAX_BILL_FILE_BYTES = 5 * 1024 * 1024;
/** Photos are compressed before storing, so larger phone photos are accepted. */
export const MAX_BILL_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_FILES_PER_BILL = 10;

/** Long edge after resizing: invoice text stays clearly readable at this size. */
export const BILL_IMAGE_MAX_EDGE = 1600;
const BILL_IMAGE_QUALITY = 80;
/** Refuse images that would decode to more than this many pixels (decompression bombs). */
const MAX_INPUT_PIXELS = 60_000_000;

type Kind = "pdf" | "png" | "jpeg" | "webp";
const MIME: Record<Kind, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
const EXT: Record<Kind, string> = { pdf: "pdf", png: "png", jpeg: "jpg", webp: "webp" };

export function sniffDocument(b: Uint8Array): Kind | null {
  if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return "pdf"; // %PDF-
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") {
    return "webp";
  }
  return null;
}

/**
 * Re-encodes a bill photo as WebP: applies the camera's rotation, fits it within
 * BILL_IMAGE_MAX_EDGE (never enlarging), and drops metadata such as GPS location.
 * The original is kept when re-encoding would not make it smaller and it carries no metadata.
 */
export async function compressBillImage(bytes: Uint8Array): Promise<{ bytes: Uint8Array; kind: Kind; compressed: boolean }> {
  const original = sniffDocument(bytes);
  if (!original || original === "pdf") throw new Error("compressBillImage expects an image");
  let out: Buffer;
  let hasMetadata: boolean;
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    hasMetadata = !!(meta.exif || meta.xmp || meta.iptc);
    out = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", animated: false })
      .rotate()
      .resize({ width: BILL_IMAGE_MAX_EDGE, height: BILL_IMAGE_MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: BILL_IMAGE_QUALITY, effort: 4 })
      .toBuffer();
  } catch {
    throw new AccountingError("The image could not be read. Upload a clear photo or a PDF.", "INVALID_FILE", 415);
  }
  if (out.byteLength >= bytes.byteLength && !hasMetadata) return { bytes, kind: original, compressed: false };
  return { bytes: new Uint8Array(out), kind: "webp", compressed: true };
}

/** Keeps a safe, readable display name: letters, digits, space, dot, dash, underscore. */
function safeName(name: string, kind: Kind): string {
  const base = (name || "document").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9 ._-]/g, "_").trim().slice(0, 120) || "document";
  return `${base}.${EXT[kind]}`;
}

async function getBill(societyId: string, billId: string) {
  const [b] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.societyId, societyId), eq(bills.id, billId)))
    .limit(1);
  if (!b) throw new AccountingError("Bill not found", "NOT_FOUND", 404);
  return b;
}

export async function addBillAttachment(input: { societyId: string; userId: string; billId: string; file: File }) {
  const bill = await getBill(input.societyId, input.billId);
  if (bill.status === "cancelled") throw new AccountingError("Cannot attach files to a cancelled bill", "INVALID_STATE", 409);
  const existing = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.societyId, input.societyId), eq(attachments.entityType, "bill"), eq(attachments.entityId, bill.id)));
  if (existing.length >= MAX_FILES_PER_BILL) {
    throw new AccountingError(`A bill can have at most ${MAX_FILES_PER_BILL} documents`, "TOO_MANY_FILES", 409);
  }
  if (input.file.size === 0) throw new AccountingError("The file is empty", "INVALID_FILE", 400);
  if (input.file.size > MAX_BILL_IMAGE_BYTES) {
    throw new AccountingError("Photos must be under 15 MB and PDFs under 5 MB", "FILE_TOO_LARGE", 413);
  }
  const uploaded = new Uint8Array(await input.file.arrayBuffer());
  const uploadedKind = sniffDocument(uploaded);
  if (!uploadedKind) throw new AccountingError("Upload a PDF, PNG, JPG or WEBP file", "INVALID_FILE", 415);
  if (uploadedKind === "pdf" && uploaded.byteLength > MAX_BILL_FILE_BYTES) {
    throw new AccountingError("PDFs must be under 5 MB", "FILE_TOO_LARGE", 413);
  }
  const { bytes, kind, compressed } =
    uploadedKind === "pdf" ? { bytes: uploaded, kind: uploadedKind, compressed: false } : await compressBillImage(uploaded);

  const id = randomUUID();
  const key = `societies/${input.societyId}/bills/${bill.id}/${id}.${EXT[kind]}`;
  await putObject(key, bytes, MIME[kind]);
  let row;
  try {
    [row] = await db
      .insert(attachments)
      .values({
        id,
        societyId: input.societyId,
        entityType: "bill",
        entityId: bill.id,
        fileName: safeName(input.file.name, kind),
        mimeType: MIME[kind],
        sizeBytes: bytes.byteLength,
        objectKey: key,
        uploadedByUserId: input.userId,
      })
      .returning();
  } catch (e) {
    await deleteObjectQuietly(key);
    throw e;
  }
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.attach",
    entityType: "bills",
    entityId: bill.id,
    metadata: {
      attachmentId: row.id,
      fileName: row.fileName,
      sizeBytes: row.sizeBytes,
      ...(compressed ? { originalSizeBytes: uploaded.byteLength, originalType: MIME[uploadedKind] } : {}),
    },
  });
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    originalSizeBytes: uploaded.byteLength,
    compressed,
    createdAt: row.createdAt,
  };
}

async function getAttachment(societyId: string, billId: string, attachmentId: string) {
  const [a] = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.societyId, societyId),
        eq(attachments.entityType, "bill"),
        eq(attachments.entityId, billId),
        eq(attachments.id, attachmentId)
      )
    )
    .limit(1);
  if (!a) throw new AccountingError("Document not found", "NOT_FOUND", 404);
  return a;
}

export async function removeBillAttachment(input: { societyId: string; userId: string; billId: string; attachmentId: string }) {
  const bill = await getBill(input.societyId, input.billId);
  if (bill.journalEntryId) {
    throw new AccountingError("Documents of a posted bill are kept for audit and cannot be removed", "INVALID_STATE", 409);
  }
  const a = await getAttachment(input.societyId, bill.id, input.attachmentId);
  await db.delete(attachments).where(and(eq(attachments.societyId, input.societyId), eq(attachments.id, a.id)));
  await deleteObjectQuietly(a.objectKey);
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.detach",
    entityType: "bills",
    entityId: bill.id,
    metadata: { attachmentId: a.id, fileName: a.fileName },
  });
}

/** Streams a bill document back; the stored bytes are re-sniffed so only real PDFs/images are served. */
export async function serveBillAttachment(societyId: string, billId: string, attachmentId: string): Promise<Response> {
  const a = await getAttachment(societyId, billId, attachmentId);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const file = await storage.download(a.objectKey);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return Response.json({ error: "File not found" }, { status: 404 });
  }
  const kind = sniffDocument(bytes);
  if (!kind) return Response.json({ error: "File not available" }, { status: 404 });
  const name = a.fileName.replace(/[^A-Za-z0-9 ._-]/g, "_");
  return new Response(bytes, {
    headers: {
      "Content-Type": MIME[kind],
      "Content-Disposition": `inline; filename="${name}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
