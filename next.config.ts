import type { NextConfig } from "next";

/**
 * Security headers on every response. HSTS is sent only in production (HTTPS).
 *
 * The page Content-Security-Policy is deliberately limited to framing, <base> and plugins: a
 * script-src policy would block Razorpay Checkout and Next.js' inline bootstrap scripts without
 * nonces. It is applied to pages only: a header set here replaces the one a route sets, and file
 * downloads under /api send their own stricter policy (default-src 'none'; sandbox), which must win.
 * API responses still get X-Frame-Options: DENY.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const pageCsp = { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" };

const nextConfig: NextConfig = {
  /* config options here */
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/((?!api/).*)", headers: [pageCsp] },
    ];
  },
  cacheComponents: true,
  // pdfmake loads its standard-font metrics (pdfkit) from disk at runtime; keep both unbundled.
  // pdf-lib is patched at runtime (lib/services/documents/compress-pdf.ts), so there must be one copy.
  serverExternalPackages: ["pdfmake", "pdfkit", "pdf-lib"],
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
