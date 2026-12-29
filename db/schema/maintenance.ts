import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  numeric,
  date,
  timestamp,
  index,
  uniqueIndex,
  unique,
  foreignKey,
  check,
  jsonb,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { societies } from "./platform";
import { flats, societyPaymentMethods, unitTypes } from "./society";
import { societyFunds } from "./accounting";
import { users } from "./auth";
import {
  chartOfAccounts,
  financialYears,
  journalEntries,
} from "./accounting";

// ============================================================
// MAINTENANCE & SOCIETY PAYMENTS MODULE
// ============================================================

export const maintenanceHeads = pgTable(
  "maintenance_heads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: varchar("name", { length: 128 }).notNull(),
    calculationMethod: varchar("calculation_method", { length: 32 }).notNull(), // fixed_per_flat | per_sqft | per_unit_type
    defaultRate: numeric("default_rate", { precision: 14, scale: 2 }).notNull().default("0.00"),
    /** Account credited when billed: an income account, or a fund's liability account (then fundId is set). */
    incomeAccountId: uuid("income_account_id").notNull(),
    fundId: uuid("fund_id"),
    /** Part of the amount members pay ahead (off for variable charges, e.g. metered water). */
    payAhead: boolean("pay_ahead").notNull().default(true),
    /** The full-year discount is worked out on this head too (off for e.g. the sinking fund). */
    yearDiscount: boolean("year_discount").notNull().default(true),
    displayOrder: integer("display_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("maintenance_heads_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.fundId],
      foreignColumns: [societyFunds.societyId, societyFunds.id],
      name: "maintenance_heads_fund_fk",
    }).onDelete("restrict"),
    check("maintenance_heads_method_chk", sql`${table.calculationMethod} IN ('fixed_per_flat','per_sqft','per_unit_type')`),
    foreignKey({
      columns: [table.societyId, table.incomeAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "maintenance_heads_income_account_fk",
    }).onDelete("restrict"),
    uniqueIndex("maintenance_heads_society_code_uq").on(table.societyId, table.code),
    index("maintenance_heads_society_idx").on(table.societyId),
    check("maintenance_heads_rate_nonneg_chk", sql`${table.defaultRate} >= 0`),
  ]
);

export const maintenanceBillingRuns = pgTable(
  "maintenance_billing_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    billingYear: integer("billing_year").notNull(),
    billingMonth: integer("billing_month").notNull(),
    /** Months covered, starting at billing_month (extra bills: always 1). */
    periodMonths: integer("period_months").notNull().default(1),
    billDate: date("bill_date").notNull(),
    dueDate: date("due_date").notNull(),
    interestRateAnnual: numeric("interest_rate_annual", { precision: 6, scale: 2 }).notNull().default("0"),
    demandCount: integer("demand_count").notNull().default(0),
    totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    /** Late penalties this run added to earlier bills (not part of total_amount). */
    latePenaltyAmount: numeric("late_penalty_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    // regular = the month's bill; supplementary = an extra bill for a month already billed.
    runType: varchar("run_type", { length: 16 }).notNull().default("regular"),
    notes: text("notes"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("maintenance_billing_runs_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "maintenance_billing_runs_fy_fk",
    }).onDelete("restrict"),
    uniqueIndex("maintenance_billing_runs_idem_uq").on(table.societyId, table.idempotencyKey),
    check("maintenance_billing_runs_month_chk", sql`${table.billingMonth} BETWEEN 1 AND 12`),
    check("maintenance_billing_runs_dates_chk", sql`${table.dueDate} >= ${table.billDate}`),
    check("maintenance_billing_runs_type_chk", sql`${table.runType} IN ('regular','supplementary')`),
    check(
      "maintenance_billing_runs_period_chk",
      sql`${table.periodMonths} IN (1, 3, 6, 12) AND (${table.runType} = 'regular' OR ${table.periodMonths} = 1)`
    ),
  ]
);

export const maintenanceDemands = pgTable(
  "maintenance_demands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    flatId: uuid("flat_id").notNull(),
    financialYearId: uuid("financial_year_id").notNull(),
    demandNumber: varchar("demand_number", { length: 64 }).notNull(),
    billingMonth: integer("billing_month").notNull(), // 1..12
    billingYear: integer("billing_year").notNull(),
    // Months covered, starting at billing_month. The database also refuses two live regular bills of
    // a flat that share a month (exclusion constraint maintenance_demands_no_overlap, SQL only).
    periodMonths: integer("period_months").notNull().default(1),
    billDate: date("bill_date").notNull(),
    dueDate: date("due_date").notNull(),
    principalAmount: numeric("principal_amount", { precision: 14, scale: 2 }).notNull(),
    interestAmount: numeric("interest_amount", { precision: 14, scale: 2 })
      .notNull()
      .default("0.00"),
    /** Late penalties added after billing; part of interest_amount, kept in step by a trigger. */
    penaltyAmount: numeric("penalty_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
    // posted | cancelled. Paid / partially paid is DERIVED from active allocations, never stored.
    status: varchar("status", { length: 32 }).notNull().default("posted"),
    // regular (one per flat per month) | supplementary (extra bill; needs a reason, never interest).
    demandType: varchar("demand_type", { length: 16 }).notNull().default("regular"),
    extraReason: text("extra_reason"),
    // residential | commercial when billed (NULL on older bills: reports use the unit's current type).
    unitUsage: varchar("unit_usage", { length: 16 }),
    billingRunId: uuid("billing_run_id"),
    journalEntryId: uuid("journal_entry_id"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByUserId: uuid("cancelled_by_user_id").references(() => users.id, { onDelete: "set null" }),
    cancelReason: text("cancel_reason"),
    cancellationJournalEntryId: uuid("cancellation_journal_entry_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("maintenance_demands_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.billingRunId],
      foreignColumns: [maintenanceBillingRuns.societyId, maintenanceBillingRuns.id],
      name: "maintenance_demands_run_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.cancellationJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_demands_cancel_journal_fk",
    }).onDelete("restrict"),
    uniqueIndex("maintenance_demands_regular_month_uq")
      .on(table.societyId, table.flatId, table.billingYear, table.billingMonth)
      .where(sql`${table.status} <> 'cancelled' AND ${table.demandType} = 'regular'`),
    check("maintenance_demands_type_chk", sql`${table.demandType} IN ('regular','supplementary')`),
    check(
      "maintenance_demands_period_chk",
      sql`${table.periodMonths} IN (1, 3, 6, 12) AND (${table.demandType} = 'regular' OR ${table.periodMonths} = 1)`
    ),
    check(
      "maintenance_demands_extra_chk",
      sql`${table.demandType} = 'regular' OR (${table.extraReason} IS NOT NULL AND length(btrim(${table.extraReason})) >= 3 AND ${table.interestAmount} = 0)`
    ),
    index("maintenance_demands_society_period_idx").on(table.societyId, table.billingYear, table.billingMonth),
    check("maintenance_demands_usage_chk", sql`${table.unitUsage} IS NULL OR ${table.unitUsage} IN ('residential','commercial')`),
    check("maintenance_demands_penalty_chk", sql`${table.penaltyAmount} >= 0 AND ${table.penaltyAmount} <= ${table.interestAmount}`),
    check("maintenance_demands_status_chk", sql`${table.status} IN ('posted','cancelled')`),
    check("maintenance_demands_total_chk", sql`${table.totalAmount} = ${table.principalAmount} + ${table.interestAmount}`),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "maintenance_demands_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "maintenance_demands_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_demands_journal_fk",
    }).onDelete("restrict"),
    uniqueIndex("maintenance_demands_number_uq").on(
      table.societyId,
      table.financialYearId,
      table.demandNumber
    ),
    index("maintenance_demands_society_flat_idx").on(table.societyId, table.flatId),
    check(
      "maintenance_demands_amounts_chk",
      sql`${table.principalAmount} >= 0 AND ${table.interestAmount} >= 0 AND ${table.totalAmount} >= 0`
    ),
  ]
);

/** Late penalty of one bill for one late month, with the terms it was charged on. Waived, never deleted. */
export const maintenanceLatePenalties = pgTable(
  "maintenance_late_penalties",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    demandId: uuid("demand_id").notNull(),
    flatId: uuid("flat_id").notNull(),
    billingRunId: uuid("billing_run_id").notNull(),
    /** Month index (year * 12 + month - 1) the penalty is for. */
    chargeMonth: integer("charge_month").notNull(),
    chargedOn: date("charged_on").notNull(),
    penaltyType: varchar("penalty_type", { length: 16 }).notNull(),
    value: numeric("value", { precision: 14, scale: 2 }).notNull(),
    /** Maintenance unpaid on the bill on charged_on. */
    unpaidAmount: numeric("unpaid_amount", { precision: 14, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    waivedAt: timestamp("waived_at", { withTimezone: true }),
    waivedByUserId: uuid("waived_by_user_id").references(() => users.id, { onDelete: "set null" }),
    waiveReason: text("waive_reason"),
    waiverJournalEntryId: uuid("waiver_journal_entry_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.demandId],
      foreignColumns: [maintenanceDemands.societyId, maintenanceDemands.id],
      name: "maintenance_late_penalties_demand_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "maintenance_late_penalties_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.billingRunId],
      foreignColumns: [maintenanceBillingRuns.societyId, maintenanceBillingRuns.id],
      name: "maintenance_late_penalties_run_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_late_penalties_journal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.waiverJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_late_penalties_waiver_fk",
    }).onDelete("restrict"),
    unique("maintenance_late_penalties_month_uq").on(table.societyId, table.demandId, table.chargeMonth),
    index("maintenance_late_penalties_flat_idx").on(table.societyId, table.flatId),
    index("maintenance_late_penalties_run_idx").on(table.societyId, table.billingRunId),
    check("maintenance_late_penalties_type_chk", sql`${table.penaltyType} IN ('fixed','percent')`),
    check("maintenance_late_penalties_amount_chk", sql`${table.amount} > 0 AND ${table.value} > 0 AND ${table.unpaidAmount} > 0`),
    check(
      "maintenance_late_penalties_waiver_chk",
      sql`(${table.waivedAt} IS NULL AND ${table.waiveReason} IS NULL AND ${table.waiverJournalEntryId} IS NULL)
        OR (${table.waivedAt} IS NOT NULL AND length(btrim(${table.waiveReason})) >= 3 AND ${table.waiverJournalEntryId} IS NOT NULL)`
    ),
  ]
);

/**
 * Rate of a head charged per unit type, one row per (head, unit type). is_applicable = false means
 * the head is not charged to that type; a missing row means the rate is not set (billing skips).
 */
export const maintenanceHeadRates = pgTable(
  "maintenance_head_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    headId: uuid("head_id").notNull(),
    unitTypeId: uuid("unit_type_id").notNull(),
    isApplicable: boolean("is_applicable").notNull().default(true),
    rate: numeric("rate", { precision: 14, scale: 2 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.headId],
      foreignColumns: [maintenanceHeads.societyId, maintenanceHeads.id],
      name: "maintenance_head_rates_head_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.societyId, table.unitTypeId],
      foreignColumns: [unitTypes.societyId, unitTypes.id],
      name: "maintenance_head_rates_type_fk",
    }).onDelete("cascade"),
    unique("maintenance_head_rates_head_type_uq").on(table.headId, table.unitTypeId),
    index("maintenance_head_rates_society_head_idx").on(table.societyId, table.headId),
    check(
      "maintenance_head_rates_rate_chk",
      sql`(${table.isApplicable} AND ${table.rate} IS NOT NULL AND ${table.rate} >= 0) OR (NOT ${table.isApplicable} AND ${table.rate} IS NULL)`
    ),
  ]
);

/**
 * Special amount for one unit on one head (committee decision): billing uses it in place of the
 * head's normal amount. amount 0 = not charged to that unit. A reason is required.
 */
export const maintenanceUnitOverrides = pgTable(
  "maintenance_unit_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    headId: uuid("head_id").notNull(),
    flatId: uuid("flat_id").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    reason: text("reason").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.headId],
      foreignColumns: [maintenanceHeads.societyId, maintenanceHeads.id],
      name: "maintenance_unit_overrides_head_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "maintenance_unit_overrides_flat_fk",
    }).onDelete("cascade"),
    unique("maintenance_unit_overrides_head_flat_uq").on(table.headId, table.flatId),
    index("maintenance_unit_overrides_society_idx").on(table.societyId, table.flatId),
    check("maintenance_unit_overrides_amount_chk", sql`${table.amount} >= 0`),
    check("maintenance_unit_overrides_reason_chk", sql`length(btrim(${table.reason})) BETWEEN 3 AND 500`),
  ]
);

export const maintenanceDemandItems = pgTable(
  "maintenance_demand_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    demandId: uuid("demand_id").notNull(),
    headId: uuid("head_id").notNull(),
    description: varchar("description", { length: 255 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    /** Snapshot of the head's credited account / fund at billing time. */
    accountId: uuid("account_id"),
    fundId: uuid("fund_id"),
    /** How the line was worked out (NULL on lines billed before this was recorded). */
    calculationMethod: varchar("calculation_method", { length: 32 }),
    rate: numeric("rate", { precision: 14, scale: 2 }),
    /** Area in sq ft for per_sqft lines. */
    quantity: numeric("quantity", { precision: 10, scale: 2 }),
    /** The unit's type at billing time, for per_unit_type lines. */
    unitTypeName: varchar("unit_type_name", { length: 64 }),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.demandId],
      foreignColumns: [maintenanceDemands.societyId, maintenanceDemands.id],
      name: "maintenance_demand_items_demand_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.societyId, table.headId],
      foreignColumns: [maintenanceHeads.societyId, maintenanceHeads.id],
      name: "maintenance_demand_items_head_fk",
    }).onDelete("restrict"),
    index("maintenance_demand_items_society_demand_idx").on(
      table.societyId,
      table.demandId
    ),
    check("maintenance_demand_items_amount_chk", sql`${table.amount} >= 0`),
  ]
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    flatId: uuid("flat_id").notNull(),
    paymentMethodId: uuid("payment_method_id"),
    paymentMode: varchar("payment_mode", { length: 32 }).notNull(), // razorpay | upi | bank_transfer | cash | cheque
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    paymentDate: date("payment_date").notNull(),
    utrReference: varchar("utr_reference", { length: 128 }),
    proofObjectKey: text("proof_object_key"),
    remarks: text("remarks"),
    submittedByType: varchar("submitted_by_type", { length: 32 }).notNull(), // resident | staff
    submittedById: uuid("submitted_by_id"),
    // initiated (gateway order created) | pending_verification | approved | rejected | failed | reversed
    status: varchar("status", { length: 32 }).notNull().default("pending_verification"),
    journalEntryId: uuid("journal_entry_id"),
    gatewayOrderId: varchar("gateway_order_id", { length: 64 }),
    gatewayPaymentId: varchar("gateway_payment_id", { length: 64 }),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    /** Cash / bank ledger account debited on approval. */
    depositAccountId: uuid("deposit_account_id"),
    chequeNumber: varchar("cheque_number", { length: 32 }),
    failureReason: text("failure_reason"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversalReason: text("reversal_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("payments_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.depositAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "payments_deposit_account_fk",
    }).onDelete("restrict"),
    uniqueIndex("payments_gateway_order_uq")
      .on(table.societyId, table.gatewayOrderId)
      .where(sql`${table.gatewayOrderId} IS NOT NULL`),
    uniqueIndex("payments_gateway_payment_uq")
      .on(table.societyId, table.gatewayPaymentId)
      .where(sql`${table.gatewayPaymentId} IS NOT NULL`),
    uniqueIndex("payments_idempotency_uq")
      .on(table.societyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check(
      "payments_status_chk",
      sql`${table.status} IN ('initiated','pending_verification','approved','rejected','failed','reversed')`
    ),
    check("payments_mode_chk", sql`${table.paymentMode} IN ('razorpay','upi','bank_transfer','cash','cheque')`),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "payments_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.paymentMethodId],
      foreignColumns: [societyPaymentMethods.societyId, societyPaymentMethods.id],
      name: "payments_method_fk",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "payments_journal_fk",
    }).onDelete("restrict"),
    index("payments_society_status_idx").on(table.societyId, table.status),
    index("payments_society_flat_idx").on(table.societyId, table.flatId),
    check("payments_amount_pos_chk", sql`${table.amount} > 0`),
  ]
);

export const paymentVerifications = pgTable(
  "payment_verifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id").notNull(),
    decision: varchar("decision", { length: 32 }).notNull(), // approved | rejected
    verifiedByUserId: uuid("verified_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    notes: text("notes"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.paymentId],
      foreignColumns: [payments.societyId, payments.id],
      name: "payment_verifications_payment_fk",
    }).onDelete("restrict"),
    index("payment_verifications_society_payment_idx").on(
      table.societyId,
      table.paymentId
    ),
  ]
);

export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id").notNull(),
    /** null = allocated against opening / un-billed dues of the flat. */
    demandId: uuid("demand_id"),
    allocatedAmount: numeric("allocated_amount", { precision: 14, scale: 2 }).notNull(),
    principalAmount: numeric("principal_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    interestAmount: numeric("interest_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    /** payment = allocated when the payment was confirmed; advance = later application of an advance. */
    allocationType: varchar("allocation_type", { length: 16 }).notNull().default("payment"),
    journalEntryId: uuid("journal_entry_id"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.paymentId],
      foreignColumns: [payments.societyId, payments.id],
      name: "payment_allocations_payment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.demandId],
      foreignColumns: [maintenanceDemands.societyId, maintenanceDemands.id],
      name: "payment_allocations_demand_fk",
    }).onDelete("restrict"),
    index("payment_allocations_society_payment_idx").on(
      table.societyId,
      table.paymentId
    ),
    check("payment_allocations_amount_pos_chk", sql`${table.allocatedAmount} > 0`),
    check("payment_allocations_type_chk", sql`${table.allocationType} IN ('payment','advance')`),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "payment_allocations_journal_fk",
    }).onDelete("restrict"),
    index("payment_allocations_society_demand_idx").on(table.societyId, table.demandId),
  ]
);

export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    flatId: uuid("flat_id").notNull(),
    receiptSeries: varchar("receipt_series", { length: 16 }).notNull().default("REC"),
    receiptNumber: varchar("receipt_number", { length: 64 }).notNull(),
    receiptDate: date("receipt_date").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("issued"), // issued | cancelled
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    issuedByUserId: uuid("issued_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "receipts_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.paymentId],
      foreignColumns: [payments.societyId, payments.id],
      name: "receipts_payment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "receipts_flat_fk",
    }).onDelete("restrict"),
    uniqueIndex("receipts_number_uq").on(
      table.societyId,
      table.financialYearId,
      table.receiptSeries,
      table.receiptNumber
    ),
    uniqueIndex("receipts_payment_uq").on(table.societyId, table.paymentId),
    index("receipts_society_flat_idx").on(table.societyId, table.flatId),
    check("receipts_amount_pos_chk", sql`${table.amount} > 0`),
  ]
);

export const paymentAdjustments = pgTable(
  "payment_adjustments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    flatId: uuid("flat_id").notNull(),
    adjustmentType: varchar("adjustment_type", { length: 16 }).notNull(), // credit | debit
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    reason: text("reason").notNull(),
    journalEntryId: uuid("journal_entry_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "payment_adjustments_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "payment_adjustments_journal_fk",
    }).onDelete("restrict"),
    index("payment_adjustments_society_flat_idx").on(table.societyId, table.flatId),
    check("payment_adjustments_amount_pos_chk", sql`${table.amount} > 0`),
  ]
);


/** Per-society Razorpay credentials. Secrets are AES-256-GCM encrypted by lib/crypto/secrets.ts. */
export const societyPaymentGateways = pgTable(
  "society_payment_gateways",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 }).notNull().default("razorpay"),
    keyId: varchar("key_id", { length: 64 }).notNull(),
    keySecretEncrypted: text("key_secret_encrypted").notNull(),
    webhookSecretEncrypted: text("webhook_secret_encrypted").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("society_payment_gateways_society_provider_uq").on(table.societyId, table.provider),
    check("society_payment_gateways_provider_chk", sql`${table.provider} IN ('razorpay')`),
  ]
);

/** Every gateway webhook / callback we receive: de-duplication by event id + audit trail. */
export const paymentGatewayEvents = pgTable(
  "payment_gateway_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 }).notNull().default("razorpay"),
    eventId: varchar("event_id", { length: 128 }).notNull(),
    eventType: varchar("event_type", { length: 64 }).notNull(),
    gatewayOrderId: varchar("gateway_order_id", { length: 64 }),
    gatewayPaymentId: varchar("gateway_payment_id", { length: 64 }),
    payload: jsonb("payload"),
    processingStatus: varchar("processing_status", { length: 32 }).notNull().default("received"), // received | processed | ignored | error
    error: text("error"),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("payment_gateway_events_event_uq").on(table.societyId, table.provider, table.eventId),
  ]
);

/** Optional discount for paying a whole year. One row per society and year; no row = no discount. */
export const maintenanceYearOffers = pgTable(
  "maintenance_year_offers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    /** First day of the 12 months the offer is for. */
    startsOn: date("starts_on").notNull(),
    lastPaymentDate: date("last_payment_date").notNull(),
    discountType: varchar("discount_type", { length: 16 }).notNull(), // percent | fixed | months_free
    value: numeric("value", { precision: 14, scale: 2 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("maintenance_year_offers_society_id_id_uq").on(table.societyId, table.id),
    unique("maintenance_year_offers_society_year_uq").on(table.societyId, table.startsOn),
    check("maintenance_year_offers_type_chk", sql`${table.discountType} IN ('percent','fixed','months_free')`),
    check(
      "maintenance_year_offers_value_chk",
      sql`${table.value} > 0 AND (${table.discountType} <> 'percent' OR ${table.value} <= 100) AND (${table.discountType} <> 'months_free' OR (${table.value} <= 11 AND ${table.value} = trunc(${table.value})))`
    ),
    check(
      "maintenance_year_offers_dates_chk",
      sql`EXTRACT(DAY FROM ${table.startsOn}) = 1 AND ${table.lastPaymentDate} >= ${table.startsOn} AND ${table.lastPaymentDate} < (${table.startsOn} + interval '1 year')`
    ),
  ]
);

/**
 * A full-year discount given to a flat: extra credit in its advance, tied to the payment that
 * earned it (Dr Discount allowed / Cr Member Advances). Only reversal is allowed afterwards.
 */
export const maintenanceYearDiscounts = pgTable(
  "maintenance_year_discounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    offerId: uuid("offer_id").notNull(),
    flatId: uuid("flat_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    discountType: varchar("discount_type", { length: 16 }).notNull(),
    value: numeric("value", { precision: 14, scale: 2 }).notNull(),
    /** The year's charges the discount was worked out on. */
    eligibleAmount: numeric("eligible_amount", { precision: 14, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversalJournalEntryId: uuid("reversal_journal_entry_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.offerId],
      foreignColumns: [maintenanceYearOffers.societyId, maintenanceYearOffers.id],
      name: "maintenance_year_discounts_offer_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "maintenance_year_discounts_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.paymentId],
      foreignColumns: [payments.societyId, payments.id],
      name: "maintenance_year_discounts_payment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_year_discounts_journal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.reversalJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "maintenance_year_discounts_reversal_fk",
    }).onDelete("restrict"),
    uniqueIndex("maintenance_year_discounts_live_uq")
      .on(table.societyId, table.offerId, table.flatId)
      .where(sql`${table.reversedAt} IS NULL`),
    index("maintenance_year_discounts_payment_idx").on(table.societyId, table.paymentId),
    index("maintenance_year_discounts_flat_idx").on(table.societyId, table.flatId),
    check("maintenance_year_discounts_amount_chk", sql`${table.amount} > 0 AND ${table.amount} <= ${table.eligibleAmount}`),
    check(
      "maintenance_year_discounts_reversal_chk",
      sql`(${table.reversedAt} IS NULL) = (${table.reversalJournalEntryId} IS NULL)`
    ),
  ]
);
