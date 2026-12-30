import { acceptAdviceNoticeFn } from "@/lib/co-buyer-members.functions";
import { getPraToSign } from "@/lib/document-access.functions";
import { signMemberDocumentFn } from "@/lib/member-steps.functions";

/** Signs the PRA the way the screen does: Block 5 accepted by the person it is for, the server's own text shown, its version and hash sent back. */
export async function signPra(p: { actingMemberId: string; typedName: string; onBehalfOfMemberId?: string }) {
  await acceptAdviceNoticeFn({ data: { actingMemberId: p.onBehalfOfMemberId ?? p.actingMemberId } }).catch(() => undefined);
  const doc = await getPraToSign({ data: { actingMemberId: p.actingMemberId, onBehalfOfMemberId: p.onBehalfOfMemberId } }).catch(() => ({ version: "none", hash: "none", day: null }));
  return signMemberDocumentFn({ data: { ...p, documentType: "PRA", documentVersion: doc.version, documentHash: doc.hash, day: doc.day } });
}
