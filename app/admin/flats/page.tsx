import { redirect } from "next/navigation";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import {
  flats,
  buildings,
  wings,
  flatPortalAccounts,
  flatOccupancies,
  residents,
  unitTypes,
} from "@/db/schema";
import { requireSocietyStaff, AuthorizationError } from "@/lib/auth/context";
import { FlatsClient, FlatRecord, BuildingOption } from "@/components/admin/FlatsClient";
import { AccessDenied } from "@/components/admin/AccessDenied";

export const instant = false;

export default async function AdminFlatsPage() {
  let staff;
  try {
    staff = await requireSocietyStaff(undefined, "flats.view");
  } catch (err: unknown) {
    if (err instanceof AuthorizationError && !err.message.toLowerCase().includes("suspended")) {
      return <AccessDenied section="Flats & Owners" requiredPermission="flats.view" />;
    }
    const msg = err instanceof Error ? err.message : "";
    if (msg.toLowerCase().includes("suspended")) {
      redirect("/login?suspended=1");
    }
    redirect("/login");
  }

  // 1. Fetch flats with building, wing, portal account, and single owner details
  const flatRows = await db
    .select({
      id: flats.id,
      societyId: flats.societyId,
      flatNumber: flats.flatNumber,
      floorNumber: flats.floorNumber,
      areaSqFt: flats.areaSqFt,
      flatType: flats.flatType,
      unitTypeId: flats.unitTypeId,
      unitTypeName: unitTypes.name,
      status: flats.status,
      buildingId: flats.buildingId,
      wingId: flats.wingId,
      buildingName: buildings.name,
      wingName: wings.name,
      portalAccountId: flatPortalAccounts.id,
      portalUsername: flatPortalAccounts.username,
      portalStatus: flatPortalAccounts.status,
      ownerName: residents.fullName,
      ownerPhone: residents.phone,
      ownerEmail: residents.email,
      createdAt: flats.createdAt,
    })
    .from(flats)
    .leftJoin(buildings, and(eq(buildings.id, flats.buildingId), eq(buildings.societyId, staff.societyId)))
    .leftJoin(wings, and(eq(wings.id, flats.wingId), eq(wings.societyId, staff.societyId)))
    .leftJoin(unitTypes, and(eq(unitTypes.id, flats.unitTypeId), eq(unitTypes.societyId, staff.societyId)))
    .leftJoin(flatPortalAccounts, and(eq(flatPortalAccounts.flatId, flats.id), eq(flatPortalAccounts.societyId, staff.societyId)))
    .leftJoin(flatOccupancies, and(eq(flatOccupancies.flatId, flats.id), eq(flatOccupancies.societyId, staff.societyId)))
    .leftJoin(residents, and(eq(residents.id, flatOccupancies.residentId), eq(residents.societyId, staff.societyId)))
    .where(eq(flats.societyId, staff.societyId))
    .orderBy(flats.flatNumber);

  // Active unit types for the "Unit type" field
  const typeRows = await db
    .select({ id: unitTypes.id, name: unitTypes.name, usage: unitTypes.usage })
    .from(unitTypes)
    .where(and(eq(unitTypes.societyId, staff.societyId), eq(unitTypes.isActive, true)))
    .orderBy(unitTypes.displayOrder, unitTypes.name);

  // 2. Fetch buildings and wings for dropdowns
  const buildingRows = await db
    .select({
      id: buildings.id,
      name: buildings.name,
      code: buildings.code,
    })
    .from(buildings)
    .where(eq(buildings.societyId, staff.societyId))
    .orderBy(buildings.name);

  const wingRows = await db
    .select({
      id: wings.id,
      buildingId: wings.buildingId,
      name: wings.name,
      code: wings.code,
    })
    .from(wings)
    .where(eq(wings.societyId, staff.societyId))
    .orderBy(wings.name);

  const structuredBuildings: BuildingOption[] = buildingRows.map((b) => ({
    id: b.id,
    name: b.name,
    code: b.code,
    wings: wingRows.filter((w) => w.buildingId === b.id),
  }));

  const formattedFlats: FlatRecord[] = flatRows.map((f) => ({
    ...f,
    flatType: f.flatType || "residential",
    createdAt: f.createdAt.toISOString(),
  }));

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();

  return (
    <FlatsClient
      initialFlats={formattedFlats}
      buildingsList={structuredBuildings}
      unitTypes={typeRows.map((t) => ({ id: t.id, name: t.name, usage: t.usage === "commercial" ? "commercial" : "residential" }))}
      canCreate={isAdmin || perms.has("flats.create")}
      canUpdate={isAdmin || perms.has("flats.update")}
      canResetCredentials={isAdmin || perms.has("flats.reset_credentials") || perms.has("residents.credentials.reset")}
      canManagePortal={isAdmin || perms.has("flats.manage_credentials")}
      canManageOccupancy={isAdmin || perms.has("flats.manage_occupancy")}
    />
  );
}
