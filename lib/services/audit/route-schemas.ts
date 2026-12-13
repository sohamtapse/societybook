import { z } from "zod";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { AUDIT_TYPES, SEVERITIES } from "./audits";

const text = (max: number) => z.string().trim().max(max);

export const createSessionSchema = z.object({
  financialYearId: uuid,
  auditType: z.enum(AUDIT_TYPES).default("statutory"),
  title: text(255).nullish(),
  scope: text(4000).nullish(),
  auditorName: text(255).min(2),
  auditorFirm: text(255).nullish(),
  auditorUserId: uuid.nullish(),
});

export const updateSessionSchema = z
  .object({
    auditType: z.enum(AUDIT_TYPES).optional(),
    title: text(255).nullish(),
    scope: text(4000).nullish(),
    auditorName: text(255).min(2).optional(),
    auditorFirm: text(255).nullish(),
    auditorUserId: uuid.nullish(),
  })
  .strict();

export const sessionStatusSchema = z.object({
  action: z.enum(["submit", "close", "reopen"]),
  reason: text(1000).optional(),
});

export const observationSchema = z.object({
  title: text(255).min(3),
  description: text(8000).min(3),
  severity: z.enum(SEVERITIES).default("medium"),
  category: text(64).nullish(),
  referenceText: text(255).nullish(),
  journalEntryId: uuid.nullish(),
  dueDate: isoDate.nullish(),
});

export const observationUpdateSchema = z
  .object({
    title: text(255).min(3).optional(),
    description: text(8000).min(3).optional(),
    severity: z.enum(SEVERITIES).optional(),
    category: text(64).nullish(),
    referenceText: text(255).nullish(),
    journalEntryId: uuid.nullish(),
    dueDate: isoDate.nullish(),
  })
  .strict();

export const respondSchema = z.object({ response: text(8000).min(3) });
export const verifySchema = z.object({ decision: z.enum(["accept", "return"]), remarks: text(8000).optional() });
