/**
 * The one place that asks a bank whether an account holds enough. A provider answers yes or no with its reference: the amounts stay inside it and are never
 * returned, saved or logged.
 *
 * Only the simulated provider exists, like the bank link itself (src/lib/liquidity.ts). Real Plaid goes behind this same interface.
 * For testing by hand: BANK_CHECK_SIMULATE=no, reconnect or unavailable. It is ignored in production.
 */
import { combinedAvailable, sandboxBalanceFor } from "@/lib/liquidity";

export interface BankCheckQuestion {
  /** The account's bank links. Every one counts, whoever made it. */
  links: Array<{ id: string; institution: string }>;
  /** What the account must hold. Null when it has no budget yet: the answer is no. */
  needed: number | null;
  /** The account's budget: only the simulated bank uses it. */
  budget: number | null;
}
/** "reconnect": there is no link, or it no longer works. A provider that is down throws. */
export type BankCheckAnswer = { result: "yes" | "no"; reference: string } | { result: "reconnect" };
export interface BankCheckProvider {
  readonly name: string;
  check(q: BankCheckQuestion): Promise<BankCheckAnswer>;
}

class SimulatedBank implements BankCheckProvider {
  readonly name = "simulated";
  async check(q: BankCheckQuestion): Promise<BankCheckAnswer> {
    const forced = process.env["VERCEL_ENV"] === "production" ? undefined : process.env["BANK_CHECK_SIMULATE"];
    if (forced === "unavailable") throw new Error("simulated outage");
    if (!q.links.length || forced === "reconnect") return { result: "reconnect" };
    const enough = q.needed !== null && q.needed > 0 && combinedAvailable(q.links.map(() => ({ balances: sandboxBalanceFor(q.budget) }))) >= q.needed;
    return { result: forced === "no" || !enough ? "no" : "yes", reference: `sim_${crypto.randomUUID()}` };
  }
}

let override: BankCheckProvider | null = null;
export function setBankCheckProviderForTesting(provider: BankCheckProvider | null) {
  override = provider;
}
export const bankCheckProvider = (): BankCheckProvider => override ?? new SimulatedBank();
