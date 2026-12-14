import type { Instrumentation } from "next";

/**
 * Uncaught server errors (Server Component renders, Route Handlers that throw, Server Actions,
 * Proxy) are reported through lib/observability: server log, app_error_events and the optional
 * ERROR_WEBHOOK_URL. Errors that routes catch themselves are reported where they are mapped to 500.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportError } = await import("./lib/observability");
  const h = request.headers["x-request-id"];
  await reportError(err, {
    source: context.routeType,
    method: request.method,
    path: request.path,
    route: context.routePath,
    requestId: Array.isArray(h) ? h[0] : h,
  });
};
