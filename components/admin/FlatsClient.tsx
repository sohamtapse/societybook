"use client";

import { useState, useMemo } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import {
  Home,
  Plus,
  Upload,
  Download,
  KeyRound,
  UserCheck,
  UserX,
  Search,
  Filter,
  CheckCircle2,
  Copy,
  Check,
  Loader2,
  X,
  ShieldCheck,
  ShieldAlert,
  Building2,
  Phone,
  Mail,
  MoreVertical,
  LogOut,
  Power,
} from "lucide-react";

export interface FlatRecord {
  id: string;
  societyId: string;
  flatNumber: string;
  floorNumber: number | null;
  areaSqFt: string | null;
  flatType: string;
  /** Unit type (1BHK, Shop - Small, ...); null when not set. */
  unitTypeId: string | null;
  unitTypeName: string | null;
  status: string;
  buildingId: string | null;
  wingId: string | null;
  buildingName: string | null;
  wingName: string | null;
  portalAccountId: string | null;
  portalUsername: string | null;
  portalStatus: string | null;
  ownerName: string | null;
  ownerPhone: string | null;
  ownerEmail: string | null;
  createdAt: string;
}

export interface UnitTypeOption {
  id: string;
  name: string;
  usage: "residential" | "commercial";
}

export interface BuildingOption {
  id: string;
  name: string;
  code: string;
  wings: Array<{ id: string; name: string; code: string; buildingId: string }>;
}

export function FlatsClient({
  initialFlats,
  buildingsList,
  unitTypes = [],
  canCreate = true,
  canUpdate = true,
  canResetCredentials = true,
  canManagePortal = true,
  canManageOccupancy = true,
}: {
  initialFlats: FlatRecord[];
  buildingsList: BuildingOption[];
  /** Active unit types, for the "Unit type" field (Maintenance → Unit types). */
  unitTypes?: UnitTypeOption[];
  canCreate?: boolean;
  canUpdate?: boolean;
  canResetCredentials?: boolean;
  canManagePortal?: boolean;
  canManageOccupancy?: boolean;
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [flats, setFlats] = useState<FlatRecord[]>(initialFlats);
  const [search, setSearch] = useState("");
  const [wingFilter, setWingFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  // Modals state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [ownerModalOpen, setOwnerModalOpen] = useState(false);
  const [selectedFlat, setSelectedFlat] = useState<FlatRecord | null>(null);
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);

  // One-time Credential reveal state
  const [credentialModalOpen, setCredentialModalOpen] = useState(false);
  const [revealedCreds, setRevealedCreds] = useState<{
    username: string;
    temporaryPassword: string;
    flatNumber: string;
    ownerName?: string;
  } | null>(null);

  // Bulk credentials export list
  const [bulkCredsList, setBulkCredsList] = useState<
    Array<{
      flatNumber: string;
      portalUsername: string;
      temporaryPassword: string;
      ownerName?: string;
    }>
  >([]);

  // Add Flat Form
  const [newFlatNumber, setNewFlatNumber] = useState("");
  const [newBldgId, setNewBldgId] = useState(buildingsList[0]?.id || "");
  const [newWingId, setNewWingId] = useState("");
  const [newFloorNumber, setNewFloorNumber] = useState("");
  const [newAreaSqFt, setNewAreaSqFt] = useState("");
  const [newUnitTypeId, setNewUnitTypeId] = useState("");
  const [initialOwnerName, setInitialOwnerName] = useState("");
  const [initialOwnerPhone, setInitialOwnerPhone] = useState("");
  const [initialOwnerEmail, setInitialOwnerEmail] = useState("");

  // Owner Assignment Form
  const [assignOwnerName, setAssignOwnerName] = useState("");
  const [assignOwnerPhone, setAssignOwnerPhone] = useState("");
  const [assignOwnerEmail, setAssignOwnerEmail] = useState("");

  // Loading & Feedback
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  // Bulk upload file
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResultMsg, setImportResultMsg] = useState<string | null>(null);

  // Available wings based on selected building
  const currentBuildingWings = useMemo(() => {
    const bldg = buildingsList.find((b) => b.id === newBldgId);
    return bldg?.wings || [];
  }, [newBldgId, buildingsList]);

  // Unique list of wings across all flats for filtering
  const allWings = useMemo(() => {
    const set = new Set<string>();
    flats.forEach((f) => {
      if (f.wingName) set.add(f.wingName);
    });
    return Array.from(set);
  }, [flats]);

  // Filtered flats
  const filteredFlats = useMemo(() => {
    return flats.filter((f) => {
      const matchSearch =
        !search ||
        f.flatNumber.toLowerCase().includes(search.toLowerCase()) ||
        (f.ownerName && f.ownerName.toLowerCase().includes(search.toLowerCase())) ||
        (f.portalUsername && f.portalUsername.toLowerCase().includes(search.toLowerCase()));

      const matchWing = wingFilter === "all" || f.wingName === wingFilter;
      const matchStatus = statusFilter === "all" || f.status === statusFilter;

      return matchSearch && matchWing && matchStatus;
    });
  }, [flats, search, wingFilter, statusFilter]);

  // Stats
  const stats = useMemo(() => {
    const total = flats.length;
    const occupied = flats.filter((f) => f.status === "occupied").length;
    const vacant = flats.filter((f) => f.status === "vacant").length;
    const portalActive = flats.filter((f) => f.portalStatus === "active").length;
    return { total, occupied, vacant, portalActive };
  }, [flats]);

  async function copyToClipboard(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // 1. Handle Create Single Flat
  async function handleCreateFlat(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      // Step A: Create flat & auto-provision portal account
      const res = await fetch("/api/admin/flats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flatNumber: newFlatNumber.trim(),
          buildingId: newBldgId || undefined,
          wingId: newWingId || undefined,
          floorNumber: newFloorNumber ? parseInt(newFloorNumber, 10) : undefined,
          areaSqFt: newAreaSqFt.trim() || undefined,
          // The unit type's usage (residential / commercial) decides the flat type.
          flatType: unitTypes.find((t) => t.id === newUnitTypeId)?.usage ?? "residential",
          unitTypeId: newUnitTypeId || undefined,
          status: initialOwnerName.trim() ? "occupied" : "vacant",
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create flat");

      let ownerRecord: { fullName: string; phone: string | null; email: string | null } | null = null;

      // Step B: If owner details provided, assign owner
      if (initialOwnerName.trim()) {
        const residentRes = await fetch("/api/admin/residents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: initialOwnerName.trim(),
            phone: initialOwnerPhone.trim() || undefined,
            email: initialOwnerEmail.trim() || undefined,
          }),
        });
        const residentData = await residentRes.json();
        if (residentRes.ok && residentData.resident) {
          await fetch("/api/admin/occupancies", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              flatId: data.flat.id,
              residentId: residentData.resident.id,
            }),
          });
          ownerRecord = residentData.resident;
        }
      }

      // Update state
      const selectedBldg = buildingsList.find((b) => b.id === newBldgId);
      const selectedWing = currentBuildingWings.find((w) => w.id === newWingId);

      const createdRow: FlatRecord = {
        id: data.flat.id,
        societyId: data.flat.societyId,
        flatNumber: data.flat.flatNumber,
        floorNumber: data.flat.floorNumber,
        areaSqFt: data.flat.areaSqFt,
        flatType: data.flat.flatType,
        unitTypeId: data.flat.unitTypeId ?? null,
        unitTypeName: unitTypes.find((t) => t.id === data.flat.unitTypeId)?.name ?? null,
        status: ownerRecord ? "occupied" : data.flat.status,
        buildingId: data.flat.buildingId,
        wingId: data.flat.wingId,
        buildingName: selectedBldg?.name || null,
        wingName: selectedWing?.name || null,
        portalAccountId: data.portalAccount.id,
        portalUsername: data.portalAccount.username,
        portalStatus: data.portalAccount.status,
        ownerName: ownerRecord?.fullName || null,
        ownerPhone: ownerRecord?.phone || null,
        ownerEmail: ownerRecord?.email || null,
        createdAt: data.flat.createdAt,
      };

      setFlats((prev) => [createdRow, ...prev]);
      toast.success(`Flat ${data.flat.flatNumber} added`);
      setAddModalOpen(false);

      // Reset form
      setNewFlatNumber("");
      setNewFloorNumber("");
      setNewAreaSqFt("");
      setNewUnitTypeId("");
      setInitialOwnerName("");
      setInitialOwnerPhone("");
      setInitialOwnerEmail("");

      // Reveal generated temporary password
      if (data.initialPassword) {
        setRevealedCreds({
          username: data.portalAccount.username,
          temporaryPassword: data.initialPassword,
          flatNumber: data.flat.flatNumber,
          ownerName: ownerRecord?.fullName,
        });
        setCredentialModalOpen(true);
      }
    } catch (err: unknown) {
      toastError(toast, err, "Failed to create flat");
    } finally {
      setLoading(false);
    }
  }

  // 2. Handle Bulk Excel/CSV Import
  async function handleBulkImport(e: React.FormEvent) {
    e.preventDefault();
    if (!importFile) {
      toast.error("Please select an Excel (.xlsx) or CSV file");
      return;
    }

    setLoading(true);
    setImportResultMsg(null);

    try {
      const formData = new FormData();
      formData.append("file", importFile);

      const res = await fetch("/api/admin/flats/import", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to import spreadsheet");

      setImportResultMsg(data.message || `Successfully imported ${data.importedCount} flats`);
      setBulkCredsList(data.credentials || []);

      // Refresh full flats list
      const flatsRes = await fetch("/api/admin/flats");
      if (flatsRes.ok) {
        const flatsData = await flatsRes.json();
        setFlats(flatsData.flats);
      }
    } catch (err: unknown) {
      toastError(toast, err, "Import failed");
    } finally {
      setLoading(false);
    }
  }

  // 3. Handle Assign / Change Single Owner
  async function handleAssignOwner(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFlat) return;

    setLoading(true);

    try {
      // Create resident
      const resRes = await fetch("/api/admin/residents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: assignOwnerName.trim(),
          phone: assignOwnerPhone.trim() || undefined,
          email: assignOwnerEmail.trim() || undefined,
        }),
      });

      const resData = await resRes.json();
      if (!resRes.ok) throw new Error(resData.error || "Failed to create resident");

      // Assign owner to flat
      const occRes = await fetch("/api/admin/occupancies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flatId: selectedFlat.id,
          residentId: resData.resident.id,
        }),
      });

      const occData = await occRes.json();
      if (!occRes.ok) throw new Error(occData.error || "Failed to assign flat owner");

      // Update local state
      setFlats((prev) =>
        prev.map((f) =>
          f.id === selectedFlat.id
            ? {
                ...f,
                status: "occupied",
                ownerName: resData.resident.fullName,
                ownerPhone: resData.resident.phone,
                ownerEmail: resData.resident.email,
              }
            : f
        )
      );

      toast.success("Owner updated");
      setOwnerModalOpen(false);
      setSelectedFlat(null);
      setAssignOwnerName("");
      setAssignOwnerPhone("");
      setAssignOwnerEmail("");
    } catch (err: unknown) {
      toastError(toast, err, "Failed to update owner");
    } finally {
      setLoading(false);
    }
  }

  // 4. Vacate Flat
  async function handleVacateFlat(flat: FlatRecord) {
    const ok = await askConfirm({
      title: `Vacate Flat ${flat.flatNumber}?`,
      message: "This removes the current owner assignment. The flat will be marked vacant.",
      confirmLabel: "Vacate flat",
      tone: "danger",
    });
    if (!ok) return;

    try {
      // Find flat details to get occupancyId
      const flatRes = await fetch(`/api/admin/flats/${flat.id}`);
      const flatData = await flatRes.json();

      if (flatData.owner?.occupancyId) {
        await fetch(`/api/admin/occupancies/${flatData.owner.occupancyId}/end`, {
          method: "DELETE",
        });
      }

      setFlats((prev) =>
        prev.map((f) =>
          f.id === flat.id
            ? { ...f, status: "vacant", ownerName: null, ownerPhone: null, ownerEmail: null }
            : f
        )
      );
      toast.success(`Flat ${flat.flatNumber} marked vacant`);
    } catch (err) {
      toastError(toast, err, "Failed to vacate flat");
    }
  }

  // 5. Reset Flat Portal Password
  async function handleResetPassword(flat: FlatRecord) {
    const ok = await askConfirm({
      title: `Reset password for Flat ${flat.flatNumber}?`,
      message: "A new temporary password will be generated and all active sessions for this flat will be signed out.",
      confirmLabel: "Reset password",
      tone: "danger",
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/admin/flats/${flat.id}/portal/reset-password`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to reset password");

      setRevealedCreds({
        username: data.username,
        temporaryPassword: data.temporaryPassword,
        flatNumber: flat.flatNumber,
        ownerName: flat.ownerName || undefined,
      });
      setCredentialModalOpen(true);
    } catch (err) {
      toastError(toast, err, "Password reset failed");
    }
  }

  // 6. Toggle Portal Account Status
  async function handleTogglePortalStatus(flat: FlatRecord) {
    const nextStatus = flat.portalStatus === "active" ? "disabled" : "active";
    try {
      const res = await fetch(`/api/admin/flats/${flat.id}/portal/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Failed to change status (${res.status})`);

      setFlats((prev) =>
        prev.map((f) => (f.id === flat.id ? { ...f, portalStatus: nextStatus } : f))
      );
    } catch (err) {
      toastError(toast, err, "Failed to toggle portal status");
    }
  }

  return (
    <div className="space-y-6">
      {/* Header and Action Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Flats, Shops &amp; Owners
          </h1>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
            Manage flat units, owner allocations, and single owner portal accounts.
          </p>
        </div>

        {canCreate && (
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => {
                setImportFile(null);
                setImportResultMsg(null);
                setBulkCredsList([]);
                setBulkModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
              <span>Bulk Import</span>
            </button>

            <button
              onClick={() => {
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Flat</span>
            </button>
          </div>
        )}
      </div>

      {/* Summary Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Total Units</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">{stats.total}</div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Occupied</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{stats.occupied}</div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-amber-600 dark:text-amber-400">Vacant</div>
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{stats.vacant}</div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Active Portals</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">{stats.portalActive}</div>
        </div>
      </div>

      {/* Search and Filters */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search flat number, owner name, username..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-hidden focus:ring-2 focus:ring-zinc-400"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            value={wingFilter}
            onChange={(e) => setWingFilter(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-hidden"
          >
            <option value="all">All Wings</option>
            {allWings.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-hidden"
          >
            <option value="all">All Statuses</option>
            <option value="occupied">Occupied</option>
            <option value="vacant">Vacant</option>
          </select>
        </div>
      </div>

      {/* Mobile Flat Cards (visible only on mobile, hidden on md+) */}
      <div className="space-y-3 md:hidden">
        {filteredFlats.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-400 dark:text-zinc-500 font-mono rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/30">
            <Home className="w-8 h-8 mx-auto mb-2 opacity-30" />
            No flats found. Click &quot;Add Flat&quot; or &quot;Bulk Import&quot; to begin.
          </div>
        ) : (
          filteredFlats.map((flat) => {
            const wingDisplay = flat.wingName
              ? flat.wingName.toLowerCase().startsWith("wing")
                ? flat.wingName
                : `Wing ${flat.wingName}`
              : null;
            const subtitle = [wingDisplay, flat.buildingName].filter(Boolean).join(" • ");

            return (
              <div
                key={flat.id}
                className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 shadow-2xs space-y-3"
              >
                {/* Header: Flat Number, Subtitle, & Status Badges */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-bold text-base text-zinc-950 dark:text-white leading-tight">
                      Flat {flat.flatNumber}
                    </h3>
                    {subtitle && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                        {subtitle}
                      </p>
                    )}
                    <UnitTypeTag flat={flat} />
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                    {flat.ownerName ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                        occupied
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border border-zinc-200 dark:border-zinc-700">
                        vacant
                      </span>
                    )}
                    {flat.portalStatus === "active" ? (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700/60">
                        active
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900">
                        disabled
                      </span>
                    )}
                  </div>
                </div>

                {/* Details Grid */}
                <div className="pt-2.5 border-t border-zinc-100 dark:border-zinc-800/60 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-zinc-400 dark:text-zinc-500 block text-[10px] uppercase font-mono">Owner</span>
                    {flat.ownerName ? (
                      <div>
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100 block truncate">
                          {flat.ownerName}
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono block truncate mt-0.5">
                          {flat.ownerPhone || flat.ownerEmail || "No contact"}
                        </span>
                      </div>
                    ) : (
                      <span className="text-zinc-400 italic">Unassigned</span>
                    )}
                  </div>

                  <div>
                    <span className="text-zinc-400 dark:text-zinc-500 block text-[10px] uppercase font-mono">Floor / Area</span>
                    <span className="text-zinc-800 dark:text-zinc-200 block">
                      Floor {flat.floorNumber ?? "—"}
                    </span>
                    <span className="text-[11px] text-zinc-400 font-mono block mt-0.5">
                      {flat.areaSqFt ? `${flat.areaSqFt} sq ft` : "—"}
                    </span>
                  </div>
                </div>

                {/* Portal Username */}
                <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800/60 flex items-center justify-between text-xs">
                  <span className="text-zinc-400 dark:text-zinc-500 text-[10px] uppercase font-mono">Portal Login</span>
                  {flat.portalUsername ? (
                    <span className="px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 font-mono text-zinc-800 dark:text-zinc-200 text-xs border border-zinc-200 dark:border-zinc-700/60">
                      {flat.portalUsername}
                    </span>
                  ) : (
                    <span className="text-zinc-400 font-mono">—</span>
                  )}
                </div>

                {/* Mobile Actions: Clean grid of touch-friendly buttons */}
                {(canManageOccupancy || canUpdate || canResetCredentials || canManagePortal) && (
                  <div className="pt-2.5 border-t border-zinc-100 dark:border-zinc-800/60 grid grid-cols-2 gap-2">
                    {canManageOccupancy && (
                      flat.ownerName ? (
                        <button
                          onClick={() => {
                            setSelectedFlat(flat);
                            setAssignOwnerName(flat.ownerName || "");
                            setAssignOwnerPhone(flat.ownerPhone || "");
                            setAssignOwnerEmail(flat.ownerEmail || "");
                            setOwnerModalOpen(true);
                          }}
                          className="inline-flex items-center justify-center py-2 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 text-xs font-medium hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                        >
                          Edit Owner
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            setSelectedFlat(flat);
                            setAssignOwnerName("");
                            setAssignOwnerPhone("");
                            setAssignOwnerEmail("");
                            setOwnerModalOpen(true);
                          }}
                          className="inline-flex items-center justify-center py-2 px-3 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 text-xs font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
                        >
                          Assign Owner
                        </button>
                      )
                    )}

                    {canResetCredentials && (
                      <button
                        onClick={() => handleResetPassword(flat)}
                        className="inline-flex items-center justify-center py-2 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 text-xs font-medium hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                      >
                        Reset Key
                      </button>
                    )}

                    {canManagePortal && (
                      <button
                        onClick={() => handleTogglePortalStatus(flat)}
                        className={`inline-flex items-center justify-center py-2 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                          flat.portalStatus === "active"
                            ? "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 hover:text-amber-600"
                            : "border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        {flat.portalStatus === "active" ? "Disable Portal" : "Enable Portal"}
                      </button>
                    )}

                    {canManageOccupancy && flat.ownerName && (
                      <button
                        onClick={() => handleVacateFlat(flat)}
                        className="inline-flex items-center justify-center py-2 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-400 hover:text-red-600 hover:border-red-300 hover:bg-red-50 dark:hover:bg-red-950/20 text-xs font-medium transition-colors cursor-pointer"
                      >
                        Vacate Flat
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Desktop Flats Table (hidden on mobile, visible on md+) */}
      <div className="hidden md:block rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/30 overflow-hidden shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 text-zinc-500 dark:text-zinc-400 font-mono text-[11px]">
                <th className="py-3 px-4 font-medium">Flat</th>
                <th className="py-3 px-4 font-medium">Floor / Area</th>
                <th className="py-3 px-4 font-medium">Owner</th>
                <th className="py-3 px-4 font-medium">Portal Login</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60 text-zinc-700 dark:text-zinc-300">
              {filteredFlats.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-zinc-400 dark:text-zinc-500 font-mono">
                    <Home className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No flats found. Click &quot;Add Flat&quot; or &quot;Bulk Import&quot; to begin.
                  </td>
                </tr>
              ) : (
                filteredFlats.map((flat) => {
                  const wingDisplay = flat.wingName
                    ? flat.wingName.toLowerCase().startsWith("wing")
                      ? flat.wingName
                      : `Wing ${flat.wingName}`
                    : null;
                  const subtitle = [wingDisplay, flat.buildingName].filter(Boolean).join(" • ");

                  return (
                    <tr key={flat.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50 transition-colors">
                      {/* Flat Number & Wing/Building */}
                      <td className="py-3 px-4">
                        <div className="font-semibold text-sm text-zinc-900 dark:text-white">
                          {flat.flatNumber}
                        </div>
                        {subtitle && (
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                            {subtitle}
                          </div>
                        )}
                        <UnitTypeTag flat={flat} />
                      </td>

                      {/* Floor / Area */}
                      <td className="py-3 px-4">
                        <div className="text-zinc-800 dark:text-zinc-200">
                          Floor {flat.floorNumber ?? "—"}
                        </div>
                        <div className="text-[11px] text-zinc-400 font-mono mt-0.5">
                          {flat.areaSqFt ? `${flat.areaSqFt} sq ft` : "—"}
                        </div>
                      </td>

                      {/* Owner */}
                      <td className="py-3 px-4">
                        {flat.ownerName ? (
                          <div>
                            <div className="font-medium text-zinc-900 dark:text-zinc-100">
                              {flat.ownerName}
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono mt-0.5">
                              {flat.ownerPhone || flat.ownerEmail || "—"}
                            </div>
                          </div>
                        ) : (
                          <span className="text-zinc-400 text-xs italic">Unassigned</span>
                        )}
                      </td>

                      {/* Portal Login */}
                      <td className="py-3 px-4 font-mono text-zinc-700 dark:text-zinc-300">
                        {flat.portalUsername ? (
                          <span className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700/60">
                            {flat.portalUsername}
                          </span>
                        ) : (
                          <span className="text-zinc-400">—</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {flat.ownerName ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20">
                              <span className="w-1 h-1 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                              occupied
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border border-zinc-200 dark:border-zinc-700">
                              vacant
                            </span>
                          )}

                          {flat.portalStatus === "active" ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700/60">
                              active
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900">
                              disabled
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 justify-end">
                          {canManageOccupancy && (
                            flat.ownerName ? (
                              <button
                                onClick={() => {
                                  setSelectedFlat(flat);
                                  setAssignOwnerName(flat.ownerName || "");
                                  setAssignOwnerPhone(flat.ownerPhone || "");
                                  setAssignOwnerEmail(flat.ownerEmail || "");
                                  setOwnerModalOpen(true);
                                }}
                                className="px-2.5 py-1 rounded-md text-xs font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                              >
                                Edit Owner
                              </button>
                            ) : (
                              <button
                                onClick={() => {
                                  setSelectedFlat(flat);
                                  setAssignOwnerName("");
                                  setAssignOwnerPhone("");
                                  setAssignOwnerEmail("");
                                  setOwnerModalOpen(true);
                                }}
                                className="px-2.5 py-1 rounded-md text-xs font-medium border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
                              >
                                Assign Owner
                              </button>
                            )
                          )}

                          {canResetCredentials && (
                            <button
                              onClick={() => handleResetPassword(flat)}
                              className="px-2.5 py-1 rounded-md text-xs font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                              title="Reset resident portal password"
                            >
                              Reset Key
                            </button>
                          )}

                          {canManagePortal && (
                            <button
                              onClick={() => handleTogglePortalStatus(flat)}
                              className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                                flat.portalStatus === "active"
                                  ? "border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:border-amber-300 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/20"
                                  : "border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/20"
                              }`}
                            >
                              {flat.portalStatus === "active" ? "Disable" : "Enable"}
                            </button>
                          )}

                          {canManageOccupancy && flat.ownerName && (
                            <button
                              onClick={() => handleVacateFlat(flat)}
                              className="px-2.5 py-1 rounded-md text-xs font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-400 hover:border-red-300 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/20 transition-colors cursor-pointer"
                              title="Vacate flat"
                            >
                              Vacate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: ADD SINGLE FLAT */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-4">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Home className="w-5 h-5 text-emerald-600" />
                <span>Add Flat &amp; Provision Portal</span>
              </h2>
              <button
                onClick={() => setAddModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>


            <form onSubmit={handleCreateFlat} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Building
                  </label>
                  <select
                    value={newBldgId}
                    onChange={(e) => {
                      setNewBldgId(e.target.value);
                      setNewWingId("");
                    }}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="">Select Building (Optional)</option>
                    {buildingsList.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Wing
                  </label>
                  <select
                    value={newWingId}
                    onChange={(e) => setNewWingId(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="">Select Wing (Optional)</option>
                    {currentBuildingWings.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Flat Number *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. 101"
                    value={newFlatNumber}
                    onChange={(e) => setNewFlatNumber(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Floor No.
                  </label>
                  <input
                    type="number"
                    placeholder="e.g. 1"
                    value={newFloorNumber}
                    onChange={(e) => setNewFloorNumber(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Area (Sq. Ft)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 850"
                    value={newAreaSqFt}
                    onChange={(e) => setNewAreaSqFt(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Unit type
                </label>
                <select
                  value={newUnitTypeId}
                  onChange={(e) => setNewUnitTypeId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                >
                  <option value="">Not set</option>
                  {unitTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.usage === "commercial" ? " (commercial)" : ""}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-zinc-500 mt-1">
                  {unitTypes.length
                    ? "Used by charge heads billed per unit type (e.g. 1BHK, 2BHK, Shop). You can change it later under Maintenance → Unit types."
                    : "No unit types yet — add them under Maintenance → Unit types to bill by 1BHK / 2BHK / Shop."}
                </p>
              </div>

              {/* Optional Initial Owner */}
              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <div className="text-[11px] font-mono uppercase text-zinc-400">
                  Initial Owner Details (Optional)
                </div>
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Owner Full Name
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Rajesh Sharma"
                    value={initialOwnerName}
                    onChange={(e) => setInitialOwnerName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      placeholder="e.g. 9876543210"
                      value={initialOwnerPhone}
                      onChange={(e) => setInitialOwnerPhone(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                      Email
                    </label>
                    <input
                      type="email"
                      placeholder="e.g. rajesh@example.com"
                      value={initialOwnerEmail}
                      onChange={(e) => setInitialOwnerEmail(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 hover:bg-zinc-800 transition-colors flex items-center gap-2"
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Flat &amp; Generate Credentials</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: BULK EXCEL/CSV IMPORT */}
      {bulkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-4">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Upload className="w-5 h-5 text-emerald-600" />
                <span>Bulk Import Flats &amp; Owners</span>
              </h2>
              <button
                onClick={() => setBulkModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>


            {importResultMsg && (
              <div className="p-3 rounded-lg text-xs bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{importResultMsg}</span>
              </div>
            )}

            {/* Template Download Section */}
            <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Download Sample Template
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">
                  Pre-formatted columns: Wing, Flat Number, Floor, Area, Owner Full Name, Phone, Email.
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href="/api/admin/flats/import?format=xlsx"
                  download="flats_import_template.xlsx"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 text-zinc-800 dark:text-zinc-200 shadow-2xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Excel (.xlsx)</span>
                </a>
                <a
                  href="/api/admin/flats/import?format=csv"
                  download="flats_import_template.csv"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 text-zinc-800 dark:text-zinc-200 shadow-2xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </a>
              </div>
            </div>

            {/* Upload File Input */}
            <form onSubmit={handleBulkImport} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Select Excel or CSV File
                </label>
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={loading || !importFile}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 hover:bg-zinc-800 transition-colors flex items-center gap-2 disabled:opacity-50"
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Upload &amp; Import Flats</span>
                </button>
              </div>
            </form>

            {/* Bulk Provisioned Credentials List */}
            {bulkCredsList.length > 0 && (
              <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span>One-Time Generated Credentials ({bulkCredsList.length})</span>
                  </div>
                  <button
                    onClick={() => {
                      const text = bulkCredsList
                        .map((c) => `Flat ${c.flatNumber} (${c.ownerName || "Vacant"}): Username: ${c.portalUsername} | Password: ${c.temporaryPassword}`)
                        .join("\n");
                      copyToClipboard(text);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 hover:underline cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? "Copied All" : "Copy All Credentials"}</span>
                  </button>
                </div>

                <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-[11px] p-2 space-y-1.5 font-mono">
                  {bulkCredsList.map((c, i) => (
                    <div key={i} className="flex items-center justify-between py-1 px-2 rounded hover:bg-zinc-100 dark:hover:bg-zinc-900">
                      <span>Flat {c.flatNumber} &rarr; {c.portalUsername}</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{c.temporaryPassword}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 3: ASSIGN / CHANGE SINGLE OWNER */}
      {ownerModalOpen && selectedFlat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-emerald-600" />
                <span>Assign Owner &mdash; Flat {selectedFlat.flatNumber}</span>
              </h2>
              <button
                onClick={() => setOwnerModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>


            <form onSubmit={handleAssignOwner} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Owner Full Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Rajesh Sharma"
                  value={assignOwnerName}
                  onChange={(e) => setAssignOwnerName(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Phone Number
                </label>
                <input
                  type="tel"
                  placeholder="e.g. 9876543210"
                  value={assignOwnerPhone}
                  onChange={(e) => setAssignOwnerPhone(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Email
                </label>
                <input
                  type="email"
                  placeholder="e.g. rajesh@example.com"
                  value={assignOwnerEmail}
                  onChange={(e) => setAssignOwnerEmail(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setOwnerModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 hover:bg-zinc-800 transition-colors flex items-center gap-2"
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Owner</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: ONE-TIME REVEAL CREDENTIAL MODAL */}
      {credentialModalOpen && revealedCreds && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-zinc-950 dark:text-white">
                  Flat Portal Credentials
                </h3>
                <p className="text-[11px] text-zinc-500">
                  Flat {revealedCreds.flatNumber} &bull; One-time temporary password
                </p>
              </div>
            </div>

            <div className="p-3 rounded-lg text-xs bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-900">
              Copy this temporary password now. For security, it cannot be recovered once this window is closed.
            </div>

            <div className="space-y-2.5 p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs font-mono">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Username:</span>
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">{revealedCreds.username}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Password:</span>
                <span className="font-bold text-emerald-600 dark:text-emerald-400">{revealedCreds.temporaryPassword}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => {
                  const text = `Flat ${revealedCreds.flatNumber} Portal Login:\nUsername: ${revealedCreds.username}\nTemporary Password: ${revealedCreds.temporaryPassword}`;
                  copyToClipboard(text);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Copied!" : "Copy Credentials"}</span>
              </button>

              <button
                onClick={() => setCredentialModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Small tag under the unit number: its type (e.g. "2BHK", "Shop - Small"), shops highlighted. */
function UnitTypeTag({ flat }: { flat: FlatRecord }) {
  if (!flat.unitTypeName) return null;
  const shop = flat.flatType === "commercial";
  return (
    <span
      className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
        shop
          ? "bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-900"
          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700/60"
      }`}
    >
      {flat.unitTypeName}
    </span>
  );
}
