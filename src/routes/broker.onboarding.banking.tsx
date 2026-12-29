import { createFileRoute, redirect } from "@tanstack/react-router";

/** The old address of this step, from when it also asked for bank details. Saved links and open pages go on to the tax form. */
export const Route = createFileRoute("/broker/onboarding/banking")({
  beforeLoad: () => {
    throw redirect({ to: "/broker/onboarding/tax-form", replace: true });
  },
});
