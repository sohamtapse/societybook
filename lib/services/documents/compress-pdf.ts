import { AsyncLocalStorage } from "node:async_hooks";
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFArray } from "pdf-lib";
import DecodeStream from "pdf-lib/cjs/core/streams/DecodeStream";
import sharp from "sharp";

/**
 * Makes an uploaded PDF smaller: scanned pages and photos inside it (JPEG images) are resized and
 * re-encoded, uncompressed streams are deflated and the file structure is packed. Text and vector
 * drawings are not changed.
 *
 * It never makes an upload fail. The original bytes are kept when the PDF is signed (any change
 * would break the signature), password protected, damaged, or would not get smaller.
 */

/** Long edge of an image inside the PDF: about 170 dpi on A4, so scanned text stays readable. */
const MAX_EDGE = 2000;
const QUALITY = 75;
const MAX_PIXELS = 60_000_000;
const MAX_IMAGES = 100;
const MAX_MS = 15_000;
/** A small PDF can unpack to gigabytes, so all streams of one file together may use this much. */
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

const budget = new AsyncLocalStorage<{ left: number }>();

// pdf-lib has no limit on how far a stream may unpack. Every decoder grows its output through this
// one method, so this is where the limit is applied.
const proto = DecodeStream.prototype as unknown as {
  buffer: Uint8Array;
  ensureBuffer(requested: number): Uint8Array;
  limited?: boolean;
};
if (!proto.limited) {
  const grow = proto.ensureBuffer;
  proto.ensureBuffer = function (requested) {
    const b = budget.getStore();
    if (!b) return grow.call(this, requested);
    const before = this.buffer.byteLength;
    if (b.left < 0 || requested - before > b.left) {
      b.left = -1;
      throw new Error("PDF unpacks to too much data");
    }
    const out = grow.call(this, requested);
    b.left -= this.buffer.byteLength - before;
    return out;
  };
  proto.limited = true;
}

const name = (d: PDFDict, key: string) => {
  const v = d.lookup(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : null;
};

/** The image's JPEG data, if it is a plain 8-bit grey or colour JPEG that is safe to re-encode. */
function isPlainJpeg(d: PDFDict): boolean {
  if (name(d, "Subtype") !== "Image") return false;
  const f = d.lookup(PDFName.of("Filter"));
  const filter = f instanceof PDFArray ? (f.size() === 1 ? f.lookup(0) : null) : f;
  if (!(filter instanceof PDFName) || filter.decodeText() !== "DCTDecode") return false;
  // Colour-key masks and remapped colours depend on the exact pixel values.
  return !(d.lookup(PDFName.of("Mask")) instanceof PDFArray) && !d.has(PDFName.of("Decode"));
}

async function smallerJpeg(bytes: Uint8Array) {
  const input = { limitInputPixels: MAX_PIXELS, failOn: "error" } as const;
  const meta = await sharp(bytes, input).metadata();
  if (meta.format !== "jpeg" || (meta.channels !== 1 && meta.channels !== 3)) return null; // CMYK stays as it is
  let img = sharp(bytes, input).resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true });
  // The number of channels must keep matching the image's colour space in the PDF.
  if (meta.channels === 1) img = img.toColourspace("b-w");
  const { data, info } = await img.jpeg({ quality: QUALITY, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  if (info.channels !== meta.channels || data.byteLength >= bytes.byteLength) return null;
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

async function rewrite(bytes: Uint8Array): Promise<Uint8Array> {
  const options = { updateMetadata: false, throwOnInvalidObject: true } as const;
  const doc = await PDFDocument.load(bytes, options);
  const { context } = doc;
  const objects = context.enumerateIndirectObjects();
  const signed = objects.some(([, o]) => {
    const d = o instanceof PDFDict ? o : null;
    return !!d && (d.has(PDFName.of("ByteRange")) || name(d, "FT") === "Sig");
  });
  if (signed) return bytes;

  const stopAt = Date.now() + MAX_MS;
  let images = 0;
  for (const [ref, obj] of objects) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (isPlainJpeg(obj.dict)) {
      if (++images > MAX_IMAGES || Date.now() > stopAt) break;
      const out = await smallerJpeg(obj.contents).catch(() => null); // an unreadable image stays as it is
      if (!out) continue;
      obj.dict.set(PDFName.of("Width"), PDFNumber.of(out.width));
      obj.dict.set(PDFName.of("Height"), PDFNumber.of(out.height));
      obj.dict.delete(PDFName.of("DecodeParms"));
      context.assign(ref, PDFRawStream.of(obj.dict, out.data));
    } else if (!obj.dict.has(PDFName.of("Filter")) && name(obj.dict, "Type") !== "Metadata") {
      const packed = context.flateStream(obj.contents);
      obj.dict.set(PDFName.of("Filter"), PDFName.of("FlateDecode"));
      context.assign(ref, PDFRawStream.of(obj.dict, packed.contents));
    }
  }
  const out = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
  if (out.byteLength >= bytes.byteLength) return bytes;
  // Keep the new file only if it opens again with every page.
  const check = await PDFDocument.load(out, options);
  return check.getPageCount() === doc.getPageCount() ? out : bytes;
}

export async function compressPdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; compressed: boolean }> {
  const limit = { left: MAX_UNPACKED_BYTES };
  try {
    const out = await budget.run(limit, () => rewrite(bytes));
    if (limit.left >= 0 && out !== bytes) return { bytes: out, compressed: true };
  } catch {
    // Protected, damaged or unusual PDF: store it as it was uploaded.
  }
  return { bytes, compressed: false };
}
