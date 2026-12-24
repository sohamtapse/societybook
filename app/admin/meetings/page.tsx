import { redirect } from "next/navigation";
import { requireSocietyStaff, AuthenticationError } from "@/lib/auth/context";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { MeetingsClient } from "@/components/admin/meetings/MeetingsClient";
import { todayIst } from "@/lib/services/collections/common";

export const instant = false;

/** Open to all staff: without a meetings permission the API lists only meetings they are invited to. */
export default async function AdminMeetingsPage() {
  try {
    await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }
  return <MeetingsClient today={todayIst()} />;
}
