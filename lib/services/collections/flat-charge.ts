import { and, eq } from "drizzle-orm";
import { maintenanceHeadRates, maintenanceHeads } from "@/db/schema";
import { fmt, money } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";
import type { FlatLabel } from "./common";
import { normalHeadAmount, type CalculationMethod, type TypeRateMap } from "./head-amount";
import { loadOverrides } from "./unit-overrides";

/**
 * What one flat is charged for ONE MONTH, head by head: special amount if the unit has one, else the
 * head's normal amount. The billing run and the pay-ahead amounts both use it, so what a member is
 * asked to pay ahead is exactly what will be billed.
 */

export type LineMethod = CalculationMethod | "unit_override";
export type HeadRow = typeof maintenanceHeads.$inferSelect;

export interface MonthlyLine {
  head: HeadRow;
  /** For one month; always more than zero. */
  amount: string;
  method: LineMethod;
  rate: string;
  quantity: string | null;
  unitTypeName: string | null;
}

export interface ChargeContext {
  heads: HeadRow[];
  /** head -> unit type -> rate (null = not charged for that type). */
  typeRates: Map<string, TypeRateMap>;
  /** "head|flat" -> special amount. */
  overrides: Awaited<ReturnType<typeof loadOverrides>>;
}

export async function loadChargeContext(conn: DbOrTx, societyId: string, heads: HeadRow[]): Promise<ChargeContext> {
  const typeRates = new Map<string, Map<string, string | null>>();
  if (heads.some((h) => h.calculationMethod === "per_unit_type")) {
    const rows = await conn
      .select({
        headId: maintenanceHeadRates.headId,
        unitTypeId: maintenanceHeadRates.unitTypeId,
        isApplicable: maintenanceHeadRates.isApplicable,
        rate: maintenanceHeadRates.rate,
      })
      .from(maintenanceHeadRates)
      .where(and(eq(maintenanceHeadRates.societyId, societyId)));
    for (const r of rows) {
      if (!typeRates.has(r.headId)) typeRates.set(r.headId, new Map());
      typeRates.get(r.headId)!.set(r.unitTypeId, r.isApplicable ? r.rate : null);
    }
  }
  return { heads, typeRates, overrides: await loadOverrides(conn, societyId) };
}

export function monthlyLines(ctx: ChargeContext, f: FlatLabel): { lines: MonthlyLine[]; problem: string | null } {
  const lines: MonthlyLine[] = [];
  for (const h of ctx.heads) {
    const special = ctx.overrides.get(`${h.id}|${f.id}`);
    if (special !== undefined) {
      // A special amount replaces the head's normal amount (0 = not charged to this unit).
      if (money(special).gt(0)) {
        const amount = fmt(money(special));
        lines.push({ head: h, amount, method: "unit_override", rate: amount, quantity: null, unitTypeName: f.unitTypeName });
      }
      continue;
    }
    const normal = normalHeadAmount(h, f, ctx.typeRates.get(h.id));
    if (normal.kind === "problem") return { lines: [], problem: normal.reason };
    if (normal.kind === "not_charged" || !money(normal.amount).gt(0)) continue;
    lines.push({
      head: h,
      amount: normal.amount,
      method: normal.method,
      rate: normal.rate,
      quantity: normal.quantity,
      unitTypeName: normal.method === "per_unit_type" ? f.unitTypeName : null,
    });
  }
  return { lines, problem: null };
}
