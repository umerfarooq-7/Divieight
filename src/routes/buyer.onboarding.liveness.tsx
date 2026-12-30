import { createFileRoute } from "@tanstack/react-router";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { LivenessForMember } from "@/components/LivenessForMember";

export const Route = createFileRoute("/buyer/onboarding/liveness")({
  head: () => ({
    meta: [
      { title: "Liveness check — divieight" },
      { name: "description", content: "Take a selfie so divieight can confirm a real person is present and that the ID document is theirs." },
    ],
  }),
  component: LivenessScreen,
});

function LivenessScreen() {
  return (
    <ActingMemberGate step="Step 1 · Liveness" journey>
      {({ member, switchPerson }) => <LivenessForMember key={member.id} actingMemberId={member.id} memberName={member.fullName ?? ""} isPrimary={member.role === "primary"} onSwitch={switchPerson} />}
    </ActingMemberGate>
  );
}
