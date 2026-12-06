"use client";

import { useState } from "react";
import {
  Building2,
  Plus,
  Layers,
  Home,
  CheckCircle2,
  AlertCircle,
  Loader2,
  X,
} from "lucide-react";

export interface BuildingWithWings {
  id: string;
  name: string;
  code: string;
  createdAt: string;
  wings: Array<{
    id: string;
    buildingId: string;
    name: string;
    code: string;
    createdAt: string;
  }>;
}

export function BuildingsClient({
  initialBuildings,
}: {
  initialBuildings: BuildingWithWings[];
}) {
  const [buildingsList, setBuildingsList] = useState<BuildingWithWings[]>(initialBuildings);
  const [addBuildingOpen, setAddBuildingOpen] = useState(false);
  const [addWingOpen, setAddWingOpen] = useState(false);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>("");

  // Building form
  const [bldgName, setBldgName] = useState("");
  const [bldgCode, setBldgCode] = useState("");

  // Wing form
  const [wingName, setWingName] = useState("");
  const [wingCode, setWingCode] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreateBuilding(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/buildings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: bldgName.trim(),
          code: bldgCode.trim().toUpperCase(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create building");

      setBuildingsList((prev) => [
        ...prev,
        {
          id: data.building.id,
          name: data.building.name,
          code: data.building.code,
          createdAt: data.building.createdAt,
          wings: [],
        },
      ]);

      setAddBuildingOpen(false);
      setBldgName("");
      setBldgCode("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create building");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateWing(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBuildingId) {
      setError("Please select a building");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/wings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buildingId: selectedBuildingId,
          name: wingName.trim(),
          code: wingCode.trim().toUpperCase(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create wing");

      setBuildingsList((prev) =>
        prev.map((b) =>
          b.id === selectedBuildingId
            ? {
                ...b,
                wings: [
                  ...b.wings,
                  {
                    id: data.wing.id,
                    buildingId: data.wing.buildingId,
                    name: data.wing.name,
                    code: data.wing.code,
                    createdAt: data.wing.createdAt,
                  },
                ],
              }
            : b
        )
      );

      setAddWingOpen(false);
      setWingName("");
      setWingCode("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create wing");
    } finally {
      setLoading(false);
    }
  }

  const totalWings = buildingsList.reduce((acc, b) => acc + b.wings.length, 0);

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Buildings &amp; Wings
          </h1>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
            Configure towers, blocks, and physical wing structures for flat grouping.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={() => {
              setError(null);
              setSelectedBuildingId(buildingsList[0]?.id || "");
              setAddWingOpen(true);
            }}
            disabled={buildingsList.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer"
          >
            <Layers className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
            <span>Add Wing</span>
          </button>

          <button
            onClick={() => {
              setError(null);
              setAddBuildingOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Building</span>
          </button>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 gap-4 max-w-md">
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">Buildings</div>
          <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1">{buildingsList.length}</div>
        </div>
        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs">
          <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Total Wings</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{totalWings}</div>
        </div>
      </div>

      {/* Buildings Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {buildingsList.length === 0 ? (
          <div className="col-span-full p-12 text-center rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900/40 text-zinc-500">
            <Building2 className="w-10 h-10 mx-auto mb-2 opacity-30" />
            <div className="text-sm font-semibold">No buildings configured</div>
            <div className="text-xs text-zinc-400 mt-1">
              Add a building (e.g. &quot;Tower 1&quot; or &quot;Main Building&quot;) to start adding wings and flats.
            </div>
          </div>
        ) : (
          buildingsList.map((bldg) => (
            <div
              key={bldg.id}
              className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs flex flex-col justify-between space-y-4"
            >
              <div>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-300">
                      <Building2 className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-zinc-950 dark:text-white leading-tight">
                        {bldg.name}
                      </h3>
                      <span className="text-[10px] font-mono uppercase text-zinc-400">Code: {bldg.code}</span>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                    {bldg.wings.length} {bldg.wings.length === 1 ? "Wing" : "Wings"}
                  </span>
                </div>

                {/* Wings Badges */}
                <div className="mt-4 pt-3 border-t border-zinc-100 dark:border-zinc-800/80">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 mb-2">
                    Wings
                  </div>
                  {bldg.wings.length === 0 ? (
                    <div className="text-xs text-zinc-400 italic">No wings added yet</div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {bldg.wings.map((w) => (
                        <div
                          key={w.id}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-50 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
                        >
                          {w.name} <span className="text-[10px] text-zinc-400">({w.code})</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Add Wing Button */}
              <button
                onClick={() => {
                  setSelectedBuildingId(bldg.id);
                  setError(null);
                  setAddWingOpen(true);
                }}
                className="w-full py-2 rounded-lg text-xs font-semibold border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Wing to {bldg.name}</span>
              </button>
            </div>
          ))
        )}
      </div>

      {/* MODAL 1: ADD BUILDING */}
      {addBuildingOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Building2 className="w-5 h-5 text-emerald-600" />
                <span>Add Building</span>
              </h2>
              <button
                onClick={() => setAddBuildingOpen(false)}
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

            <form onSubmit={handleCreateBuilding} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Building Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Tower 1 / Main Building"
                  value={bldgName}
                  onChange={(e) => {
                    setBldgName(e.target.value);
                    if (!bldgCode) {
                      setBldgCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8));
                    }
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Unique Code *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. T1"
                  value={bldgCode}
                  onChange={(e) => setBldgCode(e.target.value.toUpperCase().trim())}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setAddBuildingOpen(false)}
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
                  <span>Save Building</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ADD WING */}
      {addWingOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                <Layers className="w-5 h-5 text-emerald-600" />
                <span>Add Wing</span>
              </h2>
              <button
                onClick={() => setAddWingOpen(false)}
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

            <form onSubmit={handleCreateWing} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Parent Building *
                </label>
                <select
                  value={selectedBuildingId}
                  onChange={(e) => setSelectedBuildingId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                >
                  {buildingsList.map((b) => (
                    <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Wing Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Wing A"
                  value={wingName}
                  onChange={(e) => {
                    setWingName(e.target.value);
                    if (!wingCode) {
                      setWingCode(e.target.value.replace(/wing/i, "").trim().toUpperCase().slice(0, 4));
                    }
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Wing Code *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. A"
                  value={wingCode}
                  onChange={(e) => setWingCode(e.target.value.toUpperCase().trim())}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setAddWingOpen(false)}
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
                  <span>Save Wing</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
