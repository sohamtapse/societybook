import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { paymentGatewayEvents, payments, societies } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money } from "@/lib/accounting/money";
import { decryptSecret } from "@/lib/crypto/secrets";
import { getFlatLabels, todayIst } from "./common";
import { confirmPaymentInTx, MAX_PAYMENT, newPaymentId, type Payment } from "./payments";
import { getGatewayRow } from "./settings";

/**
 * Per-society Razorpay: every call uses ONLY the keys of the society that owns the payment
 * (society id always comes from the session or from a webhook URL whose signature we verify
 * with that society's own webhook secret). Money settles into the society's Razorpay account.
 */

interface Creds {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  isActive: boolean;
}

async function loadCreds(societyId: string, opts: { requireActive: boolean }): Promise<Creds> {
  const g = await getGatewayRow(societyId);
  if (!g || (opts.requireActive && !g.isActive)) {
    throw new AccountingError("Online payment is not enabled for this society", "GATEWAY_DISABLED", 409);
  }
  return {
    keyId: g.keyId,
    keySecret: decryptSecret(g.keySecretEncrypted),
    webhookSecret: decryptSecret(g.webhookSecretEncrypted),
    isActive: g.isActive,
  };
}

function apiBase() {
  return (process.env.RAZORPAY_API_BASE || "https://api.razorpay.com").replace(/\/$/, "");
}

async function rzp<T>(creds: Pick<Creds, "keyId" | "keySecret">, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        Authorization: "Basic " + Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64"),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new AccountingError("Could not reach Razorpay. Please try again", "GATEWAY_UNREACHABLE", 502);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { description?: string; code?: string } };
  if (!res.ok) {
    const desc = json?.error?.description || `HTTP ${res.status}`;
    if (res.status === 401) {
      throw new AccountingError("Razorpay rejected the society's API keys (check Key ID / secret)", "GATEWAY_AUTH", 502);
    }
    throw new AccountingError(`Razorpay: ${desc}`, "GATEWAY_ERROR", 502);
  }
  return json as T;
}

interface RzpOrder {
  id: string;
  amount: number;
  currency: string;
  status: string;
}
interface RzpPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  method?: string;
  error_description?: string | null;
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function checkoutSignature(orderId: string, paymentId: string, keySecret: string) {
  return createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
}
export function webhookSignature(rawBody: string, webhookSecret: string) {
  return createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
}

function toPaise(amount: string): number {
  return Number(money(amount).times(100).toFixed(0));
}

/** Verifies an API key pair by listing one order. */
export async function testGatewayConnection(societyId: string) {
  const creds = await loadCreds(societyId, { requireActive: false });
  await rzp(creds, "GET", "/v1/orders?count=1");
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Resident checkout
// ---------------------------------------------------------------------------------------------

export async function createResidentOrder(input: {
  societyId: string;
  flatId: string;
  portalAccountId: string;
  amount: string | number;
  idempotencyKey?: string | null;
}) {
  const creds = await loadCreds(input.societyId, { requireActive: true });
  const amount = money(String(input.amount));
  if (amount.decimalPlaces() > 2 || amount.lt(1)) throw new AccountingError("Minimum online payment is ₹1.00", "INVALID_AMOUNT", 400);
  if (amount.gt(MAX_PAYMENT)) throw new AccountingError("Amount is too large for a single payment", "INVALID_AMOUNT", 400);

  const idem = input.idempotencyKey?.trim() || null;
  if (idem) {
    const [prior] = await db
      .select()
      .from(payments)
      .where(and(eq(payments.societyId, input.societyId), eq(payments.idempotencyKey, idem)))
      .limit(1);
    if (prior && prior.flatId === input.flatId && prior.gatewayOrderId && prior.status === "initiated") {
      return checkoutPayload(input.societyId, prior, creds.keyId);
    }
    if (prior) throw new AccountingError("This checkout was already used. Start a new payment", "IDEMPOTENCY_CONFLICT", 409);
  }

  const paymentId = newPaymentId();
  const [p] = await db
    .insert(payments)
    .values({
      id: paymentId,
      societyId: input.societyId,
      flatId: input.flatId,
      paymentMode: "razorpay",
      amount: fmt(amount),
      paymentDate: todayIst(),
      submittedByType: "resident",
      submittedById: input.portalAccountId,
      status: "initiated",
      idempotencyKey: idem,
    })
    .returning();

  try {
    const order = await rzp<RzpOrder>(creds, "POST", "/v1/orders", {
      amount: toPaise(p.amount),
      currency: "INR",
      receipt: p.id.replace(/-/g, "").slice(0, 40),
      notes: { society_id: input.societyId, flat_id: input.flatId, payment_id: p.id },
    });
    if (!order?.id || order.amount !== toPaise(p.amount)) {
      throw new AccountingError("Razorpay returned an unexpected order", "GATEWAY_ERROR", 502);
    }
    const [u] = await db
      .update(payments)
      .set({ gatewayOrderId: order.id, updatedAt: new Date() })
      .where(and(eq(payments.societyId, input.societyId), eq(payments.id, p.id)))
      .returning();
    return checkoutPayload(input.societyId, u, creds.keyId);
  } catch (e) {
    await db
      .update(payments)
      .set({ status: "failed", failureReason: e instanceof Error ? e.message.slice(0, 500) : "Order creation failed", updatedAt: new Date() })
      .where(and(eq(payments.societyId, input.societyId), eq(payments.id, p.id)));
    throw e;
  }
}

async function checkoutPayload(societyId: string, p: Payment, keyId: string) {
  const [[society], [flat]] = await Promise.all([
    db.select({ name: societies.name }).from(societies).where(eq(societies.id, societyId)).limit(1),
    getFlatLabels(db, societyId, [p.flatId]),
  ]);
  return {
    paymentId: p.id,
    orderId: p.gatewayOrderId!,
    keyId,
    amount: p.amount,
    amountPaise: toPaise(p.amount),
    currency: "INR",
    name: society?.name ?? "Society maintenance",
    description: `Maintenance · Flat ${flat?.label ?? ""}`,
  };
}

/**
 * The browser's success callback. The HMAC proves Razorpay issued this (order, payment) pair for
 * this society's keys; we still fetch the payment to confirm it is captured for the right amount.
 */
export async function verifyResidentCheckout(input: {
  societyId: string;
  flatId: string;
  orderId: string;
  gatewayPaymentId: string;
  signature: string;
}) {
  const [p] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.societyId, input.societyId), eq(payments.gatewayOrderId, input.orderId)))
    .limit(1);
  if (!p || p.flatId !== input.flatId) throw new AccountingError("Payment not found", "NOT_FOUND", 404);
  const creds = await loadCreds(input.societyId, { requireActive: false });
  if (!safeEqualHex(checkoutSignature(input.orderId, input.gatewayPaymentId, creds.keySecret), input.signature.trim())) {
    throw new AccountingError("Payment signature did not verify", "BAD_SIGNATURE", 400);
  }
  await recordEvent(input.societyId, `checkout:${input.gatewayPaymentId}`, "checkout.success", input.orderId, input.gatewayPaymentId, null);
  return settleFromGateway(input.societyId, creds, p, input.gatewayPaymentId, "checkout");
}

/** Pull the payment from Razorpay and confirm it when captured (capturing an authorised one). */
async function settleFromGateway(
  societyId: string,
  creds: Creds,
  p: Payment,
  gatewayPaymentId: string,
  source: string
) {
  let gp = await rzp<RzpPayment>(creds, "GET", `/v1/payments/${encodeURIComponent(gatewayPaymentId)}`);
  if (gp.order_id !== p.gatewayOrderId) throw new AccountingError("Gateway payment belongs to another order", "GATEWAY_MISMATCH", 422);
  if (gp.amount !== toPaise(p.amount) || gp.currency !== "INR") {
    throw new AccountingError("Gateway amount does not match this payment", "AMOUNT_MISMATCH", 422);
  }
  if (gp.status === "authorized") {
    gp = await rzp<RzpPayment>(creds, "POST", `/v1/payments/${encodeURIComponent(gatewayPaymentId)}/capture`, {
      amount: gp.amount,
      currency: "INR",
    });
  }
  if (gp.status !== "captured") {
    return { status: p.status, confirmed: false, gatewayStatus: gp.status };
  }
  const r = await confirmGatewayPayment(societyId, p.gatewayOrderId!, gp.id, gp.amount, source);
  return { status: "approved", confirmed: true, gatewayStatus: gp.status, receiptId: r.receiptId, receiptNumber: r.receiptNumber };
}

/** Idempotent: replays (webhook retries, callback + webhook racing) return the existing receipt. */
export async function confirmGatewayPayment(
  societyId: string,
  orderId: string,
  gatewayPaymentId: string,
  amountPaise: number,
  source: string
): Promise<{ paymentId: string; receiptId: string | null; receiptNumber: string | null; replay: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM payments WHERE society_id = ${societyId} AND gateway_order_id = ${orderId} FOR UPDATE`);
    const [p] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.societyId, societyId), eq(payments.gatewayOrderId, orderId)))
      .limit(1);
    if (!p) throw new AccountingError("No payment for this gateway order", "UNKNOWN_ORDER", 404);
    if (p.status === "approved" || p.status === "reversed") {
      if (p.gatewayPaymentId && p.gatewayPaymentId !== gatewayPaymentId) {
        throw new AccountingError(
          `Order ${orderId} was already settled by ${p.gatewayPaymentId}; ${gatewayPaymentId} needs a manual refund/review`,
          "DUPLICATE_CAPTURE",
          409
        );
      }
      const r = await tx.execute(sql`SELECT id, receipt_number FROM receipts WHERE society_id = ${societyId} AND payment_id = ${p.id}`);
      const row = r.rows[0] as { id: string; receipt_number: string } | undefined;
      return { paymentId: p.id, receiptId: row?.id ?? null, receiptNumber: row?.receipt_number ?? null, replay: true };
    }
    if (amountPaise !== toPaise(p.amount)) {
      throw new AccountingError("Gateway amount does not match this payment", "AMOUNT_MISMATCH", 422);
    }
    const [withId] = await tx
      .update(payments)
      .set({ gatewayPaymentId, updatedAt: new Date() })
      .where(and(eq(payments.societyId, societyId), eq(payments.id, p.id)))
      .returning();
    const c = await confirmPaymentInTx(tx, {
      societyId,
      payment: withId,
      postingDate: todayIst() < p.paymentDate ? p.paymentDate : todayIst(),
      userId: null,
    });
    void source;
    return { paymentId: p.id, receiptId: c.receipt.id, receiptNumber: c.receipt.receiptNumber, replay: false };
  });
}

// ---------------------------------------------------------------------------------------------
// Webhooks: POST /api/webhooks/razorpay/<societyId>
// ---------------------------------------------------------------------------------------------

async function recordEvent(
  societyId: string,
  eventId: string,
  eventType: string,
  orderId: string | null,
  gatewayPaymentId: string | null,
  payload: unknown
): Promise<{ id: string; duplicateOf: string | null }> {
  const inserted = await db
    .insert(paymentGatewayEvents)
    .values({
      societyId,
      provider: "razorpay",
      eventId: eventId.slice(0, 128),
      eventType: eventType.slice(0, 64),
      gatewayOrderId: orderId,
      gatewayPaymentId,
      payload: payload as object,
    })
    .onConflictDoNothing()
    .returning({ id: paymentGatewayEvents.id });
  if (inserted.length) return { id: inserted[0].id, duplicateOf: null };
  const [prior] = await db
    .select({ id: paymentGatewayEvents.id, status: paymentGatewayEvents.processingStatus })
    .from(paymentGatewayEvents)
    .where(
      and(
        eq(paymentGatewayEvents.societyId, societyId),
        eq(paymentGatewayEvents.provider, "razorpay"),
        eq(paymentGatewayEvents.eventId, eventId.slice(0, 128))
      )
    )
    .limit(1);
  // An event that previously errored may be retried; a processed/ignored one is a pure duplicate.
  return { id: prior.id, duplicateOf: prior.status === "processed" || prior.status === "ignored" ? prior.id : null };
}

async function markEvent(id: string, status: "processed" | "ignored" | "error", error?: string) {
  await db
    .update(paymentGatewayEvents)
    .set({ processingStatus: status, error: error?.slice(0, 1000) ?? null, processedAt: new Date() })
    .where(eq(paymentGatewayEvents.id, id));
}

interface WebhookBody {
  event?: string;
  payload?: {
    payment?: { entity?: RzpPayment };
    order?: { entity?: RzpOrder };
  };
}

export type WebhookOutcome = { status: number; body: Record<string, unknown> };

export async function handleRazorpayWebhook(
  societyId: string,
  rawBody: string,
  signature: string | null,
  eventIdHeader: string | null
): Promise<WebhookOutcome> {
  const g = await getGatewayRow(societyId);
  if (!g) return { status: 404, body: { error: "Unknown endpoint" } };
  const webhookSecret = decryptSecret(g.webhookSecretEncrypted);
  if (!signature || !safeEqualHex(webhookSignature(rawBody, webhookSecret), signature.trim())) {
    return { status: 401, body: { error: "Invalid signature" } };
  }
  let body: WebhookBody;
  try {
    body = JSON.parse(rawBody) as WebhookBody;
  } catch {
    return { status: 400, body: { error: "Invalid JSON" } };
  }
  const event = body.event ?? "unknown";
  const entity = body.payload?.payment?.entity;
  const orderId = entity?.order_id ?? body.payload?.order?.entity?.id ?? null;
  const eventId = eventIdHeader?.trim() || "sha256:" + createHash("sha256").update(rawBody).digest("hex");

  const ev = await recordEvent(societyId, eventId, event, orderId, entity?.id ?? null, body);
  if (ev.duplicateOf) return { status: 200, body: { ok: true, duplicate: true } };

  try {
    if ((event === "payment.captured" || event === "order.paid") && entity && orderId) {
      const r = await confirmGatewayPayment(societyId, orderId, entity.id, entity.amount, `webhook:${event}`);
      await markEvent(ev.id, "processed");
      return { status: 200, body: { ok: true, receiptNumber: r.receiptNumber, replay: r.replay } };
    }
    if (event === "payment.failed" && entity && orderId) {
      await db
        .update(payments)
        .set({ status: "failed", failureReason: entity.error_description?.slice(0, 500) ?? "Payment failed", updatedAt: new Date() })
        .where(and(eq(payments.societyId, societyId), eq(payments.gatewayOrderId, orderId), eq(payments.status, "initiated")));
      await markEvent(ev.id, "processed");
      return { status: 200, body: { ok: true } };
    }
    await markEvent(ev.id, "ignored", `Event ${event} is not used`);
    return { status: 200, body: { ok: true, ignored: true } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await markEvent(ev.id, "error", msg);
    if (e instanceof AccountingError && e.code === "UNKNOWN_ORDER") {
      // Not ours (e.g. a payment made outside this app on the same Razorpay account).
      await markEvent(ev.id, "ignored", msg);
      return { status: 200, body: { ok: true, ignored: true } };
    }
    if (e instanceof AccountingError && e.status < 500) {
      // Permanent problem (amount mismatch, duplicate capture, closed year...): logged for staff, no retry storm.
      return { status: 200, body: { ok: false, error: msg } };
    }
    return { status: 500, body: { error: "Processing failed; will retry" } };
  }
}

// ---------------------------------------------------------------------------------------------
// Staff: reconcile one online payment with Razorpay (e.g. webhook missed / FY created late).
// ---------------------------------------------------------------------------------------------

export async function syncPaymentWithGateway(societyId: string, paymentId: string) {
  const [p] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.societyId, societyId), eq(payments.id, paymentId)))
    .limit(1);
  if (!p) throw new AccountingError("Payment not found", "NOT_FOUND", 404);
  if (p.paymentMode !== "razorpay" || !p.gatewayOrderId) {
    throw new AccountingError("This is not an online gateway payment", "NOT_GATEWAY", 409);
  }
  if (p.status === "approved" || p.status === "reversed") return { status: p.status, confirmed: p.status === "approved" };
  const creds = await loadCreds(societyId, { requireActive: false });
  const list = await rzp<{ items: RzpPayment[] }>(creds, "GET", `/v1/orders/${encodeURIComponent(p.gatewayOrderId)}/payments`);
  const items = list.items ?? [];
  const best = items.find((i) => i.status === "captured") ?? items.find((i) => i.status === "authorized");
  if (!best) {
    const failed = items.find((i) => i.status === "failed");
    if (failed && p.status === "initiated") {
      await db
        .update(payments)
        .set({ status: "failed", failureReason: failed.error_description ?? "Payment failed", updatedAt: new Date() })
        .where(and(eq(payments.societyId, societyId), eq(payments.id, p.id)));
      return { status: "failed", confirmed: false };
    }
    return { status: p.status, confirmed: false, gatewayStatus: items[0]?.status ?? "no_attempt" };
  }
  return settleFromGateway(societyId, creds, p, best.id, "staff-sync");
}
