import { NextRequest } from "next/server";
import { z } from "zod";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { checkStatement, importStatement, listImports } from "@/lib/services/bank/imports";
import { BANK_VIEW, moneyString, requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { MAX_STATEMENT_BYTES } from "@/lib/services/bank/statement-parser";
import { requireSocietyStaff } from "@/lib/auth/context";

export async function GET(request: NextRequest) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const accountId = new URL(request.url).searchParams.get("accountId") || undefined;
    return Response.json({ imports: await listImports(staff.societyId, accountId ? uuid.parse(accountId) : undefined) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/imports");
  }
}

const col = z.coerce.number().int().min(0).max(200);
const mappingSchema = z.object({
  headerRow: z.coerce.number().int().min(0).max(1000),
  date: col,
  description: col,
  reference: col.optional(),
  debit: col.optional(),
  credit: col.optional(),
  amount: col.optional(),
  drCr: col.optional(),
  balance: col.optional(),
  dateOrder: z.enum(["dmy", "mdy", "ymd"]).optional(),
});

const fieldsSchema = z.object({
  accountId: uuid,
  openingBalance: moneyString.optional(),
  notes: z.string().max(2000).optional(),
  mapping: z
    .string()
    .optional()
    .transform((s, ctx) => {
      if (!s) return undefined;
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "mapping must be JSON" });
        return z.NEVER;
      }
    })
    .pipe(mappingSchema.optional()),
  preview: z.enum(["0", "1", "true", "false"]).optional(),
});

/**
 * multipart/form-data: file, accountId, openingBalance?, mapping? (JSON), notes?, preview?
 * With preview=1 the file is only parsed and checked (nothing is stored). Otherwise it is imported:
 * stored as evidence, rows saved, and matches suggested. No accounting entry is created.
 */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile");
    const len = Number(request.headers.get("content-length") ?? "0");
    if (len > MAX_STATEMENT_BYTES + 64 * 1024) {
      throw new AccountingError("The statement file must be under 5 MB", "FILE_TOO_LARGE", 413);
    }
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("Attach the statement file", "FILE_REQUIRED", 400);
    if (file.size > MAX_STATEMENT_BYTES) throw new AccountingError("The statement file must be under 5 MB", "FILE_TOO_LARGE", 413);
    const fields = fieldsSchema.parse(
      Object.fromEntries(
        ["accountId", "openingBalance", "notes", "mapping", "preview"]
          .map((k) => [k, form.get(k)])
          .filter(([, v]) => typeof v === "string" && v !== "")
      )
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    const common = {
      societyId: staff.societyId,
      accountId: fields.accountId,
      fileName: file.name,
      bytes,
      mapping: fields.mapping ?? null,
      openingBalance: fields.openingBalance ?? null,
    };
    if (fields.preview === "1" || fields.preview === "true") {
      const check = await checkStatement(common);
      return Response.json({ preview: check });
    }
    const result = await importStatement({ ...common, userId: staff.id, notes: fields.notes ?? null });
    return Response.json({ success: true, ...result }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/imports");
  }
}
