import { missingOfferDocuments, type DdCategory } from "@/lib/due-diligence";

type Db = { from: (t: string) => any };

/** The documents an offer still waits for on this property (none when all three are there). */
export async function offerDocumentsMissing(db: Db, propertyId: string): Promise<DdCategory[]> {
  const { data, error } = await db.from("due_diligence_inventory").select("category, required, superseded_by").eq("property_id", propertyId);
  if (error) throw new Error("Could not check the documents for this home. Please try again.");
  return missingOfferDocuments((data ?? []) as Array<{ category: DdCategory; required: boolean; superseded_by: string | null }>);
}
