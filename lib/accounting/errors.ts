import { ZodError } from "zod";
import { AuthenticationError, AuthorizationError } from "@/lib/auth/context";
import { MoneyError } from "./money";
import { SecretsConfigError } from "@/lib/crypto/secrets";
import { reportErrorLater } from "@/lib/observability";

export class AccountingError extends Error {
  constructor(
    message: string,
    public readonly code: string = "ACCOUNTING_ERROR",
    public readonly status: number = 422,
    /** Optional structured detail returned to the client (e.g. row-level validation errors). */
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AccountingError";
  }
}

/** Walks the cause chain: drizzle wraps driver errors, hiding the PG code/message. */
function rootCauses(error: unknown): Array<{ message?: string; code?: string }> {
  const out: Array<{ message?: string; code?: string }> = [];
  let cur: unknown = error;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    out.push(cur as { message?: string; code?: string });
    cur = (cur as { cause?: unknown }).cause;
  }
  return out;
}

/**
 * Single error -> HTTP response mapper for accounting routes.
 * Never leaks stack traces / SQL; DB-trigger rejections ("ACCOUNTING: ...") are surfaced as 422.
 */
export function accountingErrorResponse(error: unknown, label: string): Response {
  if (error instanceof AuthenticationError) {
    return Response.json({ error: error.message }, { status: 401 });
  }
  if (error instanceof AuthorizationError) {
    return Response.json({ error: error.message }, { status: 403 });
  }
  if (error instanceof AccountingError) {
    return Response.json(
      { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
      { status: error.status }
    );
  }
  if (error instanceof SecretsConfigError) {
    reportErrorLater(error, { source: "handled", label });
    return Response.json({ error: error.message, code: "SECRETS_NOT_CONFIGURED" }, { status: 503 });
  }
  if (error instanceof MoneyError) {
    return Response.json({ error: error.message, code: "INVALID_AMOUNT" }, { status: 400 });
  }
  if (error instanceof ZodError) {
    return Response.json({ error: "Validation failed", details: error.format() }, { status: 400 });
  }
  if (error instanceof SyntaxError) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  for (const c of rootCauses(error)) {
    if (typeof c.message === "string") {
      const m = c.message.match(/ACCOUNTING: (.*)/);
      if (m) return Response.json({ error: m[1].split("\n")[0], code: "DB_GUARD" }, { status: 422 });
    }
    if (c.code === "23505") {
      return Response.json({ error: "Duplicate record", code: "DUPLICATE" }, { status: 409 });
    }
    if (c.code === "23503") {
      return Response.json(
        { error: "Referenced record does not exist or is still in use", code: "FK_VIOLATION" },
        { status: 409 }
      );
    }
  }
  reportErrorLater(error, { source: "handled", label });
  return Response.json({ error: "Internal server error" }, { status: 500 });
}

export function isUniqueViolation(error: unknown, constraintHint?: string): boolean {
  return rootCauses(error).some(
    (c) =>
      c.code === "23505" &&
      (!constraintHint ||
        String((c as { constraint?: string }).constraint ?? c.message ?? "").includes(constraintHint))
  );
}
