/**
 * Default chart-of-accounts template for a cooperative housing society.
 *
 * IMPORTANT: this is a CONFIGURABLE STARTING POINT, not a statutory prescription.
 * Fund classification (liability vs equity/reserve), grouping and naming must be
 * reviewed and approved by the society's accountant/auditor before use.
 */
export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export interface CoaTemplateEntry {
  code: string;
  name: string;
  accountType: AccountType;
  parentCode?: string;
  isGroup?: boolean;
  requiresFlat?: boolean;
  requiresVendor?: boolean;
  requiresFund?: boolean;
  isSystemAccount?: boolean;
  /** Stable key used by other modules to find this account (e.g. posting maintenance demands). */
  systemKey?: string;
  /** cash | bank ledger (cash book / bank book, bank reconciliation). */
  cashBankType?: "cash" | "bank";
}

export const DEFAULT_COA_TEMPLATE: CoaTemplateEntry[] = [
  // ---- Assets
  { code: "1000", name: "Assets", accountType: "asset", isGroup: true },
  { code: "1100", name: "Cash & Bank", accountType: "asset", parentCode: "1000", isGroup: true },
  { code: "1101", name: "Cash in Hand", accountType: "asset", parentCode: "1100", isSystemAccount: true, systemKey: "cash", cashBankType: "cash" },
  { code: "1102", name: "Bank Account", accountType: "asset", parentCode: "1100", isSystemAccount: true, systemKey: "bank", cashBankType: "bank" },
  { code: "1200", name: "Receivables", accountType: "asset", parentCode: "1000", isGroup: true },
  { code: "1201", name: "Maintenance Receivable", accountType: "asset", parentCode: "1200", requiresFlat: true, isSystemAccount: true, systemKey: "maintenance_receivable" },
  { code: "1202", name: "Interest Receivable on Overdue Dues", accountType: "asset", parentCode: "1200", requiresFlat: true, isSystemAccount: true, systemKey: "interest_receivable" },
  { code: "1300", name: "Fund Investments", accountType: "asset", parentCode: "1000", isGroup: true },
  { code: "1301", name: "Fixed Deposits - Funds", accountType: "asset", parentCode: "1300", requiresFund: true, isSystemAccount: true, systemKey: "fund_investments" },
  // ---- Liabilities
  { code: "2000", name: "Liabilities", accountType: "liability", isGroup: true },
  { code: "2100", name: "Payables", accountType: "liability", parentCode: "2000", isGroup: true },
  { code: "2101", name: "Sundry Creditors", accountType: "liability", parentCode: "2100", requiresVendor: true, isSystemAccount: true, systemKey: "sundry_creditors" },
  { code: "2200", name: "Member Advances", accountType: "liability", parentCode: "2000", isGroup: true },
  { code: "2201", name: "Advance / Unallocated Receipts from Members", accountType: "liability", parentCode: "2200", requiresFlat: true, isSystemAccount: true, systemKey: "member_advances" },
  { code: "2300", name: "Funds (classification per approved accounting policy)", accountType: "liability", parentCode: "2000", isGroup: true },
  { code: "2301", name: "Sinking Fund", accountType: "liability", parentCode: "2300", requiresFund: true, isSystemAccount: true, systemKey: "sinking_fund" },
  { code: "2302", name: "Repairs & Maintenance Fund", accountType: "liability", parentCode: "2300", requiresFund: true, isSystemAccount: true, systemKey: "repairs_fund" },
  { code: "2303", name: "Reserve Fund", accountType: "liability", parentCode: "2300", requiresFund: true, isSystemAccount: true, systemKey: "reserve_fund" },
  // ---- Equity
  { code: "3000", name: "Equity", accountType: "equity", isGroup: true },
  { code: "3101", name: "Members' Share Capital", accountType: "equity", parentCode: "3000", isSystemAccount: true, systemKey: "share_capital" },
  { code: "3102", name: "General Reserve / Accumulated Surplus", accountType: "equity", parentCode: "3000", isSystemAccount: true, systemKey: "accumulated_surplus" },
  { code: "3199", name: "Opening Balance Adjustment", accountType: "equity", parentCode: "3000", isSystemAccount: true, systemKey: "opening_balance_adjustment" },
  // ---- Income
  { code: "4000", name: "Income", accountType: "income", isGroup: true },
  { code: "4101", name: "Maintenance Income", accountType: "income", parentCode: "4000", isSystemAccount: true, systemKey: "maintenance_income" },
  { code: "4102", name: "Interest on Overdue Dues", accountType: "income", parentCode: "4000", isSystemAccount: true, systemKey: "interest_income" },
  { code: "4103", name: "Bank Interest Income", accountType: "income", parentCode: "4000", systemKey: "bank_interest_income" },
  { code: "4104", name: "Other Income", accountType: "income", parentCode: "4000" },
  // ---- Expenses
  { code: "5000", name: "Expenses", accountType: "expense", isGroup: true },
  { code: "5101", name: "Electricity Expense", accountType: "expense", parentCode: "5000" },
  { code: "5102", name: "Repairs Expense", accountType: "expense", parentCode: "5000" },
  { code: "5103", name: "Security Expense", accountType: "expense", parentCode: "5000" },
  { code: "5104", name: "Water Expense", accountType: "expense", parentCode: "5000" },
  { code: "5105", name: "Housekeeping Expense", accountType: "expense", parentCode: "5000" },
  { code: "5106", name: "Insurance Expense", accountType: "expense", parentCode: "5000" },
  { code: "5107", name: "Audit & Professional Fees", accountType: "expense", parentCode: "5000" },
  { code: "5108", name: "Bank Charges", accountType: "expense", parentCode: "5000" },
  { code: "5199", name: "Miscellaneous Expense", accountType: "expense", parentCode: "5000" },
];

export const NORMAL_BALANCE: Record<AccountType, "debit" | "credit"> = {
  asset: "debit",
  expense: "debit",
  liability: "credit",
  equity: "credit",
  income: "credit",
};
