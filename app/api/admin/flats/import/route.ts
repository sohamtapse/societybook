import { clientIp } from "@/lib/auth/throttle";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, and, count } from "drizzle-orm";
import { read, utils, write } from "xlsx";
import { db } from "@/db";
import {
  flats,
  buildings,
  wings,
  flatOccupancies,
  societies,
  societyLimits,
  unitTypes,
} from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { provisionFlatPortalAccount } from "@/lib/services/provisioning";
import { findOrCreateResident } from "@/lib/services/residents";
import { logSocietyAction } from "@/lib/audit";

interface ParsedFlatRow {
  buildingName?: string;
  wingCode?: string;
  flatNumber: string;
  floorNumber?: number;
  areaSqFt?: string;
  /** Unit type code or name (e.g. 2BHK, Shop - Small); must exist in the society. */
  unitType?: string;
  ownerName?: string;
  ownerPhone?: string;
  ownerEmail?: string;
}

// 1. Download Blank/Sample Template (Excel or CSV)
export async function GET(request: NextRequest) {
  try {
    await requireSocietyStaff();
    const { searchParams } = new URL(request.url);
    const format = searchParams.get("format")?.toLowerCase() || "xlsx";

    const sampleData = [
      {
        "Building Name": "Tower 1",
        "Wing": "A",
        "Flat Number": "101",
        "Floor Number": 1,
        "Area (Sq Ft)": 850,
        "Unit Type": "2BHK",
        "Owner Full Name": "Rajesh Sharma",
        "Owner Phone": "9876543210",
        "Owner Email": "rajesh.sharma@example.com",
      },
      {
        "Building Name": "Tower 1",
        "Wing": "A",
        "Flat Number": "102",
        "Floor Number": 1,
        "Area (Sq Ft)": 950,
        "Unit Type": "2BHK",
        "Owner Full Name": "Pooja Patil",
        "Owner Phone": "9876543211",
        "Owner Email": "pooja.patil@example.com",
      },
      {
        "Building Name": "Tower 1",
        "Wing": "B",
        "Flat Number": "201",
        "Floor Number": 2,
        "Area (Sq Ft)": 1100,
        "Unit Type": "3BHK",
        "Owner Full Name": "Amit Verma",
        "Owner Phone": "9876543212",
        "Owner Email": "amit.verma@example.com",
      },
    ];

    const worksheet = utils.json_to_sheet(sampleData);
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, worksheet, "Flats_Template");

    if (format === "csv") {
      const csvBuffer = write(workbook, { type: "buffer", bookType: "csv" });
      return new Response(csvBuffer, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="flats_import_template.csv"',
        },
      });
    }

    const xlsxBuffer = write(workbook, { type: "buffer", bookType: "xlsx" });
    return new Response(xlsxBuffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="flats_import_template.xlsx"',
      },
    });
  } catch (error) {
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("GET /api/admin/flats/import error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

// 2. Upload & Process Bulk Flat & Owner List
export async function POST(request: NextRequest) {
  const ipAddress = clientIp(request.headers);

  try {
    const staff = await requireSocietyStaff(undefined, "flats.create");
    let rowsToProcess: ParsedFlatRow[] = [];

    const contentType = request.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file") as File | null;

      if (!file) {
        return Response.json({ error: "No file uploaded. Please attach an Excel (.xlsx) or CSV file." }, { status: 400 });
      }

      const bytes = await file.arrayBuffer();
      const buffer = Buffer.from(bytes);
      const workbook = read(buffer, { type: "buffer" });

      if (!workbook.SheetNames.length) {
        return Response.json({ error: "Spreadsheet contains no sheets" }, { status: 400 });
      }

      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = utils.sheet_to_json<Record<string, unknown>>(firstSheet);

      if (!rawRows.length) {
        return Response.json({ error: "Uploaded spreadsheet is empty" }, { status: 400 });
      }

      // Normalize row headers (case-insensitive and trimmed)
      rowsToProcess = rawRows.map((row) => {
        const findVal = (possibleKeys: string[]): unknown => {
          for (const key of Object.keys(row)) {
            const cleanKey = key.trim().toLowerCase();
            if (possibleKeys.includes(cleanKey)) {
              return row[key];
            }
          }
          return undefined;
        };

        const rawFlat = findVal(["flat number", "flat", "flat_number", "flatno", "unit", "flat no"]);
        const rawBuilding = findVal(["building name", "building", "building_name", "bldg", "tower"]);
        const rawWing = findVal(["wing", "wing code", "wing_code", "wing name"]);
        const rawFloor = findVal(["floor number", "floor", "floor_number", "floor no"]);
        const rawArea = findVal(["area (sq ft)", "area", "area_sq_ft", "sqft", "area sq ft"]);
        const rawUnitType = findVal(["unit type", "unit_type", "flat type", "type", "bhk", "configuration"]);
        const rawName = findVal(["owner full name", "owner name", "owner", "full name", "name"]);
        const rawPhone = findVal(["owner phone", "phone", "owner_phone", "mobile", "contact"]);
        const rawEmail = findVal(["owner email", "email", "owner_email"]);

        return {
          flatNumber: rawFlat ? String(rawFlat).trim() : "",
          buildingName: rawBuilding ? String(rawBuilding).trim() : undefined,
          wingCode: rawWing ? String(rawWing).trim().toUpperCase() : undefined,
          floorNumber: rawFloor ? parseInt(String(rawFloor), 10) : undefined,
          areaSqFt: rawArea ? String(rawArea).trim() : undefined,
          unitType: rawUnitType ? String(rawUnitType).trim() : undefined,
          ownerName: rawName ? String(rawName).trim() : undefined,
          ownerPhone: rawPhone ? String(rawPhone).trim() : undefined,
          ownerEmail: rawEmail ? String(rawEmail).trim().toLowerCase() : undefined,
        };
      });
    } else {
      // JSON body fallback
      const body = await request.json();
      if (!Array.isArray(body.rows)) {
        return Response.json({ error: "Expected 'rows' array in JSON body" }, { status: 400 });
      }
      rowsToProcess = body.rows;
    }

    if (!rowsToProcess.length) {
      return Response.json({ error: "No flat rows found to import" }, { status: 400 });
    }

    // Validate rows
    const seenFlats = new Set<string>();
    for (let i = 0; i < rowsToProcess.length; i++) {
      const r = rowsToProcess[i];
      if (!r.flatNumber) {
        return Response.json({ error: `Row ${i + 1}: Flat number is required` }, { status: 400 });
      }

      const dedupeKey = `${(r.buildingName || "").toUpperCase()}_${(r.wingCode || "").toUpperCase()}_${r.flatNumber.toUpperCase()}`;
      if (seenFlats.has(dedupeKey)) {
        return Response.json(
          { error: `Duplicate flat in uploaded file: Flat ${r.flatNumber} in Wing ${r.wingCode || "default"} appears multiple times.` },
          { status: 400 }
        );
      }
      seenFlats.add(dedupeKey);
    }

    // Unit types: matched by code or name (case-insensitive) against the society's active types.
    const typeRows = await db
      .select({ id: unitTypes.id, code: unitTypes.code, name: unitTypes.name })
      .from(unitTypes)
      .where(and(eq(unitTypes.societyId, staff.societyId), eq(unitTypes.isActive, true)));
    const typeByKey = new Map<string, string>();
    for (const t of typeRows) {
      typeByKey.set(t.code.trim().toLowerCase(), t.id);
      typeByKey.set(t.name.trim().toLowerCase(), t.id);
    }
    const unitTypeIds: Array<string | null> = [];
    for (let i = 0; i < rowsToProcess.length; i++) {
      const raw = rowsToProcess[i].unitType ? String(rowsToProcess[i].unitType).trim() : "";
      if (!raw) {
        unitTypeIds.push(null);
        continue;
      }
      const id = typeByKey.get(raw.toLowerCase());
      if (!id) {
        return Response.json(
          { error: `Row ${i + 1}: unit type "${raw}" does not exist. Add it under Maintenance > Unit types first, or leave the column empty.` },
          { status: 400 }
        );
      }
      unitTypeIds.push(id);
    }

    // 1. Fetch society record and subscription quota
    const [societyRecord] = await db
      .select({ code: societies.code })
      .from(societies)
      .where(eq(societies.id, staff.societyId))
      .limit(1);

    if (!societyRecord) {
      return Response.json({ error: "Society not found" }, { status: 404 });
    }

    const [limitRecord] = await db
      .select({ maxFlats: societyLimits.maxFlats })
      .from(societyLimits)
      .where(eq(societyLimits.societyId, staff.societyId))
      .limit(1);

    const maxAllowed = limitRecord?.maxFlats ?? 50;

    const [existingCountResult] = await db
      .select({ count: count() })
      .from(flats)
      .where(eq(flats.societyId, staff.societyId));

    const currentCount = existingCountResult?.count ?? 0;

    if (currentCount + rowsToProcess.length > maxAllowed) {
      return Response.json(
        {
          error: `SOCIETY_FLAT_LIMIT_EXCEEDED: Cannot import ${rowsToProcess.length} flats. Current count is ${currentCount}, but plan limit allows maximum ${maxAllowed} flats.`,
        },
        { status: 403 }
      );
    }

    // 2. Perform atomic batch import in transaction
    const today = new Date().toISOString().split("T")[0];

    const result = await db.transaction(async (tx) => {
      // Cache for created/found buildings and wings
      const buildingCache = new Map<string, string>(); // name -> id
      const wingCache = new Map<string, string>(); // `${bldgId}_${wingCode}` -> id

      const importedCredentials: Array<{
        buildingName?: string;
        wingCode?: string;
        flatNumber: string;
        ownerName?: string;
        portalUsername: string;
        temporaryPassword: string;
      }> = [];

      for (const [rowIndex, row] of rowsToProcess.entries()) {
        // Resolve or create building (default to "Main Building" if unspecified)
        const bName = row.buildingName?.trim() || "Main Building";
        let bldgId: string;

        if (buildingCache.has(bName)) {
          bldgId = buildingCache.get(bName)!;
        } else {
          let [foundBldg] = await tx
            .select({ id: buildings.id })
            .from(buildings)
            .where(and(eq(buildings.societyId, staff.societyId), eq(buildings.name, bName)))
            .limit(1);

          if (!foundBldg) {
            const bCode = bName.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16) || `B${buildingCache.size + 1}`;
            [foundBldg] = await tx
              .insert(buildings)
              .values({
                societyId: staff.societyId,
                name: bName,
                code: bCode,
              })
              .returning({ id: buildings.id });
          }
          bldgId = foundBldg.id;
          buildingCache.set(bName, bldgId);
        }

        let wingId: string | null = null;

        // Resolve or create wing under the resolved building if specified
        if (row.wingCode) {
          const wCode = row.wingCode.trim().toUpperCase();
          const wingKey = `${bldgId}_${wCode}`;
          if (wingCache.has(wingKey)) {
            wingId = wingCache.get(wingKey)!;
          } else {
            let [foundWing] = await tx
              .select({ id: wings.id })
              .from(wings)
              .where(
                and(
                  eq(wings.societyId, staff.societyId),
                  eq(wings.buildingId, bldgId),
                  eq(wings.code, wCode)
                )
              )
              .limit(1);

            if (!foundWing) {
              [foundWing] = await tx
                .insert(wings)
                .values({
                  societyId: staff.societyId,
                  buildingId: bldgId,
                  name: `Wing ${wCode}`,
                  code: wCode,
                })
                .returning({ id: wings.id });
            }
            wingId = foundWing.id;
            wingCache.set(wingKey, wingId);
          }
        }

        // Check if flat already exists
        const [existingFlat] = await tx
          .select({ id: flats.id })
          .from(flats)
          .where(
            and(
              eq(flats.societyId, staff.societyId),
              eq(flats.flatNumber, row.flatNumber),
              wingId ? eq(flats.wingId, wingId) : undefined,
              bldgId ? eq(flats.buildingId, bldgId) : undefined
            )
          )
          .limit(1);

        if (existingFlat) {
          throw new Error(
            `FLAT_ALREADY_EXISTS: Flat '${row.flatNumber}' in ${row.wingCode ? `Wing ${row.wingCode}` : "society"} already exists.`
          );
        }

        // Insert flat
        const isOccupied = Boolean(row.ownerName);
        const [newFlat] = await tx
          .insert(flats)
          .values({
            societyId: staff.societyId,
            flatNumber: row.flatNumber,
            buildingId: bldgId,
            wingId,
            floorNumber: row.floorNumber ?? null,
            areaSqFt: row.areaSqFt ?? null,
            unitTypeId: unitTypeIds[rowIndex],
            status: isOccupied ? "occupied" : "vacant",
          })
          .returning();

        // Provision flat portal account with temporary password
        // Tower / wing codes are added to the login by provisionFlatPortalAccount itself.
        const { account: portalAccount, temporaryPassword } = await provisionFlatPortalAccount(tx, {
          societyId: staff.societyId,
          flatId: newFlat.id,
          societyCode: societyRecord.code,
          flatNumber: newFlat.flatNumber,
          adminUserId: staff.id,
          ipAddress,
        });

        // If owner name provided, create resident and assign as strictly single owner
        if (row.ownerName) {
          // One owner of several flats stays one resident record.
          const { resident: newResident } = await findOrCreateResident(tx, staff.societyId, {
            fullName: row.ownerName,
            phone: row.ownerPhone || null,
            email: row.ownerEmail || null,
          });

          await tx.insert(flatOccupancies).values({
            societyId: staff.societyId,
            flatId: newFlat.id,
            residentId: newResident.id,
            occupancyType: "owner",
            isPrimary: true,
            startDate: today,
          });
        }

        importedCredentials.push({
          buildingName: row.buildingName,
          wingCode: row.wingCode,
          flatNumber: row.flatNumber,
          ownerName: row.ownerName,
          portalUsername: portalAccount.username,
          temporaryPassword,
        });
      }

      return importedCredentials;
    });

    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "flats.bulk_import",
      entityType: "flats",
      metadata: { count: result.length },
      ipAddress,
    });

    return Response.json(
      {
        success: true,
        message: `Successfully imported ${result.length} flats and provisioned owner portal accounts.`,
        importedCount: result.length,
        credentials: result,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("FLAT_ALREADY_EXISTS")) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("POST /api/admin/flats/import error:", error);
    return Response.json({ error: error instanceof Error ? error.message : "Internal server error" }, { status: 500 });
  }
}
