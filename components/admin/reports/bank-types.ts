/** Shapes returned by /api/admin/bank-reconciliation/*. */

export interface BankLedger {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  bookBalance: string;
  statementTo: string | null;
  reconciledTo: string | null;
  rowsToReview: number;
  startingPointSet: boolean;
}

export interface StatementImport {
  id: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  fileName: string;
  fromDate: string;
  toDate: string;
  openingBalance: string | null;
  closingBalance: string | null;
  rowCount: number;
  totalDebit: string;
  totalCredit: string;
  status: "active" | "discarded" | string;
  discardReason: string | null;
  importedBy: string | null;
  importedAt: string;
  matched: number;
  ignored: number;
  toReview: number;
  unmatched: number;
}

export interface MatchLine {
  matchId: string;
  journalLineId: string;
  entryId: string;
  voucherNumber: string;
  entryDate: string;
  description: string;
  narration: string | null;
  amount: string;
  method: string;
  score: number | null;
}

export type RowStatus = "unmatched" | "suggested" | "ambiguous" | "matched" | "ignored";

export interface StatementRow {
  id: string;
  rowNumber: number;
  date: string;
  description: string;
  reference: string | null;
  withdrawal: string;
  deposit: string;
  balance: string | null;
  status: RowStatus;
  ignoreReason: string | null;
  locked: boolean;
  matches: MatchLine[];
  suggestions: MatchLine[];
}

export interface BookLine {
  journalLineId: string;
  entryId: string;
  date: string;
  description: string;
  reference: string | null;
  receipt: string;
  payment: string;
  /** Already suggested for a statement row. */
  suggested: boolean;
}

export interface ColumnMapping {
  headerRow: number;
  date: number;
  description: number;
  reference?: number | null;
  debit?: number | null;
  credit?: number | null;
  amount?: number | null;
  drCr?: number | null;
  balance?: number | null;
  dateOrder?: "dmy" | "mdy" | "ymd";
}

export interface StatementPreview {
  kind: "csv" | "xlsx" | "xls";
  headers: string[];
  mapping: ColumnMapping | null;
  rows: Array<{
    rowNumber: number;
    date: string;
    description: string;
    reference: string | null;
    debit: string;
    credit: string;
    balance: string | null;
  }>;
  errors: Array<{ row: number | null; message: string }>;
  warnings: string[];
  fromDate: string | null;
  toDate: string | null;
  openingBalance: string | null;
  closingBalance: string | null;
  totalDebit: string;
  totalCredit: string;
  fileName: string;
  opening: string | null;
  closing: string | null;
  canImport: boolean;
}

export interface ReconItem {
  kind: "book" | "bank";
  id: string;
  date: string;
  description: string;
  reference: string | null;
  voucherNumber?: string | null;
  entryId?: string;
  amount: string;
  clearedOn?: string | null;
  ignoreReason?: string | null;
  matchStatus?: string;
  direction?: "credit" | "debit";
}

export interface ReconStatement {
  account: { id: string; code: string; name: string };
  asOf: string;
  bookBalance: string;
  depositsInTransit: { items: ReconItem[]; total: string };
  unpresentedPayments: { items: ReconItem[]; total: string };
  bankCreditsNotInBooks: { items: ReconItem[]; total: string };
  bankDebitsNotInBooks: { items: ReconItem[]; total: string };
  excludedRows: { items: ReconItem[]; net: string };
  cancelledPairs: number;
  adjustedBalance: string;
  statementBalance: string | null;
  statementBalanceSource: "statement" | "entered" | null;
  difference: string | null;
  isReconciled: boolean;
  pendingReview: { suggested: number; ambiguous: number; unmatched: number };
  lastApproved: { id: string; asOf: string } | null;
  warnings: string[];
}

export interface Reconciliation {
  id: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  asOf: string;
  statementBalance: string;
  bookBalance: string;
  difference: string;
  status: "approved" | "reopened" | string;
  notes: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
  reopenReason: string | null;
  lockedRows: number;
}
