import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { formatDate } from "@/lib/format-date";
import { expenseMoney, ROUNDING_RULE_TEXT } from "@/lib/expenses";
import { DISTRIBUTION_RULES_TEXT, DISTRIBUTION_STATUS_LABELS, MINIMUM_RESERVE_ASSUMPTION, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, fromCents, isUnpaid, paymentRecordProblem } from "@/lib/distributions";
import { authorizeDistributionFn, createDistributionFn, getDistributionBoard, previewDistributionFn, recordDistributionPaymentsFn, repostPayoutDistributionFn, reverseDistributionPaymentFn, setMinimumReserveFn, voidPayoutDistributionFn } from "@/lib/distributions.functions";
import { repostDistributionEvent, voidDistributionEvent } from "@/lib/owner-notifications.functions";

export const Route = createFileRoute("/admin/distributions")({
  head: () => ({
    meta: [
      { title: "Distributions — divieight admin" },
      { name: "description", content: "Initiate and authorize a distribution to the owners, and record each payment." },
      { property: "og:title", content: "Distributions — divieight admin" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AdminDistributionsPage,
});

const FIELD = "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-normal";
const PRIMARY = "rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50";
const SECONDARY = "rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary disabled:opacity-50";
const money = (cents: number) => expenseMoney(fromCents(cents));
const KEY = ["admin-distribution-board"];

type Board = Awaited<ReturnType<typeof getDistributionBoard>>;
type Event = Board["events"][number];

type Payment = Event["payments"][number];

/** What the Manager already paid from the LLC's bank account: for one owner, or for everyone not yet paid. */
function RecordPaymentForm({ distributionId, payments, close, refresh }: { distributionId: string; payments: Payment[]; close: () => void; refresh: () => void }) {
  const record = useServerFn(recordDistributionPaymentsFn);
  const today = new Date().toISOString().slice(0, 10);
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState("check");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const m = useMutation({
    mutationFn: () => record({ data: { distributionId, holderKeys: payments.map((p) => p.holderKey), paidOn, method, reference, note } }),
    onSuccess: (r) => {
      toast.success(`${r.recorded === 1 ? "Payment recorded" : `${r.recorded} payments recorded`}. The books are updated.`);
      close();
      refresh();
    },
    onError: (e: Error) => {
      toast.error(e.message);
      refresh();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!m.isPending) m.mutate();
  };
  return (
    <form onSubmit={submit} className="w-full space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm text-muted-foreground">
        {payments.length === 1 ? `${payments[0]!.label}: ${money(payments[0]!.amountCents)}.` : `All ${payments.length} owners not yet paid: ${money(payments.reduce((t, p) => t + p.amountCents, 0))} in total.`} Record this after you have paid from the LLC's bank account.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block text-xs font-medium text-foreground">
          Date paid
          <input required type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={FIELD} />
        </label>
        <label className="block text-xs font-medium text-foreground">
          Method
          <select value={method} onChange={(e) => setMethod(e.target.value)} className={FIELD}>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-medium text-foreground">
          Reference
          <input required maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Check number or bank reference" className={FIELD} />
        </label>
      </div>
      <label className="block text-xs font-medium text-foreground">
        Note (optional)
        <input maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
      </label>
      <div className="flex gap-2">
        <button type="submit" className={PRIMARY} disabled={m.isPending || !!paymentRecordProblem({ paidOn, method, reference, today })}>
          {m.isPending ? "Recording…" : payments.length === 1 ? "Record payment" : `Record ${payments.length} payments`}
        </button>
        <button type="button" className={SECONDARY} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReverseRecordForm({ recordId, close, refresh }: { recordId: string; close: () => void; refresh: () => void }) {
  const reverse = useServerFn(reverseDistributionPaymentFn);
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => reverse({ data: { recordId, reason } }),
    onSuccess: () => {
      toast.success("Record reversed, in the books too. You can record the payment again.");
      close();
      refresh();
    },
    onError: (e: Error) => {
      toast.error(e.message);
      refresh();
    },
  });
  return (
    <div className="w-full space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm text-muted-foreground">The record stays in the history, marked reversed, and the books entry is reversed. The owner is told and sees your reason.</p>
      <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="Reason for reversing" aria-label="Reason for reversing" className={FIELD} />
      <div className="flex gap-2">
        <button type="button" className={PRIMARY} disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>
          {m.isPending ? "Reversing…" : "Reverse this record"}
        </button>
        <button type="button" className={SECONDARY} onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function PaymentsTable({ event, refresh }: { event: Event; refresh: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const live = event.status !== "voided";
  const unpaid = event.payments.filter((p) => isUnpaid(p.status));
  const close = () => setOpen(null);
  return (
    <>
      <ul className="mt-3 divide-y divide-border rounded-lg border border-border text-sm">
        {event.payments.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0 break-words">
              {p.label} <span className="text-muted-foreground">({p.shares} {p.shares === 1 ? "share" : "shares"})</span>
            </span>
            <span className="flex flex-wrap items-center gap-3">
              <span>{money(p.amountCents)}</span>
              <span className="text-muted-foreground">{p.paidOn ? `${live ? "Paid on" : "Reversed. Was paid on"} ${formatDate(p.paidOn)}` : PAYMENT_STATUS_LABELS[p.status]}</span>
              {live && isUnpaid(p.status) ? (
                <button type="button" onClick={() => setOpen(p.id)} className="text-sm font-medium text-primary hover:underline">
                  Record payment
                </button>
              ) : null}
              {live && p.record ? (
                <button type="button" onClick={() => setOpen(p.id)} className="text-sm font-medium text-muted-foreground hover:underline">
                  Reverse record
                </button>
              ) : null}
            </span>
            {p.record ? (
              <span className="w-full break-words text-xs text-muted-foreground">
                {PAYMENT_METHOD_LABELS[p.record.method]} · Reference {p.record.reference}
                {p.record.note ? ` · ${p.record.note}` : ""}
              </span>
            ) : null}
            {live
              ? p.reversed.map((x) => (
                  <span key={x.id} className="w-full break-words text-xs text-muted-foreground">
                    Reversed record: {PAYMENT_METHOD_LABELS[x.method]}, {formatDate(x.paidOn)}, reference {x.reference}. Reason: {x.reason}
                  </span>
                ))
              : null}
            {live && open === p.id ? (
              p.record ? (
                <ReverseRecordForm recordId={p.record.id} close={close} refresh={refresh} />
              ) : isUnpaid(p.status) ? (
                <RecordPaymentForm distributionId={event.id} payments={[p]} close={close} refresh={refresh} />
              ) : null
            ) : null}
          </li>
        ))}
      </ul>
      {live && unpaid.length > 1 ? (
        <div className="mt-3">
          {open === "all" ? (
            <RecordPaymentForm distributionId={event.id} payments={unpaid} close={close} refresh={refresh} />
          ) : (
            <button type="button" className={PRIMARY} onClick={() => setOpen("all")}>
              Record payment for all {unpaid.length} unpaid owners
            </button>
          )}
        </div>
      ) : null}
    </>
  );
}

function PayoutCard({ event: r }: { event: Event }) {
  const qc = useQueryClient();
  const authorize = useServerFn(authorizeDistributionFn);
  const voidIt = useServerFn(voidPayoutDistributionFn);
  const repost = useServerFn(repostPayoutDistributionFn);
  const [open, setOpen] = useState<null | "authorize" | "void" | "repost">(null);
  const [total, setTotal] = useState(String(r.totalCents / 100));
  const [recordDate, setRecordDate] = useState(r.recordDate);
  const [signature, setSignature] = useState("");
  const [reason, setReason] = useState("");
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const fail = (e: Error) => {
    toast.error(e.message);
    refresh();
  };
  const authorizeM = useMutation({
    mutationFn: () => authorize({ data: { distributionId: r.id, signedName: signature } }),
    onSuccess: () => {
      toast.success("Authorized. Each owner was told their amount. Pay them from the LLC's bank account, then record each payment.");
      setOpen(null);
      setSignature("");
      refresh();
    },
    onError: fail,
  });
  const voidM = useMutation({
    mutationFn: () => voidIt({ data: { distributionId: r.id, reason } }),
    onSuccess: () => {
      toast.success("Voided. Anything posted was reversed. Owners were told.");
      setOpen(null);
      setReason("");
      refresh();
    },
    onError: fail,
  });
  const repostM = useMutation({
    mutationFn: () => repost({ data: { distributionId: r.id, voidReason: reason, propertyId: r.propertyId, totalAmount: total, recordDate, reason: r.reason ?? "Corrected distribution", method: "pro_rata" } }),
    onSuccess: () => {
      toast.success("Voided, and a corrected draft was made. Authorize it to go ahead.");
      setOpen(null);
      setReason("");
      refresh();
    },
    onError: fail,
  });
  const voided = r.status === "voided";
  const anyPaid = r.payments.some((p) => p.status === "sent");
  return (
    <section className={`rounded-xl border border-border bg-card p-5 shadow-sm ${voided ? "opacity-80" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-words font-medium text-foreground">{r.propertyLabel}</p>
        <p className={`font-semibold text-foreground ${voided ? "line-through" : ""}`}>{money(r.totalCents)}</p>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {DISTRIBUTION_STATUS_LABELS[r.status]} · Record date {formatDate(r.recordDate)} · Created {formatDate(r.createdAt)}
        {r.authorizedAt ? ` · Authorized ${formatDate(r.authorizedAt)}` : ""}
        {r.executedAt && r.status === "executed" ? ` · Executed ${formatDate(r.executedAt)}` : ""}
        {r.splitMethod === "oa_override" ? ` · Split by the Operating Agreement override (${r.oaSection})` : " · Split pro rata"}
        {r.replacesId ? " · Replaces an earlier, voided distribution" : ""}
        {r.replacedById ? " · A corrected distribution was made" : ""}
      </p>
      {r.reason ? <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground">{r.reason}</p> : null}
      {voided ? <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">Voided: {r.voidReason}</p> : null}
      {r.payments.length > 0 ? <PaymentsTable event={r} refresh={refresh} /> : null}
      {!voided ? (
        <div className="mt-3 space-y-2">
          {open === null ? (
            <div className="flex flex-wrap gap-3">
              {r.status === "draft" ? (
                <button type="button" className={PRIMARY} onClick={() => setOpen("authorize")}>
                  Authorize with your signature
                </button>
              ) : null}
              {r.splitMethod !== "oa_override" ? (
                <button type="button" onClick={() => setOpen("repost")} className="text-sm font-medium text-primary hover:underline">
                  Void and make a corrected one
                </button>
              ) : null}
              <button type="button" onClick={() => setOpen("void")} className="text-sm font-medium text-muted-foreground hover:underline">
                Void
              </button>
            </div>
          ) : open === "authorize" ? (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <p className="text-sm text-muted-foreground">
                Authorizing tells every owner their amount. You then pay them from the LLC's bank account and record each payment here. Type your full legal name to sign.
              </p>
              <input value={signature} onChange={(e) => setSignature(e.target.value)} placeholder="Your full legal name" aria-label="Your full legal name" className={FIELD} />
              <div className="flex gap-2">
                <button type="button" className={PRIMARY} disabled={!signature.trim() || authorizeM.isPending} onClick={() => authorizeM.mutate()}>
                  {authorizeM.isPending ? "Authorizing…" : "Sign and authorize"}
                </button>
                <button type="button" className={SECONDARY} onClick={() => setOpen(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <p className="text-sm text-muted-foreground">
                {anyPaid ? "Every payment recorded is reversed in the books (nothing is deleted). Money already paid to an owner has to be recovered outside divieight." : "No payment was recorded, so nothing is reversed."}
              </p>
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="Reason for voiding (owners see this)" aria-label="Reason for voiding" className={FIELD} />
              {open === "repost" ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <input type="number" min="0.01" step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} aria-label="Corrected total" className={FIELD} />
                  <input type="date" value={recordDate} onChange={(e) => setRecordDate(e.target.value)} aria-label="Corrected record date" className={FIELD} />
                </div>
              ) : null}
              <div className="flex gap-2">
                <button type="button" className={PRIMARY} disabled={!reason.trim() || voidM.isPending || repostM.isPending} onClick={() => (open === "repost" ? repostM.mutate() : voidM.mutate())}>
                  {open === "repost" ? "Void and make the corrected draft" : voidM.isPending ? "Voiding…" : "Void"}
                </button>
                <button type="button" className={SECONDARY} onClick={() => setOpen(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {anyPaid ? <p className="text-xs text-muted-foreground">These payments are already in the books. When the same amount appears in the bank feed, mark it ignored in Books, so it isn't counted twice.</p> : null}
        </div>
      ) : null}
    </section>
  );
}

/** A Month 5 notice: it was posted at once and paid nothing. Kept as it was, and can still be voided and re-posted. */
function NoticeCard({ event: r }: { event: Event }) {
  const qc = useQueryClient();
  const voidIt = useServerFn(voidDistributionEvent);
  const repost = useServerFn(repostDistributionEvent);
  const [open, setOpen] = useState<null | "void" | "repost">(null);
  const [reason, setReason] = useState("");
  const [total, setTotal] = useState(String(r.totalCents / 100));
  const [recordDate, setRecordDate] = useState(r.recordDate);
  const done = (message: string) => () => {
    toast.success(message);
    setOpen(null);
    setReason("");
    void qc.invalidateQueries({ queryKey: KEY });
  };
  const fail = (e: Error) => toast.error(e.message);
  const voidMut = useMutation({ mutationFn: () => voidIt({ data: { distributionId: r.id, reason } }), onSuccess: done("Voided. Owners were told."), onError: fail });
  const repostMut = useMutation({ mutationFn: () => repost({ data: { distributionId: r.id, reason, totalAmount: total, recordDate, note: r.reason } }), onSuccess: done("Voided and re-posted. Owners were told."), onError: fail });
  const voided = r.status === "voided";
  return (
    <section className={`rounded-xl border border-border bg-card p-5 shadow-sm ${voided ? "opacity-80" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-words font-medium text-foreground">{r.propertyLabel}</p>
        <p className={`font-semibold text-foreground ${voided ? "line-through" : ""}`}>{money(r.totalCents)}</p>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Month 5 notice (no payment was made through divieight) · Record date {formatDate(r.recordDate)} · Posted {formatDate(r.createdAt)}</p>
      {voided ? <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">Voided: {r.voidReason}</p> : null}
      {r.reason ? <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground">{r.reason}</p> : null}
      {!voided ? (
        <div className="mt-3">
          {open === null ? (
            <div className="flex gap-3">
              <button type="button" onClick={() => setOpen("repost")} className="text-sm font-medium text-primary hover:underline">
                Void and re-post
              </button>
              <button type="button" onClick={() => setOpen("void")} className="text-sm font-medium text-muted-foreground hover:underline">
                Void only
              </button>
            </div>
          ) : (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="Reason for voiding (owners see this)" aria-label="Reason for voiding" className={FIELD} />
              {open === "repost" ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <input type="number" min="0.01" step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} aria-label="Corrected total" className={FIELD} />
                  <input type="date" value={recordDate} onChange={(e) => setRecordDate(e.target.value)} aria-label="Corrected record date" className={FIELD} />
                </div>
              ) : null}
              <div className="flex gap-2">
                <button type="button" disabled={!reason.trim() || voidMut.isPending || repostMut.isPending} onClick={() => (open === "repost" ? repostMut.mutate() : voidMut.mutate())} className={PRIMARY}>
                  {open === "repost" ? "Void and post the corrected one" : "Void"}
                </button>
                <button type="button" onClick={() => setOpen(null)} className={SECONDARY}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

function ReserveEditor({ propertyId, reserveCents, done }: { propertyId: string; reserveCents: number; done: () => void }) {
  const set = useServerFn(setMinimumReserveFn);
  const [value, setValue] = useState(String(reserveCents / 100));
  const m = useMutation({
    mutationFn: () => set({ data: { propertyId, reserveAmount: value } }),
    onSuccess: () => {
      toast.success("Minimum reserve saved");
      done();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <label className="text-xs font-medium text-foreground">
        Minimum reserve kept in Cash
        <input type="number" min="0" step="0.01" value={value} onChange={(e) => setValue(e.target.value)} className={`${FIELD} w-40`} />
      </label>
      <button type="submit" className={SECONDARY} disabled={m.isPending}>
        Save reserve
      </button>
      <p className="w-full text-xs text-muted-foreground">{MINIMUM_RESERVE_ASSUMPTION}</p>
    </form>
  );
}

function InitiateForm({ properties, propertyId, setPropertyId, done }: { properties: Board["properties"]; propertyId: string; setPropertyId: (id: string) => void; done: () => void }) {
  const preview = useServerFn(previewDistributionFn);
  const create = useServerFn(createDistributionFn);
  const [total, setTotal] = useState("");
  const [recordDate, setRecordDate] = useState("");
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<"pro_rata" | "oa_override">("pro_rata");
  const [section, setSection] = useState("");
  const [pct, setPct] = useState<Record<string, string>>({});
  const input = () => ({ propertyId, totalAmount: total, recordDate, reason, method, oaSection: section, percents: method === "oa_override" ? pct : null });
  const previewM = useMutation({ mutationFn: () => preview({ data: input() }), onError: (e: Error) => toast.error(e.message) });
  const createM = useMutation({
    mutationFn: () => create({ data: input() }),
    onSuccess: () => {
      toast.success("Draft created. Review it below, then authorize it with your signature.");
      setTotal("");
      setRecordDate("");
      setReason("");
      setPct({});
      previewM.reset();
      done();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const p = previewM.data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    previewM.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm">
      <h2 className="text-sm font-semibold text-foreground">Initiate a distribution</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-sm font-medium text-foreground">
          Property
          <select required value={propertyId} onChange={(e) => setPropertyId(e.target.value)} className={FIELD}>
            <option value="">Choose a property</option>
            {properties.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium text-foreground">
          Total
          <input required type="number" min="0.01" step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} className={FIELD} />
        </label>
        <label className="block text-sm font-medium text-foreground">
          Record date
          <input required type="date" value={recordDate} onChange={(e) => setRecordDate(e.target.value)} className={FIELD} />
        </label>
      </div>
      <label className="block text-sm font-medium text-foreground">
        Reason: owners see this
        <textarea required rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} />
      </label>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">Split</legend>
        <label className="mr-4 text-sm">
          <input type="radio" checked={method === "pro_rata"} onChange={() => setMethod("pro_rata")} /> Pro rata to the shares held on the record date
        </label>
        <label className="text-sm">
          <input type="radio" checked={method === "oa_override"} onChange={() => setMethod("oa_override")} /> Per an Operating Agreement override
        </label>
        {method === "oa_override" ? (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <label className="block text-xs font-medium text-foreground">
              Operating Agreement section
              <input value={section} onChange={(e) => setSection(e.target.value)} className={FIELD} />
            </label>
            {(p?.holders ?? []).length === 0 ? <p className="text-xs text-muted-foreground">Preview once to list the holders on the record date, then enter each one's percentage.</p> : null}
            {(p?.holders ?? []).map((h) => (
              <label key={h.holderKey} className="grid items-center gap-2 text-xs font-medium text-foreground sm:grid-cols-[1fr_8rem]">
                <span>
                  {h.label} <span className="text-muted-foreground">({h.shares} shares)</span>
                </span>
                <input aria-label={`Percent for ${h.label}`} inputMode="decimal" className={FIELD} value={pct[h.holderKey] ?? ""} onChange={(e) => setPct({ ...pct, [h.holderKey]: e.target.value })} />
              </label>
            ))}
          </div>
        ) : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={previewM.isPending || !propertyId || !total || !recordDate} className={PRIMARY}>
          {previewM.isPending ? "Working it out…" : "Preview each owner's amount"}
        </button>
        <span className="text-xs text-muted-foreground">
          {DISTRIBUTION_RULES_TEXT}
          <span className="ml-1 inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-border text-[10px] font-semibold" title={ROUNDING_RULE_TEXT} aria-label={ROUNDING_RULE_TEXT} tabIndex={0}>
            i
          </span>
        </span>
      </div>
      {p ? (
        <div className="space-y-3 rounded-lg border border-border p-3 text-sm">
          <p className="text-muted-foreground">
            Cash {money(p.cash.cashCents)} − minimum reserve {money(p.cash.reserveCents)} − already owed {money(p.cash.committedCents)} = distributable{" "}
            <strong className="text-foreground">{money(Math.max(p.cash.distributableCents, 0))}</strong>
          </p>
          {p.exceeds ? <p className="font-medium text-destructive">This is more than the distributable cash. It can't be created.</p> : null}
          {p.problem ? <p className="font-medium text-destructive">{p.problem}</p> : null}
          {p.lines.length > 0 ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {p.lines.map((l) => (
                <li key={l.holderKey} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    {l.label} <span className="text-muted-foreground">({l.shares} {l.shares === 1 ? "share" : "shares"})</span>
                  </span>
                  <span className="font-medium">{money(l.amountCents)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {p.lines.length > 0 && !p.exceeds && !p.problem ? (
            <button type="button" className={PRIMARY} disabled={createM.isPending} onClick={() => createM.mutate()}>
              {createM.isPending ? "Creating…" : "Create the draft"}
            </button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

function AdminDistributionsPage() {
  const load = useServerFn(getDistributionBoard);
  const qc = useQueryClient();
  const [propertyId, setPropertyId] = useState("");
  const { data, isLoading, error } = useQuery({ queryKey: [...KEY, propertyId], queryFn: () => load({ data: { propertyId: propertyId || null } }), retry: false });
  const done = () => void qc.invalidateQueries({ queryKey: KEY });
  return (
    <div>
      <h1 className="font-display text-2xl font-semibold text-foreground">Distributions</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        Four steps: initiate it (refused above the distributable cash), preview each owner's amount, authorize it with your signature, then pay the owners from the LLC's bank account and record each payment here. divieight never sends money. Each payment you record posts to the books and lowers that owner's capital account, once. A wrong record is reversed with a reason, a wrong distribution is voided and a corrected one is made; every version is kept.
      </p>
      <div className="mt-6 space-y-4">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : !data ? null : (
          <>
            <InitiateForm properties={data.properties} propertyId={propertyId} setPropertyId={setPropertyId} done={done} />
            {propertyId && data.cash ? (
              <section className="rounded-xl border border-border bg-card p-5 text-sm shadow-sm">
                <h2 className="font-semibold text-foreground">Distributable cash</h2>
                <dl className="mt-2 grid gap-1 sm:grid-cols-4">
                  {[
                    ["Cash in the books", data.cash.cashCents],
                    ["Minimum reserve", data.cash.reserveCents],
                    ["Owed to authorized distributions", data.cash.committedCents],
                    ["Distributable", Math.max(data.cash.distributableCents, 0)],
                  ].map(([label, cents]) => (
                    <div key={String(label)}>
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className="font-medium text-foreground">{money(Number(cents))}</dd>
                    </div>
                  ))}
                </dl>
                <ReserveEditor key={`${propertyId}-${data.cash.reserveCents}`} propertyId={propertyId} reserveCents={data.cash.reserveCents} done={done} />
              </section>
            ) : null}
            {data.events.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">No distributions yet.</p>
            ) : (
              data.events.map((r) => (r.workflow === "payout" ? <PayoutCard key={r.id} event={r} /> : <NoticeCard key={r.id} event={r} />))
            )}
          </>
        )}
      </div>
    </div>
  );
}
