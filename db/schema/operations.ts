import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  time,
  timestamp,
  date,
  index,
  uniqueIndex,
  unique,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { societies } from "./platform";
import { flats } from "./society";
import { users, flatPortalAccounts } from "./auth";

// ============================================================
// COMPLAINTS, NOTICES & DOCUMENTS MODULE
// ============================================================

export const complaintCategories = pgTable(
  "complaint_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 64 }).notNull(),
    description: varchar("description", { length: 255 }),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("complaint_categories_society_id_id_uq").on(table.societyId, table.id),
    uniqueIndex("complaint_categories_society_name_uq").on(table.societyId, sql`lower(${table.name})`),
  ]
);

export const complaints = pgTable(
  "complaints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    /** 1, 2, 3... per society (complaints_society_number_uq). */
    complaintNumber: integer("complaint_number"),
    flatId: uuid("flat_id"),
    categoryId: uuid("category_id"),
    /** Name of the category when the complaint was recorded. */
    category: varchar("category", { length: 64 }).notNull(),
    priority: varchar("priority", { length: 32 }).notNull().default("medium"), // low | medium | high | urgent
    status: varchar("status", { length: 32 }).notNull().default("open"), // open | in_progress | on_hold | resolved | closed
    title: varchar("title", { length: 255 }).notNull(),
    description: text("description").notNull(),
    reportedByName: varchar("reported_by_name", { length: 255 }),
    reportedByPhone: varchar("reported_by_phone", { length: 32 }),
    reportedVia: varchar("reported_via", { length: 32 }).notNull().default("staff"), // staff | phone | walk_in | email | whatsapp | letter | other | portal (raised by a resident)
    /** Who sees it besides its own flat: staff | everyone (all flats of the society). */
    visibility: varchar("visibility", { length: 16 }).notNull().default("staff"),
    location: varchar("location", { length: 255 }),
    dueDate: date("due_date"),
    resolutionNotes: text("resolution_notes"),
    assignedToUserId: uuid("assigned_to_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    reopenCount: integer("reopen_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("complaints_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "complaints_flat_fk",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.societyId, table.categoryId],
      foreignColumns: [complaintCategories.societyId, complaintCategories.id],
      name: "complaints_category_fk",
    }).onDelete("restrict"),
    uniqueIndex("complaints_society_number_uq")
      .on(table.societyId, table.complaintNumber)
      .where(sql`${table.complaintNumber} IS NOT NULL`),
    index("complaints_society_status_idx").on(table.societyId, table.status),
    index("complaints_society_flat_idx").on(table.societyId, table.flatId),
    index("complaints_society_assignee_idx").on(table.societyId, table.assignedToUserId),
    check("complaints_status_chk", sql`${table.status} IN ('open', 'in_progress', 'on_hold', 'resolved', 'closed')`),
    check("complaints_priority_chk", sql`${table.priority} IN ('low', 'medium', 'high', 'urgent')`),
    check(
      "complaints_reported_via_chk",
      sql`${table.reportedVia} IN ('staff', 'phone', 'walk_in', 'email', 'whatsapp', 'letter', 'other', 'portal')`
    ),
    check("complaints_visibility_chk", sql`${table.visibility} IN ('staff', 'everyone')`),
    index("complaints_society_everyone_idx")
      .on(table.societyId, table.createdAt.desc())
      .where(sql`${table.visibility} = 'everyone'`),
  ]
);

/** Resolution history (append-only, guarded by trg_complaint_history_guard). */
export const complaintEvents = pgTable(
  "complaint_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    complaintId: uuid("complaint_id").notNull(),
    event: varchar("event", { length: 32 }).notNull(),
    fromStatus: varchar("from_status", { length: 32 }),
    toStatus: varchar("to_status", { length: 32 }),
    note: text("note"),
    /** Internal events (assignment, priority) are never shown to residents. */
    isInternal: boolean("is_internal").notNull().default(false),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.complaintId],
      foreignColumns: [complaints.societyId, complaints.id],
      name: "complaint_events_complaint_fk",
    }).onDelete("cascade"),
    index("complaint_events_complaint_idx").on(table.societyId, table.complaintId, table.createdAt),
  ]
);

export const complaintComments = pgTable(
  "complaint_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    complaintId: uuid("complaint_id").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    isInternal: boolean("is_internal").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.complaintId],
      foreignColumns: [complaints.societyId, complaints.id],
      name: "complaint_comments_complaint_fk",
    }).onDelete("cascade"),
    index("complaint_comments_society_complaint_idx").on(
      table.societyId,
      table.complaintId
    ),
  ]
);

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    entityType: varchar("entity_type", { length: 64 }).notNull(), // payment | bill | complaint | notice | audit_observation
    entityId: uuid("entity_id").notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    mimeType: varchar("mime_type", { length: 128 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    objectKey: text("object_key").notNull(),
    /** Audit documents: final_report | management_letter | working_paper | rectification_evidence | other. */
    category: varchar("category", { length: 32 }),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("attachments_society_entity_idx").on(
      table.societyId,
      table.entityType,
      table.entityId
    ),
  ]
);

export const notices = pgTable(
  "notices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 255 }).notNull(),
    body: text("body").notNull(),
    audience: varchar("audience", { length: 32 }).notNull().default("all"), // all | owners | tenants | staff
    category: varchar("category", { length: 32 }).notNull().default("general"), // general | meeting | maintenance | event | emergency | financial
    isPinned: boolean("is_pinned").notNull().default(false),
    /** Hidden from residents after this date. */
    expiresOn: date("expires_on"),
    isPublished: boolean("is_published").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedByUserId: uuid("published_by_user_id").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("notices_society_id_id_uq").on(table.societyId, table.id),
    index("notices_society_published_idx").on(table.societyId, table.isPublished),
    check("notices_audience_chk", sql`${table.audience} IN ('all', 'owners', 'tenants', 'staff')`),
    check(
      "notices_category_chk",
      sql`${table.category} IN ('general', 'meeting', 'maintenance', 'event', 'emergency', 'financial')`
    ),
    check("notices_published_chk", sql`NOT ${table.isPublished} OR ${table.publishedAt} IS NOT NULL`),
  ]
);

/** A repeating schedule of society meetings (monthly, quarterly, half-yearly or yearly). */
export const meetingPlans = pgTable(
  "meeting_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    frequencyMonths: integer("frequency_months").notNull(), // 1 | 3 | 6 | 12
    repeatBy: varchar("repeat_by", { length: 16 }).notNull(), // date | weekday
    /** The meeting the repetition is counted from: its day of the month, or its weekday in the month. */
    anchorDate: date("anchor_date").notNull(),
    startTime: time("start_time").notNull(),
    endTime: time("end_time"),
    venue: varchar("venue", { length: 255 }).notNull(),
    remindDays: integer("remind_days").notNull().default(7),
    isActive: boolean("is_active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("meeting_plans_society_id_id_uq").on(table.societyId, table.id),
    check("meeting_plans_frequency_chk", sql`${table.frequencyMonths} IN (1, 3, 6, 12)`),
    check("meeting_plans_repeat_chk", sql`${table.repeatBy} IN ('date', 'weekday')`),
    check("meeting_plans_time_chk", sql`${table.endTime} IS NULL OR ${table.endTime} > ${table.startTime}`),
    check("meeting_plans_remind_chk", sql`${table.remindDays} BETWEEN 1 AND 60`),
  ]
);

export const meetings = pgTable(
  "meetings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    /** null = a single meeting that does not repeat. */
    planId: uuid("plan_id"),
    /** The date the schedule gave it; differs from meetingDate when this one meeting was moved. */
    occurrenceDate: date("occurrence_date"),
    title: varchar("title", { length: 200 }).notNull(),
    meetingDate: date("meeting_date").notNull(),
    startTime: time("start_time").notNull(),
    endTime: time("end_time"),
    venue: varchar("venue", { length: 255 }).notNull(),
    remindDays: integer("remind_days").notNull().default(7),
    /** Who is reminded besides the society admins, who always are. */
    audience: varchar("audience", { length: 16 }).notNull().default("admins"), // admins | chosen | staff | everyone
    status: varchar("status", { length: 16 }).notNull().default("scheduled"), // scheduled | held | cancelled
    agenda: text("agenda"),
    minutes: text("minutes"),
    /** Minutes are for those who see all meetings until shared with everyone invited. */
    shareMinutes: boolean("share_minutes").notNull().default(false),
    cancelReason: varchar("cancel_reason", { length: 500 }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedByUserId: uuid("closed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("meetings_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.planId],
      foreignColumns: [meetingPlans.societyId, meetingPlans.id],
      name: "meetings_plan_fk",
    }),
    uniqueIndex("meetings_plan_occurrence_uq")
      .on(table.societyId, table.planId, table.occurrenceDate)
      .where(sql`${table.planId} IS NOT NULL`),
    index("meetings_society_date_idx").on(table.societyId, table.status, table.meetingDate),
    check("meetings_plan_chk", sql`(${table.planId} IS NULL) = (${table.occurrenceDate} IS NULL)`),
    check("meetings_time_chk", sql`${table.endTime} IS NULL OR ${table.endTime} > ${table.startTime}`),
    check("meetings_remind_chk", sql`${table.remindDays} BETWEEN 1 AND 60`),
    check("meetings_audience_chk", sql`${table.audience} IN ('admins', 'chosen', 'staff', 'everyone')`),
    check("meetings_status_chk", sql`${table.status} IN ('scheduled', 'held', 'cancelled')`),
    check("meetings_closed_chk", sql`(${table.status} = 'scheduled') = (${table.closedAt} IS NULL)`),
  ]
);

/** Staff chosen for a meeting whose audience is "chosen". */
export const meetingInvitees = pgTable(
  "meeting_invitees",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    meetingId: uuid("meeting_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.meetingId],
      foreignColumns: [meetings.societyId, meetings.id],
      name: "meeting_invitees_meeting_fk",
    }).onDelete("cascade"),
    unique("meeting_invitees_uq").on(table.societyId, table.meetingId, table.userId),
  ]
);

/** In-app notifications for staff (per society) and resident portal accounts. */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    recipientType: varchar("recipient_type", { length: 16 }).notNull(), // staff | resident
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    portalAccountId: uuid("portal_account_id"),
    type: varchar("type", { length: 64 }).notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    body: text("body"),
    entityType: varchar("entity_type", { length: 64 }),
    entityId: uuid("entity_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Set on reminders: each person gets a given key once. */
    dedupeKey: varchar("dedupe_key", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.portalAccountId],
      foreignColumns: [flatPortalAccounts.societyId, flatPortalAccounts.id],
      name: "notifications_portal_account_fk",
    }).onDelete("cascade"),
    check(
      "notifications_recipient_chk",
      sql`(${table.recipientType} = 'staff' AND ${table.userId} IS NOT NULL AND ${table.portalAccountId} IS NULL) OR (${table.recipientType} = 'resident' AND ${table.portalAccountId} IS NOT NULL AND ${table.userId} IS NULL)`
    ),
    uniqueIndex("notifications_staff_dedupe_uq")
      .on(table.societyId, table.userId, table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL AND ${table.userId} IS NOT NULL`),
    uniqueIndex("notifications_resident_dedupe_uq")
      .on(table.societyId, table.portalAccountId, table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL AND ${table.portalAccountId} IS NOT NULL`),
  ]
);

/** Server errors captured for monitoring (no request bodies, tokens or passwords). */
export const appErrorEvents = pgTable(
  "app_error_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    requestId: varchar("request_id", { length: 64 }),
    source: varchar("source", { length: 16 }).notNull(), // handled | route | render | action | proxy
    method: varchar("method", { length: 16 }),
    path: varchar("path", { length: 512 }),
    route: varchar("route", { length: 255 }),
    errorName: varchar("error_name", { length: 128 }),
    message: varchar("message", { length: 1000 }),
    digest: varchar("digest", { length: 64 }),
    societyId: uuid("society_id").references(() => societies.id, { onDelete: "set null" }),
  },
  (table) => [index("app_error_events_time_idx").on(table.occurredAt)]
);

