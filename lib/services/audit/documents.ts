import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, auditObservations } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { AuthorizationError } from "@/lib/auth/context";
import { storage } from "@/lib/storage";
import { deleteObjectQuietly, putObject } from "@/lib/services/collections/uploads";
import { compressBillImage, sniffDocument } from "@/lib/services/expenses/attachments";
import { can, getSession, isAuditorOf, type Actor } from "./audits";

/**
 * Audit documents: the auditor's final report, management letter, working papers (on the audit),
 * and rectification evidence (on an observation).
 *
 * Accepted: PDF, photos (compressed like bill photos), Excel .xlsx, Word .docx and CSV. The type is
 * decided from the file's content, never from the browser. Legacy .xls / .doc are refused (they can
 * carry macros and cannot be checked safely). Once an audit is closed its documents are frozen.
 */

export const AUDIT_DOC_CATEGORIES = ["final_report", "management_letter", "working_paper", "other"] as const;
export const EVIDENCE_CATEGORY = "rectification_evidence";
export const MAX_AUDIT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIT_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_DOCS_PER_ITEM = 50;

type Kind = "pdf" | "png" | "jpeg" | "webp" | "xlsx" | "docx" | "csv";
const MIME: Record<Kind, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  csv: "text/csv",
};
const EXT: Record<Kind, string> = { pdf: "pdf", png: "png", jpeg: "jpg", webp: "webp", xlsx: "xlsx", docx: "docx", csv: "csv" };

function includesAscii(bytes: Uint8Array, needle: string) {
  const n = new TextEncoder().encode(needle);
  outer: for (let i = 0; i + n.length <= bytes.length; i++) {
    for (let j = 0; j < n.length; j++) if (bytes[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

/** Content-based type detection. `fileName` only tells CSV (plain text has no signature) apart. */
export function sniffAuditDocument(bytes: Uint8Array, fileName: string): Kind | null {
  const basic = sniffDocument(bytes);
  if (basic) return basic;
  // Office Open XML files are ZIP archives; their part names say which kind.
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    // a macro-enabled workbook / document carries a vbaProject part: refused
    if (includesAscii(bytes, "vbaProject.bin")) return null;
    if (includesAscii(bytes, "[Content_Types].xml")) {
      if (includesAscii(bytes, "xl/workbook")) return "xlsx";
      if (includesAscii(bytes, "word/document")) return "docx";
    }
    return null;
  }
  if (/\.csv$/i.test(fileName)) {
    const head = bytes.slice(0, 65536);
    if (head.includes(0)) return null;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(head.length === bytes.length ? head : head.slice(0, head.length - 4));
      return "csv";
    } catch {
      return null;
    }
  }
  return null;
}

function safeName(name: string, kind: Kind): string {
  const base = (name || "document").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9 ._-]/g, "_").trim().slice(0, 120) || "document";
  return `${base}.${EXT[kind]}`;
}

export async function addAuditDocument(input: {
  societyId: string;
  actor: Actor;
  sessionId: string;
  observationId?: string | null;
  category: string;
  file: File;
}) {
  const session = await getSession(db, input.societyId, input.sessionId);
  if (session.status === "closed") throw new AccountingError("The audit is closed; its documents are frozen", "AUDIT_CLOSED", 409);

  let entityType: "audit_session" | "audit_observation" = "audit_session";
  let entityId = session.id;
  if (input.observationId) {
    const [o] = await db
      .select({ id: auditObservations.id })
      .from(auditObservations)
      .where(
        and(
          eq(auditObservations.societyId, input.societyId),
          eq(auditObservations.auditSessionId, session.id),
          eq(auditObservations.id, input.observationId)
        )
      )
      .limit(1);
    if (!o) throw new AccountingError("Observation not found", "NOT_FOUND", 404);
    if (input.category !== EVIDENCE_CATEGORY) {
      throw new AccountingError(`Documents on an observation must be ${EVIDENCE_CATEGORY}`, "INVALID_CATEGORY", 400);
    }
    if (!can(input.actor, "audit.rectify") && !isAuditorOf(session, input.actor)) {
      throw new AuthorizationError("Missing required permission: audit.rectify");
    }
    entityType = "audit_observation";
    entityId = o.id;
  } else {
    if (!(AUDIT_DOC_CATEGORIES as readonly string[]).includes(input.category)) {
      throw new AccountingError(`category must be one of ${AUDIT_DOC_CATEGORIES.join(", ")}`, "INVALID_CATEGORY", 400);
    }
    if (!can(input.actor, "audit.manage") && !isAuditorOf(session, input.actor)) {
      throw new AuthorizationError("Missing required permission: audit.manage");
    }
  }

  const [{ n }] = (
    await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM attachments
      WHERE society_id = ${input.societyId} AND entity_type = ${entityType} AND entity_id = ${entityId}`)
  ).rows as Array<{ n: number }>;
  if (Number(n) >= MAX_DOCS_PER_ITEM) {
    throw new AccountingError(`At most ${MAX_DOCS_PER_ITEM} documents here`, "TOO_MANY_FILES", 409);
  }
  const f = input.file;
  if (f.size === 0) throw new AccountingError("The file is empty", "INVALID_FILE", 400);
  if (f.size > MAX_AUDIT_IMAGE_BYTES) throw new AccountingError("Files must be under 10 MB (photos 15 MB)", "FILE_TOO_LARGE", 413);
  const uploaded = new Uint8Array(await f.arrayBuffer());
  const uploadedKind = sniffAuditDocument(uploaded, f.name);
  if (!uploadedKind) {
    throw new AccountingError("Upload a PDF, photo, Excel (.xlsx), Word (.docx) or CSV file", "INVALID_FILE", 415);
  }
  const isImage = uploadedKind === "png" || uploadedKind === "jpeg" || uploadedKind === "webp";
  if (!isImage && uploaded.byteLength > MAX_AUDIT_FILE_BYTES) {
    throw new AccountingError("Files must be under 10 MB", "FILE_TOO_LARGE", 413);
  }
  const { bytes, kind, compressed } = isImage
    ? await compressBillImage(uploaded)
    : { bytes: uploaded, kind: uploadedKind, compressed: false };

  const id = randomUUID();
  const key = `societies/${input.societyId}/audit/${session.id}/${id}.${EXT[kind as Kind]}`;
  await putObject(key, bytes, MIME[kind as Kind]);
  let row;
  try {
    [row] = await db
      .insert(attachments)
      .values({
        id,
        societyId: input.societyId,
        entityType,
        entityId,
        category: input.category,
        fileName: safeName(f.name, kind as Kind),
        mimeType: MIME[kind as Kind],
        sizeBytes: bytes.byteLength,
        objectKey: key,
        uploadedByUserId: input.actor.id,
      })
      .returning();
  } catch (e) {
    await deleteObjectQuietly(key);
    throw e;
  }
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.document.upload",
    entityType: entityType === "audit_session" ? "audit_sessions" : "audit_observations",
    entityId,
    metadata: {
      attachmentId: row.id,
      fileName: row.fileName,
      category: row.category,
      sizeBytes: row.sizeBytes,
      ...(compressed ? { originalSizeBytes: uploaded.byteLength } : {}),
    },
  });
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    category: row.category,
    compressed,
    createdAt: row.createdAt,
  };
}

/** The document, if it belongs to an audit (or an observation of an audit) of this society. */
async function findAuditDocument(societyId: string, attachmentId: string) {
  const [a] = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.societyId, societyId),
        eq(attachments.id, attachmentId),
        inArray(attachments.entityType, ["audit_session", "audit_observation"])
      )
    )
    .limit(1);
  if (!a) throw new AccountingError("Document not found", "NOT_FOUND", 404);
  let sessionId = a.entityId;
  if (a.entityType === "audit_observation") {
    const [o] = await db
      .select({ sessionId: auditObservations.auditSessionId })
      .from(auditObservations)
      .where(and(eq(auditObservations.societyId, societyId), eq(auditObservations.id, a.entityId)))
      .limit(1);
    if (!o) throw new AccountingError("Document not found", "NOT_FOUND", 404);
    sessionId = o.sessionId;
  }
  const session = await getSession(db, societyId, sessionId);
  return { a, session };
}

export async function removeAuditDocument(input: { societyId: string; actor: Actor; attachmentId: string }) {
  const { a, session } = await findAuditDocument(input.societyId, input.attachmentId);
  if (session.status === "closed") throw new AccountingError("The audit is closed; its documents are frozen", "AUDIT_CLOSED", 409);
  if (a.uploadedByUserId !== input.actor.id && !can(input.actor, "audit.manage")) {
    throw new AuthorizationError("Only the uploader or an audit manager can remove this document");
  }
  await db.delete(attachments).where(and(eq(attachments.societyId, input.societyId), eq(attachments.id, a.id)));
  await deleteObjectQuietly(a.objectKey);
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.actor.id,
    action: "audit.document.remove",
    entityType: a.entityType === "audit_session" ? "audit_sessions" : "audit_observations",
    entityId: a.entityId,
    metadata: { attachmentId: a.id, fileName: a.fileName, category: a.category },
  });
}

/** Streams an audit document. PDFs and photos open in the browser; office files and CSV download. */
export async function serveAuditDocument(societyId: string, attachmentId: string): Promise<Response> {
  const { a } = await findAuditDocument(societyId, attachmentId);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const file = await storage.download(a.objectKey);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return Response.json({ error: "File not found" }, { status: 404 });
  }
  const kind = sniffAuditDocument(bytes, a.fileName);
  if (!kind || MIME[kind] !== a.mimeType) return Response.json({ error: "File not available" }, { status: 404 });
  const inline = kind === "pdf" || kind === "png" || kind === "jpeg" || kind === "webp";
  const name = a.fileName.replace(/[^A-Za-z0-9 ._-]/g, "_");
  return new Response(bytes, {
    headers: {
      "Content-Type": MIME[kind],
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
