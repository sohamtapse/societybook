/** Types mirroring the M5 API JSON, plus labels shared by the Expenses & Funds screens. */

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export interface AccountOpt {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  requiresFund: boolean;
  systemKey?: string | null;
}

export interface FundOpt {
  id: string;
  code: string;
  name: string;
  fundType: string;
  controlAccountId: string | null;
  isActive: boolean;
}

export interface ExpPerms {
  canView: boolean;
  canCreate: boolean;
  canApprove: boolean;
  canPay: boolean;
  canViewFunds: boolean;
  canManageFunds: boolean;
}

export type BillType = "vendor_bill" | "direct_expense";
export type BillStatus = "draft" | "pending_approval" | "approved" | "partially_paid" | "paid" | "rejected" | "cancelled";
export type PayMode = "cash" | "bank_transfer" | "cheque" | "upi";

export interface BillRow {
  id: string;
  billType: BillType;
  vendorId: string | null;
  vendorName: string | null;
  expenseAccountId: string;
  accountCode: string | null;
  accountName: string | null;
  fundId: string | null;
  fundName: string | null;
  billNumber: string | null;
  billDate: string;
  dueDate: string | null;
  amount: string;
  taxAmount: string;
  totalAmount: string;
  status: BillStatus;
  description: string | null;
  referenceNumber: string | null;
  postingDate: string | null;
  paidFromAccountId: string | null;
  paymentMode: PayMode | null;
  paymentReference: string | null;
  journalEntryId: string | null;
  createdByUserId: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  cancellationJournalEntryId: string | null;
  createdAt: string;
  paidAmount: string;
  outstanding: string;
}

export interface BillDetail {
  bill: BillRow;
  allocations: Array<{
    id: string;
    amount: string;
    reversedAt: string | null;
    paymentId: string;
    paymentNumber: string;
    paymentDate: string;
    paymentMode: PayMode;
    paymentStatus: "posted" | "reversed";
  }>;
  journals: Array<{ id: string; voucherNumber: string; entryDate: string; status: string }>;
  attachments: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string }>;
}

export interface VendorRow {
  id: string;
  code: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  upiId: string | null;
  defaultAccountId: string | null;
  notes: string | null;
  isActive: boolean;
  ledgerBalance: string;
  outstandingBills: string;
  openBillCount: number;
  overdueAmount: string;
  unallocatedPayments: string;
}

export interface VendorPaymentRow {
  id: string;
  vendorId: string;
  vendorName: string;
  paymentNumber: string;
  paymentDate: string;
  amount: string;
  paymentMode: PayMode;
  paidFromAccountId: string;
  paidFromAccountName: string | null;
  reference: string | null;
  remarks: string | null;
  status: "posted" | "reversed";
  journalEntryId: string;
  reversalJournalEntryId: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
  allocatedAmount: string;
  unallocatedAmount: string;
}

export interface VendorPaymentDetail {
  payment: VendorPaymentRow;
  allocations: Array<{
    id: string;
    billId: string;
    amount: string;
    reversedAt: string | null;
    referenceNumber: string | null;
    billNumber: string | null;
    billDate: string;
    billTotal: string;
    billStatus: BillStatus;
  }>;
}

export interface FundRow extends FundOpt {
  controlAccountCode: string | null;
  controlAccountName: string | null;
  balance: string;
  totalCredits: string;
  totalDebits: string;
}

export type FundTxnType = "contribution" | "utilization" | "transfer";

export interface FundTxnRow {
  id: string;
  fundId: string;
  fundName: string;
  toFundId: string | null;
  toFundName: string | null;
  transactionType: FundTxnType;
  amount: string;
  transactionDate: string;
  description: string | null;
  transactionNumber: string | null;
  counterAccountId: string | null;
  counterAccountCode: string | null;
  counterAccountName: string | null;
  reference: string | null;
  status: "posted" | "reversed";
  reversalReason: string | null;
  reversedAt: string | null;
}

export const PAY_MODES: Array<{ id: PayMode; label: string }> = [
  { id: "bank_transfer", label: "Bank transfer (NEFT/IMPS/RTGS)" },
  { id: "cheque", label: "Cheque" },
  { id: "upi", label: "UPI" },
  { id: "cash", label: "Cash" },
];
export const PAY_MODE_LABEL: Record<PayMode, string> = {
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  upi: "UPI",
  cash: "Cash",
};

type Tone = "zinc" | "emerald" | "amber" | "red" | "blue" | "violet";
export const BILL_STATUS: Record<BillStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "zinc" },
  pending_approval: { label: "Awaiting approval", tone: "amber" },
  approved: { label: "Approved · unpaid", tone: "blue" },
  partially_paid: { label: "Part paid", tone: "violet" },
  paid: { label: "Paid", tone: "emerald" },
  rejected: { label: "Rejected", tone: "red" },
  cancelled: { label: "Cancelled", tone: "zinc" },
};

export const BILL_TYPE_LABEL: Record<BillType, string> = {
  vendor_bill: "Vendor bill",
  direct_expense: "Paid expense",
};

export const FUND_TXN_LABEL: Record<FundTxnType, string> = {
  contribution: "Contribution",
  utilization: "Utilization",
  transfer: "Transfer",
};

export const FUND_TYPE_LABEL: Record<string, string> = {
  sinking: "Sinking",
  repairs: "Repairs & maintenance",
  reserve: "Reserve",
  other: "Other",
};

export function accountLabel(a: { code: string | null; name: string | null } | undefined | null) {
  if (!a || !a.name) return "—";
  return a.code ? `${a.code} · ${a.name}` : a.name;
}

/** "1.5 MB" / "320 KB" */
export function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
