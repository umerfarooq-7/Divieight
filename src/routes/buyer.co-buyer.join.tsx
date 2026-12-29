import { createFileRoute, redirect } from "@tanstack/react-router";

/** Invitations sent before the address changed keep working. */
export const Route = createFileRoute("/buyer/co-buyer/join")({
  validateSearch: (search: Record<string, unknown>): { token?: string } => ({
    token: typeof search.token === "string" ? search.token : undefined,
  }),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/buyer/join", search, replace: true });
  },
});
