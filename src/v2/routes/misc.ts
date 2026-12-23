import { Router } from "express";
import { z } from "zod";
import { db, h, HttpError, id, like, limit, mediaUrl, page, parse, q, rpc, uid, uuid } from "../core";

export const search = Router();
search.get(
  "/",
  limit("search", 120, 60),
  h(async (req) => {
    const term = like(String(req.query.q || ""));
    const p = page(req, 10);
    if (term.length < 2) return { people: [], posts: [], listings: [], next_cursor: null };
    const kind = String(req.query.type || "all");
    const [people, posts, listings] = await Promise.all([
      kind === "posts" || kind === "listings" ? [] : rpc("sm_search_people", { viewer: uid(req), q: term, off: p.off, lim: kind === "all" ? 5 : p.lim }),
      kind === "people" || kind === "listings" ? null : rpc("sm_search_posts", { viewer: uid(req), q: term, before: p.before, lim: p.lim }),
      kind === "people" || kind === "posts" ? null : rpc("sm_listings", { viewer: uid(req), q: term, lim: kind === "all" ? 6 : p.lim, off: p.off }),
    ]);
    return { people, posts: posts?.posts ?? [], next_cursor: posts?.next_cursor ?? null, listings: listings?.listings ?? [] };
  }),
);

export const stories = Router();
/** Positions and sizes are fractions of a 9:16 frame, so a story looks the same on every screen. */
const design = z.object({
  bg: z.number().int().min(0).max(11).default(0),
  texts: z
    .array(
      z.object({
        t: z.string().trim().min(1).max(200),
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        s: z.number().min(0.03).max(0.25),
        r: z.number().min(-360).max(360).default(0),
        f: z.number().int().min(0).max(3).default(0),
        c: z.string().regex(/^#[0-9a-f]{6}$/i).default("#ffffff"),
        a: z.enum(["left", "center", "right"]).default("center"),
        b: z.number().int().min(0).max(2).default(0),
      }),
    )
    .max(10, "A story can hold up to 10 pieces of text."),
});
const storyInput = z.object({ content: z.string().trim().max(300).nullish(), design: design.nullish(), visibility: z.enum(["public", "friends"]) });
stories.get("/", h((req) => rpc("sm_stories", { viewer: uid(req) })));
stories.post(
  "/",
  limit("story", 30, 3600),
  h(async (req, res) => {
    const b = parse(
      storyInput
        .extend({ url: mediaUrl.nullish(), type: z.enum(["image", "video", "text"]), visibility: storyInput.shape.visibility.default("friends") })
        .refine((s) => (s.type === "text" ? s.design?.texts.length : s.url), "Add a photo, a video or some text first."),
      req.body,
    );
    const s: any = await q(
      db.from("stories").insert({ user_id: uid(req), media_url: b.type === "text" ? null : b.url, media_type: b.type, content: b.content || null, design: b.design ?? null, visibility: b.visibility, expires_at: new Date(Date.now() + 864e5).toISOString() }).select("id").single(),
    );
    res.status(201);
    return { id: s.id, ...(await rpc("sm_story", { viewer: uid(req), sid: s.id })) };
  }),
);
stories.get(
  "/:id",
  h(async (req) => {
    const s = await rpc("sm_story", { viewer: uid(req), sid: id(req) });
    if (!s) throw new HttpError(404, "This story has ended or isn't shared with you.");
    return s;
  }),
);
/** The caption, text, background and audience can change while the story is live. The photo or video stays. */
stories.patch(
  "/:id",
  h(async (req) => {
    const old = await myStory(req);
    const b = parse(storyInput.partial(), req.body);
    if (old.media_type === "text" && b.design !== undefined && !b.design?.texts.length) throw new HttpError(422, "Write something first.");
    await q(db.from("stories").update({ ...b, ...(b.content !== undefined && { content: b.content || null }) }).eq("id", id(req)).select("id"));
    return rpc("sm_story", { viewer: uid(req), sid: id(req) });
  }),
);
stories.post("/:id/view", h(async (req) => void (await rpc("sm_view_story", { viewer: uid(req), sid: id(req) }))));
const myStory = async (req: any) => {
  const s: any[] = await q(db.from("stories").select("id, media_type").eq("id", id(req)).eq("user_id", uid(req)).limit(1));
  if (!s.length) throw new HttpError(404, "This story is no longer available.");
  return s[0];
};
stories.get("/:id/viewers", h(async (req) => { await myStory(req); return rpc("sm_story_viewers", { sid: id(req) }); }));
stories.delete("/:id", h(async (req) => { await myStory(req); await q(db.from("stories").delete().eq("id", id(req)).select("id")); }));

export const reports = Router();
reports.post(
  "/",
  limit("report", 20, 3600),
  h(async (req, res) => {
    const b = parse(z.object({ type: z.enum(["post", "comment", "user", "listing", "message"]), id: uuid, reason: z.string().trim().min(2).max(100), description: z.string().trim().max(1000).nullish() }), req.body);
    await q(db.from("reports").insert({ reporter_id: uid(req), reported_id: b.id, reported_type: b.type, reason: b.reason, description: b.description || null }).select("id"));
    res.status(201);
    return { ok: true };
  }),
);

export const uploads = Router();
/** Files go straight from the device to Cloudinary, so a 2 GB server never holds them in memory. */
uploads.get("/config", limit("upload", 120, 600), h(async () => {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_UPLOAD_PRESET) throw new HttpError(503, "Uploads are not set up yet.");
  return { url: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/auto/upload`, preset: process.env.CLOUDINARY_UPLOAD_PRESET, max_bytes: { image: 10_000_000, video: 100_000_000 } };
}));
