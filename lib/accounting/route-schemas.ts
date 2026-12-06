import { z } from "zod";
import { isValidIsoDate } from "./dates";

export const uuid = z.string().uuid();
export const isoDate = z.string().refine(isValidIsoDate, "Must be a valid YYYY-MM-DD date");
/** Money arrives as a decimal string (or number); the posting service re-validates exactly. */
export const moneyInput = z.union([z.string().max(32), z.number()]);

export const journalLineSchema = z.object({
  accountId: uuid,
  debit: moneyInput.optional(),
  credit: moneyInput.optional(),
  narration: z.string().max(500).optional(),
  flatId: uuid.nullish(),
  vendorId: uuid.nullish(),
  fundId: uuid.nullish(),
});

export const accountTypeSchema = z.enum(["asset", "liability", "equity", "income", "expense"]);
