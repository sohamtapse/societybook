import { storage } from "@/lib/storage";
import { AccountingError } from "@/lib/accounting/errors";

/**
 * Upload/serve helpers for the ONLY files collections keeps in object storage: UPI QR images
 * (one per payment method). Receipts/bills are rendered from the database, never stored.
 * Content type is decided from the file's magic bytes, never from the browser-supplied type.
 */

type Kind = "png" | "jpeg" | "webp";
const MIME: Record<Kind, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

function sniff(b: Uint8Array): Kind | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "webp";
  return null;
}

export async function readUpload(
  file: File,
  opts: { maxBytes: number; label: string }
): Promise<{ bytes: Uint8Array; kind: Kind; contentType: string }> {
  if (file.size === 0) throw new AccountingError(`${opts.label} is empty`, "INVALID_FILE", 400);
  if (file.size > opts.maxBytes) {
    throw new AccountingError(`${opts.label} must be under ${Math.round(opts.maxBytes / 1024 / 1024)} MB`, "FILE_TOO_LARGE", 413);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (!kind) throw new AccountingError(`${opts.label} must be a PNG, JPG or WEBP image`, "INVALID_FILE", 415);
  return { bytes, kind, contentType: MIME[kind] };
}

export async function putObject(key: string, bytes: Uint8Array, contentType: string) {
  await storage.upload(key, bytes, { contentType });
}

/**
 * Deletes a stored file. Best-effort: a storage hiccup must never fail the user's request
 * (the database change has already been made); a leftover file is only wasted space.
 */
export async function deleteObjectQuietly(key: string | null | undefined) {
  if (!key) return;
  try {
    await storage.delete(key);
  } catch (err) {
    console.warn(`storage: could not delete ${key}`, err instanceof Error ? err.message : err);
  }
}

export async function serveObject(key: string, filename: string): Promise<Response> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const file = await storage.download(key);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return Response.json({ error: "File not found" }, { status: 404 });
  }
  const kind = sniff(bytes);
  if (!kind) return Response.json({ error: "File not available" }, { status: 404 });
  return new Response(bytes, {
    headers: {
      "Content-Type": MIME[kind],
      "Content-Disposition": `inline; filename="${filename}.${kind === "jpeg" ? "jpg" : kind}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

/** Every file kept for a society lives under this folder. */
export function societyPrefix(societyId: string) {
  return `societies/${societyId}/`;
}

/** Deletes all stored files of a society (used when a society is removed). Returns how many were deleted. */
export async function deleteSocietyFiles(societyId: string): Promise<number> {
  const keys: string[] = [];
  for await (const f of storage.listAll({ prefix: societyPrefix(societyId) })) keys.push(f.key);
  if (keys.length) await storage.delete(keys);
  return keys.length;
}

export function qrKey(societyId: string, methodId: string, kind: string) {
  return `societies/${societyId}/payment-methods/${methodId}-${Date.now()}.${kind === "jpeg" ? "jpg" : kind}`;
}

export const MAX_QR_BYTES = 1 * 1024 * 1024;
