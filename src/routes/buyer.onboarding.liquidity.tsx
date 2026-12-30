import { createFileRoute } from "@tanstack/react-router";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { LiquidityForMember } from "@/components/LiquidityForMember";

export const Route = createFileRoute("/buyer/onboarding/liquidity")({
  head: () => ({
    meta: [
      { title: "Liquidity verification — divieight" },
      {
        name: "description",
        content:
          "Securely link your financial accounts to verify liquidity before your Golden Ticket is issued.",
      },
      { property: "og:title", content: "Liquidity verification — divieight" },
      {
        property: "og:description",
        content: "Link your accounts via Plaid or upload proof of funds to verify liquidity.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: LiquidityGatePage,
});

/** Block 1 is given by each member (through the picker); the Plaid link is the account's. */
function LiquidityGatePage() {
  return (
    <ActingMemberGate step="Step 7 · Liquidity" journey>
      {({ member, switchPerson }) => <LiquidityForMember key={member.id} actingMemberId={member.id} holdHarmlessSigned={member.checklist.some((c) => c.key === "hold_harmless" && c.done)} onSwitch={switchPerson} />}
    </ActingMemberGate>
  );
}
