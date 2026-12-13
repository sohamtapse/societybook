import {
  pgTable,
  uuid,
  varchar,
  text,
  timestamp,
  jsonb,
  index,
  unique,
  uniqueIndex,
  foreignKey,
  integer,
  date,
} from "drizzle-orm/pg-core";
import { societies } from "./platform";
import { users } from "./auth";
import { financialYears, journalEntries } from "./accounting";

// ============================================================
// AUDIT & COMPLIANCE MODULE
// ============================================================

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    actorType: varchar("actor_type", { length: 32 }).notNull(), // staff | resident | system
    actorId: uuid("actor_id"),
    action: varchar("action", { length: 128 }).notNull(),
    entityType: varchar("entity_type", { length: 64 }).notNull(),
    entityId: uuid("entity_id"),
    metadataJson: jsonb("metadata_json"),
    ipAddress: varchar("ip_address", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("audit_logs_society_created_idx").on(table.societyId, table.createdAt),
    index("audit_logs_society_entity_idx").on(
      table.societyId,
      table.entityType,
      table.entityId
    ),
  ]
);

export const auditSessions = pgTable(
  "audit_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    auditorUserId: uuid("auditor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    auditorName: varchar("auditor_name", { length: 255 }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("in_progress"), // in_progress | submitted | closed
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    auditType: varchar("audit_type", { length: 32 }).notNull().default("statutory"), // statutory | internal | concurrent | special
    title: varchar("title", { length: 255 }),
    scope: text("scope"),
    auditorFirm: varchar("auditor_firm", { length: 255 }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    reopenReason: text("reopen_reason"),
    /** Observations are numbered 1, 2, 3 … within a session. */
    nextObservationNumber: integer("next_observation_number").notNull().default(1),
  },
  (table) => [
    unique("audit_sessions_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "audit_sessions_fy_fk",
    }).onDelete("restrict"),
    index("audit_sessions_society_idx").on(table.societyId, table.financialYearId),
  ]
);

export const auditObservations = pgTable(
  "audit_observations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    auditSessionId: uuid("audit_session_id").notNull(),
    severity: varchar("severity", { length: 32 }).notNull().default("medium"), // low | medium | high | critical
    title: varchar("title", { length: 255 }).notNull(),
    description: text("description").notNull(),
    rectificationStatus: varchar("rectification_status", { length: 32 })
      .notNull()
      .default("open"), // open | in_review | rectified
    rectificationNotes: text("rectification_notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    observationNumber: integer("observation_number"),
    category: varchar("category", { length: 64 }),
    /** Free reference, e.g. a voucher or bill number. */
    referenceText: varchar("reference_text", { length: 255 }),
    journalEntryId: uuid("journal_entry_id"),
    dueDate: date("due_date"),
    raisedByUserId: uuid("raised_by_user_id").references(() => users.id, { onDelete: "set null" }),
    respondedByUserId: uuid("responded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    auditorRemarks: text("auditor_remarks"),
    verifiedByUserId: uuid("verified_by_user_id").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
  },
  (table) => [
    unique("audit_observations_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.auditSessionId],
      foreignColumns: [auditSessions.societyId, auditSessions.id],
      name: "audit_observations_session_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "audit_observations_je_fk",
    }).onDelete("restrict"),
    uniqueIndex("audit_observations_number_uq").on(table.societyId, table.auditSessionId, table.observationNumber),
    index("audit_observations_society_session_idx").on(
      table.societyId,
      table.auditSessionId
    ),
  ]
);

/** Append-only history of each observation: raised, edited, responded, returned, accepted. */
export const auditObservationEvents = pgTable(
  "audit_observation_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    observationId: uuid("observation_id").notNull(),
    event: varchar("event", { length: 32 }).notNull(),
    fromStatus: varchar("from_status", { length: 32 }),
    toStatus: varchar("to_status", { length: 32 }),
    note: text("note"),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.observationId],
      foreignColumns: [auditObservations.societyId, auditObservations.id],
      name: "audit_observation_events_obs_fk",
    }).onDelete("cascade"),
    index("audit_observation_events_obs_idx").on(table.societyId, table.observationId, table.createdAt),
  ]
);

export const reportSnapshots = pgTable(
  "report_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    financialYearId: uuid("financial_year_id").notNull(),
    reportType: varchar("report_type", { length: 64 }).notNull(),
    parametersJson: jsonb("parameters_json"),
    snapshotJson: jsonb("snapshot_json").notNull(),
    generatedByUserId: uuid("generated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "report_snapshots_fy_fk",
    }).onDelete("restrict"),
    index("report_snapshots_society_type_idx").on(table.societyId, table.reportType),
  ]
);

