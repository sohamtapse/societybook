import { z } from "zod";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { PRIORITIES, REPORTED_VIA, STATUS_ACTIONS, STATUSES, VISIBILITIES } from "./complaints";

const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const phone = z
  .string()
  .trim()
  .max(20)
  .regex(/^[0-9+()\- ]*$/, "Use digits, spaces, +, - and brackets only")
  .nullable()
  .optional();

export const complaintCreateBody = z
  .object({
    flatId: uuid.nullable().optional(),
    categoryId: uuid,
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().min(3).max(4000),
    priority: z.enum(PRIORITIES).optional(),
    reportedByName: optText(120),
    reportedByPhone: phone,
    reportedVia: z.enum(REPORTED_VIA).optional(),
    location: optText(200),
    dueDate: isoDate.nullable().optional(),
    assignedToUserId: uuid.nullable().optional(),
  })
  .strict();

/** A complaint raised by a resident. The flat always comes from the session, never from the body. */
export const residentComplaintBody = z
  .object({
    categoryId: uuid,
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().min(3).max(4000),
    location: optText(200),
    visibility: z.enum(VISIBILITIES),
  })
  .strict();

export const complaintUpdateBody = z
  .object({
    flatId: uuid.nullable().optional(),
    categoryId: uuid.optional(),
    title: z.string().trim().min(3).max(200).optional(),
    description: z.string().trim().min(3).max(4000).optional(),
    reportedByName: optText(120),
    reportedByPhone: phone,
    reportedVia: z.enum([...REPORTED_VIA, "portal"]).optional(),
    location: optText(200),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

export const assignBody = z.object({ assignedToUserId: uuid.nullable(), note: optText(1000) }).strict();
export const triageBody = z
  .object({ priority: z.enum(PRIORITIES).optional(), dueDate: isoDate.nullable().optional() })
  .strict()
  .refine((v) => v.priority !== undefined || v.dueDate !== undefined, "Send priority and/or dueDate");
export const statusBody = z.object({ action: z.enum(STATUS_ACTIONS), note: optText(4000) }).strict();
export const commentBody = z.object({ body: z.string().trim().min(1).max(4000), isInternal: z.boolean().optional() }).strict();

export const categoryCreateBody = z
  .object({ name: z.string().trim().min(2).max(64), description: optText(500), sortOrder: z.number().int().min(0).max(10000).optional() })
  .strict();
export const categoryUpdateBody = z
  .object({
    name: z.string().trim().min(2).max(64).optional(),
    description: optText(500),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

const statusList = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.enum(STATUSES)).max(5));

export const listQuery = z.object({
  status: statusList.optional(),
  priority: z.enum(PRIORITIES).optional(),
  categoryId: uuid.optional(),
  flatId: uuid.optional(),
  assignedTo: z.union([z.enum(["me", "unassigned"]), uuid]).optional(),
  overdue: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(["newest", "oldest", "priority", "due"]).optional(),
});

export function queryObject(url: string) {
  const out: Record<string, string> = {};
  for (const [k, v] of new URL(url).searchParams) if (v !== "") out[k] = v;
  return out;
}

