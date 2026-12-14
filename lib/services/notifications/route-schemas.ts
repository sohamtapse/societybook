import { z } from "zod";
import { uuid } from "@/lib/accounting/route-schemas";

export const notificationListQuery = z.object({
  unread: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
});
export const markReadBody = z.union([
  z.object({ ids: z.array(uuid).min(1).max(200) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
