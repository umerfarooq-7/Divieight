import { harness } from "../setup";
import { inviteCoBuyer } from "@/lib/co-buyer-members.server";

/**
 * A second person on an OLDER account, who shares the account holder's login. New people can only be invited, so this goes through the invitation (with every
 * check it makes) and then takes the invitation off, which is how those rows look.
 */
export async function addAccountMember({ data }: { data: { actingMemberId?: string; fullName: string; email: string; phone?: string | null } }): Promise<{ id: string }> {
  const { memberId } = await inviteCoBuyer(harness.db as never, { userId: harness.userId, name: data.fullName, email: data.email });
  const row = harness.db.table("account_members").find((m) => m.id === memberId)!;
  Object.assign(row, { invite_token_hash: null, invited_at: null, phone: data.phone ?? null });
  // The invitation email is not part of what these tests look at.
  (globalThis.fetch as unknown as { mockClear?: () => void }).mockClear?.();
  return { id: memberId };
}
