import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { buildings, wings } from "@/db/schema";
import { AuthorizationError } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { BuildingsClient, BuildingWithWings } from "@/components/admin/BuildingsClient";
import { AccessDenied } from "@/components/admin/AccessDenied";

export const instant = false;

export default async function AdminBuildingsPage() {
  let staff;
  try {
    staff = await requireAnyPermission(["flats.view", "buildings.create"]);
  } catch (err: unknown) {
    if (err instanceof AuthorizationError && !err.message.toLowerCase().includes("suspended")) {
      return <AccessDenied section="Buildings & Wings" requiredPermission="flats.view" />;
    }
    const msg = err instanceof Error ? err.message : "";
    if (msg.toLowerCase().includes("suspended")) {
      redirect("/login?suspended=1");
    }
    redirect("/login");
  }

  const buildingRows = await db
    .select({
      id: buildings.id,
      name: buildings.name,
      code: buildings.code,
      createdAt: buildings.createdAt,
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
      createdAt: wings.createdAt,
    })
    .from(wings)
    .where(eq(wings.societyId, staff.societyId))
    .orderBy(wings.name);

  const structured: BuildingWithWings[] = buildingRows.map((b) => ({
    id: b.id,
    name: b.name,
    code: b.code,
    createdAt: b.createdAt.toISOString(),
    wings: wingRows
      .filter((w) => w.buildingId === b.id)
      .map((w) => ({
        id: w.id,
        buildingId: w.buildingId,
        name: w.name,
        code: w.code,
        createdAt: w.createdAt.toISOString(),
      })),
  }));

  return (
    <BuildingsClient
      initialBuildings={structured}
      canCreate={!!staff.isSystemAdmin || !!staff.permissions?.has("buildings.create")}
    />
  );
}
