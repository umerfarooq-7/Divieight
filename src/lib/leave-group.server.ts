/** What follows when a buyer leaves a group before closing: the lock, the cap table, the Heavy Lifting Agent, the vacancy, and the records. */
type Db = { from: (t: string) => any };

export async function afterGroupLeft(
  db: Db,
  params: { userId: string; reservationId: string; propertyId: string; shares: number; cause: "withdrawal" | "joined_another_home" },
): Promise<void> {
  const audit = (action_type: string, metadata: Record<string, unknown>) =>
    db.from("audit_log").insert({ actor_id: params.userId, actor_type: "buyer", action_type, entity_type: "property", entity_id: params.propertyId, metadata });
  let candidateCount = 0;
  try {
    const { data: property } = await db.from("properties").select("id, listing_status").eq("id", params.propertyId).maybeSingle();
    if (property?.listing_status === "system_lock") await db.from("properties").update({ listing_status: "forming" }).eq("id", property.id);

    if (property) {
      // Cap table always reflects the current holders.
      const { syncCapTable } = await import("@/lib/entity-genesis.server");
      await syncCapTable(db as never, { propertyId: property.id, actorId: params.userId, reason: "reservation_withdrawn" });

      // A chosen Heavy Lifting Agent whose last buyer just left is cleared.
      const { clearIfNoBuyerLeft } = await import("@/lib/hla-selection.server");
      await clearIfNoBuyerLeft(db as never, property.id, params.userId);

      // Platform-driven substitution: remaining members get a redacted vacancy notice, and exactly one candidate is invited at a time.
      const { openSubstitution } = await import("@/lib/substitution-invite.server");
      const result = await openSubstitution(db as never, { propertyId: property.id, vacatedReservationId: params.reservationId, actorId: params.userId, cause: "withdrawal" });
      candidateCount = result.invited ? 1 : 0;
      await audit("substitution.pipeline_opened", {
        reservation_id: params.reservationId,
        invitation_sent: result.invited,
        invitation_id: result.invited ? result.invitationId : null,
        outcome: result.invited ? "invited" : result.reason,
      });
    }
  } catch (e) {
    // The withdrawal stands even if a step after it fails.
    console.error("after leaving a group", e);
  }
  await audit("buyer.reservation_withdrawn", { reservation_id: params.reservationId, shares_released: params.shares, candidates_identified: candidateCount, cause: params.cause });
}
