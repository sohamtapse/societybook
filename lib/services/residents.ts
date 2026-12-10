import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { residents } from "@/db/schema";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ResidentInput {
  fullName: string;
  email?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  kycReference?: string | null;
}

/** Last 10 digits of a phone number, so "09370872943", "+91 93708 72943" and "9370872943" match. */
function phoneKey(v: string | null | undefined) {
  const d = (v ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d || null;
}

/**
 * Returns the society's existing resident for this person, or creates one.
 *
 * The same person is recognised by the same name (case/space-insensitive) AND the same email or
 * phone. Name alone is not enough (two different "Rahul Shah"s), and phone alone is not enough
 * (family members often share one number). Blank contact fields on the existing record are filled in.
 */
export async function findOrCreateResident(
  ex: Executor,
  societyId: string,
  input: ResidentInput
): Promise<{ resident: typeof residents.$inferSelect; reused: boolean }> {
  const fullName = input.fullName.trim().replace(/\s+/g, " ");
  const email = input.email?.trim().toLowerCase() || null;
  const phone = input.phone?.trim() || null;
  const pKey = phoneKey(phone);

  if (email || pKey) {
    const [existing] = await ex
      .select()
      .from(residents)
      .where(
        and(
          eq(residents.societyId, societyId),
          sql`lower(regexp_replace(trim(${residents.fullName}), '\\s+', ' ', 'g')) = ${fullName.toLowerCase()}`,
          sql`(${email ? sql`lower(${residents.email}) = ${email}` : sql`false`}
               OR ${pKey ? sql`right(regexp_replace(coalesce(${residents.phone}, ''), '\\D', '', 'g'), 10) = ${pKey}` : sql`false`})`
        )
      )
      .orderBy(residents.createdAt)
      .limit(1);

    if (existing) {
      const fill: Partial<typeof residents.$inferInsert> = {};
      if (!existing.email && email) fill.email = email;
      if (!existing.phone && phone) fill.phone = phone;
      if (!existing.alternatePhone && input.alternatePhone?.trim()) fill.alternatePhone = input.alternatePhone.trim();
      if (!existing.kycReference && input.kycReference?.trim()) fill.kycReference = input.kycReference.trim();
      if (!existing.isActive) fill.isActive = true;
      if (Object.keys(fill).length) {
        const [updated] = await ex
          .update(residents)
          .set({ ...fill, updatedAt: new Date() })
          .where(and(eq(residents.id, existing.id), eq(residents.societyId, societyId)))
          .returning();
        return { resident: updated, reused: true };
      }
      return { resident: existing, reused: true };
    }
  }

  const [created] = await ex
    .insert(residents)
    .values({
      societyId,
      fullName,
      email,
      phone,
      alternatePhone: input.alternatePhone?.trim() || null,
      kycReference: input.kycReference?.trim() || null,
      isActive: true,
    })
    .returning();
  return { resident: created, reused: false };
}
