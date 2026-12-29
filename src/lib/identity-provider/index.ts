/**
 * The one switch for identity checks. The rest of the app calls the three functions here and nothing else: scanIdDocument, checkSelfie and screenPerson.
 *
 * Which provider does each check is a server setting, one per check, so they can be changed one at a time. Unset means "simulated".
 *   IDENTITY_ID_SCAN_PROVIDER     the ID scan
 *   IDENTITY_SELFIE_PROVIDER      the selfie check
 *   IDENTITY_SCREENING_PROVIDER   sanctions, politically-exposed-person and law-enforcement screening
 * Settings and keys are read on the server only; none has a VITE_ name, so none reaches the browser.
 *
 * A provider that fails, isn't set up, or isn't known answers "error". It is never a pass and never clear.
 */
import { PLAID_READY, PlaidIdScan, PlaidScreening, PlaidSelfie } from "./plaid";
import { SIMULATED, SimulatedIdScan, SimulatedScreening, SimulatedSelfie } from "./simulated";
import { IdentityProviderNotConfiguredError, type ForcedLivenessOutcome, type IdDocument, type IdentityCheck, type IdScanResult, type LivenessResult, type LivenessSelfie, type ProviderFor, type ScreeningResult, type ScreeningSubject } from "./types";

type Env = Record<string, string | undefined>;

export const IDENTITY_CHECKS: ReadonlyArray<{ check: IdentityCheck; setting: string; label: string }> = [
  { check: "id_scan", setting: "IDENTITY_ID_SCAN_PROVIDER", label: "ID scan" },
  { check: "selfie", setting: "IDENTITY_SELFIE_PROVIDER", label: "liveness" },
  { check: "screening", setting: "IDENTITY_SCREENING_PROVIDER", label: "sanctions" },
];

interface MakeOptions {
  forced?: ForcedLivenessOutcome;
}

const PROVIDERS: Record<string, { [C in IdentityCheck]: (o: MakeOptions) => ProviderFor[C] }> = {
  simulated: { id_scan: () => new SimulatedIdScan(), selfie: (o) => new SimulatedSelfie({ forced: o.forced ?? null }), screening: () => new SimulatedScreening() },
  plaid: { id_scan: () => new PlaidIdScan(), selfie: () => new PlaidSelfie(), screening: () => new PlaidScreening() },
};

export type IdentityProviders = Record<IdentityCheck, string>;

/** The provider chosen for each check. */
export function identityProviders(env: Env = process.env): IdentityProviders {
  const out = {} as IdentityProviders;
  for (const { check, setting } of IDENTITY_CHECKS) out[check] = env[setting]?.trim().toLowerCase() || SIMULATED;
  return out;
}

/** Whether a real check can happen: "simulated" and a provider that isn't set up both can't. */
export function providerState(check: IdentityCheck, provider: string): "simulated" | "not_configured" | "ready" {
  if (provider === SIMULATED) return "simulated";
  if (provider === "plaid") return PLAID_READY.includes(check) ? "ready" : "not_configured";
  return "not_configured";
}

/** Tests may put a stand-in behind one check without touching the others. */
const overrides: { [C in IdentityCheck]?: ProviderFor[C] } = {};
export function setIdentityProviderForTesting<C extends IdentityCheck>(check: C, provider: ProviderFor[C] | null) {
  if (provider) (overrides as Record<string, unknown>)[check] = provider;
  else delete overrides[check];
}

function providerOf<C extends IdentityCheck>(check: C, o: MakeOptions = {}): { name: string; get: () => ProviderFor[C] } {
  const override = overrides[check] as ProviderFor[C] | undefined;
  if (override) return { name: override.provider, get: () => override };
  const name = identityProviders()[check];
  return {
    name,
    get: () => {
      const make = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : undefined;
      if (!make) throw new IdentityProviderNotConfiguredError(`"${name}" isn't a provider this app knows.`);
      return make[check](o) as ProviderFor[C];
    },
  };
}

/** What is saved with every result: who answered, their reference, and when. */
export interface Answered {
  provider: string;
  reference: string | null;
  checkedAt: string;
}
export interface NoAnswer {
  status: "error";
  reason_code: "provider_error" | "provider_not_configured";
}

async function ask<C extends IdentityCheck, R extends { reference?: string | null }>(check: C, o: MakeOptions, run: (p: ProviderFor[C]) => Promise<R>): Promise<(R | NoAnswer) & Answered> {
  const p = providerOf(check, o);
  try {
    const r = await run(p.get());
    return { ...r, provider: p.name, reference: r.reference ? String(r.reference).slice(0, 200) : null, checkedAt: new Date().toISOString() };
  } catch (e) {
    const notConfigured = e instanceof IdentityProviderNotConfiguredError;
    // For the server log: which check, and why. No name, date of birth or document goes in it.
    console.error(`[identity-provider] ${check} (${p.name}): ${notConfigured ? e.message : "the provider did not answer"}`);
    return { status: "error", reason_code: notConfigured ? "provider_not_configured" : "provider_error", provider: p.name, reference: null, checkedAt: new Date().toISOString() };
  }
}

export const scanIdDocument = (doc: IdDocument) => ask<"id_scan", IdScanResult>("id_scan", {}, (p) => p.scan(doc));

export const checkSelfie = (selfie: LivenessSelfie, idDocumentRef: string, o: MakeOptions = {}) => ask<"selfie", LivenessResult>("selfie", o, (p) => p.check(selfie, idDocumentRef));

/** Only "clear" and "possible_match" are answers. Anything else a provider returns counts as no answer. */
export const screenPerson = (subject: ScreeningSubject) =>
  ask<"screening", ScreeningResult>("screening", {}, async (p) => {
    const r = await p.screen(subject);
    if (r.status !== "clear" && r.status !== "possible_match") throw new Error("Unexpected answer");
    return r;
  });

export { IdentityProviderNotConfiguredError } from "./types";
export type { ForcedLivenessOutcome, IdentityCheck, LivenessResult, LivenessSelfie, LivenessStatus, ScreeningSubject } from "./types";
