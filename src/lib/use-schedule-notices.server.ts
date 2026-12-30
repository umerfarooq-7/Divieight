/** Notices of the Use Schedule: each one is recorded in use_schedule_notices before it is sent, so it goes out once. */
import {
  adminRecipients,
  deliver,
  type AuthorizationRecipient,
} from "@/lib/authorization.notify.server";
import {
  homeLabel,
  loadHome,
  loadSettings,
  read,
  type HomeRow,
  type SettingsRow,
  type UseScheduleDb,
} from "@/lib/use-schedule.server";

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

export interface Home {
  id: string;
  label: string;
  row: HomeRow;
  settings: SettingsRow;
  zone: string;
}

/** Null until the settings of the home have a time zone. */
export async function homeOf(db: Db, propertyId: string): Promise<Home | null> {
  const settings = await loadSettings(db, propertyId);
  if (!settings?.time_zone) return null;
  const row = await loadHome(db, propertyId);
  return { id: propertyId, label: homeLabel(row), row, settings, zone: settings.time_zone };
}

const accepted = (r: { portal: boolean; emailed: boolean; duplicate?: boolean }) =>
  r.portal || r.emailed || Boolean(r.duplicate);

/** The login of an owner key; deliver() passes the notice on to the other person of a Buyer Account. */
async function ownerRecipient(db: Db, ownerKey: string): Promise<AuthorizationRecipient | null> {
  if (ownerKey.startsWith("seller:"))
    return { authUserId: ownerKey.slice("seller:".length), email: null };
  const account = await read<{ auth_user_id: string; email: string | null } | null>(
    db.from("buyer_accounts").select("auth_user_id, email").eq("id", ownerKey).maybeSingle(),
  );
  return account ? { authUserId: account.auth_user_id, email: account.email } : null;
}

/** Buyers are not Owners until closing, so before it their link goes to the page of their group. */
const ownerLink = (home: Home, ownerKey: string) =>
  home.row.listing_status === "active" || ownerKey.startsWith("seller:")
    ? `/owner/properties/${home.id}/calendar`
    : `/buyer/pods/${home.id}#use-schedule`;

export async function tellOwners(
  db: Db,
  home: Home,
  yearId: string | null,
  kind: string,
  ownerKeys: string[],
  subject: string,
  message: string,
  now: Date,
  /** What makes the notice one of its kind: the use year, or the change it is about. */
  about = yearId,
): Promise<number> {
  let sent = 0;
  for (const owner of new Set(ownerKeys)) {
    const key = `use_schedule:${kind}:${about}:${owner}`;
    sent += await sendOnce(
      db,
      { propertyId: home.id, yearId, kind, recipient: owner, key },
      now,
      async () => {
        const to = await ownerRecipient(db, owner);
        if (!to) throw new Error("No login was found for this Owner.");
        return accepted(
          await deliver(db, to, {
            subject,
            message,
            link: ownerLink(home, owner),
            type: "use_schedule",
            propertyId: home.id,
            dedupeKey: key,
          }),
        );
      },
    );
  }
  return sent;
}

export async function tellAdmins(
  db: Db,
  homeId: string,
  yearId: string | null,
  kind: string,
  key: string,
  subject: string,
  message: string,
  now: Date,
): Promise<number> {
  let sent = 0;
  for (const admin of await adminRecipients(db)) {
    const own = `use_schedule:${kind}:${key}:${admin.authUserId}`;
    sent += await sendOnce(
      db,
      { propertyId: homeId, yearId, kind, recipient: `admin:${admin.authUserId}`, key: own },
      now,
      async () =>
        accepted(
          await deliver(db, admin, {
            subject,
            message,
            link: `/admin/properties/${homeId}/calendar`,
            type: "use_schedule_admin",
            propertyId: homeId,
            dedupeKey: own,
          }),
        ),
    );
  }
  return sent;
}
