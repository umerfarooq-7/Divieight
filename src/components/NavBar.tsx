import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { UserCircle2, LogOut, LayoutDashboard, KeyRound, ChevronDown, Settings, Menu, ArrowRight } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/use-auth";
import { useAdmin } from "@/lib/admin";
import { getBuyerAccount } from "@/lib/buyer";
import { getAgentProfile } from "@/lib/agent";
import { getBrokerProfile } from "@/lib/broker";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { NotificationsBell } from "./NotificationsBell";
import { useServerFn } from "@tanstack/react-start";
import { getMyOwnership } from "@/lib/ownership.functions";
import { getOwnerNavState } from "@/lib/owner.functions";

const NAV_LINK =
  "relative whitespace-nowrap py-2 text-[13px] font-medium tracking-wide text-muted-foreground transition-colors hover:text-foreground after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-left after:scale-x-0 after:bg-gold after:transition-transform after:duration-300 hover:after:scale-x-100";
const NAV_LINK_ACTIVE = "!text-foreground after:!scale-x-100";

export function NavBar() {
  const { user, loading } = useAuth();
  const { isAdmin } = useAdmin();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [portal, setPortal] = useState<"buyer" | "seller" | "agent" | "broker" | "cobuyer" | null>(null);
  const [isCoOwner, setIsCoOwner] = useState(false);
  const loadOwnership = useServerFn(getMyOwnership);
  const [isOwner, setIsOwner] = useState(false);
  const loadOwnerNav = useServerFn(getOwnerNavState);

  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setIsOwner(false);
      return;
    }
    loadOwnerNav()
      .then((o) => !cancelled && setIsOwner(o.isOwner))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user, loadOwnerNav]);

  useEffect(() => {
    let cancelled = false;
    if (portal !== "buyer") {
      setIsCoOwner(false);
      return;
    }
    loadOwnership()
      .then((o) => !cancelled && setIsCoOwner(o.isCoOwner))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [portal, loadOwnership]);

  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setPortal(null);
      return;
    }

    const metadataRole = user.user_metadata?.account_type;
    if (pathname.startsWith("/agent") || metadataRole === "agent") {
      setPortal("agent");
      return;
    }
    if (metadataRole === "broker") {
      setPortal("broker");
      return;
    }
    if (metadataRole === "co_buyer") {
      setPortal("cobuyer");
      return;
    }
    if (metadataRole === "buyer") {
      setPortal("buyer");
      return;
    }

    Promise.all([
      getBuyerAccount(user.id),
      getAgentProfile(user.id),
      getBrokerProfile(user.id),
      // A co-buyer has no buyer account of their own: they are a limited member of someone else's.
      (supabase as any).from("account_members").select("id").eq("auth_user_id", user.id).eq("status", "active").maybeSingle(),
    ]).then(
      ([buyer, agent, broker, asMember]) => {
        if (cancelled) return;
        setPortal(
          agent
            ? "agent"
            : broker
              ? "broker"
              : buyer
              ? "buyer"
              : asMember?.data
                ? "cobuyer"
                : metadataRole === "seller"
                  ? "seller"
                  : null,
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pathname, user]);

  async function onSignOut() {
    await supabase.auth.signOut();
    toast.success("Signed out");
    navigate({ to: "/" });
  }

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border/60 bg-background/85 shadow-[0_1px_0_0_color-mix(in_oklab,var(--gold)_35%,transparent)] backdrop-blur-xl">
      <div className="mx-auto flex h-[4.5rem] max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link to="/" className="mr-6 flex shrink-0 items-center">
          <img
            src="/divieight-logo.png"
            alt="divieight — independent co-ownership"
            className="h-9 w-auto"
          />
        </Link>

        <nav className="hidden items-center gap-8 md:flex">
          <Link to="/properties" className={NAV_LINK} activeProps={{ className: NAV_LINK_ACTIVE }}>
            Properties
          </Link>
          <Link to="/library" className={NAV_LINK} activeProps={{ className: NAV_LINK_ACTIVE }}>
            Library
          </Link>
          {portal === "buyer" ? (
            <Link to="/resale" className={NAV_LINK} activeProps={{ className: NAV_LINK_ACTIVE }}>
              Resale
            </Link>
          ) : null}
          <Link to="/support" className={NAV_LINK} activeProps={{ className: NAV_LINK_ACTIVE }}>
            Support
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center gap-1 whitespace-nowrap py-2 text-[13px] font-medium tracking-wide text-muted-foreground outline-none transition-colors hover:text-foreground">
              More <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {portal === "buyer" ? (
                <DropdownMenuItem asChild>
                  <Link to="/buyer/eligibility-standard">Participant Eligibility Standard</Link>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem asChild>
                <Link to="/about">About</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/terms">Terms</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/contact">Contact</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>


        <div className="flex items-center gap-3">
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Menu" className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card text-foreground outline-none transition-colors hover:bg-secondary md:hidden">
              <Menu className="h-5 w-5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[220px]">
              <DropdownMenuItem asChild>
                <Link to="/properties">Properties</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/library">Library</Link>
              </DropdownMenuItem>
              {portal === "buyer" ? (
                <DropdownMenuItem asChild>
                  <Link to="/resale">Resale</Link>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem asChild>
                <Link to="/support">Support</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/about">About</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/contact">Contact</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/terms">Terms</Link>
              </DropdownMenuItem>
              {!loading && !user ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link to="/get-started" search={{ mode: "signin" }}>Sign in</Link>
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          {loading ? null : user ? (
            <>
              {!isAdmin && <NotificationsBell />}
              {isAdmin ? (
                <Link
                  to="/admin"
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-ink px-5 py-2 text-sm font-semibold text-ink-foreground shadow-sm transition-colors hover:bg-accent"
                >
                  <LayoutDashboard className="h-4 w-4" />
                  Admin console
                </Link>
              ) : (
                portal !== null && (
                  <Link
                    to={
                      portal === "agent"
                        ? "/agent/dashboard"
                        : portal === "broker"
                          ? "/broker/dashboard"
                          : portal === "cobuyer"
                          ? "/buyer/co/dashboard"
                          : portal === "buyer"
                            ? "/buyer/dashboard"
                            : "/dashboard"
                    }
                    className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-ink px-5 py-2 text-sm font-semibold text-ink-foreground shadow-sm transition-colors hover:bg-accent"
                  >
                    <LayoutDashboard className="h-4 w-4" />
                    {portal === "agent"
                      ? "Professional Portal"
                      : portal === "broker"
                        ? "Broker dashboard"
                        : portal === "cobuyer"
                        ? "Co-buyer dashboard"
                        : portal === "buyer"
                        ? isCoOwner
                          ? "Co-owner dashboard"
                          : "Buyer dashboard"
                        : "Seller dashboard"}
                  </Link>
                )
              )}
              {isOwner && !isAdmin ? (
                <Link
                  to="/owner"
                  aria-label="Owner"
                  className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition-colors hover:bg-secondary"
                >
                  <KeyRound className="h-4 w-4 text-muted-foreground" />
                  <span className="hidden sm:inline">Owner</span>
                </Link>
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label="Account"
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm text-foreground shadow-sm outline-none transition-colors hover:bg-secondary"
                >
                  <UserCircle2 className="h-4 w-4 text-muted-foreground" />
                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[220px]">
                  <p className="max-w-[260px] truncate px-2 py-1.5 text-xs text-muted-foreground">{user.email}</p>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link to="/account/settings">
                      <Settings className="mr-2 h-4 w-4" /> Account settings
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void onSignOut()}>
                    <LogOut className="mr-2 h-4 w-4" /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : (
            <>
              <Link
                to="/get-started"
                search={{ mode: "signin" }}
                className="hidden whitespace-nowrap rounded-full border border-foreground/15 px-5 py-2 text-sm font-semibold text-foreground transition-colors hover:border-accent hover:text-accent sm:inline-flex"
              >
                Sign in
              </Link>
              <Link
                to="/get-started"
                search={{ mode: "signup" }}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-ink px-5 py-2 text-sm font-semibold text-ink-foreground shadow-sm transition-colors hover:bg-accent"
              >
                Get started
                <ArrowRight className="h-4 w-4" />
              </Link>
            </>

          )}
        </div>
      </div>
    </header>
  );
}
