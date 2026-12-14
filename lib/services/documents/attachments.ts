import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { storage } from "@/lib/storage";
import { deleteObjectQuietly, putObject } from "@/lib/services/collections/uploads";
import {
  compressBillImage,
  MAX_BILL_FILE_BYTES,
  MAX_BILL_IMAGE_BYTES,
  sniffDocument,
} from "@/lib/services/expenses/attachments";

/**
 * Attachments of complaints and notices: PDFs and photos only, the type decided from the file's
 * content (never the browser's), photos compressed and stripped of metadata (GPS) like bill photos.
 * Files live under societies/{societyId}/{folder}/{entityId}/ and every lookup is society-scoped.
 */

export type AttachmentEntity = "complaint" | "notice";
const FOLDER: Record<AttachmentEntity, string> = { complaint: "complaints", notice: "notices" };
const MIME = { pdf: "application/pdf", png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
const EXT = { pdf: "pdf", png: "png", jpeg: "jpg", webp: "webp" } as const;
export const MAX_ATTACHMENTS: Record<AttachmentEntity, number> = { complaint: 10, notice: 5 };

function safeName(name: string, ext: string): string {
  const base = (name || "document").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9 ._-]/g, "_").trim().slice(0, 120) || "document";
  return `${base}.${ext}`;
}

export interface AttachmentInfo {
  id: string;
  entityId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByUserId: string | null;
  createdAt: Date;
}

const columns = {
  id: attachments.id,
  entityId: attachments.entityId,
  fileName: attachments.fileName,
  mimeType: attachments.mimeType,
  sizeBytes: attachments.sizeBytes,
  uploadedByUserId: attachments.uploadedByUserId,
  createdAt: attachments.createdAt,
};

export async function listAttachments(societyId: string, entity: AttachmentEntity, entityIds: string[]): Promise<AttachmentInfo[]> {
  if (!entityIds.length) return [];
  return db
    .select(columns)
    .from(attachments)
    .where(and(eq(attachments.societyId, societyId), eq(attachments.entityType, entity), inArray(attachments.entityId, entityIds)))
    .orderBy(asc(attachments.createdAt));
}

/** Stores a file for an entity the caller has already found inside `societyId`. */
export async function addAttachment(input: {
  societyId: string;
  userId: string;
  entity: AttachmentEntity;
  entityId: string;
  file: File;
}): Promise<AttachmentInfo & { compressed: boolean; originalSizeBytes: number }> {
  const existing = await listAttachments(input.societyId, input.entity, [input.entityId]);
  if (existing.length >= MAX_ATTACHMENTS[input.entity]) {
    throw new AccountingError(`At most ${MAX_ATTACHMENTS[input.entity]} files can be attached here`, "TOO_MANY_FILES", 409);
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
  const key = `societies/${input.societyId}/${FOLDER[input.entity]}/${input.entityId}/${id}.${EXT[kind]}`;
  await putObject(key, bytes, MIME[kind]);
  try {
    const [row] = await db
      .insert(attachments)
      .values({
        id,
        societyId: input.societyId,
        entityType: input.entity,
        entityId: input.entityId,
        fileName: safeName(input.file.name, EXT[kind]),
        mimeType: MIME[kind],
        sizeBytes: bytes.byteLength,
        objectKey: key,
        uploadedByUserId: input.userId,
      })
      .returning(columns);
    return { ...row, compressed, originalSizeBytes: uploaded.byteLength };
  } catch (e) {
    await deleteObjectQuietly(key);
    throw e;
  }
}

export async function getAttachment(societyId: string, entity: AttachmentEntity, entityId: string, attachmentId: string) {
  const [a] = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.societyId, societyId),
        eq(attachments.entityType, entity),
        eq(attachments.entityId, entityId),
        eq(attachments.id, attachmentId)
      )
    )
    .limit(1);
  if (!a) throw new AccountingError("File not found", "NOT_FOUND", 404);
  return a;
}

export async function removeAttachment(societyId: string, entity: AttachmentEntity, entityId: string, attachmentId: string) {
  const a = await getAttachment(societyId, entity, entityId, attachmentId);
  await db.delete(attachments).where(and(eq(attachments.societyId, societyId), eq(attachments.id, a.id)));
  await deleteObjectQuietly(a.objectKey);
  return a;
}

/** Streams a stored file back; the bytes are re-checked, so only real PDFs / images are ever served. */
export async function serveAttachment(societyId: string, entity: AttachmentEntity, entityId: string, attachmentId: string) {
  const a = await getAttachment(societyId, entity, entityId, attachmentId);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const file = await storage.download(a.objectKey);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return Response.json({ error: "File not found" }, { status: 404 });
  }
  const kind = sniffDocument(bytes);
  if (!kind || MIME[kind] !== a.mimeType) return Response.json({ error: "File not available" }, { status: 404 });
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
