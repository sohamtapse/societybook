"use client";

import { useState, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Building2,
  Home,
  Users,
  Settings,
  BookOpen,
  Receipt,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Menu,
  X,
  ShieldCheck,
  Wallet,
  FileBarChart,
  ClipboardCheck,
  MessageSquareWarning,
  Megaphone,
  CalendarClock,
} from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { flashToast, toastError, useToast } from "@/components/ui/toast";
import { MeetingBanner } from "@/components/meetings/MeetingBanner";
import { NotificationBell, type NotificationItem } from "@/components/notifications/NotificationBell";

interface AdminShellProps {
  children: React.ReactNode;
}

interface UserInfo {
  email: string;
  societyId: string;
  isSystemAdmin?: boolean;
  permissions?: string[];
  roleNames?: string[];
}

export function AdminShell({ children }: AdminShellProps) {
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const pathname = usePathname();
  // The drawer remembers the page it was opened on, so navigating closes it automatically.
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const mobileOpen = drawerPath === pathname;
  const setMobileOpen = (open: boolean) => setDrawerPath(open ? pathname : null);
  const toast = useToast();
  const router = useRouter();

  /** Opens what a notification is about (the complaint / notice opens via the URL hash). */
  function openNotification(n: NotificationItem) {
    const target =
      n.entityType === "complaint" && n.entityId
        ? { path: "/admin/complaints", hash: `complaint=${n.entityId}` }
        : n.entityType === "notice" && n.entityId
          ? { path: "/admin/notices", hash: `notice=${n.entityId}` }
          : n.entityType === "meeting" && n.entityId
            ? { path: "/admin/meetings", hash: `meeting=${n.entityId}` }
            : null;
    if (target) openAt(target);
  }

  function openAt(target: { path: string; hash: string }) {
    if (pathname === target.path) window.location.hash = target.hash;
    else router.push(`${target.path}#${target.hash}`);
  }

  // Load current user context
  useEffect(() => {
    async function loadUser() {
      try {
        const res = await fetch("/api/auth/me");
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.user) {
          setUserInfo(data.user);
        } else if (data.error && data.error.toLowerCase().includes("suspended")) {
          window.location.href = "/login?suspended=1";
        }
      } catch (err) {
        console.error("Failed to load user session", err);
      }
    }
    loadUser();
  }, []);

  // Prevent scroll when mobile drawer open
  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  async function handleLogout() {
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error("Couldn't sign you out. Please try again.");
    } catch (err) {
      toastError(toast, err, "Couldn't sign you out. Please try again.");
      return; // stay signed in so the user knows the session is still active
    }
    flashToast("success", "You have been signed out.");
    window.location.href = "/login";
  }

  function hasAny(codes?: string[]) {
    if (!codes || codes.length === 0) return true;
    if (!userInfo) return false;
    if (userInfo.isSystemAdmin) return true;
    const perms = userInfo.permissions || [];
    return codes.some((c) => perms.includes(c));
  }

  const navItems = [
    { label: "Overview", href: "/admin", icon: LayoutDashboard },
    {
      label: "Flats & Owners",
      href: "/admin/flats",
      icon: Home,
      requiredAny: ["flats.view", "flats.create", "flats.update"],
    },
    {
      label: "Buildings & Wings",
      href: "/admin/buildings",
      icon: Building2,
      requiredAny: ["flats.view", "buildings.create"],
    },
    {
      label: "Staff & Roles",
      href: "/admin/staff",
      icon: Users,
      requiredAny: ["staff.manage", "staff.manage_roles"],
    },
    {
      label: "Complaints",
      href: "/admin/complaints",
      icon: MessageSquareWarning,
      requiredAny: ["complaints.view", "complaints.create", "complaints.assign", "complaints.resolve"],
    },
    {
      label: "Notices",
      href: "/admin/notices",
      icon: Megaphone,
      requiredAny: ["notices.view", "notices.manage"],
    },
    // Every staff member: without a meetings permission it lists only the meetings they are invited to.
    { label: "Meetings", href: "/admin/meetings", icon: CalendarClock },
    {
      label: "Society Settings",
      href: "/admin/settings",
      icon: Settings,
      requiredAny: ["society.manage_settings"],
    },
  ].filter((item) => hasAny(item.requiredAny));

  const financialItems = [
    {
      label: "Accounting & Ledgers",
      href: "/admin/accounting",
      icon: BookOpen,
      requiredAny: [
        "accounting.view",
        "accounting.create_entry",
        "accounting.approve_entry",
        "accounting.manage_setup",
        "accounting.view_balance_sheet",
      ],
    },
    {
      label: "Maintenance Demands",
      href: "/admin/maintenance",
      icon: Receipt,
      requiredAny: ["maintenance.view_all", "maintenance.generate", "maintenance.configure"],
    },
    {
      label: "Payments & Receipts",
      href: "/admin/payments",
      icon: CreditCard,
      requiredAny: ["maintenance.view_all", "maintenance.collect"],
    },
    {
      label: "Expenses & Funds",
      href: "/admin/expenses",
      icon: Wallet,
      requiredAny: ["expenses.view", "funds.view"],
    },
    {
      label: "Reports & Reconciliation",
      href: "/admin/reports",
      icon: FileBarChart,
      requiredAny: ["accounting.view", "accounting.view_balance_sheet", "bank.reconcile", "bank.reconcile_approve"],
    },
    {
      label: "Year Closing & Audit",
      href: "/admin/year-end",
      icon: ClipboardCheck,
      requiredAny: [
        "accounting.view",
        "accounting.close_year",
        "audit.view",
        "audit.manage",
        "audit.observe",
        "audit.rectify",
      ],
    },
  ].filter((item) => hasAny(item.requiredAny));

  const sidebarContent = (
    <div className="flex flex-col justify-between h-full text-zinc-700 dark:text-zinc-300">
      {/* The brand and the footer stay in place; only the menu between them scrolls. */}
      <div className="flex flex-col flex-1 min-h-0">
        {/* Brand */}
        <div className="h-16 shrink-0 px-6 flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800/80">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 dark:bg-emerald-500 flex items-center justify-center text-white font-bold text-sm tracking-wider shadow-xs">
              SB
            </div>
            <div>
              <div className="text-xs font-semibold text-zinc-950 dark:text-white tracking-tight leading-none">
                SocietyBook
              </div>
              <div className="text-[10px] font-mono text-zinc-500 mt-0.5">
                Society Admin Console
              </div>
            </div>
          </div>
          {mobileOpen && (
            <button
              onClick={() => setMobileOpen(false)}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 md:hidden"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Navigation Sections */}
        <div className="px-3 py-5 space-y-6 flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar">
          {/* Core Management */}
          <div className="space-y-1">
            <div className="px-3 pb-2 text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Society Management
            </div>
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors ${
                    isActive
                      ? "bg-zinc-100 dark:bg-zinc-800/90 text-zinc-950 dark:text-white font-semibold"
                      : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 hover:text-zinc-950 dark:hover:text-zinc-200"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 ${
                      isActive
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-zinc-400 group-hover:text-zinc-600"
                    }`}
                  />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>

          {/* Accounting & Billing Modules */}
          {financialItems.length > 0 && (
            <div className="space-y-1">
              <div className="px-3 pb-2 text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                Financial Suite
              </div>
              {financialItems.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors ${
                      isActive
                        ? "bg-zinc-100 dark:bg-zinc-800/90 text-zinc-950 dark:text-white font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 hover:text-zinc-950 dark:hover:text-zinc-200"
                    }`}
                  >
                    <Icon className="w-4 h-4 text-zinc-400" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Footer Details */}
      <div className="shrink-0 p-4 border-t border-zinc-200 dark:border-zinc-800/80 space-y-3">
        {userInfo?.email && (
          <div className="px-2.5 py-2 rounded-md bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/60 dark:border-zinc-800/60 text-[11px] space-y-1">
            <div className="flex items-center justify-between gap-1.5 text-zinc-500 dark:text-zinc-400 font-mono text-[10px]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span>Signed In As</span>
              </span>
            </div>
            <div className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
              {userInfo.email}
            </div>
            {userInfo.roleNames && userInfo.roleNames.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {userInfo.roleNames.map((role) => (
                  <span
                    key={role}
                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-800/60"
                  >
                    {role}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <ThemeToggle />
          <button
            onClick={handleLogout}
            className="flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      {/* Desktop Sidebar */}
      <aside className="hidden md:block w-64 shrink-0 border-r border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-950/80 backdrop-blur-xs sticky top-0 h-screen z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-zinc-950/40 backdrop-blur-xs md:hidden animate-in fade-in duration-150"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Mobile Drawer */}
      <aside
        className={`fixed top-0 bottom-0 left-0 z-50 w-72 bg-white dark:bg-zinc-950 border-r border-zinc-200 dark:border-zinc-800 shadow-2xl md:hidden transition-transform duration-200 ease-out ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {sidebarContent}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar: menu + brand on mobile; the notification bell on every screen size (one instance only). */}
        <header className="h-14 md:h-12 px-4 sm:px-6 lg:px-8 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between md:justify-end gap-2 bg-white/90 dark:bg-zinc-950/90 backdrop-blur-xs sticky top-0 z-20">
          <button
            onClick={() => setMobileOpen(true)}
            className="p-2 -ml-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 cursor-pointer md:hidden"
            aria-label="Open navigation menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2 md:hidden">
            <div className="w-6 h-6 rounded-md bg-emerald-600 flex items-center justify-center text-white text-xs font-bold">
              SB
            </div>
            <span className="text-xs font-semibold">SocietyBook</span>
          </div>
          <div className="flex items-center gap-1">
            {userInfo && (
              <NotificationBell base="/api/admin/notifications" loginPath="/login" onOpen={openNotification} />
            )}
            <span className="md:hidden">
              <ThemeToggle />
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {userInfo && (
            <MeetingBanner
              base="/api/admin/meetings"
              loginPath="/login"
              onOpen={(id) => openAt({ path: "/admin/meetings", hash: `meeting=${id}` })}
            />
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
