/** How many of a home's eight shares are taken: reserved by buyers plus kept by the seller. */
type Db = { from: (t: string) => any };

export interface PodShares {
  reserved: number;
  /** Shares the seller keeps (hybrid exit only). */
  kept: number;
  filled: number;
  full: boolean;
}

export async function podShares(db: Db, propertyId: string): Promise<PodShares> {
  const { data: p } = await db.from("properties").select("exit_type, retained_shares").eq("id", propertyId).maybeSingle();
  const { data: rows } = await db.from("pod_reservations").select("shares_reserved").eq("property_id", propertyId).eq("status", "reserved");
  const reserved = ((rows ?? []) as Array<{ shares_reserved: number | null }>).reduce((s, r) => s + Number(r.shares_reserved ?? 0), 0);
  const kept = p?.exit_type === "hybrid_exit" ? Number(p.retained_shares ?? 0) : 0;
  return { reserved, kept, filled: reserved + kept, full: reserved + kept >= 8 };
}
