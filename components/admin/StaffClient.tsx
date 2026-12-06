"use client";

import { useState } from "react";
import {
  Users,
  Shield,
  Plus,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Loader2,
  X,
  Settings,
} from "lucide-react";

export interface StaffUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  status: string;
  lastLoginAt: string | null;
  roleId: string;
  roleName: string;
  roleIsAdmin: boolean;
  isActive: boolean;
  assignedAt: string;
}

export interface SocietyRoleItem {
  id: string;
  name: string;
  description: string | null;
  isSystemAdmin: boolean;
  createdAt: string;
}

export interface PermissionItem {
  id: string;
  code: string;
  module: string;
  description: string | null;
}

export interface ResidentOption {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  flatLabel: string | null;
}

export function StaffClient({
  initialStaff,
  initialRoles,
  allPermissions,
  residentsList = [],
  maxUsersAllowed,
}: {
  initialStaff: StaffUser[];
  initialRoles: SocietyRoleItem[];
  allPermissions: PermissionItem[];
  residentsList?: ResidentOption[];
  maxUsersAllowed: number;
}) {
  const [activeTab, setActiveTab] = useState<"users" | "roles">("users");
  const [staffList, setStaffList] = useState<StaffUser[]>(initialStaff);
  const [rolesList, setRolesList] = useState<SocietyRoleItem[]>(initialRoles);

  // Modals
  const [addStaffOpen, setAddStaffOpen] = useState(false);
  const [addRoleOpen, setAddRoleOpen] = useState(false);
  const [permModalOpen, setPermModalOpen] = useState(false);
  const [selectedRole, setSelectedRole] = useState<SocietyRoleItem | null>(null);
  const [selectedRolePermIds, setSelectedRolePermIds] = useState<string[]>([]);

  // Add Staff form
  const [selectedResidentId, setSelectedResidentId] = useState("");
  const [staffName, setStaffName] = useState("");
  const [staffEmail, setStaffEmail] = useState("");
  const [staffPhone, setStaffPhone] = useState("");
  const [staffRoleId, setStaffRoleId] = useState(initialRoles[0]?.id || "");
  const [staffInitialPassword, setStaffInitialPassword] = useState("");

  // Reset Staff Password modal
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetTargetUser, setResetTargetUser] = useState<StaffUser | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState("");

  // Add Role form
  const [roleName, setRoleName] = useState("");
  const [roleDesc, setRoleDesc] = useState("");

  // One-time Credential reveal modal
  const [credentialModalOpen, setCredentialModalOpen] = useState(false);
  const [revealedCreds, setRevealedCreds] = useState<{
    email: string;
    temporaryPassword: string;
    fullName: string;
    isReset?: boolean;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function copyToClipboard(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleSelectResident(residentId: string) {
    setSelectedResidentId(residentId);
    if (!residentId) {
      return;
    }
    const found = residentsList.find((r) => r.id === residentId);
    if (found) {
      setStaffName(found.fullName);
      setStaffEmail(found.email || "");
      setStaffPhone(found.phone || "");
    }
  }

  function openResetModal(user: StaffUser) {
    setResetTargetUser(user);
    setResetNewPassword("");
    setError(null);
    setResetModalOpen(true);
  }

  async function handleResetStaffPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTargetUser) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/staff/${resetTargetUser.id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newPassword: resetNewPassword.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to reset password");

      setResetModalOpen(false);
      setRevealedCreds({
        email: data.user.email,
        temporaryPassword: data.temporaryPassword,
        fullName: data.user.fullName,
        isReset: true,
      });
      setCredentialModalOpen(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to reset password");
    } finally {
      setLoading(false);
    }
  }

  // 1. Add Staff Member
  async function handleAddStaff(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: staffName.trim(),
          email: staffEmail.trim(),
          phone: staffPhone.trim() || undefined,
          roleId: staffRoleId,
          initialPassword: staffInitialPassword.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add staff member");

      const assignedRole = data.role || rolesList.find((r) => r.id === staffRoleId) || {
        id: staffRoleId,
        name: "Staff",
        isSystemAdmin: false,
      };

      setStaffList((prev) => [
        {
          id: data.user.id,
          email: data.user.email,
          fullName: data.user.fullName,
          phone: data.user.phone || staffPhone.trim() || null,
          status: data.user.status || "active",
          lastLoginAt: null,
          roleId: assignedRole.id,
          roleName: assignedRole.name,
          roleIsAdmin: assignedRole.isSystemAdmin,
          isActive: true,
          assignedAt: new Date().toISOString(),
        },
        ...prev,
      ]);

      setAddStaffOpen(false);
      setSelectedResidentId("");
      setStaffName("");
      setStaffEmail("");
      setStaffPhone("");
      setStaffInitialPassword("");

      // Reveal temporary password
      const tempPassword = data.initialPassword || data.temporaryPassword;
      if (tempPassword) {
        setRevealedCreds({
          email: data.user.email,
          temporaryPassword: tempPassword,
          fullName: data.user.fullName,
        });
        setCredentialModalOpen(true);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to add staff");
    } finally {
      setLoading(false);
    }
  }

  // 2. Create Custom Role
  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: roleName.trim(),
          description: roleDesc.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create role");

      setRolesList((prev) => [...prev, data.role]);
      setAddRoleOpen(false);
      setRoleName("");
      setRoleDesc("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create role");
    } finally {
      setLoading(false);
    }
  }

  // 3. Open Configure Permissions Modal
  async function openPermissionsModal(role: SocietyRoleItem) {
    setSelectedRole(role);
    setError(null);
    setLoading(true);

    try {
      const res = await fetch(`/api/admin/roles/${role.id}/permissions`);
      if (res.ok) {
        const data = await res.json();
        setSelectedRolePermIds(data.assignedPermissionIds || []);
      }
      setPermModalOpen(true);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  // 4. Save Permissions for Role
  async function handleSavePermissions(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRole) return;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/roles/${selectedRole.id}/permissions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissionIds: selectedRolePermIds }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update permissions");

      setPermModalOpen(false);
      setSelectedRole(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save permissions");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Staff &amp; Role Management
          </h1>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
            Manage society staff users, committee designations, and granular access permissions.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {activeTab === "users" ? (
            <button
              onClick={() => {
                setError(null);
                setAddStaffOpen(true);
              }}
              disabled={staffList.length >= maxUsersAllowed}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Staff User</span>
            </button>
          ) : (
            <button
              onClick={() => {
                setError(null);
                setAddRoleOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create Custom Role</span>
            </button>
          )}
        </div>
      </div>

      {/* Stats Summary */}
      <div className="grid grid-cols-3 gap-4 max-w-lg">
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Staff Members</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">
            {staffList.length} <span className="text-xs font-normal text-zinc-400">/ {maxUsersAllowed} limit</span>
          </div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Active Roles</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{rolesList.length}</div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Permissions</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">{allPermissions.length}</div>
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="flex border-b border-zinc-200 dark:border-zinc-800 gap-6 text-xs font-semibold">
        <button
          onClick={() => setActiveTab("users")}
          className={`pb-3 transition-colors cursor-pointer flex items-center gap-2 border-b-2 -mb-px ${
            activeTab === "users"
              ? "border-emerald-600 text-zinc-950 dark:text-white"
              : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300"
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Staff Users ({staffList.length})</span>
        </button>

        <button
          onClick={() => setActiveTab("roles")}
          className={`pb-3 transition-colors cursor-pointer flex items-center gap-2 border-b-2 -mb-px ${
            activeTab === "roles"
              ? "border-emerald-600 text-zinc-950 dark:text-white"
              : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300"
          }`}
        >
          <Shield className="w-4 h-4" />
          <span>Roles &amp; Permissions ({rolesList.length})</span>
        </button>
      </div>

      {/* TAB 1: STAFF USERS */}
      {activeTab === "users" && (
        <div className="space-y-3">
          {/* Mobile Staff Cards (visible only on mobile) */}
          <div className="space-y-3 md:hidden">
            {staffList.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400 dark:text-zinc-500 font-mono rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/30">
                <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                No staff users added yet.
              </div>
            ) : (
              staffList.map((user) => (
                <div
                  key={user.id}
                  className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 shadow-2xs space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-semibold text-sm text-zinc-950 dark:text-white">
                        {user.fullName}
                      </h4>
                      <p className="text-xs text-zinc-400 font-mono">{user.email}</p>
                    </div>
                    {user.status === "active" ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        Active
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400 shrink-0">
                        Disabled
                      </span>
                    )}
                  </div>

                  <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800/60 flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700">
                      <Shield className="w-3 h-3 text-emerald-600" />
                      <span>{user.roleName}</span>
                    </span>
                    <span className="text-zinc-500 font-mono text-[11px]">
                      {user.phone || "No phone"}
                    </span>
                  </div>

                  <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800/60">
                    <button
                      onClick={() => openResetModal(user)}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-amber-500" />
                      Reset Password
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop Staff Table (hidden on mobile, visible on md+) */}
          <div className="hidden md:block rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-500 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Staff Member</th>
                    <th className="px-4 py-3">Assigned Role</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Last Login</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
                  {staffList.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-zinc-400">
                        <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                        No staff users added yet. Click &quot;Add Staff User&quot; to onboard committee members.
                      </td>
                    </tr>
                  ) : (
                    staffList.map((user) => (
                      <tr key={user.id} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-800/40 transition-colors">
                        <td className="px-4 py-3.5">
                          <div className="font-semibold text-zinc-950 dark:text-white">{user.fullName}</div>
                          <div className="text-[11px] text-zinc-400">{user.email}</div>
                        </td>

                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700">
                            <Shield className="w-3 h-3 text-emerald-600" />
                            <span>{user.roleName}</span>
                          </span>
                        </td>

                        <td className="px-4 py-3.5 text-zinc-600 dark:text-zinc-400">
                          {user.phone || "—"}
                        </td>

                        <td className="px-4 py-3.5">
                          {user.status === "active" ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900">
                              Active
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                              Disabled
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-zinc-400 text-[11px] font-mono">
                          {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleDateString() : "Never"}
                        </td>

                        <td className="px-4 py-3.5 text-right">
                          <button
                            onClick={() => openResetModal(user)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 transition-colors text-[11px] font-medium"
                          >
                            <KeyRound className="w-3 h-3 text-amber-500" />
                            Reset Key
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ROLES & PERMISSIONS */}
      {activeTab === "roles" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {rolesList.map((role) => (
            <div
              key={role.id}
              className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs flex flex-col justify-between space-y-3"
            >
              <div>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                      <Shield className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-zinc-950 dark:text-white leading-tight">
                        {role.name}
                      </h3>
                      {role.isSystemAdmin && (
                        <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 uppercase">
                          System Admin Role
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-2.5 line-clamp-2">
                  {role.description || "No description provided."}
                </p>
              </div>

              {!role.isSystemAdmin ? (
                <button
                  onClick={() => openPermissionsModal(role)}
                  className="w-full py-1.5 rounded-lg text-xs font-semibold border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Configure Permissions</span>
                </button>
              ) : (
                <div className="text-[11px] font-mono text-zinc-400 italic py-1 text-center">
                  Full administrative permissions
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* MODAL 1: ADD STAFF */}
      {addStaffOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-600" />
                <span>Add Staff User</span>
              </h2>
              <button
                onClick={() => setAddStaffOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleAddStaff} className="space-y-3">
              {residentsList.length > 0 && (
                <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
                  <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Pick from Existing Residents / Flat Owners (Optional)
                  </label>
                  <select
                    value={selectedResidentId}
                    onChange={(e) => handleSelectResident(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="">-- External staff / enter manually --</option>
                    {residentsList.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.fullName}
                        {r.flatLabel ? ` (${r.flatLabel})` : ""}
                        {r.email ? ` — ${r.email}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ramesh Kulkarni"
                  value={staffName}
                  onChange={(e) => setStaffName(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Email Address *
                </label>
                <input
                  type="email"
                  required
                  placeholder="e.g. ramesh@society.com"
                  value={staffEmail}
                  onChange={(e) => setStaffEmail(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Phone (Optional)
                </label>
                <input
                  type="tel"
                  placeholder="e.g. 9876543210"
                  value={staffPhone}
                  onChange={(e) => setStaffPhone(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Role Assignment *
                </label>
                <select
                  value={staffRoleId}
                  onChange={(e) => setStaffRoleId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                >
                  {rolesList.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Initial Password (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Leave blank to auto-generate"
                  value={staffInitialPassword}
                  onChange={(e) => setStaffInitialPassword(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Min. 6 chars if specified. Ignored if this email already has a staff account.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setAddStaffOpen(false)}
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
                  <span>Save Staff Member</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: CREATE ROLE */}
      {addRoleOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Shield className="w-5 h-5 text-emerald-600" />
                <span>Create Custom Role</span>
              </h2>
              <button
                onClick={() => setAddRoleOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleCreateRole} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Role Title *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Estate Manager / Internal Auditor"
                  value={roleName}
                  onChange={(e) => setRoleName(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  placeholder="Specific duties and access scope..."
                  value={roleDesc}
                  onChange={(e) => setRoleDesc(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setAddRoleOpen(false)}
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
                  <span>Create Role</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: CONFIGURE PERMISSIONS */}
      {permModalOpen && selectedRole && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3 shrink-0">
              <div>
                <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                  <Shield className="w-5 h-5 text-emerald-600" />
                  <span>Configure Permissions &mdash; {selectedRole.name}</span>
                </h2>
                <p className="text-[11px] text-zinc-400 mt-0.5">Select modules and actions allowed for this role.</p>
              </div>
              <button
                onClick={() => setPermModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSavePermissions} className="flex-1 flex flex-col min-h-0 space-y-3">
              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {allPermissions.map((perm) => {
                  const isChecked = selectedRolePermIds.includes(perm.id);
                  return (
                    <label
                      key={perm.id}
                      className="flex items-start gap-3 p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedRolePermIds((prev) => [...prev, perm.id]);
                          } else {
                            setSelectedRolePermIds((prev) => prev.filter((id) => id !== perm.id));
                          }
                        }}
                        className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
                      />
                      <div className="text-xs">
                        <div className="font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                          <span>{perm.code}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
                            {perm.module}
                          </span>
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400 text-[11px] mt-0.5">
                          {perm.description || "No description"}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setPermModalOpen(false)}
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
                  <span>Save Permissions</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: ONE-TIME REVEAL STAFF CREDENTIAL */}
      {credentialModalOpen && revealedCreds && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-zinc-950 dark:text-white">
                  {revealedCreds.isReset ? "Staff Password Reset" : "Staff Temporary Password"}
                </h3>
                <p className="text-[11px] text-zinc-500">
                  {revealedCreds.fullName} &bull; {revealedCreds.isReset ? "Updated Login Credentials" : "Initial Login Credentials"}
                </p>
              </div>
            </div>

            <div className="p-3 rounded-lg text-xs bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-900">
              Copy this {revealedCreds.isReset ? "new" : "temporary"} password now. For security, it cannot be viewed again once this window is closed.
            </div>

            <div className="space-y-2.5 p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs font-mono">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Login Email:</span>
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">{revealedCreds.email}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">{revealedCreds.isReset ? "New Password:" : "Temporary Password:"}</span>
                <span className="font-bold text-emerald-600 dark:text-emerald-400 select-all">{revealedCreds.temporaryPassword}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => {
                  const text = `Society Staff Login:\nEmail: ${revealedCreds.email}\nPassword: ${revealedCreds.temporaryPassword}\nLogin URL: /login`;
                  copyToClipboard(text);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Copied!" : "Copy Password"}</span>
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

      {/* MODAL 5: RESET STAFF PASSWORD */}
      {resetModalOpen && resetTargetUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-sm font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-500" />
                <span>Reset Staff Password</span>
              </h2>
              <button
                onClick={() => setResetModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleResetStaffPassword} className="space-y-3">
              <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs">
                <div className="font-semibold text-zinc-900 dark:text-zinc-100">{resetTargetUser.fullName}</div>
                <div className="font-mono text-[11px] text-zinc-500">
                  {resetTargetUser.email} &bull; {resetTargetUser.roleName}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  New Password (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Leave blank to auto-generate"
                  value={resetNewPassword}
                  onChange={(e) => setResetNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Min. 6 characters if specified. Resetting immediately revokes active sessions for this staff user.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetModalOpen(false)}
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
                  <span>Reset Password</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
