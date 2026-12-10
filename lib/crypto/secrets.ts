import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encryption-at-rest for per-society payment gateway secrets (Razorpay key_secret / webhook_secret).
 * AES-256-GCM (authenticated): a tampered ciphertext fails to decrypt instead of yielding garbage.
 *
 * Key: PAYMENT_SECRETS_KEY = 32 random bytes, base64 (44 chars) or hex (64 chars).
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 * Losing / rotating this key makes stored gateway secrets unreadable: societies must re-enter them.
 *
 * Format: v1:<iv b64>:<auth tag b64>:<ciphertext b64>
 */

export class SecretsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretsConfigError";
  }
}

function loadKey(): Buffer {
  const raw = process.env.PAYMENT_SECRETS_KEY?.trim();
  if (!raw) {
    throw new SecretsConfigError(
      "PAYMENT_SECRETS_KEY is not configured on the server; online payment settings cannot be saved or used"
    );
  }
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new SecretsConfigError("PAYMENT_SECRETS_KEY must be 32 bytes (base64 or 64 hex characters)");
  }
  return key;
}

export function isSecretsKeyConfigured(): boolean {
  try {
    loadKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptSecret(plain: string): string {
  const key = loadKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptSecret(stored: string): string {
  const key = loadKey();
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new SecretsConfigError("Unrecognised secret format");
  const [, ivB64, tagB64, ctB64] = parts;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretsConfigError(
      "Stored payment secret could not be decrypted (PAYMENT_SECRETS_KEY changed?). Re-enter the gateway keys"
    );
  }
}
