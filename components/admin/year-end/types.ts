export interface YearEndPerms {
  /** accounting.view / accounting.close_year / audit.view: see years, checks, closing history */
  canViewClosing: boolean;
  /** accounting.close_year: close and reopen years */
  canClose: boolean;
  /** any audit permission: open the audit module */
  canAudit: boolean;
  /** audit.manage: create, edit, close and reopen audits; upload audit documents */
  canManageAudit: boolean;
  /** audit.observe: the auditor */
  canObserve: boolean;
  /** audit.rectify: answer observations */
  canRectify: boolean;
  /** reports.export: CSV / Excel / PDF */
  canExport: boolean;
  /** accounting.view: books and schedules */
  canViewBooks: boolean;
  /** accounting.view_balance_sheet */
  canViewBS: boolean;
  /** bank reconciliation history (bank roles or audit.view) */
  canViewBank: boolean;
  /** audit.view: read the books for the audit (fund-wise statement, reconciliations) */
  canAuditView: boolean;
  /** funds.view */
  canViewFunds: boolean;
}

export interface YearRow {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: string;
  isCurrent: boolean;
  closingCount: number;
  latestClosing: {
    id: string;
    status: string;
    closedAt: string;
    reopenedAt: string | null;
    reopenReason: string | null;
    surplus: string | null;
  } | null;
}

export type CheckStatus = "pass" | "fail" | "warning" | "info";
export interface Check {
  key: string;
  label: string;
  status: CheckStatus;
  message: string;
}
export interface ChecksResult {
  financialYear: { id: string; label: string; startDate: string; endDate: string; status: string; isCurrent: boolean };
  checks: Check[];
  canClose: boolean;
  blockingCount: number;
  acknowledgementsRequired: string[];
}

export interface ClosingRecord {
  id: string;
  status: string;
  closedAt: string;
  closedBy: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
  reopenReason: string | null;
  notes: string | null;
  checks: Check[] | null;
  acknowledgements: Record<string, string> | null;
  summary: {
    income: string;
    expenditure: string;
    surplus: string;
    trialBalance: { debit: string; credit: string };
    closingEntries: Array<{ id: string; voucherNumber: string }>;
    nextYearCreated: boolean;
  } | null;
  carryForward: {
    asOf: string;
    accounts: Array<{ accountId: string; code: string; name: string; accountType: string; balance: string }>;
    totalDebit: string;
    totalCredit: string;
  } | null;
}
export interface ClosingDetail {
  financialYear: { id: string; label: string; startDate: string; endDate: string; status: string };
  nextFinancialYear: { id: string; label: string; status: string } | null;
  closings: ClosingRecord[];
}

export interface OpeningBalances {
  financialYear: { id: string; label: string; startDate: string; status: string };
  previousYear: { id: string; label: string; status: string } | null;
  source: "carried_forward" | "previous_year_not_closed" | "first_year";
  asOf: string;
  accounts: Array<{ accountId: string; code: string; name: string; accountType: string; debit: string; credit: string; carriedForward: string | null; difference: string | null }>;
  totals: { debit: string; credit: string };
  unclosedIncomeExpenditure: number;
  matchesCarryForward: boolean | null;
  dimensionDifferences: number;
  openingEntries: Array<{ id: string; voucherNumber: string; status: string }>;
}

export interface AuditSessionRow {
  id: string;
  financialYearId: string;
  financialYear: string;
  auditType: string;
  title: string | null;
  auditorName: string;
  auditorFirm: string | null;
  auditorUserId: string | null;
  status: string;
  startedAt: string;
  submittedAt: string | null;
  completedAt: string | null;
  counts: { total: number; open: number; inReview: number; rectified: number };
}

export interface AuditDoc {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  category: string | null;
  uploadedBy: string | null;
  createdAt: string;
  canDelete: boolean;
}

export interface Observation {
  id: string;
  observationNumber: number;
  title: string;
  description: string;
  severity: "low" | "medium" | "high" | "critical";
  category: string | null;
  referenceText: string | null;
  journalEntryId: string | null;
  voucherNumber: string | null;
  dueDate: string | null;
  rectificationStatus: "open" | "in_review" | "rectified";
  rectificationNotes: string | null;
  auditorRemarks: string | null;
  raisedBy: string | null;
  respondedBy: string | null;
  respondedAt: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdAt: string;
  documents: AuditDoc[];
}

export interface AuditSessionDetail {
  session: {
    id: string;
    financialYearId: string;
    financialYear: string;
    auditType: string;
    title: string | null;
    scope: string | null;
    auditorName: string;
    auditorFirm: string | null;
    auditorUserId: string | null;
    auditorUser: string | null;
    createdBy: string | null;
    status: "in_progress" | "submitted" | "closed";
    startedAt: string;
    submittedAt: string | null;
    completedAt: string | null;
    reopenedAt: string | null;
    reopenReason: string | null;
  };
  observations: Observation[];
  documents: AuditDoc[];
  you: { isAuditor: boolean; canManage: boolean; canRectify: boolean; canObserve: boolean };
}

export interface HistoryEvent {
  id: string;
  event: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  actor: string | null;
  createdAt: string;
}

export const ACK_KEYS = ["bank_reconciliation", "pending_payments", "unapproved_bills", "opening_balance_adjustment", "fund_balances"] as const;

export interface FyOption {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: string;
}

export const CHECK_TONE: Record<CheckStatus, "emerald" | "red" | "amber" | "blue"> = {
  pass: "emerald",
  fail: "red",
  warning: "amber",
  info: "blue",
};
