import { NextRequest } from "next/server";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { AuthorizationError } from "@/lib/auth/context";
import { formatParam, requireAnyPermission, staffName } from "@/lib/services/bank/route-helpers";
import { societyIdentity } from "@/lib/services/reports/common";
import { isReportKey, REPORTS } from "@/lib/services/reports/documents";
import { renderReport } from "@/lib/services/reports/export";

/**
 * GET /api/admin/reports/{report}?format=json|csv|xlsx|pdf&...
 * JSON returns { report, data, document } (document = the export table model, for on-screen display).
 * Reports: cash-book, bank-book, general-ledger, trial-balance, balance-sheet, income-expenditure,
 * receivables, payables, bank-reconciliation, fund-schedule, year-closing, audit-observations.
 * File formats also need reports.export.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ report: string }> }) {
  try {
    const key = (await params).report;
    if (!isReportKey(key)) throw new AccountingError("Unknown report", "NOT_FOUND", 404);
    const def = REPORTS[key];
    const staff = await requireAnyPermission(def.permission);
    const sp = Object.fromEntries(new URL(request.url).searchParams);
    const format = formatParam.parse(sp.format || undefined);
    if (format !== "json" && !staff.isSystemAdmin && !staff.permissions?.has("reports.export")) {
      throw new AuthorizationError("Missing required permission: reports.export");
    }
    const rest = { ...sp };
    delete rest.format;
    const input = def.schema.parse(rest);
    // Each entry pairs its own schema with its own run/toDoc; the union erases that link for TS.
    const run = def.run as (soc: string, p: unknown) => Promise<unknown>;
    const data = await run(staff.societyId, input);
    const toDoc = def.toDoc as (d: unknown) => Omit<Parameters<typeof renderReport>[0], "society" | "generatedAt" | "generatedBy">;
    if (format === "json") {
      // `document` is the same table model the CSV / Excel / PDF files are built from, so the
      // on-screen report always matches the download.
      const { title, period, filters, sections, notes, fileName } = toDoc(data);
      return Response.json({ report: key, data, document: { title, period, filters, sections, notes: notes ?? [], fileName } });
    }

    const [society, generatedBy] = await Promise.all([societyIdentity(staff.societyId), staffName(staff.id)]);
    const doc = { ...toDoc(data), society, generatedAt: new Date(), generatedBy };
    const response = await renderReport(doc, format);
    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "report.export",
      entityType: "report",
      metadata: { report: key, format, params: input as Record<string, unknown> },
    });
    return response;
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/reports/[report]");
  }
}
