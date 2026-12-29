/**
 * The three identity checks, and what a provider has to answer for each. Types only, so any screen may import them.
 *
 *   id_scan    is this ID document readable and genuine?
 *   selfie     is a real person present, and is the ID document theirs?
 *   screening  is this person on a sanctions, politically-exposed-person or law-enforcement list?
 */

export type IdentityCheck = "id_scan" | "selfie" | "screening";

export interface IdDocument {
  /** Storage path of the ID photo (bucket identity-documents). */
  storagePath: string;
}

export interface IdScanResult {
  status: "passed" | "failed" | "inconclusive";
  reason_code: string | null;
  reference?: string | null;
}

export type LivenessStatus = "passed" | "failed" | "inconclusive" | "pending";

/** The selfie the member took or uploaded, as stored by the platform. */
export interface LivenessSelfie {
  /** Storage path of the selfie (bucket liveness-selfies). */
  storagePath: string;
  /** The file's original name, as the member's browser gave it. */
  fileName: string;
  contentType: string | null;
}

export interface LivenessResult {
  status: LivenessStatus;
  /** Why it didn't pass, in the provider's normalized vocabulary. Null when it passed. */
  reason_code: string | null;
  reference?: string | null;
}

/** A QA test switch outcome (null = no override). Only the simulated provider honours it. */
export type ForcedLivenessOutcome = Exclude<LivenessStatus, "pending"> | null;

export interface ScreeningSubject {
  fullName: string;
  dateOfBirth: string | null;
  idDocumentRef: string | null;
}

/** A provider never confirms a match on its own: only the identity question, answered by divieight against the documents already held, does. */
export interface ScreeningResult {
  status: "clear" | "possible_match";
  /** The list entry it may match, when it does. */
  listName: string | null;
  matchedName: string | null;
  reference?: string | null;
}

export interface IdScanProvider {
  readonly provider: string;
  scan(doc: IdDocument): Promise<IdScanResult>;
}
export interface SelfieProvider {
  readonly provider: string;
  check(selfie: LivenessSelfie, idDocumentRef: string): Promise<LivenessResult>;
}
export interface ScreeningProvider {
  readonly provider: string;
  screen(subject: ScreeningSubject): Promise<ScreeningResult>;
}

export interface ProviderFor {
  id_scan: IdScanProvider;
  selfie: SelfieProvider;
  screening: ScreeningProvider;
}

/** Raised by a provider that is chosen in the settings but isn't set up. */
export class IdentityProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityProviderNotConfiguredError";
  }
}
