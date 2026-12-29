import { signsInSeparately } from "@/lib/account-members";

/**
 * Who is on a Buyer Account, for everything that happens on a property. A share belongs to the whole account, so every person on the account signs for it.
 * Each person may have a login of their own; both logins reach the same account.
 */

type Db = { from: (t: string) => any };

type LoginRow = { id: string; role: string; full_name?: string | null; email?: string | null; auth_user_id?: string | null; invite_token_hash?: string | null; shared_login_until_joined?: boolean | null };

/**
 * The people who sign for this account: everyone active on it. Someone who was invited and never joined has agreed to nothing and isn't counted (an account
 * can't get its Golden Ticket while an invitation is open, so this only concerns accounts from before that rule). On a property whose cap table is already
 * locked, a person who isn't named on it isn't added to it now.
 */
export async function membersForProperty<T extends Record<string, any> = Record<string, any>>(db: Db, accountId: string, propertyId: string | null | undefined): Promise<T[]> {
  const { data } = await db.from("account_members").select("*").eq("buyer_account_id", accountId).eq("status", "active");
  const rows = ((data ?? []) as Array<T & LoginRow>).filter((m) => !signsInSeparately(m) || m.auth_user_id);
  if (!propertyId || !rows.some((m) => signsInSeparately(m))) return rows;
  const { data: genesis } = await db.from("entity_genesis").select("cap_table_locked_at").eq("property_id", propertyId).maybeSingle();
  if (!(genesis as { cap_table_locked_at?: string | null } | null)?.cap_table_locked_at) return rows;
  const { data: cap } = await db.from("cap_table_entries").select("account_member_names").eq("property_id", propertyId).eq("buyer_account_id", accountId);
  const named = new Set(((cap ?? []) as Array<{ account_member_names: string[] | null }>).flatMap((c) => c.account_member_names ?? []).map((n) => n.trim().toLowerCase()));
  return named.size === 0 ? rows : rows.filter((m) => !signsInSeparately(m) || named.has((m.full_name ?? "").trim().toLowerCase()));
}

/**
 * The buyer account a login belongs to: the holder's own, or the account the second person is on.
 * Server-side lookups that used to read buyer_accounts by auth_user_id go through this, so both people on an account reach the same shares.
 */
export async function buyerAccountByLogin<T = Record<string, any>>(db: Db, userId: string, cols: string): Promise<T | null> {
  const { data } = await db.from("buyer_accounts").select(cols).eq("auth_user_id", userId).maybeSingle();
  if (data) return data as T;
  const { data: member } = await db.from("account_members").select("buyer_account_id").eq("auth_user_id", userId).eq("status", "active").maybeSingle();
  const accountId = (member as { buyer_account_id?: string } | null)?.buyer_account_id;
  if (!accountId) return null;
  const { data: acct } = await db.from("buyer_accounts").select(cols).eq("id", accountId).maybeSingle();
  return (acct as T | null) ?? null;
}

/**
 * Whose signature a login may give. Someone with their own login signs only as themselves; the account holder's login signs for the holder and
 * for a second member who has no login of their own. Checked on the server wherever a document is signed or acknowledged.
 */
export async function assertMayActAs(db: Db, userId: string, accountMemberId: string, accountId?: string): Promise<void> {
  const { data: m } = await db.from("account_members").select("id, buyer_account_id, auth_user_id").eq("id", accountMemberId).maybeSingle();
  const member = m as { buyer_account_id: string; auth_user_id?: string | null } | null;
  if (!member) throw new Error("Unknown Account Member");
  // A member of another account is the caller's own existing checks to refuse, with their own message.
  if (accountId && member.buyer_account_id !== accountId) return;
  if (member.auth_user_id) {
    if (member.auth_user_id !== userId) throw new Error("You can only sign for yourself.");
    return;
  }
  const { data: a } = await db.from("buyer_accounts").select("auth_user_id").eq("id", member.buyer_account_id).maybeSingle();
  if ((a as { auth_user_id?: string } | null)?.auth_user_id !== userId) throw new Error("You can only sign for yourself.");
}

/** The account holder's login for the account this login is on; the login itself for anyone else (a seller, an agent, an admin). */
export async function accountLogin(db: Db, userId: string): Promise<string> {
  const account = await buyerAccountByLogin<{ auth_user_id: string }>(db, userId, "id, auth_user_id");
  return account?.auth_user_id ?? userId;
}

export interface AccountPerson {
  authUserId: string;
  /** Where to write to them. A person without a login of their own is written to alongside the account holder. */
  emails: string[];
}

/** Every login on the account this login belongs to, the account holder first. Empty when the login isn't on a Buyer Account. */
export async function accountPeople(db: Db, userId: string | null | undefined): Promise<AccountPerson[]> {
  if (!userId) return [];
  const account = await buyerAccountByLogin<{ id: string; auth_user_id: string; email: string | null }>(db, userId, "id, auth_user_id, email");
  if (!account) return [];
  const { data } = await db.from("account_members").select("*").eq("buyer_account_id", account.id).eq("status", "active");
  const members = (data ?? []) as LoginRow[];
  const clean = (list: Array<string | null | undefined>) => list.map((e) => (e ?? "").trim()).filter(Boolean);
  return [
    { authUserId: account.auth_user_id, emails: clean([account.email, ...members.filter((m) => !signsInSeparately(m) && !m.auth_user_id).map((m) => m.email)]) },
    ...members.filter((m) => m.auth_user_id && m.auth_user_id !== account.auth_user_id).map((m) => ({ authUserId: m.auth_user_id as string, emails: clean([m.email]) })),
  ];
}

/**
 * Of these members, the ones this login may act as: someone with their own login only themselves; the account holder everyone without one.
 * Screens use it so nobody is offered a "responding as" choice for a person who signs from their own login.
 */
export async function actableMemberIds(db: Db, userId: string, accountId: string, memberIds: string[]): Promise<string[]> {
  const { data } = await db.from("account_members").select("id, auth_user_id").eq("buyer_account_id", accountId).eq("status", "active");
  const rows = (data ?? []) as Array<{ id: string; auth_user_id?: string | null }>;
  const mine = rows.find((m) => m.auth_user_id === userId);
  if (mine) return memberIds.filter((id) => id === mine.id);
  const withLogin = new Set(rows.filter((m) => m.auth_user_id).map((m) => m.id));
  return memberIds.filter((id) => !withLogin.has(id));
}
