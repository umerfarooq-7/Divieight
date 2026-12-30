/** Notices of the Use Schedule: each one is recorded in use_schedule_notices before it is sent, so it goes out once. */
import { read, type UseScheduleDb } from "@/lib/use-schedule.server";

type Db = UseScheduleDb;
/** Another run is sending it: after this long it is taken to have stopped halfway. */
const CLAIM_MS = 10 * 60_000;
const ATTEMPTS = 3;

/** Sends one notice once. The row is claimed first, so two runs at the same moment send one; a notice that failed is tried again, three times in all. */
export async function sendOnce(
  db: Db,
  notice: {
    propertyId: string;
    yearId: string | null;
    kind: string;
    recipient: string;
    key: string;
  },
  now: Date,
  send: () => Promise<boolean>,
): Promise<number> {
  const at = now.toISOString();
  const { error } = await db.from("use_schedule_notices").insert({
    property_id: notice.propertyId,
    year_id: notice.yearId,
    kind: notice.kind,
    recipient: notice.recipient,
    dedupe_key: notice.key,
    attempts: 1,
    created_at: at,
  });
  if (error) {
    const existing = await read<{
      id: string;
      status: string;
      attempts: number;
      created_at: string;
    } | null>(
      db
        .from("use_schedule_notices")
        .select("id, status, attempts, created_at")
        .eq("dedupe_key", notice.key)
        .maybeSingle(),
    );
    if (!existing) throw new Error((error as { message: string }).message);
    const stopped =
      existing.status === "pending" && now.getTime() - Date.parse(existing.created_at) > CLAIM_MS;
    if (existing.attempts >= ATTEMPTS || !(existing.status === "failed" || stopped)) return 0;
    const claimed = await read<unknown[] | null>(
      db
        .from("use_schedule_notices")
        .update({ status: "pending", attempts: existing.attempts + 1, created_at: at })
        .eq("id", existing.id)
        .eq("attempts", existing.attempts)
        .select("id"),
    );
    if (!claimed?.length) return 0;
  }
  let sent = false;
  let detail: string | null = null;
  try {
    sent = await send();
    if (!sent) detail = "Neither the portal nor the email accepted it.";
  } catch (e) {
    detail = (e as Error).message.slice(0, 300);
  }
  await read(
    db
      .from("use_schedule_notices")
      .update({ status: sent ? "sent" : "failed", detail, sent_at: sent ? at : null })
      .eq("dedupe_key", notice.key),
  );
  return sent ? 1 : 0;
}
