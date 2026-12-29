import { notFound, redirect } from "next/navigation";
import {
  AuthenticationError,
  AuthorizationError,
  requireAuth,
  requireResident,
  requireSocietyStaff,
} from "@/lib/auth/context";
import { AccountingError } from "@/lib/accounting/errors";
import { getReceipt } from "@/lib/services/collections/reports";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { PrintActions } from "@/components/collections/PrintActions";

export const instant = false;

export const metadata = { title: "Receipt — SocietyBook" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}
function inr(v: string) {
  const neg = v.startsWith("-");
  const [i, f = "00"] = (neg ? v.slice(1) : v).split(".");
  const last3 = i.slice(-3);
  const rest = i.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  return `${neg ? "-" : ""}₹${grouped}.${f.padEnd(2, "0").slice(0, 2)}`;
}

/**
 * Printable receipt. Staff (maintenance.view_all) can open any receipt of their society; a resident can
 * open only their own flat's receipts. Rendered outside the admin shell so it prints cleanly.
 */
export default async function ReceiptPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ receiptId: string }>;
  searchParams: Promise<{ portal?: string }>;
}) {
  const [{ receiptId }, sp] = await Promise.all([params, searchParams]);
  const loginPath = sp.portal === "resident" ? "/resident-login" : "/login";
  if (!UUID_RE.test(receiptId)) notFound();

  let societyId: string;
  let flatId: string | undefined;
  let backHref: string;
  try {
    const auth = await requireAuth();
    if (auth.accountType === "resident") {
      const r = await requireResident();
      societyId = r.societyId;
      flatId = r.flatId;
      backHref = "/resident";
    } else {
      const s = await requireSocietyStaff(undefined, "maintenance.view_all");
      societyId = s.societyId;
      backHref = "/admin/payments#receipts";
    }
  } catch (err) {
    if (err instanceof AuthenticationError) return <SessionRecover loginPath={loginPath} />;
    if (err instanceof AuthorizationError) {
      return (
        <main className="min-h-screen flex items-center justify-center bg-white text-zinc-700 text-sm p-6">
          You don&apos;t have access to receipts.
        </main>
      );
    }
    redirect(loginPath);
  }

  let data;
  try {
    data = await getReceipt(societyId, receiptId, flatId);
  } catch (err) {
    if (err instanceof AccountingError && err.status === 404) notFound();
    throw err;
  }
  const { receipt, society, flat, payment, allocations, advance, yearDiscount } = data;
  const cancelled = receipt.status === "cancelled";
  const address = society
    ? [society.addressLine1, society.addressLine2, [society.city, society.state].filter(Boolean).join(", "), society.pincode]
        .filter(Boolean)
        .join(", ")
    : "";

  return (
    <main className="min-h-screen bg-zinc-100 print:bg-white text-zinc-900 py-8 print:py-0 px-2 sm:px-4 print:px-0">
      <PrintActions backHref={backHref} />
      <article className="relative mx-auto max-w-[720px] bg-white border border-zinc-300 print:border-zinc-400 rounded-lg print:rounded-none shadow-sm print:shadow-none p-4 max-[359px]:p-2 sm:p-8 print:p-8 overflow-hidden">
        {cancelled && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-[96px] font-black text-red-600/15 -rotate-[24deg] select-none"
          >
            CANCELLED
          </div>
        )}

        <header className="text-center border-b-2 border-zinc-800 pb-4">
          <h1 className="text-xl font-bold uppercase tracking-wide">{society?.name ?? "Housing Society"}</h1>
          {society?.registrationNumber && <div className="text-xs mt-0.5">Regn. No. {society.registrationNumber}</div>}
          {address && <div className="text-xs mt-0.5 text-zinc-600">{address}</div>}
          {(society?.contactPhone || society?.contactEmail) && (
            <div className="text-xs text-zinc-600">{[society?.contactPhone, society?.contactEmail].filter(Boolean).join(" · ")}</div>
          )}
        </header>

        <div className="flex items-start justify-between mt-4">
          <h2 className="text-lg font-bold tracking-[0.2em]">RECEIPT</h2>
          <div className="text-right text-sm space-y-0.5">
            <div>
              No. <span className="font-mono font-semibold">{receipt.receiptNumber}</span>
            </div>
            <div>Date: {fmtDate(receipt.receiptDate)}</div>
          </div>
        </div>

        {cancelled && (
          <p className="mt-3 text-sm font-semibold text-red-700 border border-red-300 bg-red-50 rounded p-2">
            This receipt has been cancelled{receipt.cancelledAt
              ? ` on ${new Date(receipt.cancelledAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" })}`
              : ""} because
            the payment was reversed. It is not valid as proof of payment.
          </p>
        )}

        <div className="mt-5 text-sm leading-7">
          Received with thanks from <strong>{flat.ownerName ?? "the owner"}</strong> of Flat <strong>{flat.label}</strong> the sum
          of <strong>{receipt.amountInWords}</strong> by <strong>{payment.modeLabel}</strong>
          {payment.reference ? (
            <>
              {" "}
              (ref. <span className="font-mono">{payment.reference}</span>)
            </>
          ) : null}{" "}
          dated {fmtDate(payment.paymentDate)}, towards maintenance and other charges as detailed below.
        </div>

        <div className="mt-5 overflow-x-auto print:overflow-visible">
        <table className="w-full text-[11px] max-[359px]:text-[10px] sm:text-sm print:text-sm border border-zinc-400 border-collapse">
          <thead>
            <tr className="bg-zinc-100">
              <th className="border border-zinc-400 px-1 sm:px-2 py-1 text-left font-semibold">Particulars</th>
              <th className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-semibold sm:w-28">Interest / penalty</th>
              <th className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-semibold sm:w-28">Principal</th>
              <th className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-semibold sm:w-32">Amount</th>
            </tr>
          </thead>
          <tbody>
            {allocations.map((a, i) => (
              <tr key={i}>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1 align-top">
                  <div>{a.label}</div>
                  {a.bill && (a.bill.items.length > 0 || a.bill.interest !== "0.00" || a.bill.penalty !== "0.00") && (
                    <table className="w-full mt-1 mb-0.5 text-[10px] max-[359px]:text-[9px] sm:text-xs print:text-xs text-zinc-700">
                      <tbody>
                        {a.bill.items.map((it, j) => (
                          <tr key={j}>
                            <td className="py-0.5 sm:pl-3">{it.description}</td>
                            <td className="py-0.5 text-right font-mono whitespace-nowrap">{inr(it.amount)}</td>
                          </tr>
                        ))}
                        {a.bill.interest !== "0.00" && (
                          <tr>
                            <td className="py-0.5 sm:pl-3">Interest on arrears</td>
                            <td className="py-0.5 text-right font-mono whitespace-nowrap">{inr(a.bill.interest)}</td>
                          </tr>
                        )}
                        {a.bill.penalty !== "0.00" && (
                          <tr>
                            <td className="py-0.5 sm:pl-3">Late penalty</td>
                            <td className="py-0.5 text-right font-mono whitespace-nowrap">{inr(a.bill.penalty)}</td>
                          </tr>
                        )}
                        {a.amount !== a.bill.total && (
                          <tr className="text-zinc-500">
                            <td className="pt-1 sm:pl-3 italic" colSpan={2}>
                              Bill total {inr(a.bill.total)}; this payment covers {inr(a.amount)} of it.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </td>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-mono align-top">{a.interest === "0.00" ? "—" : inr(a.interest)}</td>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-mono align-top">{inr(a.principal)}</td>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-mono align-top">{inr(a.amount)}</td>
              </tr>
            ))}
            {advance !== "0.00" && (
              <tr>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1" colSpan={3}>
                  Advance (adjusted against future bills)
                </td>
                <td className="border border-zinc-400 px-1 sm:px-2 py-1 text-right font-mono">{inr(advance)}</td>
              </tr>
            )}
            <tr className="font-bold bg-zinc-50">
              <td className="border border-zinc-400 px-1 sm:px-2 py-1.5" colSpan={3}>
                Total received
              </td>
              <td className="border border-zinc-400 px-1 sm:px-2 py-1.5 text-right font-mono">{inr(receipt.amount)}</td>
            </tr>
          </tbody>
        </table>
        </div>

        {yearDiscount && (
          <p className="text-[11px]">
            Full-year discount for {yearDiscount.yearLabel}: {inr(yearDiscount.amount)}, credited to your advance in addition to the amount received.
          </p>
        )}

        <footer className="mt-14 flex items-end justify-between text-xs">
          <div className="text-zinc-500 max-w-[60%]">
            {payment.mode === "cheque" ? "Subject to realisation of the cheque. " : ""}
            This is a computer-generated receipt.
          </div>
          <div className="text-center">
            <div className="h-10" />
            <div className="border-t border-zinc-500 pt-1 px-6">
              For {society?.name ?? "the Society"}
              <div className="text-zinc-500">Authorised signatory</div>
            </div>
          </div>
        </footer>
      </article>
    </main>
  );
}
