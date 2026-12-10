import { NextRequest } from "next/server";
import { uuid } from "@/lib/accounting/route-schemas";
import { handleRazorpayWebhook } from "@/lib/services/collections/razorpay";

/**
 * Razorpay webhook for ONE society (each society registers this URL with its own webhook secret).
 * Public endpoint: authenticity = HMAC-SHA256(raw body, that society's webhook secret).
 * Retries and duplicate deliveries are de-duplicated by x-razorpay-event-id.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ societyId: string }> }) {
  const parsed = uuid.safeParse((await params).societyId);
  if (!parsed.success) return Response.json({ error: "Unknown endpoint" }, { status: 404 });
  const raw = await request.text();
  if (raw.length > 1_000_000) return Response.json({ error: "Payload too large" }, { status: 413 });
  try {
    const out = await handleRazorpayWebhook(
      parsed.data,
      raw,
      request.headers.get("x-razorpay-signature"),
      request.headers.get("x-razorpay-event-id")
    );
    return Response.json(out.body, { status: out.status });
  } catch (error) {
    console.error("POST /api/webhooks/razorpay error:", error);
    return Response.json({ error: "Processing failed" }, { status: 500 });
  }
}
