import { isListingOver } from "@/lib/listing-lifecycle";
import { useCallback, useEffect, useState } from "react";
import { ListingLockGuard } from "@/components/ListingLockGuard";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StateSelect } from "@/components/StateSelect";
import { Textarea } from "@/components/ui/textarea";
import { CurrencyInput } from "@/components/CurrencyInput";
import { getListingReviewState, submitListingForApproval } from "@/lib/listing-approval.functions";
import { VERSION_STATUS_LABELS, type ListingMediaItem } from "@/lib/listing-approval";
import { SIGN_FIRST } from "@/lib/listing-agreement";
import { DEFAULT_AMENITIES } from "@/lib/amenities";
import { formatDate } from "@/lib/format-date";

/**
 * Seller edit screen limited to the property itself: address, facts, price, description and photos.
 *
 * A listing that isn't live is edited directly, then sent for approval. A live listing is never edited here: what the seller enters is sent as a change,
 * and the public page keeps the approved version until the Listing Agent and divieight have approved the change.
 */
export const Route = createFileRoute("/listings/$id/edit")({
  head: () => ({
    meta: [
      { title: "Edit property details — divieight" },
      {
        name: "description",
        content: "Update your property address, facts, photos and description, then resubmit for review.",
      },
      { property: "og:title", content: "Edit property details — divieight" },
      {
        property: "og:description",
        content: "Update your divieight property details and resubmit for Listing Agent review.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: EditPropertyScreenGuarded,
});

/** `id` is empty for a photo that is only part of a proposed change. */
type Photo = { key: string; id: string | null; path: string; url: string; caption: string };

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

function EditPropertyScreenGuarded() {
  const { id: propertyId } = Route.useParams();
  return (
    <ListingLockGuard propertyId={propertyId}>
      <EditPropertyScreen />
    </ListingLockGuard>
  );
}

function EditPropertyScreen() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  const [loadingData, setLoadingData] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [rejectionReason, setRejectionReason] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [status, setStatus] = useState("draft");
  const live = status === "listed";
  /** Terms Freeze: a buyer has reserved a share, so the price is fixed. */
  const [frozen, setFrozen] = useState(false);
  const [change, setChange] = useState<{ status: string; reason: string | null; submittedAt: string } | null>(null);
  const [narrative, setNarrative] = useState("");
  const [narrativeId, setNarrativeId] = useState<string | null>(null);
  /** Media this page doesn't edit: it goes back exactly as it was. */
  const [otherMedia, setOtherMedia] = useState<ListingMediaItem[]>([]);
  const [form, setForm] = useState({
    address: "",
    city: "",
    state: "",
    zip: "",
    property_type: "",
    bedrooms: "",
    bathrooms: "",
    square_footage: "",
    listing_price: "",
    description: "",
    usage_tag: "",
    amenities: [] as string[],
  });

  const load = useCallback(async () => {
    if (!user) return;
    const { data, error } = await supabase
      .from("properties")
      .select(
        "id, seller_id, address, city, state, zip, property_type, bedrooms, bathrooms, square_footage, listing_price, description, usage_tag, amenities, status, hard_locked, listing_rejection_reason",
      )
      .eq("id", id)
      .eq("seller_id", user.id)
      .maybeSingle();
    if (error || !data) {
      toast.error("Property not found.");
      navigate({ to: "/dashboard" });
      return;
    }
    const saved = data as unknown as Record<string, unknown>;
    const isLive = saved["status"] === "listed";
    // A change that is waiting, or was sent back, is what the seller goes on editing.
    const waiting = isLive ? (await getListingReviewState({ data: { propertyId: id } }).catch(() => ({ change: null }))).change : null;
    const isFrozen = saved["hard_locked"] === true;
    if (isListingOver(saved["status"] as string)) {
      toast.error("This listing has ended. To list the home again, start a new listing.");
      navigate({ to: "/dashboard" });
      return;
    }
    setFrozen(isFrozen);
    // A change that was sent before Terms Freeze keeps its words, not its price.
    const p = { ...saved, ...(waiting?.facts ?? {}), ...(isFrozen ? { listing_price: saved["listing_price"] } : {}) } as Record<string, unknown>;
    setStatus((saved["status"] as string) ?? "draft");
    setChange(waiting ? { status: waiting.status, reason: waiting.reason, submittedAt: waiting.submittedAt } : null);
    setRejectionReason((p["listing_rejection_reason"] as string | null) ?? null);
    setForm({
      address: (p["address"] as string) ?? "",
      city: (p["city"] as string) ?? "",
      state: (p["state"] as string) ?? "",
      zip: (p["zip"] as string) ?? "",
      property_type: (p["property_type"] as string) ?? "",
      bedrooms: p["bedrooms"] == null ? "" : String(p["bedrooms"]),
      bathrooms: p["bathrooms"] == null ? "" : String(p["bathrooms"]),
      square_footage: p["square_footage"] == null ? "" : String(p["square_footage"]),
      listing_price: p["listing_price"] == null ? "" : String(p["listing_price"]),
      description: (p["description"] as string) ?? "",
      usage_tag: (p["usage_tag"] as string) ?? "",
      amenities: Array.isArray(p["amenities"]) ? (p["amenities"] as string[]) : [],
    });

    const { data: savedMedia } = await supabase
      .from("property_media")
      .select("id, url, caption, narrative, display_order, media_type")
      .eq("property_id", id)
      .order("display_order", { ascending: true });
    const media = (waiting?.media ?? savedMedia ?? []) as ListingMediaItem[];
    const tour = media.find((m) => m.media_type === "virtual_tour");
    setNarrative(tour?.narrative ?? "");
    setNarrativeId(tour?.id ?? null);
    setOtherMedia(media.filter((m) => m.media_type !== "photo" && m !== tour));
    const rows = media.filter((m) => m.media_type === "photo" && m.url) as (ListingMediaItem & { url: string })[];
    if (rows.length > 0) {
      const { data: signed } = await supabase.storage
        .from("property-media")
        .createSignedUrls(rows.map((m) => m.url), 60 * 60);
      const byPath = new Map<string, string>();
      (signed ?? []).forEach((s) => {
        if (s.path && s.signedUrl) byPath.set(s.path, s.signedUrl);
      });
      setPhotos(
        rows.map((m) => ({
          key: m.id ?? m.url,
          id: m.id,
          path: m.url,
          url: byPath.get(m.url) ?? "",
          caption: m.caption ?? "",
        })),
      );
    } else {
      setPhotos([]);
    }
    setLoadingData(false);
  }, [id, user, navigate]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    void load();
  }, [user, loading, load, navigate]);

  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const added: Photo[] = [];
      for (const [i, file] of Array.from(files).entries()) {
        const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
        const path = `${id}/${randomId()}-${Date.now()}.${ext}`;
        const { error } = await supabase.storage
          .from("property-media")
          .upload(path, file, { contentType: file.type, upsert: false });
        if (error) {
          toast.error(`Couldn't upload ${file.name}.`);
          continue;
        }
        // On a live listing the photo is only part of the change until it is approved.
        if (!live) {
          const { error: rowError } = await supabase.from("property_media").insert({ property_id: id, url: path, media_type: "photo", display_order: photos.length + i, caption: "" });
          if (rowError) {
            toast.error(rowError.message);
            continue;
          }
        }
        const { data: row } = live ? { data: null } : await supabase.from("property_media").select("id").eq("property_id", id).eq("url", path).maybeSingle();
        added.push({ key: path, id: row?.id ?? null, path, url: URL.createObjectURL(file), caption: "" });
      }
      setPhotos((prev) => [...prev, ...added]);
      if (!live && status === "pending_review" && added.length > 0) setStatus("draft");
      if (added.length > 0) toast.success(added.length === 1 ? "Photo added." : "Photos added.");
    } finally {
      setUploading(false);
    }
  }

  async function removePhoto(photo: Photo) {
    if (!live && photo.id) {
      const { error } = await supabase.from("property_media").delete().eq("id", photo.id);
      if (error) {
        toast.error(error.message);
        return;
      }
      await supabase.storage.from("property-media").remove([photo.path]);
      if (status === "pending_review") setStatus("draft");
    }
    setPhotos((prev) => prev.filter((p) => p.key !== photo.key));
  }

  async function save(resubmit: boolean) {
    if (!form.address.trim() || !form.city.trim() || !form.state.trim()) {
      toast.error("Address, city and state are required.");
      return;
    }
    const facts = {
      address: form.address.trim(),
      city: form.city.trim(),
      state: form.state.trim(),
      zip: form.zip.trim(),
      property_type: form.property_type.trim() || null,
      usage_tag: form.usage_tag || null,
      bedrooms: form.bedrooms ? Number(form.bedrooms) : null,
      bathrooms: form.bathrooms ? Number(form.bathrooms) : null,
      square_footage: form.square_footage ? Number(form.square_footage) : null,
      amenities: form.amenities,
      listing_price: form.listing_price ? Number(form.listing_price) : null,
      description: form.description.trim() || null,
    };
    setSaving(true);
    try {
      if (live) {
        const media: ListingMediaItem[] = [
          ...photos.map((p) => ({ id: p.id, url: p.path, media_type: "photo", caption: p.caption.trim() || null, narrative: null })),
          ...otherMedia,
          ...(narrative.trim() ? [{ id: narrativeId, url: null, media_type: "virtual_tour", caption: null, narrative: narrative.trim() }] : []),
        ];
        await submitListingForApproval({ data: { propertyId: id, change: { facts, media } } });
        toast.success("Your change was sent to your Listing Agent. The live listing stays as it is until the change is approved.");
        navigate({ to: "/dashboard" });
        return;
      }
      const { error } = await supabase.from("properties").update(facts).eq("id", id);
      if (error) throw error;

      for (const p of photos) {
        if (!p.id) continue;
        const { error: captionError } = await supabase.from("property_media").update({ caption: p.caption.trim() || null }).eq("id", p.id);
        if (captionError) throw captionError;
      }

      if (resubmit) {
        await submitListingForApproval({ data: { propertyId: id } });
        toast.success("Sent to your Listing Agent for approval.");
        navigate({ to: "/dashboard" });
        return;
      }
      await load();
      toast.success("Property details saved. Send the listing for approval when you are ready.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save your changes.");
      if (e instanceof Error && e.message.startsWith(SIGN_FIRST)) navigate({ to: "/onboarding/agreement", search: { property: id } });
    } finally {
      setSaving(false);
    }
  }

  if (loading || loadingData) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center text-sm text-muted-foreground">
        Loading your property…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
        {live ? "Edit your live listing" : "Edit property details"}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {live
          ? "Your changes are sent to your Listing Agent and then to divieight. The public page does not change until both have approved them."
          : status === "pending_review"
            ? "This listing is being reviewed. If you change anything, the review stops and you need to send it again."
            : "Update the address, facts, photos and description, then send the listing for approval."}
      </p>

      {change && (
        <div className="mt-6 rounded-xl border border-border bg-muted/40 p-4">
          <p className="text-sm font-medium text-foreground">
            Your change of {formatDate(change.submittedAt)}: {VERSION_STATUS_LABELS[change.status] ?? change.status}
          </p>
          <p className="mt-1 break-words text-sm text-muted-foreground">
            {change.reason ? `${change.reason} ` : ""}
            {change.reason ? "Edit it below and send it again." : "The form below shows that change. Sending it again replaces it."}
          </p>
        </div>
      )}

      {rejectionReason && !live && (
        <div className="mt-6 rounded-xl border border-destructive/40 bg-destructive/10 p-4">
          <p className="text-sm font-medium text-foreground">This listing needs changes before it can go live</p>
          <p className="mt-1 text-sm text-muted-foreground">{rejectionReason}</p>
        </div>
      )}

      <div className="mt-8 space-y-6 rounded-xl border border-border bg-card p-6">
        <div>
          <label className="text-sm font-medium text-foreground">Street address</label>
          <Input
            className="mt-1"
            value={form.address}
            onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="text-sm font-medium text-foreground">City</label>
            <Input
              className="mt-1"
              value={form.city}
              onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
            />
          </div>
          <StateSelect label="State" name="state" className="h-9" value={form.state} onChange={(code) => setForm((f) => ({ ...f, state: code }))} />
          <div>
            <label className="text-sm font-medium text-foreground">ZIP</label>
            <Input
              className="mt-1"
              value={form.zip}
              onChange={(e) => setForm((f) => ({ ...f, zip: e.target.value }))}
            />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          <div>
            <label className="text-sm font-medium text-foreground">Property type</label>
            <Input
              className="mt-1"
              value={form.property_type}
              onChange={(e) => setForm((f) => ({ ...f, property_type: e.target.value }))}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground">Bedrooms</label>
            <Input
              className="mt-1"
              inputMode="numeric"
              value={form.bedrooms}
              onChange={(e) => setForm((f) => ({ ...f, bedrooms: e.target.value }))}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground">Bathrooms</label>
            <Input
              className="mt-1"
              inputMode="decimal"
              value={form.bathrooms}
              onChange={(e) => setForm((f) => ({ ...f, bathrooms: e.target.value }))}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground">Square footage</label>
            <Input
              className="mt-1"
              inputMode="numeric"
              value={form.square_footage}
              onChange={(e) => setForm((f) => ({ ...f, square_footage: e.target.value }))}
            />
          </div>
        </div>
        <CurrencyInput
          label="Listing price"
          disabled={frozen}
          hint={frozen ? "A buyer has reserved a share, so the price is fixed (Terms Freeze)." : undefined}
          value={form.listing_price}
          onValueChange={(v) => setForm((f) => ({ ...f, listing_price: v }))}
        />
        <div>
          <label className="text-sm font-medium text-foreground">Description</label>
          <Textarea
            className="mt-1"
            rows={6}
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </div>
        <div>
          <label htmlFor="usage_tag" className="text-sm font-medium text-foreground">Use</label>
          <select
            id="usage_tag"
            className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={form.usage_tag}
            onChange={(e) => setForm((f) => ({ ...f, usage_tag: e.target.value }))}
          >
            <option value="">Choose one</option>
            <option value="owner_occupied">Owner-Occupied / Lifestyle</option>
            <option value="short_term_rental">Short-Term Rental</option>
          </select>
        </div>
        <fieldset>
          <legend className="text-sm font-medium text-foreground">Amenities</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {DEFAULT_AMENITIES.map((tag) => (
              <label key={tag} className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={form.amenities.includes(tag)}
                  onChange={(e) => setForm((f) => ({ ...f, amenities: e.target.checked ? [...f.amenities, tag] : f.amenities.filter((a) => a !== tag) }))}
                />
                {tag}
              </label>
            ))}
          </div>
        </fieldset>
        {live && (
          <div>
            <label className="text-sm font-medium text-foreground">Virtual tour narrative</label>
            <Textarea className="mt-1" rows={4} value={narrative} onChange={(e) => setNarrative(e.target.value)} />
          </div>
        )}
      </div>

      <div className="mt-6 rounded-xl border border-border bg-card p-6">
        <h2 className="font-display text-lg font-semibold text-foreground">Photos</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {photos.map((p) => (
            <div key={p.key} className="rounded-lg border border-border p-3">
              {p.url && (
                <img
                  src={p.url}
                  alt={p.caption || "Property photo"}
                  loading="lazy"
                  className="h-40 w-full rounded-md object-cover"
                />
              )}
              <Input
                className="mt-2"
                value={p.caption}
                placeholder="Caption"
                onChange={(e) =>
                  setPhotos((prev) =>
                    prev.map((x) => (x.key === p.key ? { ...x, caption: e.target.value } : x)),
                  )
                }
              />
              <Button
                className="mt-2"
                size="sm"
                variant="outline"
                onClick={() => void removePhoto(p)}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
        <label className="mt-4 inline-flex h-9 cursor-pointer items-center rounded-md border border-border px-4 text-sm font-medium hover:bg-muted">
          {uploading ? "Uploading…" : "Add photos"}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={(e) => void addFiles(e.target.files)}
          />
        </label>
      </div>

      <div className="mt-6 flex flex-wrap justify-between gap-3">
        <Button variant="outline" onClick={() => navigate({ to: "/dashboard" })}>
          Back to dashboard
        </Button>
        <div className="flex flex-wrap gap-2">
          {!live && (
            <Button variant="secondary" disabled={saving || uploading} onClick={() => void save(false)}>
              Save changes
            </Button>
          )}
          <Button disabled={saving || uploading} onClick={() => void save(true)}>
            {live ? "Send change for approval" : "Save and send for approval"}
          </Button>
        </div>
      </div>
    </div>
  );
}
