/**
 * The Priority Reservation & Membership Agreement for one person, built and hashed on the server (SHA-256). A page shows this text and sends its hash back:
 * a signature is taken only when the server builds exactly the same text again, and the text is kept before the signature is written.
 */
import { requireActingMember } from "@/lib/account-members.server";
import { sha256 } from "@/lib/entity-genesis-stage2.server";
import { validDay } from "@/lib/listing-agreement";
import { resolveAuthority } from "@/lib/member-authority.server";
import { buildPra, PRA_EFFECTIVE, PRA_VERSION } from "@/lib/pra";

type Db = { from: (t: string) => any };

export interface PraDocument {
  version: string;
  effective: string;
  /** The Acceptance Date in the text, or null while it is only being read. */
  day: string | null;
  text: string;
  hash: string;
}

export function praDocument(p: { name: string | null; signer?: string | null; day: string | null }): PraDocument {
  const text = buildPra(p);
  return { version: PRA_VERSION, effective: PRA_EFFECTIVE, day: p.day, text, hash: sha256(text) };
}

/** The text one member signs, dated their own calendar day. For someone else only under a live documented-authority grant. */
export async function praToSign(db: Db, p: { userId: string; actingMemberId: string; onBehalfOfMemberId?: string | null; day: string | null }): Promise<PraDocument> {
  const { account, member } = await requireActingMember(db, p.userId, p.actingMemberId);
  const day = validDay(p.day);
  if (!p.onBehalfOfMemberId) return praDocument({ name: member.full_name, day });
  await resolveAuthority(db, { accountId: account.id, actingMemberId: member.id, onBehalfOfMemberId: p.onBehalfOfMemberId, scope: "pra" });
  const { data } = await db.from("account_members").select("full_name").eq("id", p.onBehalfOfMemberId).maybeSingle();
  return praDocument({ name: (data as { full_name: string | null } | null)?.full_name ?? null, signer: member.full_name, day });
}
