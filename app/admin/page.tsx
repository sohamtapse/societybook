import Link from "next/link";
import { redirect } from "next/navigation";
import { eq, and, count } from "drizzle-orm";
import { db } from "@/db";
import {
  societies,
  flats,
  buildings,
  wings,
  userSocietyRoles,
  societySettings,
  societyLimits,
} from "@/db/schema";
import { requireSocietyStaff } from "@/lib/auth/context";
import {
  Home,
  Building2,
  Users,
  Settings,
  ArrowRight,
  ShieldCheck,
  Upload,
  Layers,
  Calendar,
  BookOpen,
} from "lucide-react";

export const instant = false;

export default async function SocietyAdminDashboardPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.toLowerCase().includes("suspended")) {
      redirect("/login?suspended=1");
    }
    redirect("/login");
  }

  // 1. Fetch society record
  const [society] = await db
    .select({
      name: societies.name,
      code: societies.code,
      status: societies.status,
      city: societies.city,
      state: societies.state,
    })
    .from(societies)
    .where(eq(societies.id, staff.societyId))
    .limit(1);

  // 2. Counts
  const [flatsCountRes] = await db
    .select({ count: count() })
    .from(flats)
    .where(eq(flats.societyId, staff.societyId));

  const [occupiedCountRes] = await db
    .select({ count: count() })
    .from(flats)
    .where(and(eq(flats.societyId, staff.societyId), eq(flats.status, "occupied")));

  const [buildingsCountRes] = await db
    .select({ count: count() })
    .from(buildings)
    .where(eq(buildings.societyId, staff.societyId));

  const [wingsCountRes] = await db
    .select({ count: count() })
    .from(wings)
    .where(eq(wings.societyId, staff.societyId));

  const [staffCountRes] = await db
    .select({ count: count() })
    .from(userSocietyRoles)
    .where(eq(userSocietyRoles.societyId, staff.societyId));

  const [limitRes] = await db
    .select({ maxFlats: societyLimits.maxFlats, maxUsers: societyLimits.maxUsers })
    .from(societyLimits)
    .where(eq(societyLimits.societyId, staff.societyId))
    .limit(1);

  const totalFlats = flatsCountRes?.count ?? 0;
  const occupiedFlats = occupiedCountRes?.count ?? 0;
  const vacantFlats = totalFlats - occupiedFlats;
  const totalBuildings = buildingsCountRes?.count ?? 0;
  const totalWings = wingsCountRes?.count ?? 0;
  const totalStaff = staffCountRes?.count ?? 0;
  const maxFlats = limitRes?.maxFlats ?? 50;
  const maxUsers = limitRes?.maxUsers ?? 10;

  return (
    <div className="space-y-6">
      {/* Welcome & Society Header */}
      <div className="p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600 flex items-center justify-center text-white text-lg font-bold shadow-xs shrink-0">
            {society?.code?.slice(0, 2) || "SB"}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
                {society?.name || "Society Dashboard"}
              </h1>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 uppercase">
                {society?.status || "Active"}
              </span>
            </div>
            <p className="text-xs text-zinc-500 font-mono mt-0.5">
              Code: {society?.code} &bull; {society?.city || "Mumbai"}, {society?.state || "Maharashtra"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/admin/flats"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors"
          >
            <Home className="w-4 h-4" />
            <span>Manage Flats</span>
          </Link>
        </div>
      </div>

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Total Flats</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">
            {totalFlats} <span className="text-xs font-normal text-zinc-400">/ {maxFlats} quota</span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            {occupiedFlats} occupied &bull; {vacantFlats} vacant
          </div>
        </div>

        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Occupancy Rate</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {totalFlats > 0 ? Math.round((occupiedFlats / totalFlats) * 100) : 0}%
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            Single owner per occupied flat
          </div>
        </div>

        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Buildings &amp; Wings</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">
            {totalBuildings} <span className="text-xs font-normal text-zinc-400">({totalWings} wings)</span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            Physical structural hierarchy
          </div>
        </div>

        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Staff &amp; Committee</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">
            {totalStaff} <span className="text-xs font-normal text-zinc-400">/ {maxUsers} limit</span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            Active committee users
          </div>
        </div>
      </div>

      {/* Quick Launch Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Link
          href="/admin/flats"
          className="group p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs hover:border-zinc-300 dark:hover:border-zinc-700 transition-all flex flex-col justify-between"
        >
          <div>
            <div className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-900 dark:text-zinc-100 mb-3 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
              <Home className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Flats &amp; Owners</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Add individual flats, bulk import via Excel/CSV, manage single owners and reset portal passwords.
            </p>
          </div>
          <div className="mt-4 flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            <span>Open Flats</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
          </div>
        </Link>

        <Link
          href="/admin/buildings"
          className="group p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs hover:border-zinc-300 dark:hover:border-zinc-700 transition-all flex flex-col justify-between"
        >
          <div>
            <div className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-900 dark:text-zinc-100 mb-3 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
              <Building2 className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Buildings &amp; Wings</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Configure towers, blocks, and wings with strict composite database constraints.
            </p>
          </div>
          <div className="mt-4 flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            <span>Configure Wings</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
          </div>
        </Link>

        <Link
          href="/admin/staff"
          className="group p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs hover:border-zinc-300 dark:hover:border-zinc-700 transition-all flex flex-col justify-between"
        >
          <div>
            <div className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-900 dark:text-zinc-100 mb-3 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
              <Users className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Staff &amp; Roles</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Onboard staff users within plan limits, define custom roles, and configure granular permissions.
            </p>
          </div>
          <div className="mt-4 flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            <span>Manage Staff</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
          </div>
        </Link>
      </div>
    </div>
  );
}
