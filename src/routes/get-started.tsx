import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, Briefcase, Building2, Home, KeyRound } from "lucide-react";

type Mode = "signin" | "signup";

export const Route = createFileRoute("/get-started")({
  validateSearch: (search: Record<string, unknown>): { mode: Mode } => ({ mode: search.mode === "signin" ? "signin" : "signup" }),
  head: () => ({
    meta: [
      { title: "Get started — divieight" },
      { name: "description", content: "Tell us who you are: a buyer, a seller, an agent or a Broker of Record. We take you to the right sign in or sign up." },
      { property: "og:title", content: "Get started — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GetStartedPage,
});

/** Who the visitor is, and where that kind of account signs in and signs up. */
const ROLES = [
  { key: "buyer", icon: Home, title: "I'm a buyer", body: "Browse vetted homes and reserve a 1/8th share of one you will actually use.", signin: "/buyer/login", signup: "/buyer/register" },
  { key: "seller", icon: KeyRound, title: "I'm a seller", body: "List your home in eight shares. Sell all of them, or keep some and stay a co-owner.", signin: "/login", signup: "/register" },
  { key: "agent", icon: Briefcase, title: "I'm an agent", body: "A licensed real estate agent representing buyers or sellers in share transactions.", signin: "/agent/login", signup: "/agent/register" },
  { key: "broker", icon: Building2, title: "I'm a broker", body: "A Broker of Record who supervises licensed agents and receives commission at closing.", signin: "/broker/login", signup: "/broker/register" },
] as const;

function GetStartedPage() {
  const { mode } = Route.useSearch();
  const signin = mode === "signin";
  return (
    <div className="bg-sand">
      <div className="mx-auto max-w-5xl px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <p className="luxe-eyebrow luxe-eyebrow-center">{signin ? "Welcome back" : "Welcome to divieight"}</p>
          <h1 className="luxe-title mt-5 text-4xl text-foreground sm:text-5xl">Who are you?</h1>
          <p className="mt-4 text-base text-muted-foreground">
            {signin ? "Choose your account type and we will take you to your sign in." : "Choose how you will use divieight and we will set up the right account."}
          </p>

          <div className="mx-auto mt-8 grid w-fit grid-cols-2 rounded-full border border-border bg-card p-1 text-sm font-medium shadow-sm">
            {(["signin", "signup"] as const).map((m) => (
              <Link
                key={m}
                to="/get-started"
                search={{ mode: m }}
                replace
                aria-current={m === mode ? "page" : undefined}
                className={`rounded-full px-5 py-2 text-center transition-colors ${m === mode ? "bg-ink text-ink-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {m === "signin" ? "Sign in" : "Create account"}
              </Link>
            ))}
          </div>
        </div>

        <div className="mt-12 grid gap-6 sm:grid-cols-2">
          {ROLES.map(({ key, icon: Icon, title, body, signin: inPath, signup: upPath }) => (
            <Link key={key} to={signin ? inPath : upPath} className="luxe-card group flex items-start gap-5 p-7">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ink text-gold">
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="luxe-title block text-2xl text-foreground">{title}</span>
                <span className="mt-2 block text-sm leading-relaxed text-muted-foreground">{body}</span>
                <span className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-accent">
                  {signin ? "Sign in" : "Create account"}
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                </span>
              </span>
            </Link>
          ))}
        </div>

        <p className="mt-10 text-center text-xs text-muted-foreground">
          <Link to="/" className="hover:text-foreground">
            ← Back to home
          </Link>
        </p>
      </div>
    </div>
  );
}
