import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db";
import { inviteLink } from "@/lib/co-buyer-members";
import type { MemberSteps } from "@/lib/account-rollup";
import type { GoldenTicketOutcome } from "@/lib/golden-ticket.server";

const signOut = vi.fn(async () => ({}));
let membership: { id: string } | null = null;
vi.mock("@/integrations/supabase/client", () => {
  const q: Record<string, unknown> = {};
  Object.assign(q, { select: () => q, eq: () => q, maybeSingle: async () => ({ data: membership, error: null }) });
  return { supabase: { from: () => q, auth: { signOut } } };
});
vi.mock("@/lib/buyer", async (o) => ({ ...(await o<typeof import("@/lib/buyer")>()), getBuyerAccount: vi.fn(async () => null) }));

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));

describe("the second person's screens", () => {
  it("no screen, message or email says co-buyer", () => {
    const hits = files("src")
      .filter((f) => !f.endsWith("routeTree.gen.ts"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split(/\r?\n/)
          // The old address and the file names stay; everything else a person could read must not.
          .map((l) => l.replace(/\/buyer\/co-buyer\/join/g, "").replace(/(?:@|src)\/lib\/co-buyer-members[\w.]*/g, "").replace(/co-buyer-members\.sql/g, ""))
          .filter((l) => /co-buyer|co buyer/i.test(l))
          .map((l) => `${f}: ${l.trim()}`),
      );
    expect(hits).toEqual([]);
  });

  it("an invitation opens the new address, and the old address passes its token on", async () => {
    expect(inviteLink("a b")).toBe("/buyer/join?token=a%20b");
    const { Route } = await import("@/routes/buyer.co-buyer.join");
    const o = Route.options as unknown as { validateSearch: (s: unknown) => unknown; beforeLoad: (c: { search: unknown }) => void };
    const search = o.validateSearch({ token: "tok" });
    let thrown: any;
    try {
      o.beforeLoad({ search });
    } catch (e) {
      thrown = e;
    }
    expect(thrown.options).toMatchObject({ to: "/buyer/join", search: { token: "tok" } });
  });

  it("the old portal opens the buyer dashboard", async () => {
    const { Route } = await import("@/routes/buyer.co.dashboard");
    let thrown: any;
    try {
      (Route.options as unknown as { beforeLoad: () => void }).beforeLoad();
    } catch (e) {
      thrown = e;
    }
    expect(thrown.options).toMatchObject({ to: "/buyer/dashboard" });
  });
});

describe("where the second person's sign-in goes", () => {
  const user = { id: "u-second", user_metadata: { account_type: "co_buyer" } } as never;
  beforeEach(() => signOut.mockClear());

  it("to the buyer dashboard once they have joined", async () => {
    membership = { id: "m2" };
    const { resolveSignIn } = await import("@/lib/account-routing");
    expect(await resolveSignIn(user, null)).toEqual({ to: "/buyer/dashboard" });
  });

  it("to a clear message, not a loop, when they are on no account", async () => {
    membership = null;
    const { resolveSignIn } = await import("@/lib/account-routing");
    const r = await resolveSignIn(user, null);
    expect(r.to).toBeUndefined();
    expect(r.error).toMatch(/isn't on a Buyer Account/);
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("the Golden Ticket page for two logins", () => {
  const step = (memberId: string, name: string, over: Partial<MemberSteps> = {}): MemberSteps => ({ memberId, name, role: "member", idScan: true, liveness: true, standardRead: true, declaration: true, block1: true, block2: true, holdHarmless: true, w9: true, pra: true, result: "eligible", ...over });
  function seed() {
    const db = new FakeDb();
    db.table("buyer_accounts").push({ id: "a1", auth_user_id: "u-holder", email: "h@example.com", liquidity_verified: true, liquidity_status: "verified" });
    db.table("account_members").push(
      { id: "m1", buyer_account_id: "a1", role: "primary", status: "active", full_name: "Holly" },
      { id: "m2", buyer_account_id: "a1", role: "member", status: "active", full_name: "Casey", auth_user_id: "u-second" },
    );
    return db;
  }

  it("each person sees their own steps, and the other only as done or not done", async () => {
    const { ticketOutcomeForLogin } = await import("@/lib/golden-ticket.server");
    const db = seed();
    const outcome: GoldenTicketOutcome = { issued: false, eligible: false, missing: ["An Account Member's application is held until the disclosed charge is resolved"], issuedNow: false, issuedAt: null, members: [step("m1", "Holly"), step("m2", "Casey", { result: "held", w9: false })] };
    const holder = await ticketOutcomeForLogin(db as never, "u-holder", outcome);
    expect(holder.members.map((m) => m.memberId)).toEqual(["m1"]);
    expect(holder.others).toEqual([{ name: "Casey", done: false }]);
    expect(holder.missing).toEqual(["Waiting for Casey to finish"]);
    expect(JSON.stringify(holder)).not.toMatch(/held/i);
    const second = await ticketOutcomeForLogin(db as never, "u-second", outcome);
    expect(second.members.map((m) => m.memberId)).toEqual(["m2"]);
    expect(second.others).toEqual([{ name: "Holly", done: true }]);
    expect(second.missing.join()).toMatch(/held/);
    // An issued ticket gives nothing away either.
    expect(JSON.stringify(await ticketOutcomeForLogin(db as never, "u-holder", { ...outcome, issued: true }))).not.toMatch(/held/i);
  });
});
