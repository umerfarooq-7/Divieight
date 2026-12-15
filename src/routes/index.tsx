import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  CalendarDays,
  FileCheck2,
  Handshake,
  KeyRound,
  MapPin,
  Search,
  ShieldCheck,
} from "lucide-react";
import { EightSlicesTracker } from "@/components/EightSlicesTracker";
import { getFeaturedProperties } from "@/lib/public.functions";
import heroHome from "@/assets/hero-home.jpg";
import howItWorksImg from "@/assets/how-it-works.jpg";
import trustBand from "@/assets/trust-band.jpg";
import aboutStory from "@/assets/about-story.jpg";

/** Photographs served from Unsplash's image CDN, sized for where they are shown. */
const photo = (id: string, w = 1200) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}&q=70`;

const places = [
  { title: "On the water", note: "Lakes and shorelines", img: photo("1470770841072-f978cf4d019e", 900), alt: "A cabin beside a mountain lake" },
  { title: "By the coast", note: "Beach and ocean homes", img: photo("1499793983690-e29da59ef1c2", 900), alt: "A house on a quiet beach" },
  { title: "Modern retreats", note: "Design-led second homes", img: photo("1613490493576-7fde63acd811", 900), alt: "A modern villa with a pool" },
  { title: "Family houses", note: "Room for everyone", img: photo("1564013799919-ab600027ffc6", 900), alt: "A white family house with a pool" },
];

const reasons = [
  {
    eyebrow: "The price",
    title: "Pay for the part you will use",
    body: "A share is one eighth of the home, at one eighth of its price. You own real property, not a timeshare or a membership.",
    img: photo("1600210492486-724fe5c67fb0"),
    alt: "A bright living room with tall windows",
  },
  {
    eyebrow: "The structure",
    title: "One home, one LLC, eight owners",
    body: "Each home is held in its own purpose-built company. The agreements, disclosures and signatures are prepared for you, the same way for every owner.",
    img: photo("1600607687939-ce8a6c25118c"),
    alt: "A calm, well-kept interior",
  },
  {
    eyebrow: "The people",
    title: "Co-owners who passed the same checks",
    body: "Every buyer clears identity and funding review before closing, so you know the standard the people beside you were held to.",
    img: photo("1600566753190-17f0baa2a6c3"),
    alt: "A modern house with a timber front",
  },
];


export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "divieight — Own a Piece of Your Dream Home" },
      {
        name: "description",
        content:
          "Fractional second-home ownership in eight equal shares. Browse vetted properties, reserve your 1/8th share, or list your own home with divieight.",
      },
      { property: "og:title", content: "divieight — Own a Piece of Your Dream Home" },
      {
        property: "og:description",
        content:
          "Fractional second-home ownership in eight equal shares. Browse vetted properties or list your own home.",
      },
    ],
  }),
  component: LandingPage,
});

const steps = [
  {
    icon: Search,
    title: "Browse",
    body: "Explore vetted second homes offered in eight equal 1/8th ownership shares.",
  },
  {
    icon: BadgeCheck,
    title: "Get Vetted",
    body: "Complete identity and funding checks so every co-owner meets the same standard.",
  },
  {
    icon: Handshake,
    title: "Reserve Your Share",
    body: "Lock in your share while documents, disclosures, and title work are prepared.",
  },
  {
    icon: KeyRound,
    title: "Close & Co-Own",
    body: "Close into a purpose-built LLC and start scheduling your time in the home.",
  },
];

const trust = [
  { icon: BadgeCheck, title: "Vetted Buyers", body: "Every co-owner clears identity and funding review before closing." },
  { icon: ShieldCheck, title: "SOC-2 Aligned", body: "Append-only audit trail across every action in the platform." },
  { icon: Building2, title: "Delaware LLC Structure", body: "Each property is held in its own purpose-built ownership entity." },
  { icon: FileCheck2, title: "Automated Documents", body: "Agreements, disclosures, and signatures generated in-flow." },
];

function currency(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

function LandingPage() {
  const fetchFeatured = useServerFn(getFeaturedProperties);
  const { data: featured, isLoading } = useQuery({
    queryKey: ["featured-properties"],
    queryFn: () => fetchFeatured(),
  });

  return (
    <div className="relative overflow-hidden">
      {/* Hero */}
      <section className="relative isolate overflow-hidden bg-ink text-ink-foreground">
        <img
          src={heroHome}
          alt="Modern lakeside second home lit at golden hour"
          width={1920}
          height={1088}
          className="absolute inset-0 -z-20 h-full w-full object-cover"
        />
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-r from-ink via-ink/80 to-ink/20" />
        <div aria-hidden className="absolute inset-x-0 bottom-0 -z-10 h-40 bg-gradient-to-t from-ink/80 to-transparent" />

        <div className="mx-auto max-w-7xl px-4 pb-16 pt-24 sm:px-6 lg:px-8 lg:pb-20 lg:pt-36">
          <div className="max-w-2xl">
            <p className="luxe-eyebrow !text-ink-foreground/80">Fractional co-ownership, done properly</p>

            <h1 className="luxe-title mt-6 text-5xl text-white sm:text-6xl lg:text-7xl">
              Own a piece of your <em className="font-normal italic text-gold">dream home</em>
            </h1>

            <p className="mt-7 max-w-xl text-base leading-relaxed text-ink-foreground/80 sm:text-lg">
              divieight divides a home into eight equal shares. Buy the 1/8th you will actually use, or sell your
              property share by share, with vetted co-owners, a purpose-built legal structure and a clear record of
              every step.
            </p>

            <div className="mt-10 flex flex-col gap-3 sm:flex-row">
              <a
                href="#featured"
                className="inline-flex items-center justify-center gap-2 rounded-full bg-white px-7 py-3.5 text-sm font-semibold text-ink shadow-lg transition-transform hover:-translate-y-0.5"
              >
                Browse properties
                <ArrowRight className="h-4 w-4" />
              </a>
              <Link
                to="/listings/new"
                className="inline-flex items-center justify-center gap-2 rounded-full border border-white/40 bg-white/5 px-7 py-3.5 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white/15"
              >
                List your property
              </Link>
            </div>
          </div>

          <dl className="mt-16 grid max-w-3xl grid-cols-3 divide-x divide-white/15 rounded-2xl border border-white/15 bg-white/5 backdrop-blur-md">
            {[
              { k: "8", v: "Equal shares per home" },
              { k: "100%", v: "Vetted co-owners" },
              { k: "1 LLC", v: "Per property" },
            ].map((s) => (
              <div key={s.v} className="px-4 py-5 sm:px-8 sm:py-6">
                <dt className="luxe-title text-3xl text-white sm:text-4xl">{s.k}</dt>
                <dd className="mt-1.5 text-xs leading-relaxed text-ink-foreground/70 sm:text-sm">{s.v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* How it works */}
      <section className="mx-auto max-w-7xl px-4 py-24 sm:px-6 lg:px-8">
        <div className="grid items-center gap-16 lg:grid-cols-2">
          <div className="relative">
            <img
              src={howItWorksImg}
              alt="Buyer reviewing co-ownership documents with an advisor"
              loading="lazy"
              width={1280}
              height={960}
              className="aspect-[4/3] w-full rounded-3xl object-cover shadow-[var(--shadow-luxe)]"
            />
            <div className="absolute -bottom-8 right-6 hidden rounded-2xl bg-ink px-7 py-6 text-ink-foreground shadow-[var(--shadow-luxe)] sm:block">
              <p className="luxe-title text-4xl text-gold">1/8</p>
              <p className="mt-1 text-xs tracking-wide text-ink-foreground/70">of a home, fully documented</p>
            </div>
          </div>

          <div>
            <p className="luxe-eyebrow">The path</p>
            <h2 className="luxe-title mt-4 text-4xl text-foreground sm:text-5xl">How it works</h2>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground">
              Four steps from browsing to holding the keys.
            </p>

            <ol className="mt-10 space-y-0">
              {steps.map(({ icon: Icon, title, body }, i) => (
                <li key={title} className="group relative flex gap-5 pb-8 last:pb-0">
                  {i < steps.length - 1 ? <span aria-hidden className="absolute left-[1.4rem] top-12 h-[calc(100%-3rem)] w-px bg-border" /> : null}
                  <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-accent shadow-sm transition-colors group-hover:border-accent group-hover:bg-accent group-hover:text-accent-foreground">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="pt-1">
                    <p className="text-[11px] font-semibold tracking-[0.2em] text-muted-foreground">STEP 0{i + 1}</p>
                    <h3 className="mt-1 font-display text-lg font-semibold text-foreground">{title}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* Places */}
      <section className="bg-ink py-24 text-ink-foreground">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="luxe-eyebrow !text-ink-foreground/80">Picture it</p>
              <h2 className="luxe-title mt-4 text-4xl text-white sm:text-5xl">
                Where would you spend <em className="font-normal italic text-gold">your eighth</em>?
              </h2>
            </div>
            <Link to="/properties" className="inline-flex items-center gap-2 rounded-full border border-white/30 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:border-gold hover:text-gold">
              See what is listed
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {places.map((p, i) => (
              <Link key={p.title} to="/properties" className={`group relative block overflow-hidden rounded-2xl ${i % 2 === 1 ? "lg:mt-10" : ""}`}>
                <img src={p.img} alt={p.alt} loading="lazy" className="aspect-[3/4] w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105" />
                <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-ink/90 via-ink/10 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 p-6">
                  <p className="luxe-title text-2xl text-white">{p.title}</p>
                  <p className="mt-1 text-xs tracking-wide text-ink-foreground/75">{p.note}</p>
                </div>
              </Link>
            ))}
          </div>
          <p className="mt-8 text-xs text-ink-foreground/50">Photographs are illustrative. Homes on offer are shown under Properties.</p>
        </div>
      </section>

      {/* Featured properties */}
      <section id="featured" className="scroll-mt-20 bg-sand py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="min-w-0">
              <p className="luxe-eyebrow">The collection</p>
              <h2 className="luxe-title mt-4 text-4xl text-foreground sm:text-5xl">Featured properties</h2>
              <p className="mt-4 text-base text-muted-foreground">Recently listed homes with shares still available.</p>
            </div>
            <Link
              to="/properties"
              className="inline-flex items-center gap-2 rounded-full border border-foreground/15 bg-card px-5 py-2.5 text-sm font-semibold text-foreground transition-colors hover:border-accent hover:text-accent"
            >
              View all homes
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          {isLoading ? (
            <div className="mt-12 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-96 animate-pulse rounded-2xl border border-border bg-card" />
              ))}
            </div>
          ) : (featured?.length ?? 0) === 0 ? (
            <div className="mt-12 rounded-2xl border border-dashed border-border bg-card p-14 text-center">
              <p className="luxe-title text-2xl text-foreground">No listings yet</p>
              <p className="mx-auto mt-3 max-w-md text-sm text-muted-foreground">
                New homes are added as sellers complete their listings. Be the first: list your property in eight
                shares.
              </p>
              <Link
                to="/listings/new"
                className="mt-7 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground"
              >
                List your property
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          ) : (
            <div className="mt-12 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
              {featured!.map((p) => {
                const perShare = p.listing_price ? Number(p.listing_price) / 8 : null;
                const retained = p.exit_type === "hybrid_exit" ? (p.retained_shares ?? 0) : 0;
                return (
                  <article key={p.id} className="luxe-card group flex flex-col overflow-hidden">
                    <Link to="/properties/$id" params={{ id: p.id }} className="relative block aspect-[4/3] w-full overflow-hidden bg-secondary" tabIndex={-1} aria-hidden>
                      {p.photo ? (
                        <img
                          src={p.photo}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                          <Building2 className="h-8 w-8" />
                        </div>
                      )}
                      <span className="absolute left-4 top-4 rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold tracking-wide text-ink shadow-sm">
                        1/8th shares
                      </span>
                    </Link>
                    <div className="flex flex-1 flex-col p-6">
                      <h3 className="truncate font-display text-lg font-semibold text-foreground">{p.address}</h3>
                      <p className="mt-1 flex items-center gap-1.5 truncate text-sm text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" />
                        {p.city}, {p.state}
                      </p>
                      <div className="mt-5 flex items-baseline justify-between gap-3 border-t border-border pt-5">
                        <span className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Per 1/8th share</span>
                        <span className="luxe-title text-2xl text-foreground">{perShare ? currency(perShare) : "—"}</span>
                      </div>
                      <div className="mt-4">
                        <EightSlicesTracker retainedShares={retained} compact />
                      </div>
                      <Link
                        to="/properties/$id"
                        params={{ id: p.id }}
                        className="mt-6 inline-flex items-center justify-center gap-2 rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-ink-foreground transition-colors hover:bg-accent"
                      >
                        View listing
                        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Why an eighth */}
      <section className="mx-auto max-w-7xl px-4 py-24 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <p className="luxe-eyebrow luxe-eyebrow-center">Why an eighth</p>
          <h2 className="luxe-title mt-4 text-4xl text-foreground sm:text-5xl">A second home that makes sense</h2>
        </div>
        <div className="mt-16 space-y-20">
          {reasons.map((r, i) => (
            <div key={r.title} className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
              <div className={`relative ${i % 2 === 1 ? "lg:order-2" : ""}`}>
                <img src={r.img} alt={r.alt} loading="lazy" className="aspect-[5/4] w-full rounded-3xl object-cover shadow-[var(--shadow-luxe)]" />
                <span className="luxe-title absolute -top-5 left-6 flex h-14 w-14 items-center justify-center rounded-full bg-ink text-xl text-gold shadow-[var(--shadow-luxe)]">0{i + 1}</span>
              </div>
              <div>
                <p className="luxe-eyebrow">{r.eyebrow}</p>
                <h3 className="luxe-title mt-4 text-3xl text-foreground sm:text-4xl">{r.title}</h3>
                <p className="mt-5 text-base leading-relaxed text-muted-foreground">{r.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* For sellers */}
      <section className="bg-sand">
        <div className="mx-auto grid max-w-7xl items-stretch lg:grid-cols-2">
          <div className="px-4 py-20 sm:px-6 lg:px-8 lg:py-28">
            <p className="luxe-eyebrow">For sellers</p>
            <h2 className="luxe-title mt-4 text-4xl text-foreground sm:text-5xl">Sell your home, share by share</h2>
            <p className="mt-5 max-w-lg text-base leading-relaxed text-muted-foreground">
              List your property in eight equal shares and choose how you leave it.
            </p>
            <dl className="mt-8 max-w-lg divide-y divide-border border-y border-border">
              <div className="py-5">
                <dt className="font-display text-base font-semibold text-foreground">Full exit</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">Sell all eight shares and step away from the home completely.</dd>
              </div>
              <div className="py-5">
                <dt className="font-display text-base font-semibold text-foreground">Hybrid exit</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">Keep between one and seven shares, and stay a co-owner alongside the buyers.</dd>
              </div>
            </dl>
            <Link to="/listings/new" className="mt-9 inline-flex items-center gap-2 rounded-full bg-ink px-7 py-3.5 text-sm font-semibold text-ink-foreground transition-colors hover:bg-accent">
              List your property
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="relative min-h-[22rem]">
            <img src={aboutStory} alt="Bright living room of a co-owned home" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          </div>
        </div>
      </section>

      {/* Trust */}
      <section className="relative isolate overflow-hidden bg-ink py-24 text-ink-foreground">
        <img
          src={trustBand}
          alt=""
          loading="lazy"
          width={1920}
          height={800}
          className="absolute inset-0 -z-20 h-full w-full object-cover opacity-25"
        />
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-b from-ink/70 via-ink/85 to-ink" />

        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <p className="luxe-eyebrow luxe-eyebrow-center !text-ink-foreground/80">Why divieight</p>
            <h2 className="luxe-title mt-4 text-4xl text-white sm:text-5xl">Built to be trusted</h2>
            <p className="mt-4 text-base leading-relaxed text-ink-foreground/75">
              Co-ownership only works when the structure and the people are solid.
            </p>
          </div>
          <div className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-4">
            {trust.map(({ icon: Icon, title, body }) => (
              <div key={title} className="bg-ink/80 p-8 backdrop-blur transition-colors hover:bg-ink/60">
                <div className="flex h-11 w-11 items-center justify-center rounded-full border border-gold/50 text-gold">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-6 font-display text-base font-semibold text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-foreground/70">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Closing call */}
      <section className="mx-auto max-w-7xl px-4 py-24 sm:px-6 lg:px-8">
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="luxe-card flex flex-col p-10">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-secondary text-accent">
              <CalendarDays className="h-5 w-5" />
            </div>
            <h2 className="luxe-title mt-6 text-3xl text-foreground">Buying a share</h2>
            <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">
              Create a buyer account, complete your checks once, and reserve a 1/8th share of a home you will actually
              use.
            </p>
            <Link to="/buyer/register" className="mt-8 inline-flex w-fit items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground transition-transform hover:-translate-y-0.5">
              Become a buyer
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="luxe-card flex flex-col p-10">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-secondary text-accent">
              <KeyRound className="h-5 w-5" />
            </div>
            <h2 className="luxe-title mt-6 text-3xl text-foreground">Selling your home</h2>
            <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">
              List your property in eight shares. Sell all of them, or keep some and stay a co-owner of the home.
            </p>
            <Link to="/listings/new" className="mt-8 inline-flex w-fit items-center gap-2 rounded-full bg-ink px-6 py-3 text-sm font-semibold text-ink-foreground transition-transform hover:-translate-y-0.5">
              List your property
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
