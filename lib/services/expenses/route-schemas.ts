import { z } from "zod";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";

export const paymentMode = z.enum(["cash", "bank_transfer", "cheque", "upi"]);
const optText = (max: number) => z.string().max(max).nullish();

export const vendorFieldsSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  contactPerson: optText(255),
  phone: optText(32),
  email: optText(255),
  gstin: optText(32),
  pan: optText(16),
  address: optText(1000),
  bankAccountName: optText(255),
  bankAccountNumber: optText(34),
  bankIfsc: optText(11),
  upiId: optText(128),
  defaultAccountId: uuid.nullish(),
  notes: optText(2000),
});

export const createVendorSchema = vendorFieldsSchema.extend({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/),
  name: z.string().trim().min(1).max(255),
});

export const updateVendorSchema = vendorFieldsSchema.extend({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
  isActive: z.boolean().optional(),
});

const billFields = {
  vendorId: uuid.nullish(),
  expenseAccountId: uuid.nullish(),
  fundId: uuid.nullish(),
  billNumber: optText(64),
  dueDate: isoDate.nullish(),
  taxAmount: moneyInput.nullish(),
  description: optText(2000),
  paymentMode: paymentMode.nullish(),
  paidFromAccountId: uuid.nullish(),
  paymentReference: optText(64),
};

export const createBillSchema = z.object({
  ...billFields,
  billType: z.enum(["vendor_bill", "direct_expense"]),
  billDate: isoDate,
  amount: moneyInput,
  submit: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const updateBillSchema = z.object({
  ...billFields,
  billType: z.enum(["vendor_bill", "direct_expense"]).optional(),
  billDate: isoDate.optional(),
  amount: moneyInput.optional(),
});

export const allocationsSchema = z.array(z.object({ billId: uuid, amount: moneyInput })).max(200);

export const vendorPaymentSchema = z.object({
  vendorId: uuid,
  amount: moneyInput,
  paymentDate: isoDate,
  paymentMode,
  paidFromAccountId: uuid.nullish(),
  reference: optText(64),
  remarks: optText(2000),
  allocations: allocationsSchema.optional(),
  autoAllocate: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const reasonSchema = z.object({ reason: z.string().trim().min(3).max(1000), date: isoDate.optional() });

export const fundTransactionSchema = z.object({
  transactionType: z.enum(["contribution", "utilization", "transfer"]),
  fundId: uuid,
  amount: moneyInput,
  transactionDate: isoDate,
  counterAccountId: uuid.nullish(),
  toFundId: uuid.nullish(),
  description: z.string().trim().min(1).max(2000),
  reference: optText(64),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

/** Reads optional query-string filters; invalid values are rejected rather than ignored. */
export function query(request: Request) {
  const sp = new URL(request.url).searchParams;
  const get = (k: string) => sp.get(k) || undefined;
  return {
    get,
    date: (k: string) => {
      const v = get(k);
      return v === undefined ? undefined : isoDate.parse(v);
    },
    id: (k: string) => {
      const v = get(k);
      return v === undefined ? undefined : uuid.parse(v);
    },
    oneOf: <T extends string>(k: string, values: readonly T[]) => {
      const v = get(k);
      return v === undefined ? undefined : z.enum(values as [T, ...T[]]).parse(v);
    },
    int: (k: string) => {
      const v = get(k);
      return v === undefined ? undefined : z.coerce.number().int().min(1).max(5000).parse(v);
    },
  };
}
