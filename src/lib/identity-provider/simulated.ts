/**
 * The simulated provider for all three checks: the default until a real one is chosen. Everything passes, except for these QA hooks:
 *  - (tests only) an ID photo whose stored path contains "id-scan-fail" or "id-scan-inconclusive";
 *  - a selfie whose file name contains "liveness-fail" or "liveness-inconclusive", or the admin test switch
 *    (platform_settings key "liveness_simulation"). The file name wins over the switch;
 *  - a person whose name contains "Sanctions Test" is a possible match.
 */
import type { ForcedLivenessOutcome, IdDocument, IdScanProvider, IdScanResult, LivenessResult, LivenessSelfie, LivenessStatus, ScreeningProvider, ScreeningResult, ScreeningSubject, SelfieProvider } from "./types";

export const SIMULATED = "simulated";

const reference = () => `sim-${crypto.randomUUID()}`;

export class SimulatedIdScan implements IdScanProvider {
  readonly provider = SIMULATED;
  async scan(doc: IdDocument): Promise<IdScanResult> {
    const path = doc.storagePath.toLowerCase();
    if (path.includes("id-scan-fail")) return { status: "failed", reason_code: "document_not_accepted", reference: reference() };
    if (path.includes("id-scan-inconclusive")) return { status: "inconclusive", reason_code: "document_unreadable", reference: reference() };
    return { status: "passed", reason_code: null, reference: reference() };
  }
}

export const MAGIC_FILENAMES: Record<string, Exclude<LivenessStatus, "pending">> = {
  "liveness-fail": "failed",
  "liveness-inconclusive": "inconclusive",
  "liveness-pass": "passed",
};

const REASONS: Record<Exclude<LivenessStatus, "pending">, string | null> = {
  passed: null,
  failed: "face_mismatch",
  inconclusive: "low_quality_capture",
};

export class SimulatedSelfie implements SelfieProvider {
  readonly provider = SIMULATED;
  constructor(private readonly opts: { forced?: ForcedLivenessOutcome } = {}) {}
  async check(selfie: LivenessSelfie, idDocumentRef: string): Promise<LivenessResult> {
    if (!selfie.storagePath) return { status: "inconclusive", reason_code: "no_selfie" };
    if (!idDocumentRef) return { status: "inconclusive", reason_code: "no_id_document" };
    const name = selfie.fileName.toLowerCase();
    const magic = Object.entries(MAGIC_FILENAMES).find(([k]) => name.includes(k))?.[1];
    const status = magic ?? this.opts.forced ?? "passed";
    return { status, reason_code: REASONS[status], reference: reference() };
  }
}

export class SimulatedScreening implements ScreeningProvider {
  readonly provider = SIMULATED;
  async screen(subject: ScreeningSubject): Promise<ScreeningResult> {
    if (/sanctions test/i.test(subject.fullName)) return { status: "possible_match", listName: "OFAC SDN (simulated)", matchedName: subject.fullName.toUpperCase(), reference: reference() };
    return { status: "clear", listName: null, matchedName: null, reference: reference() };
  }
}
