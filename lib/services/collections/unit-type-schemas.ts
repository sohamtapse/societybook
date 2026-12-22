import { z } from "zod";
import { moneyInput, uuid } from "@/lib/accounting/route-schemas";

/** Request schemas shared by the unit-type and charge-head routes. */

export const typeRatesSchema = z
  .array(z.object({ unitTypeId: uuid, rate: moneyInput.nullable() }))
  .max(200);

export const unitTypeSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "Code: letters, digits, - or _ (max 32)"),
  name: z.string().trim().min(1).max(64),
  usage: z.enum(["residential", "commercial"]),
  displayOrder: z.number().int().min(0).max(1000).optional(),
});

export const unitTypePatchSchema = unitTypeSchema
  .extend({ displayOrder: z.number().int().min(0).max(1000), isActive: z.boolean() })
  .partial();

export const assignSchema = z.object({
  flatIds: z.array(uuid).min(1).max(5000),
  unitTypeId: uuid.nullable(),
});
