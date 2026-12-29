import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old address: everyone on a Buyer Account uses the same dashboard. */
export const Route = createFileRoute("/buyer/co/dashboard")({
  beforeLoad: () => {
    throw redirect({ to: "/buyer/dashboard", replace: true });
  },
});
