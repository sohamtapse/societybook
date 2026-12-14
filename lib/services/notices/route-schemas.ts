import { z } from "zod";
import { isoDate } from "@/lib/accounting/route-schemas";
import { AUDIENCES, CATEGORIES } from "./notices";

const fields = {
  title: z.string().trim().min(3).max(255),
  body: z.string().trim().min(3).max(20000),
  audience: z.enum(AUDIENCES).optional(),
  category: z.enum(CATEGORIES).optional(),
  isPinned: z.boolean().optional(),
  expiresOn: isoDate.nullable().optional(),
};

export const noticeCreateBody = z.object({ ...fields, publish: z.boolean().optional() }).strict();
export const noticeUpdateBody = z
  .object({ ...fields, title: fields.title.optional(), body: fields.body.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");
export const noticeListQuery = z.object({
  state: z.enum(["draft", "published", "archived", "all"]).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
export const residentNoticeQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});
