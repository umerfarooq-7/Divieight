import { holdHarmlessRecital, partThreeCoOwnerNotice } from "@/constants/eligibilityCopy";

/**
 * The Hold Harmless ("Common Sense" Legal Wall). The text is the client's recital, then the Part Three
 * co-owner paragraph, verbatim, because every buyer-signed document that carries the Hold Harmless
 * carries that paragraph. Each Account Member signs it individually.
 *
 * Every version ever signed is kept below, so an earlier signature always opens the text it was made on.
 * To change the text: add hh-v3 at the end of HOLD_HARMLESS_TEXTS and write version 2 out in full where it stands,
 * so that it no longer follows the constants. Never edit a version that has been signed: tests pin their hashes.
 */
const HOLD_HARMLESS_TEXTS = [
  { version: "hh-v1", text: "I acknowledge that while the platform vets all members, I remain responsible for my final property decisions." },
  { version: "hh-v2", text: `${holdHarmlessRecital}\n\n${partThreeCoOwnerNotice}` },
] as const;

/** The hash stored with a signature: of the version and the text together, the same since the first signature. */
export function holdHarmlessHash(version: string, body: string): string {
  const text = `${version}::${body}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export interface HoldHarmlessVersion {
  version: string;
  text: string;
  hash: string;
}

export const HOLD_HARMLESS_VERSIONS: HoldHarmlessVersion[] = HOLD_HARMLESS_TEXTS.map((t) => ({ ...t, hash: holdHarmlessHash(t.version, t.text) }));

/** The one people read and sign now. */
export const CURRENT_HOLD_HARMLESS = HOLD_HARMLESS_VERSIONS.at(-1)!;
export const HOLD_HARMLESS_VERSION = CURRENT_HOLD_HARMLESS.version;
export const holdHarmlessDocumentText = CURRENT_HOLD_HARMLESS.text;

export const HOLD_HARMLESS_CHANGED_MESSAGE = "The Hold Harmless was updated. Reload the page and read it again before you sign.";
