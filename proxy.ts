import { NextResponse, type NextRequest } from "next/server";

/**
 * Runs before every API request.
 *
 * 1. CSRF defence. Auth cookies are SameSite=Lax, so browsers already refuse to send them on
 *    cross-site POSTs. On top of that, a state-changing request (anything but GET / HEAD / OPTIONS)
 *    that a browser marks as coming from another site is refused:
 *      - an Origin header that is not this site (or one of ALLOWED_ORIGINS), or
 *      - no Origin but Sec-Fetch-Site: cross-site.
 *    Server-to-server callers (payment webhooks, scripts) send neither and pass; webhooks are also
 *    verified by their signature.
 * 2. Request id. Each request gets an x-request-id (kept if a trusted proxy already set a valid one),
 *    passed to the route and returned in the response, so a user-reported error can be found in the
 *    logs and in app_error_events.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

function originAllowed(origin: string, request: NextRequest): boolean {
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false; // includes the opaque origin "null"
  }
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host");
  if (host && o.host === host) return true;
  if (o.origin === request.nextUrl.origin) return true;
  const extra = [process.env.APP_URL, ...(process.env.ALLOWED_ORIGINS ?? "").split(",")]
    .map((s) => s?.trim())
    .filter(Boolean) as string[];
  return extra.some((a) => {
    try {
      return new URL(a).origin === o.origin;
    } catch {
      return false;
    }
  });
}

export function proxy(request: NextRequest) {
  const incoming = request.headers.get("x-request-id");
  const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : crypto.randomUUID();

  if (!SAFE_METHODS.has(request.method) && !request.nextUrl.pathname.startsWith("/api/webhooks/")) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    const crossSite = origin ? !originAllowed(origin, request) : site === "cross-site";
    if (crossSite) {
      return NextResponse.json(
        { error: "Cross-site request refused", code: "CSRF_REJECTED" },
        { status: 403, headers: { "x-request-id": requestId } }
      );
    }
  }

  const forwarded = new Headers(request.headers);
  forwarded.set("x-request-id", requestId);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: "/api/:path*",
};
