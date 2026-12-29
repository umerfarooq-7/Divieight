/**
 * The second person on a Buyer Account (shared by the screens and the server). The account holder invites them; they sign in with a login of their own, do
 * their own steps and sign for themselves. It is one account, with one fee.
 */
import { isValidEmail, normalizeEmail } from "@/lib/account-members";

export const CO_BUYER_MESSAGES = {
  self: "Use their own email address, not yours: each person signs in with their own.",
  haveOne: "You already have a second person on your account. Remove them first to invite someone else.",
  onlyHolder: "Only the account holder can invite, remove or replace the second person.",
  notFound: "That invitation can't be found, or it has already been used.",
  wrongEmail: "This invitation was sent to a different email address. Sign up with the address it was sent to.",
  hasAccount: "That email already has a Buyer Account of its own. Use a different email address for them.",
  tooSoon: "An invitation was sent a moment ago. Wait a minute before sending it again.",
} as const;

export function checkInviteInput(input: { name: string; email: string }): { name: string; email: string } {
  const name = input.name.trim();
  if (name.length < 2) throw new Error("Enter their full name.");
  if (name.length > 100) throw new Error("Their name must be under 100 characters.");
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) throw new Error("Enter a valid email address.");
  return { name, email };
}

/** The link in an invitation email: it opens a sign-up with the address filled in. */
export const inviteLink = (token: string) => `/buyer/join?token=${encodeURIComponent(token)}`;

const TOKEN_KEY = "divieight.co_buyer_token";

/** The invitation token survives the email-confirmation round trip, so the invitation is claimed on first sign-in. */
export function rememberInviteToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage blocked: the join page claims it directly */
  }
}

export function takeInviteToken(): string | null {
  try {
    const t = localStorage.getItem(TOKEN_KEY);
    if (t) localStorage.removeItem(TOKEN_KEY);
    return t;
  } catch {
    return null;
  }
}
