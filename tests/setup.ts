/**
 * Global test wiring: server functions run their real handler code against the
 * in-memory FakeDb, as whichever user `harness.userId` names.
 */
import { vi, beforeEach } from "vitest";
import { setBankCheckProviderForTesting } from "@/lib/bank-check-provider";
import { FakeDb } from "./fake-db";

export const harness = {
  db: new FakeDb(),
  userId: "",
  ip: "203.0.113.7",
};

beforeEach(() => {
  harness.db = new FakeDb();
  harness.userId = "";
  // Every bank says yes unless a test asks otherwise (tests/bank-check.test.ts).
  setBankCheckProviderForTesting({ name: "test", check: async () => ({ result: "yes", reference: "test" }) });
  delete process.env.RESEND_API_KEY; // never send real email from tests
  for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "SMTP_SECURE"]) delete process.env[k];
});

vi.mock("@tanstack/react-start", () => {
  const useServerFn = <T>(fn: T) => fn;
  const build = () => {
    let validator: (d: any) => any = (d) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (fn: (d: any) => any) => ((validator = fn), b),
      handler: (h: (a: any) => any) => async (arg?: { data?: any }) =>
        h({
          data: validator(arg?.data),
          context: {
            userId: harness.userId,
            claims: { sub: harness.userId },
            supabase: harness.db,
          },
        }),
    };
    return b;
  };
  return {
    useServerFn,
    createServerFn: () => build(),
    createMiddleware: () => ({ server: () => ({}) }),
  };
});

vi.mock("@tanstack/react-start/server", () => ({
  getRequestIP: () => harness.ip,
  getRequest: () => new Request("http://test.local"),
  setResponseStatus: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

vi.mock("@/integrations/supabase/admin.server", () => ({
  get supabaseAdmin() {
    return harness.db;
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return harness.db;
  },
}));
