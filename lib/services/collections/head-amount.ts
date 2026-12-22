import Decimal from "decimal.js";
import { fmt, money } from "@/lib/accounting/money";

/**
 * What one charge head bills one unit, before any special amount for that unit. Pure: shared by
 * the billing plan and the special-amounts screen (which shows the normal amount next to the
 * special one), so both always agree.
 */

export type CalculationMethod = "fixed_per_flat" | "per_sqft" | "per_unit_type";

export interface HeadForAmount {
  name: string;
  calculationMethod: string;
  defaultRate: string;
}

export interface UnitForAmount {
  areaSqFt: string | null;
  unitTypeId: string | null;
  unitTypeName: string | null;
}

/** head -> unit type -> rate (null = not charged for that type). */
export type TypeRateMap = Map<string, string | null>;

export type HeadAmount =
  | { kind: "amount"; amount: string; rate: string; quantity: string | null; method: CalculationMethod }
  /** The head is not charged to this kind of unit (per-unit-type rate set to "not charged"). */
  | { kind: "not_charged" }
  /** The unit cannot be billed on this head until something is filled in. */
  | { kind: "problem"; reason: string };

export function normalHeadAmount(h: HeadForAmount, unit: UnitForAmount, rates: TypeRateMap | undefined): HeadAmount {
  const method = h.calculationMethod as CalculationMethod;
  const base = money(h.defaultRate);
  if (method === "per_sqft") {
    if (!unit.areaSqFt || money(unit.areaSqFt).lte(0)) return { kind: "problem", reason: `Flat area is not set (needed for "${h.name}")` };
    const area = money(unit.areaSqFt);
    return {
      kind: "amount",
      amount: fmt(base.times(area).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)),
      rate: fmt(base),
      quantity: fmt(area),
      method,
    };
  }
  if (method === "per_unit_type") {
    if (!unit.unitTypeId) return { kind: "problem", reason: `Unit type is not set (needed for "${h.name}")` };
    if (!rates?.has(unit.unitTypeId)) return { kind: "problem", reason: `No rate for ${unit.unitTypeName ?? "this unit type"} on "${h.name}"` };
    const r = rates.get(unit.unitTypeId);
    if (r === null || r === undefined) return { kind: "not_charged" };
    return { kind: "amount", amount: fmt(money(r)), rate: fmt(money(r)), quantity: null, method };
  }
  return { kind: "amount", amount: fmt(base), rate: fmt(base), quantity: null, method: "fixed_per_flat" };
}
