import { z } from "zod";
import { moneyInput, uuid } from "@/lib/accounting/route-schemas";

/** Request schema for setting a special amount (one unit, one charge head). */
export const overrideSchema = z.object({
  headId: uuid,
  flatId: uuid,
  amount: moneyInput,
  reason: z.string().trim().min(3, "Give the reason (at least 3 characters)").max(500),
});
