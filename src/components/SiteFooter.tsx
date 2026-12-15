import { Link } from "@tanstack/react-router";
import { STANDARD_ON_REQUEST } from "@/lib/standard-version";
import { Facebook, Instagram, Linkedin, Twitter } from "lucide-react";

const social = [
  { icon: Twitter, label: "Twitter" },
  { icon: Linkedin, label: "LinkedIn" },
  { icon: Instagram, label: "Instagram" },
  { icon: Facebook, label: "Facebook" },
];

export function SiteFooter() {
  return (
    <footer className="mt-auto bg-ink text-ink-foreground">
      <div className="mx-auto grid max-w-7xl gap-12 px-4 py-16 sm:px-6 md:grid-cols-4 lg:px-8">
        <div className="md:col-span-1">
          <p className="luxe-title text-2xl text-white">divieight</p>
          <p className="mt-3 text-sm leading-relaxed text-ink-foreground/65">
            Independent co-ownership. Buy or sell a second home in eight equal shares.
          </p>
          <div className="mt-6 flex items-center gap-2">
            {social.map(({ icon: Icon, label }) => (
              <span
                key={label}
                aria-label={label}
                title={label}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-ink-foreground/70 transition-colors hover:border-gold hover:text-gold"
              >
                <Icon className="h-4 w-4" />
              </span>
            ))}
          </div>
        </div>

        <FooterCol title="Company">
          <FooterLink to="/">Home</FooterLink>
          <FooterLink to="/about">About</FooterLink>
          <FooterLink to="/contact">Contact</FooterLink>
          <FooterLink to="/support">Support</FooterLink>
        </FooterCol>

        <FooterCol title="Buyers">
          <FooterLink to="/properties">Browse properties</FooterLink>
          <FooterLink to="/buyer/register">Become a buyer</FooterLink>
          <FooterLink to="/buyer/login">Buyer sign in</FooterLink>
        </FooterCol>

        <FooterCol title="Sellers">
          <FooterLink to="/listings/new">List your property</FooterLink>
          <FooterLink to="/dashboard">Seller dashboard</FooterLink>
          <FooterLink to="/login">Seller sign in</FooterLink>
          <FooterLink to="/register">Create seller account</FooterLink>
        </FooterCol>

      </div>

      <div className="border-t border-white/10 py-6">
        {/* "Standard on request" is only this text: no form, no link to one. */}
        <p className="mx-auto max-w-7xl px-4 pb-2 text-center text-xs text-ink-foreground/55 sm:px-6 lg:px-8">
          {STANDARD_ON_REQUEST.label}: {STANDARD_ON_REQUEST.text}
        </p>
        <p className="mx-auto max-w-7xl px-4 pb-2 text-center text-sm sm:px-6 lg:px-8">
          <Link to="/terms" className="font-medium text-ink-foreground/75 underline underline-offset-4 hover:text-white">
            Terms and Conditions
          </Link>
        </p>
        <p className="mx-auto max-w-7xl px-4 text-center text-xs text-ink-foreground/55 sm:px-6 lg:px-8">
          © {new Date().getFullYear()} divieight — Fractional real estate co-ownership. All rights
          reserved.
        </p>
      </div>
    </footer>
  );
}

function FooterCol({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gold">{title}</p>
      <ul className="mt-4 space-y-2.5">{children}</ul>
    </div>
  );
}

function FooterLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <li>
      <Link
        to={to}
        className="text-sm text-ink-foreground/70 transition-colors hover:text-white"
      >
        {children}
      </Link>
    </li>
  );
}
