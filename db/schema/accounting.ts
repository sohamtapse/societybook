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
import { flats, societyBankAccounts } from "./society";
import { users } from "./auth";

// ============================================================
// ACCOUNTING ENGINE MODULE (Double-Entry + Subledger Dimensions)
// ============================================================

export const financialYears = pgTable(
  "financial_years",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 32 }).notNull(), // e.g., 2026-27
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: varchar("status", { length: 32 }).notNull().default("open"), // open | closing | closed
    isCurrent: boolean("is_current").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedByUserId: uuid("closed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("financial_years_society_id_id_uq").on(table.societyId, table.id),
    uniqueIndex("financial_years_society_label_uq").on(table.societyId, table.label),
    index("financial_years_society_idx").on(table.societyId),
    check("financial_years_date_order_chk", sql`${table.startDate} < ${table.endDate}`),
  ]
);

export const accountingPeriods = pgTable(
  "accounting_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    financialYearId: uuid("financial_year_id").notNull(),
    periodNumber: integer("period_number").notNull(), // 1..12
    name: varchar("name", { length: 64 }).notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    isLocked: boolean("is_locked").notNull().default(false),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedByUserId: uuid("locked_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    unique("accounting_periods_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "accounting_periods_fy_fk",
    }).onDelete("cascade"),
    uniqueIndex("accounting_periods_society_fy_num_uq").on(
      table.societyId,
      table.financialYearId,
      table.periodNumber
    ),
    index("accounting_periods_society_idx").on(table.societyId),
  ]
);

export const chartOfAccounts = pgTable(
  "chart_of_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    accountType: varchar("account_type", { length: 32 }).notNull(), // asset | liability | equity | income | expense
    parentAccountId: uuid("parent_account_id"),
    isGroup: boolean("is_group").notNull().default(false),
    // Subledger control account flags
    requiresFlat: boolean("requires_flat").notNull().default(false),
    requiresVendor: boolean("requires_vendor").notNull().default(false),
    requiresFund: boolean("requires_fund").notNull().default(false),
    isSystemAccount: boolean("is_system_account").notNull().default(false),
    // Stable key other modules use to locate well-known accounts (e.g. maintenance_receivable)
    systemKey: varchar("system_key", { length: 64 }),
    /** cash | bank: the ledger is a cash book / bank book (and can be bank-reconciled). */
    cashBankType: varchar("cash_bank_type", { length: 8 }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("chart_of_accounts_society_id_id_uq").on(table.societyId, table.id),
    check(
      "chart_of_accounts_cash_bank_chk",
      sql`${table.cashBankType} IS NULL OR (${table.cashBankType} IN ('cash','bank') AND ${table.accountType} = 'asset' AND NOT ${table.isGroup} AND NOT ${table.requiresFlat} AND NOT ${table.requiresVendor} AND NOT ${table.requiresFund})`
    ),
    foreignKey({
      columns: [table.societyId, table.parentAccountId],
      foreignColumns: [table.societyId, table.id],
      name: "chart_of_accounts_parent_fk",
    }).onDelete("restrict"),
    uniqueIndex("chart_of_accounts_society_system_key_uq")
      .on(table.societyId, table.systemKey)
      .where(sql`${table.systemKey} IS NOT NULL`),
    check(
      "chart_of_accounts_type_chk",
      sql`${table.accountType} IN ('asset','liability','equity','income','expense')`
    ),
    uniqueIndex("chart_of_accounts_society_code_uq").on(table.societyId, table.code),
    index("chart_of_accounts_society_idx").on(table.societyId),
  ]
);

export const societyFunds = pgTable(
  "society_funds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(), // e.g., Sinking Fund, Repairs & Maintenance Fund, Reserve Fund
    fundType: varchar("fund_type", { length: 64 }).notNull(), // sinking | repairs | reserve | other
    controlAccountId: uuid("control_account_id"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("society_funds_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.controlAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "society_funds_control_account_fk",
    }).onDelete("set null"),
    uniqueIndex("society_funds_society_code_uq").on(table.societyId, table.code),
    index("society_funds_society_idx").on(table.societyId),
  ]
);

export const vendors = pgTable(
  "vendors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    contactPerson: varchar("contact_person", { length: 255 }),
    phone: varchar("phone", { length: 32 }),
    email: varchar("email", { length: 255 }),
    gstin: varchar("gstin", { length: 32 }),
    pan: varchar("pan", { length: 16 }),
    address: text("address"),
    bankAccountName: varchar("bank_account_name", { length: 255 }),
    bankAccountNumber: varchar("bank_account_number", { length: 34 }),
    bankIfsc: varchar("bank_ifsc", { length: 11 }),
    upiId: varchar("upi_id", { length: 128 }),
    /** Expense ledger pre-selected when entering this vendor's bills. */
    defaultAccountId: uuid("default_account_id"),
    notes: text("notes"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("vendors_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.defaultAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "vendors_default_account_fk",
    }).onDelete("restrict"),
    uniqueIndex("vendors_society_code_uq").on(table.societyId, table.code),
    index("vendors_society_idx").on(table.societyId),
  ]
);

/**
 * Gap-free-per-transaction voucher counters. Incremented atomically inside the posting
 * transaction with INSERT ... ON CONFLICT DO UPDATE ... RETURNING, so concurrent postings
 * serialise on the counter row and can never receive the same voucher number.
 */
export const voucherSequences = pgTable(
  "voucher_sequences",
  {
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    series: varchar("series", { length: 16 }).notNull(),
    lastNumber: integer("last_number").notNull().default(0),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "voucher_sequences_fy_fk",
    }).onDelete("restrict"),
    uniqueIndex("voucher_sequences_pk_uq").on(
      table.societyId,
      table.financialYearId,
      table.series
    ),
  ]
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    accountingPeriodId: uuid("accounting_period_id").notNull(),
    voucherSeries: varchar("voucher_series", { length: 16 }).notNull().default("JV"),
    voucherNumber: varchar("voucher_number", { length: 64 }).notNull(),
    entryDate: date("entry_date").notNull(),
    description: text("description").notNull(),
    sourceType: varchar("source_type", { length: 64 }).notNull(), // maintenance_demand | payment_receipt | bill | vendor_payment | fund_transaction | manual | year_closing | reversal
    sourceId: uuid("source_id"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("posted"), // draft | pending_approval | posted | reversed
    reversedEntryId: uuid("reversed_entry_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    postedAt: timestamp("posted_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("journal_entries_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "journal_entries_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountingPeriodId],
      foreignColumns: [accountingPeriods.societyId, accountingPeriods.id],
      name: "journal_entries_period_fk",
    }).onDelete("restrict"),
    uniqueIndex("journal_entries_voucher_uq").on(
      table.societyId,
      table.financialYearId,
      table.voucherSeries,
      table.voucherNumber
    ),
    uniqueIndex("journal_entries_idempotency_uq").on(
      table.societyId,
      table.idempotencyKey
    ),
    index("journal_entries_society_date_idx").on(table.societyId, table.entryDate),
    index("journal_entries_society_source_idx").on(
      table.societyId,
      table.sourceType,
      table.sourceId
    ),
  ]
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    journalEntryId: uuid("journal_entry_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    accountId: uuid("account_id").notNull(),
    entryDate: date("entry_date").notNull(),
    debit: numeric("debit", { precision: 14, scale: 2 }).notNull().default("0.00"),
    credit: numeric("credit", { precision: 14, scale: 2 }).notNull().default("0.00"),
    narration: text("narration"),
    // Subledger dimension columns (derived flat/vendor/fund ledgers)
    flatId: uuid("flat_id"),
    vendorId: uuid("vendor_id"),
    fundId: uuid("fund_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "journal_lines_entry_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "journal_lines_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.flatId],
      foreignColumns: [flats.societyId, flats.id],
      name: "journal_lines_flat_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.vendorId],
      foreignColumns: [vendors.societyId, vendors.id],
      name: "journal_lines_vendor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.fundId],
      foreignColumns: [societyFunds.societyId, societyFunds.id],
      name: "journal_lines_fund_fk",
    }).onDelete("restrict"),
    unique("journal_lines_society_id_id_uq").on(table.societyId, table.id),
    uniqueIndex("journal_lines_entry_line_uq").on(
      table.societyId,
      table.journalEntryId,
      table.lineNumber
    ),
    index("journal_lines_society_account_date_idx").on(
      table.societyId,
      table.accountId,
      table.entryDate
    ),
    index("journal_lines_society_flat_idx").on(
      table.societyId,
      table.flatId,
      table.accountId,
      table.entryDate
    ),
    index("journal_lines_society_vendor_idx").on(
      table.societyId,
      table.vendorId,
      table.accountId,
      table.entryDate
    ),
    index("journal_lines_society_fund_idx").on(
      table.societyId,
      table.fundId,
      table.accountId,
      table.entryDate
    ),
    check(
      "journal_lines_nonnegative_chk",
      sql`${table.debit} >= 0 AND ${table.credit} >= 0`
    ),
    check(
      "journal_lines_single_side_chk",
      sql`NOT (${table.debit} > 0 AND ${table.credit} > 0)`
    ),
    check(
      "journal_lines_nonzero_chk",
      sql`${table.debit} > 0 OR ${table.credit} > 0`
    ),
  ]
);

export const fundTransactions = pgTable(
  "fund_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    /** The fund money comes into (contribution), goes out of (utilization) or is moved from (transfer). */
    fundId: uuid("fund_id").notNull(),
    transactionType: varchar("transaction_type", { length: 32 }).notNull(), // contribution | utilization | transfer
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    transactionDate: date("transaction_date").notNull(),
    description: text("description"),
    financialYearId: uuid("financial_year_id"),
    transactionNumber: varchar("transaction_number", { length: 64 }),
    /** Other side of a contribution/utilization (e.g. Bank, Repairs Expense). Null for transfers. */
    counterAccountId: uuid("counter_account_id"),
    /** Destination fund of a transfer. Null otherwise. */
    toFundId: uuid("to_fund_id"),
    reference: varchar("reference", { length: 64 }),
    status: varchar("status", { length: 16 }).notNull().default("posted"), // posted | reversed
    journalEntryId: uuid("journal_entry_id").notNull(),
    reversalJournalEntryId: uuid("reversal_journal_entry_id"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: uuid("reversed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reversalReason: text("reversal_reason"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("fund_transactions_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.fundId],
      foreignColumns: [societyFunds.societyId, societyFunds.id],
      name: "fund_transactions_fund_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.toFundId],
      foreignColumns: [societyFunds.societyId, societyFunds.id],
      name: "fund_transactions_to_fund_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.counterAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "fund_transactions_counter_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "fund_transactions_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "fund_transactions_journal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.reversalJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "fund_transactions_reversal_journal_fk",
    }).onDelete("restrict"),
    index("fund_transactions_society_fund_idx").on(table.societyId, table.fundId),
    index("fund_transactions_society_date_idx").on(table.societyId, table.transactionDate),
    uniqueIndex("fund_transactions_idempotency_uq")
      .on(table.societyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check("fund_transactions_amount_pos_chk", sql`${table.amount} > 0`),
    check(
      "fund_transactions_type_chk",
      sql`${table.transactionType} IN ('contribution','utilization','transfer')`
    ),
    check(
      "fund_transactions_shape_chk",
      sql`(${table.transactionType} = 'transfer' AND ${table.toFundId} IS NOT NULL AND ${table.toFundId} <> ${table.fundId} AND ${table.counterAccountId} IS NULL)
          OR (${table.transactionType} <> 'transfer' AND ${table.toFundId} IS NULL AND ${table.counterAccountId} IS NOT NULL)`
    ),
    check(
      "fund_transactions_status_chk",
      sql`${table.status} IN ('posted','reversed') AND (${table.status} <> 'reversed' OR ${table.reversalJournalEntryId} IS NOT NULL)`
    ),
  ]
);

export const bills = pgTable(
  "bills",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    /**
     * vendor_bill: a payable — approval posts Dr Expense / Cr Sundry Creditors (vendor), paid later
     *   through vendor_payments.
     * direct_expense: paid on the spot — approval posts Dr Expense / Cr Cash/Bank.
     */
    billType: varchar("bill_type", { length: 16 }).notNull().default("vendor_bill"),
    vendorId: uuid("vendor_id"),
    expenseAccountId: uuid("expense_account_id").notNull(),
    /** Set when the debit account is a fund control account (expense charged to a fund). */
    fundId: uuid("fund_id"),
    /** Vendor's own invoice number. */
    billNumber: varchar("bill_number", { length: 64 }),
    billDate: date("bill_date").notNull(),
    dueDate: date("due_date"),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }).notNull().default("0.00"),
    totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
    // draft | pending_approval | approved | partially_paid | paid | rejected | cancelled
    status: varchar("status", { length: 32 }).notNull().default("draft"),
    description: text("description"),
    /** Society's own document number, assigned when the bill is approved (posted). */
    referenceNumber: varchar("reference_number", { length: 64 }),
    financialYearId: uuid("financial_year_id"),
    postingDate: date("posting_date"),
    // direct_expense only
    paidFromAccountId: uuid("paid_from_account_id"),
    paymentMode: varchar("payment_mode", { length: 16 }), // cash | bank_transfer | cheque | upi
    paymentReference: varchar("payment_reference", { length: 64 }),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    journalEntryId: uuid("journal_entry_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectedByUserId: uuid("rejected_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    cancelledByUserId: uuid("cancelled_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    cancellationJournalEntryId: uuid("cancellation_journal_entry_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("bills_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.vendorId],
      foreignColumns: [vendors.societyId, vendors.id],
      name: "bills_vendor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.expenseAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bills_expense_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.fundId],
      foreignColumns: [societyFunds.societyId, societyFunds.id],
      name: "bills_fund_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "bills_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.paidFromAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bills_paid_from_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "bills_journal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.cancellationJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "bills_cancel_journal_fk",
    }).onDelete("restrict"),
    // The same vendor invoice cannot be entered twice (cancelled bills free the number).
    uniqueIndex("bills_vendor_invoice_uq")
      .on(table.societyId, table.vendorId, sql`upper(${table.billNumber})`)
      .where(
        sql`${table.billNumber} IS NOT NULL AND ${table.vendorId} IS NOT NULL AND ${table.status} <> 'cancelled'`
      ),
    uniqueIndex("bills_reference_uq")
      .on(table.societyId, table.referenceNumber)
      .where(sql`${table.referenceNumber} IS NOT NULL`),
    uniqueIndex("bills_idempotency_uq")
      .on(table.societyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("bills_society_status_idx").on(table.societyId, table.status),
    index("bills_society_vendor_idx").on(table.societyId, table.vendorId),
    index("bills_society_date_idx").on(table.societyId, table.billDate),
    check(
      "bills_amounts_chk",
      sql`${table.amount} >= 0 AND ${table.taxAmount} >= 0 AND ${table.totalAmount} > 0`
    ),
    check("bills_total_chk", sql`${table.totalAmount} = ${table.amount} + ${table.taxAmount}`),
    check("bills_due_chk", sql`${table.dueDate} IS NULL OR ${table.dueDate} >= ${table.billDate}`),
    check(
      "bills_status_chk",
      sql`${table.status} IN ('draft','pending_approval','approved','partially_paid','paid','rejected','cancelled')`
    ),
    check(
      "bills_type_chk",
      sql`(${table.billType} = 'vendor_bill' AND ${table.vendorId} IS NOT NULL)
          OR (${table.billType} = 'direct_expense' AND ${table.paidFromAccountId} IS NOT NULL AND ${table.paymentMode} IS NOT NULL)`
    ),
    check(
      "bills_payment_mode_chk",
      sql`${table.paymentMode} IS NULL OR ${table.paymentMode} IN ('cash','bank_transfer','cheque','upi')`
    ),
    check(
      "bills_posted_journal_chk",
      sql`${table.status} NOT IN ('approved','partially_paid','paid','cancelled')
          OR (${table.journalEntryId} IS NOT NULL AND ${table.referenceNumber} IS NOT NULL AND ${table.postingDate} IS NOT NULL)`
    ),
    check(
      "bills_cancel_journal_chk",
      sql`${table.status} <> 'cancelled' OR ${table.cancellationJournalEntryId} IS NOT NULL`
    ),
  ]
);

/** Money paid to a vendor (Dr Sundry Creditors [vendor] / Cr Cash/Bank). Settles bills via allocations. */
export const vendorPayments = pgTable(
  "vendor_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    vendorId: uuid("vendor_id").notNull(),
    financialYearId: uuid("financial_year_id").notNull(),
    paymentNumber: varchar("payment_number", { length: 64 }).notNull(),
    paymentDate: date("payment_date").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    paymentMode: varchar("payment_mode", { length: 16 }).notNull(), // cash | bank_transfer | cheque | upi
    paidFromAccountId: uuid("paid_from_account_id").notNull(),
    reference: varchar("reference", { length: 64 }),
    remarks: text("remarks"),
    status: varchar("status", { length: 16 }).notNull().default("posted"), // posted | reversed
    journalEntryId: uuid("journal_entry_id").notNull(),
    reversalJournalEntryId: uuid("reversal_journal_entry_id"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: uuid("reversed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reversalReason: text("reversal_reason"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("vendor_payments_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.vendorId],
      foreignColumns: [vendors.societyId, vendors.id],
      name: "vendor_payments_vendor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "vendor_payments_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.paidFromAccountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "vendor_payments_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "vendor_payments_journal_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.reversalJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "vendor_payments_reversal_journal_fk",
    }).onDelete("restrict"),
    uniqueIndex("vendor_payments_number_uq").on(
      table.societyId,
      table.financialYearId,
      table.paymentNumber
    ),
    uniqueIndex("vendor_payments_idempotency_uq")
      .on(table.societyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("vendor_payments_society_vendor_idx").on(
      table.societyId,
      table.vendorId,
      table.paymentDate
    ),
    check("vendor_payments_amount_chk", sql`${table.amount} > 0`),
    check(
      "vendor_payments_mode_chk",
      sql`${table.paymentMode} IN ('cash','bank_transfer','cheque','upi')`
    ),
    check("vendor_payments_status_chk", sql`${table.status} IN ('posted','reversed')`),
    check(
      "vendor_payments_reversal_chk",
      sql`${table.status} <> 'reversed' OR ${table.reversalJournalEntryId} IS NOT NULL`
    ),
  ]
);

/** Which bills a vendor payment settles. Unallocated remainder = advance paid to the vendor. */
export const vendorPaymentAllocations = pgTable(
  "vendor_payment_allocations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    vendorPaymentId: uuid("vendor_payment_id").notNull(),
    billId: uuid("bill_id").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.vendorPaymentId],
      foreignColumns: [vendorPayments.societyId, vendorPayments.id],
      name: "vendor_payment_allocations_payment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.billId],
      foreignColumns: [bills.societyId, bills.id],
      name: "vendor_payment_allocations_bill_fk",
    }).onDelete("restrict"),
    uniqueIndex("vendor_payment_allocations_pay_bill_uq").on(
      table.societyId,
      table.vendorPaymentId,
      table.billId
    ),
    index("vendor_payment_allocations_bill_idx").on(table.societyId, table.billId),
    check("vendor_payment_allocations_amount_chk", sql`${table.amount} > 0`),
  ]
);

export const bankStatementImports = pgTable(
  "bank_statement_imports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    /** The bank ledger (chart_of_accounts, cash_bank_type = 'bank') this statement belongs to. */
    accountId: uuid("account_id").notNull(),
    /** Optional link to the society's bank account details (display only). */
    bankAccountId: uuid("bank_account_id"),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileObjectKey: text("file_object_key"),
    fileSha256: varchar("file_sha256", { length: 64 }).notNull(),
    fileMime: varchar("file_mime", { length: 128 }),
    columnMapping: jsonb("column_mapping"),
    statementFromDate: date("statement_from_date").notNull(),
    statementToDate: date("statement_to_date").notNull(),
    openingBalance: numeric("opening_balance", { precision: 14, scale: 2 }),
    closingBalance: numeric("closing_balance", { precision: 14, scale: 2 }),
    rowCount: integer("row_count").notNull().default(0),
    totalDebit: numeric("total_debit", { precision: 14, scale: 2 }).notNull().default("0"),
    totalCredit: numeric("total_credit", { precision: 14, scale: 2 }).notNull().default("0"),
    status: varchar("status", { length: 16 }).notNull().default("active"), // active | discarded
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
    discardedByUserId: uuid("discarded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    discardReason: text("discard_reason"),
    notes: text("notes"),
    importedByUserId: uuid("imported_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("bank_statement_imports_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.bankAccountId],
      foreignColumns: [societyBankAccounts.societyId, societyBankAccounts.id],
      name: "bank_statement_imports_bank_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bank_statement_imports_account_fk",
    }).onDelete("restrict"),
    index("bank_statement_imports_society_idx").on(table.societyId),
    index("bank_statement_imports_account_idx").on(table.societyId, table.accountId, table.statementFromDate),
    uniqueIndex("bank_statement_imports_file_uq")
      .on(table.societyId, table.accountId, table.fileSha256)
      .where(sql`status = 'active'`),
    check("bank_statement_imports_status_chk", sql`${table.status} IN ('active','discarded')`),
    check("bank_statement_imports_dates_chk", sql`${table.statementToDate} >= ${table.statementFromDate}`),
    check("bank_statement_imports_discard_chk", sql`(${table.status} = 'discarded') = (${table.discardedAt} IS NOT NULL)`),
  ]
);

export const bankReconciliations = pgTable(
  "bank_reconciliations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    accountId: uuid("account_id").notNull(),
    bankAccountId: uuid("bank_account_id"),
    importId: uuid("import_id"),
    asOfDate: date("as_of_date").notNull(),
    statementClosingBalance: numeric("statement_closing_balance", {
      precision: 14,
      scale: 2,
    }).notNull(),
    bookClosingBalance: numeric("book_closing_balance", {
      precision: 14,
      scale: 2,
    }).notNull(),
    reconcilingDifference: numeric("reconciling_difference", {
      precision: 14,
      scale: 2,
    }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("approved"), // approved | reopened
    /** Snapshot of the reconciliation statement (all reconciling items) at approval. */
    report: jsonb("report"),
    notes: text("notes"),
    preparedByUserId: uuid("prepared_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    reopenedByUserId: uuid("reopened_by_user_id").references(() => users.id, { onDelete: "set null" }),
    reopenReason: text("reopen_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("bank_reconciliations_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.bankAccountId],
      foreignColumns: [societyBankAccounts.societyId, societyBankAccounts.id],
      name: "bank_reconciliations_bank_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bank_reconciliations_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.importId],
      foreignColumns: [bankStatementImports.societyId, bankStatementImports.id],
      name: "bank_reconciliations_import_fk",
    }).onDelete("set null"),
    index("bank_reconciliations_society_idx").on(table.societyId, table.asOfDate),
    uniqueIndex("bank_reconciliations_live_uq")
      .on(table.societyId, table.accountId, table.asOfDate)
      .where(sql`status = 'approved'`),
    check("bank_reconciliations_status_chk", sql`${table.status} IN ('approved','reopened')`),
    check(
      "bank_reconciliations_approved_chk",
      sql`${table.approvedAt} IS NOT NULL AND ${table.report} IS NOT NULL AND ${table.reconcilingDifference} = 0`
    ),
    check("bank_reconciliations_reopen_chk", sql`(${table.status} = 'reopened') = (${table.reopenedAt} IS NOT NULL)`),
  ]
);

export const bankStatementTransactions = pgTable(
  "bank_statement_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    importId: uuid("import_id").notNull(),
    accountId: uuid("account_id").notNull(),
    rowNumber: integer("row_number").notNull(),
    transactionDate: date("transaction_date").notNull(),
    description: text("description").notNull(),
    referenceNumber: varchar("reference_number", { length: 128 }),
    debit: numeric("debit", { precision: 14, scale: 2 }).notNull().default("0.00"),
    credit: numeric("credit", { precision: 14, scale: 2 }).notNull().default("0.00"),
    balance: numeric("balance", { precision: 14, scale: 2 }),
    matchStatus: varchar("match_status", { length: 32 }).notNull().default("unmatched"), // unmatched | suggested | ambiguous | matched | ignored
    ignoreReason: text("ignore_reason"),
    ignoredByUserId: uuid("ignored_by_user_id").references(() => users.id, { onDelete: "set null" }),
    ignoredAt: timestamp("ignored_at", { withTimezone: true }),
    /** Set when an approved reconciliation covers this row: its match state is then frozen. */
    reconciliationId: uuid("reconciliation_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("bank_statement_transactions_society_id_id_uq").on(table.societyId, table.id),
    foreignKey({
      columns: [table.societyId, table.importId],
      foreignColumns: [bankStatementImports.societyId, bankStatementImports.id],
      name: "bank_stmt_txns_import_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bank_stmt_txns_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.reconciliationId],
      foreignColumns: [bankReconciliations.societyId, bankReconciliations.id],
      name: "bank_stmt_txns_reconciliation_fk",
    }).onDelete("restrict"),
    index("bank_stmt_txns_society_import_idx").on(table.societyId, table.importId),
    index("bank_stmt_txns_account_date_idx").on(table.societyId, table.accountId, table.transactionDate),
    uniqueIndex("bank_stmt_txns_import_row_uq").on(table.societyId, table.importId, table.rowNumber),
    check(
      "bank_stmt_txns_nonneg_chk",
      sql`${table.debit} >= 0 AND ${table.credit} >= 0`
    ),
    check("bank_stmt_txns_one_side_chk", sql`(${table.debit} > 0) <> (${table.credit} > 0)`),
    check(
      "bank_stmt_txns_status_chk",
      sql`${table.matchStatus} IN ('unmatched','suggested','ambiguous','matched','ignored')`
    ),
    check(
      "bank_stmt_txns_ignore_chk",
      sql`(${table.matchStatus} = 'ignored') = (${table.ignoredAt} IS NOT NULL AND ${table.ignoreReason} IS NOT NULL)`
    ),
  ]
);

/**
 * Statement row <-> book (journal) line matches. 'suggested' come from auto-matching and never
 * clear anything; 'confirmed' (an explicit user action) clear both sides. A removed confirmed match
 * stays for the audit trail.
 */
export const bankStatementMatches = pgTable(
  "bank_statement_matches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    /** null only for 'opening' clearances (book items already reflected in the first statement's opening balance). */
    statementTransactionId: uuid("statement_transaction_id"),
    /** The bank ledger: same as the statement row's and the journal line's account. */
    accountId: uuid("account_id").notNull(),
    journalLineId: uuid("journal_line_id").notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(), // suggested | confirmed
    method: varchar("method", { length: 16 }).notNull(), // auto | manual | adjustment | opening
    score: integer("score"),
    /** For 'opening' clearances: the date the item is treated as cleared. */
    clearedOn: date("cleared_on"),
    note: text("note"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    confirmedByUserId: uuid("confirmed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedByUserId: uuid("removed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.statementTransactionId],
      foreignColumns: [bankStatementTransactions.societyId, bankStatementTransactions.id],
      name: "bank_statement_matches_stmt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalLineId],
      foreignColumns: [journalLines.societyId, journalLines.id],
      name: "bank_statement_matches_line_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.journalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "bank_statement_matches_entry_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.accountId],
      foreignColumns: [chartOfAccounts.societyId, chartOfAccounts.id],
      name: "bank_statement_matches_account_fk",
    }).onDelete("restrict"),
    index("bank_statement_matches_account_idx").on(table.societyId, table.accountId),
    uniqueIndex("bank_statement_matches_line_live_uq")
      .on(table.societyId, table.journalLineId)
      .where(sql`status = 'confirmed' AND removed_at IS NULL`),
    uniqueIndex("bank_statement_matches_suggest_uq")
      .on(table.societyId, table.statementTransactionId, table.journalLineId)
      .where(sql`status = 'suggested'`),
    index("bank_statement_matches_stmt_idx").on(table.societyId, table.statementTransactionId),
    check("bank_statement_matches_amount_chk", sql`${table.amount} > 0`),
    check("bank_statement_matches_status_chk", sql`${table.status} IN ('suggested','confirmed')`),
    check("bank_statement_matches_method_chk", sql`${table.method} IN ('auto','manual','adjustment','opening')`),
    check(
      "bank_statement_matches_opening_chk",
      sql`(${table.statementTransactionId} IS NULL) = (${table.method} = 'opening') AND (${table.method} <> 'opening' OR (${table.status} = 'confirmed' AND ${table.clearedOn} IS NOT NULL))`
    ),
    check("bank_statement_matches_confirm_chk", sql`(${table.status} = 'confirmed') = (${table.confirmedAt} IS NOT NULL)`),
    check("bank_statement_matches_removed_chk", sql`${table.removedAt} IS NULL OR ${table.status} = 'confirmed'`),
  ]
);

export const yearClosings = pgTable(
  "year_closings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "restrict" }),
    financialYearId: uuid("financial_year_id").notNull(),
    closingJournalEntryId: uuid("closing_journal_entry_id"),
    openingBalanceJournalEntryId: uuid("opening_balance_journal_entry_id"),
    status: varchar("status", { length: 32 }).notNull().default("completed"), // completed | reopened
    closedByUserId: uuid("closed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }).defaultNow().notNull(),
    /** The year the balances were carried forward into. */
    nextFinancialYearId: uuid("next_financial_year_id"),
    /** Year-end checks as run at closing, and the reasons given for acknowledged warnings. */
    checksJson: jsonb("checks_json"),
    acknowledgementsJson: jsonb("acknowledgements_json"),
    /** Pre-closing trial balance totals, surplus, closing voucher. */
    summaryJson: jsonb("summary_json"),
    /** Balance-sheet balances (per ledger and per flat / vendor / fund) carried into the next year. */
    carryForwardJson: jsonb("carry_forward_json"),
    notes: text("notes"),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    reopenedByUserId: uuid("reopened_by_user_id").references(() => users.id, { onDelete: "set null" }),
    reopenReason: text("reopen_reason"),
    reopenJournalEntryId: uuid("reopen_journal_entry_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.societyId, table.financialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "year_closings_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.closingJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "year_closings_closing_je_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.openingBalanceJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "year_closings_opening_je_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.nextFinancialYearId],
      foreignColumns: [financialYears.societyId, financialYears.id],
      name: "year_closings_next_fy_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.societyId, table.reopenJournalEntryId],
      foreignColumns: [journalEntries.societyId, journalEntries.id],
      name: "year_closings_reopen_je_fk",
    }).onDelete("restrict"),
    // At most one completed (not reopened) closing per year: see db/sql/audit_schema.sql.
    uniqueIndex("year_closings_one_completed_uq")
      .on(table.societyId, table.financialYearId)
      .where(sql`${table.status} = 'completed'`),
    index("year_closings_society_fy_idx").on(table.societyId, table.financialYearId),
  ]
);

