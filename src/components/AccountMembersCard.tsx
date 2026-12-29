import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Circle } from "lucide-react";
import { toast } from "sonner";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { SecondMemberManager } from "@/components/SecondMemberManager";
import { JourneyHandoverCard } from "@/components/JourneyHandoverCard";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import { ELIGIBILITY_LABELS, MAX_ACTIVE_MEMBERS, memberDisplayName, type MemberEligibility } from "@/lib/account-members";
import { getMyAccountMembers, remindAccountMember } from "@/lib/account-members.functions";
import { inviteCoBuyerFn, inviteExistingMemberFn, removeCoBuyerFn, resendCoBuyerInviteFn } from "@/lib/co-buyer-members.functions";
import { HELD_BUYER_TEXT, RESULT_TONES } from "@/lib/eligibility-engine";

// Held has its own colour: never the refused or unpaid tones.
const TONE: Record<MemberEligibility, string> = RESULT_TONES;

/** The Operating Agreement calls the account's contact person the Primary Joint Member: that is the account holder. */
const memberRoleLabel = (role: string) => (role === "primary" ? "Account holder (Primary Joint Member)" : "Account Member");

/** The buyer's own view: their members, each one's progress and status. Nobody else sees this. */
export function AccountMembersCard() {
  const { user } = useAuth();
  const load = useServerFn(getMyAccountMembers);
  const { data, isLoading, error } = useQuery({ queryKey: ["my-account-members", user?.id], enabled: !!user, retry: false, queryFn: () => load() });
  const [managing, setManaging] = useState(false);
  const remind = useServerFn(remindAccountMember);
  const [reminded, setReminded] = useState<Record<string, string>>({});
  const sendReminder = async (actingMemberId: string, memberId: string) => {
    try {
      await remind({ data: { actingMemberId, memberId } });
      setReminded((r) => ({ ...r, [memberId]: "Reminder sent." }));
    } catch (e) {
      setReminded((r) => ({ ...r, [memberId]: (e as Error).message }));
    }
  };

  return (
    <section>
      <h2 className="font-display text-lg font-semibold text-foreground">
        Account Members
        {data ? (
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            ({data.members.length + (data.other ? 1 : 0)} of {MAX_ACTIVE_MEMBERS})
          </span>
        ) : null}
      </h2>
      <div className="mt-4 space-y-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error || !data ? (
          <p className="text-sm text-muted-foreground">Members couldn't be loaded.</p>
        ) : (
          <>
            <JourneyHandoverCard />
            {data.other ? <OtherPerson m={data.other} canManage={data.isHolder && (!data.locked || !data.other.hasLogin)} /> : null}
            {data.canAdd ? <InviteSecondPerson /> : null}
            {data.members.map((m) => {
              const done = m.checklist.filter((c) => c.done).length;
              return (
                <div key={m.id} className="rounded-xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{memberDisplayName(m)}</p>
                      <p className="text-xs text-muted-foreground">
                        {memberRoleLabel(m.role)} · {done} of {m.checklist.length} steps done
                      </p>
                    </div>
                    <span className={cn("shrink-0 rounded-full border px-3 py-1 text-xs font-medium", TONE[m.eligibility])}>{ELIGIBILITY_LABELS[m.eligibility]}</span>
                  </div>
                  <ul className="mt-3 grid gap-1.5 text-xs sm:grid-cols-2">
                    {m.checklist.map((c) => (
                      <li key={c.key} className="flex items-center gap-1.5 text-foreground">
                        {c.done ? <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
                        <span className={c.done ? "" : "text-muted-foreground"}>{c.label}</span>
                        <span className="sr-only">{c.done ? "done" : "not done"}</span>
                        {c.key === "liveness" && !c.done ? (
                          <Link to="/buyer/onboarding/liveness" className="font-medium text-accent hover:underline">
                            Take selfie
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {m.role === "member" && data.isHolder && !m.hasLogin ? <InviteToOwnLogin name={memberDisplayName(m)} invited={Boolean(m.invited)} /> : null}
                  {m.eligibility === "held" ? <p className="mt-3 text-sm text-foreground">{HELD_BUYER_TEXT}</p> : null}
                  {m.checklist.find((c) => c.key === "w9" && !c.done) ? (
                    <Link to="/buyer/onboarding/w9" className="mt-2 inline-block text-xs font-medium text-accent hover:underline">
                      Complete W-9
                    </Link>
                  ) : null}
                  {m.role === "member" && !data.locked && m.eligibility !== "eligible" ? (
                    <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                      The account can continue without this member: the account holder removes them, and the account is evaluated on the account holder alone. The fee stays the same: there is one per account.
                      <button type="button" onClick={() => setManaging(true)} className="ml-2 font-medium text-accent hover:underline">
                        Continue without this member
                      </button>
                      {m.eligibility !== "not_eligible" && m.eligibility !== "held" ? (
                        <button type="button" onClick={() => void sendReminder(data.members.find((x) => x.role === "primary")?.id ?? "", m.id)} className="ml-3 font-medium text-accent hover:underline">
                          Send a reminder
                        </button>
                      ) : null}
                      {reminded[m.id] ? <span className="ml-2">{reminded[m.id]}</span> : null}
                    </div>
                  ) : null}
                  {m.checklist.find((c) => c.key === "declaration")?.done ? (
                    <div className="mt-3">
                      {/* Q6: tell divieight within ten days if a statement stops being true. Opens a new declaration version. */}
                      <Link to="/buyer/onboarding/vetting" search={{ change: 1 }} className="text-xs font-medium text-accent hover:underline">
                        Report a change
                      </Link>
                    </div>
                  ) : null}
                </div>
              );
            })}
            <Link to="/buyer/kyo" className="inline-block text-sm font-medium text-accent hover:underline">
              My data and corrections
            </Link>
            {data.members.length > 1 ? (
              <Link to="/buyer/authority" className="inline-block text-sm font-medium text-accent hover:underline">
                Delegate authority to the other member
              </Link>
            ) : null}
            {data.locked ? (
              <p className="text-xs text-muted-foreground">Members can't be changed after the Golden Ticket is issued. Contact divieight support for any change.</p>
            ) : managing ? (
              <div className="rounded-xl border border-border bg-card p-4">
                <ActingMemberGate step="Account Members" only="primary">
                  {({ member, members }) => <SecondMemberManager actingMemberId={member.id} members={members} locked={data.locked} onDone={() => setManaging(false)} />}
                </ActingMemberGate>
              </div>
            ) : data.members.some((m) => m.role === "member") ? (
              <Button variant="outline" onClick={() => setManaging(true)}>
                Edit or remove the second member
              </Button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

const FIELD = "mt-1 h-10 w-full rounded-md border border-border bg-background px-3 text-sm";

/** Runs an invitation change and reads the members again. */
function useMemberChange() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ["my-account-members"] });
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** One account, up to two people: the account holder invites the second one to create their own login. */
function InviteSecondPerson() {
  const { busy, run } = useMemberChange();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  if (!open)
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        Add a second person
      </Button>
    );
  return (
    <form
      className="space-y-3 rounded-xl border border-border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => inviteCoBuyerFn({ data: { name, email } }), "Invitation sent.").then((ok) => ok && setOpen(false));
      }}
    >
      <p className="text-sm text-muted-foreground">
        You will be on one Buyer Account together. There is no extra fee. They create their own login, are verified separately, and you both sign. Your Golden Ticket is issued once both of you have finished.
      </p>
      <label className="block text-xs font-medium text-muted-foreground">
        Their full legal name
        <input className={FIELD} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} required />
      </label>
      <label className="block text-xs font-medium text-muted-foreground">
        Their own email
        <input className={FIELD} type="email" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} required />
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !name.trim() || !email.trim()}>
          {busy ? "Sending…" : "Send invitation"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** An older account where two people share this login: the second one can be sent their own. */
function InviteToOwnLogin({ name, invited }: { name: string; invited: boolean }) {
  const { busy, run } = useMemberChange();
  return (
    <div className="mt-3 text-xs text-muted-foreground">
      {invited ? `${name} has been invited to create their own login. Until they join, you can both keep using this one.` : `${name} can have their own login. Everything they completed stays with them.`}
      <button
        type="button"
        disabled={busy}
        className="ml-2 font-medium text-accent hover:underline disabled:opacity-60"
        onClick={() => void run(() => (invited ? resendCoBuyerInviteFn() : inviteExistingMemberFn()), "Invitation sent.")}
      >
        {invited ? "Send it again" : "Invite them"}
      </button>
    </div>
  );
}

/** The other person on the account: what is done and not done, nothing else. They do their steps from their own login. */
function OtherPerson({ m, canManage }: { m: NonNullable<Awaited<ReturnType<typeof getMyAccountMembers>>["other"]>; canManage: boolean }) {
  const { busy, run } = useMemberChange();
  const done = m.checklist.filter((c) => c.done).length;
  const name = memberDisplayName(m);
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="truncate text-sm font-medium text-foreground">{name}</p>
      <p className="text-xs text-muted-foreground">
        {memberRoleLabel(m.role)} · {m.role === "primary" || m.hasLogin ? `${done} of ${m.checklist.length} steps done` : "Invited, waiting for them to create their login"}
      </p>
      {m.role === "primary" || m.hasLogin ? (
        <ul className="mt-3 grid gap-1.5 text-xs sm:grid-cols-2">
          {m.checklist.map((c) => (
            <li key={c.key} className="flex items-center gap-1.5">
              {c.done ? <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
              <span className={c.done ? "text-foreground" : "text-muted-foreground"}>{c.label}</span>
              <span className="sr-only">{c.done ? "done" : "not done"}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {canManage ? (
        <div className="mt-3 flex flex-wrap gap-4 text-xs font-medium">
          {!m.hasLogin ? (
            <button type="button" disabled={busy} className="text-accent hover:underline disabled:opacity-60" onClick={() => void run(() => resendCoBuyerInviteFn(), "Invitation sent again.")}>
              Send the invitation again
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            className="text-destructive hover:underline disabled:opacity-60"
            onClick={() => {
              if (window.confirm(`Remove ${name} from your Buyer Account? You can then invite someone else.`)) void run(() => removeCoBuyerFn(), "Removed.");
            }}
          >
            Remove {name}
          </button>
        </div>
      ) : null}
    </div>
  );
}
