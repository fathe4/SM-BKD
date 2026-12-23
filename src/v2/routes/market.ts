import { Router } from "express";
import { z } from "zod";
import { db, h, HttpError, id, like, limit, mediaUrl, page, parse, q, rpc, uid, uuid } from "../core";

const r = Router();
const num = z.coerce.number().min(0).max(1e9).optional().catch(undefined);
let categories: { at: number; data: any } | null = null;

r.get(
  "/categories",
  h(async () => {
    if (!categories || Date.now() - categories.at > 600_000)
      categories = { at: Date.now(), data: await q(db.from("categories").select("id, name").eq("category_type", "marketplace").order("name")) };
    return categories.data;
  }),
);

r.get(
  "/listings",
  h((req) => {
    const p = page(req, 24);
    const f = parse(
      z.object({
        category: uuid.optional().catch(undefined),
        min: num,
        max: num,
        seller: z.union([uuid, z.literal("me")]).optional().catch(undefined),
        sort: z.enum(["newest", "price_asc", "price_desc"]).default("newest").catch("newest"),
      }),
      req.query,
    );
    return rpc("sm_listings", {
      viewer: uid(req), q: like(String(req.query.q || "")), cat: f.category ?? null, minp: f.min ?? null, maxp: f.max ?? null,
      seller: f.seller === "me" ? uid(req) : (f.seller ?? null), sort: f.sort, off: p.off, lim: p.lim,
    });
  }),
);
const listing = async (viewer: string, lid: string) => {
  const l = await rpc("sm_listing", { viewer, lid });
  if (!l) throw new HttpError(404, "This listing is no longer available.");
  return l;
};
r.get("/listings/:id", h((req) => listing(uid(req), id(req))));

const listingInput = z.object({
  title: z.string().trim().min(3, "Give it a clear title.").max(120),
  description: z.string().trim().max(4000).default(""),
  price: z.number("Enter a price.").min(0, "Enter a price.").max(1e9),
  category_id: uuid.nullable().default(null),
  location: z.string().trim().max(120).default(""),
  images: z.array(mediaUrl).min(1, "Add at least one photo.").max(10),
});

r.get("/plan", h((req) => rpc("sm_listing_plan", { uid: uid(req) })));
r.post(
  "/listings",
  limit("listing", 30, 3600),
  h(async (req, res) => {
    const b = parse(listingInput, req.body);
    const lid = await rpc<string | null>("sm_save_listing", { seller: uid(req), lid: null, d: b });
    if (!lid) throw new HttpError(402, "You've reached the number of active listings in your plan.", "LISTING_LIMIT");
    res.status(201);
    return listing(uid(req), lid);
  }),
);
async function owner(req: any) {
  const l = await listing(uid(req), id(req));
  if (l.seller.id !== uid(req)) throw new HttpError(403, "This isn't your listing.");
  return l;
}
r.patch(
  "/listings/:id",
  h(async (req) => {
    const l = await owner(req);
    const b = parse(z.object({ status: z.enum(["active", "sold", "inactive"]) }).partial().and(listingInput.partial().omit({ description: true, location: true, category_id: true }).extend({ description: z.string().trim().max(4000).optional(), location: z.string().trim().max(120).optional(), category_id: uuid.nullable().optional() })), req.body);
    if (b.status === "active" && l.status !== "active") {
      const plan = await rpc("sm_listing_plan", { uid: uid(req) });
      if (plan.used >= plan.limit) throw new HttpError(402, "You've reached the number of active listings in your plan.", "LISTING_LIMIT");
    }
    await rpc("sm_save_listing", { seller: uid(req), lid: id(req), d: b });
    return listing(uid(req), id(req));
  }),
);
r.delete("/listings/:id", h(async (req) => { await owner(req); await q(db.from("marketplace_listings").update({ status: "deleted" }).eq("id", id(req)).select("id")); }));
export default r;
