import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { societies } from "@/db/schema";
import { AuthenticationError, AuthorizationError, requireResident } from "@/lib/auth/context";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { ResidentPortal } from "@/components/resident/ResidentPortal";

export const instant = false;

export const metadata = { title: "Resident Portal — SocietyBook" };

export default async function ResidentPortalPage() {
  let resident;
  try {
    resident = await requireResident();
  } catch (err) {
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/resident-login" />;
    if (err instanceof AuthorizationError) {
      // Signed in, but not as a flat (e.g. a staff account).
      return (
        <main className="min-h-screen flex items-center justify-center p-6 text-center">
          <div className="max-w-sm space-y-3">
            <h1 className="text-lg font-semibold">This page is for flat residents</h1>
            <p className="text-sm text-zinc-500">
              You are signed in with a staff account. Sign in with your flat login ID to use the resident portal.
            </p>
            <div className="flex gap-3 justify-center text-sm">
              <a href="/admin" className="underline underline-offset-4">
                Go to admin
              </a>
              <a href="/resident-login" className="underline underline-offset-4">
                Flat sign in
              </a>
            </div>
          </div>
        </main>
      );
    }
    redirect("/resident-login");
  }

  const [society] = await db
    .select({ name: societies.name })
    .from(societies)
    .where(eq(societies.id, resident.societyId))
    .limit(1);

  return <ResidentPortal societyName={society?.name ?? "Your society"} />;
}
