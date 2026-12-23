import { db } from "@/db";

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | DbTx;

export const SOURCE_TYPES = [
  "manual",
  "opening_balance",
  "maintenance_demand",
  "payment_receipt",
  "advance_adjustment",
  "year_discount",
  "bill",
  "vendor_payment",
  "fund_transaction",
  "bank_adjustment",
  "year_closing",
  "reversal",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
