import { z } from "zod";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { AUDIENCES, FREQUENCIES, MAX_REMIND_DAYS, REPEAT_BY } from "./schedule";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be a time like 11:00");
const longText = z.string().trim().max(20000).nullable();
const frequencyMonths = z.literal(FREQUENCIES);
const repeatBy = z.enum(REPEAT_BY);

const place = {
  title: z.string().trim().min(3).max(200),
  startTime: clock,
  endTime: clock.nullable(),
  venue: z.string().trim().min(2).max(255),
  remindDays: z.number().int().min(1).max(MAX_REMIND_DAYS),
};
const people = {
  audience: z.enum(AUDIENCES),
  inviteeIds: z.array(uuid).max(200),
};
const changed = (v: object) => Object.keys(v).length > 0;

export const meetingCreateBody = z
  .object({
    ...place,
    ...people,
    meetingDate: isoDate,
    endTime: place.endTime.optional(),
    remindDays: place.remindDays.optional(),
    inviteeIds: people.inviteeIds.optional(),
    agenda: longText.optional(),
    /** Left out for a single meeting. */
    repeat: z.object({ frequencyMonths, repeatBy }).strict().optional(),
  })
  .strict();

export const meetingUpdateBody = z
  .object({ ...place, ...people, meetingDate: isoDate, agenda: longText, minutes: longText, shareMinutes: z.boolean() })
  .partial()
  .strict()
  .refine(changed, "Nothing to change");

export const meetingStatusBody = z
  .object({ action: z.enum(["held", "cancel", "reopen"]), reason: z.string().trim().max(500).optional() })
  .strict();

export const planUpdateBody = z
  .object({ ...place, frequencyMonths, repeatBy, nextDate: isoDate, isActive: z.boolean() })
  .partial()
  .strict()
  .refine(changed, "Nothing to change");

export const meetingListQuery = z.object({
  scope: z.enum(["upcoming", "past"]).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
