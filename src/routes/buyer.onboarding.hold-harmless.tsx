import { createFileRoute } from "@tanstack/react-router";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { HoldHarmlessForMember } from "@/components/HoldHarmlessForMember";

const DESCRIPTION = "The last step before the Golden Ticket: each Account Member signs their own Hold Harmless.";

export const Route = createFileRoute("/buyer/onboarding/hold-harmless")({
  head: () => ({
    meta: [
      { title: "Hold Harmless — divieight" },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "Hold Harmless — divieight" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: HoldHarmlessPage,
});

/** Signed by each member, after the account's bank check. The server refuses the signature before that. */
function HoldHarmlessPage() {
  return (
    <ActingMemberGate step="Step 8 · Hold Harmless" journey>
      {({ member }) => <HoldHarmlessForMember key={member.id} member={member} />}
    </ActingMemberGate>
  );
}
