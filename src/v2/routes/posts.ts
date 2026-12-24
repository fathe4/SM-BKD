import { Router } from "express";
import { z } from "zod";
import { domainEvents } from "../../events/domainEvents";
import { ReactionType } from "../../models/interaction.model";
import { PostFeelingType } from "../../models/post.model";
import { db, firstToday, h, HttpError, id, limit, mediaItem, page, parse, q, rpc, uid, uuid } from "../core";
import { nameOf, notify, unnotify } from "../notify";
import { emitTo } from "../realtime";

const r = Router();
const visibility = z.enum(["public", "friends", "private"]);
const reaction = z.object({ type: z.enum(ReactionType) });

const visible = async (viewer: string, pid: string) => {
  const p = await rpc("sm_post", { viewer, pid });
  if (!p) throw new HttpError(404, "This post is not available.");
  return p;
};
async function mine(table: string, rowId: string, userId: string) {
  const row: any = await q(db.from(table).select("user_id").eq("id", rowId).maybeSingle());
  if (!row) throw new HttpError(404, "This is no longer available.");
  if (row.user_id !== userId) throw new HttpError(403, "You can only change your own.");
}

r.get(
  "/feed",
  h(async (req) => {
    const p = page(req, 10);
    const feed = await rpc("sm_feed", { viewer: uid(req), before: p.before, lim: p.lim });
    // One promoted post in the 4th place of every page. If it is already further down this page it moves up, so a paid boost
    // always counts; if the reader sees it in the first three places anyway, the next one gets the spot.
    const skip = String(req.query.seen || "").split(",").filter((i) => uuid.safeParse(i).success).slice(0, 50);
    const top = feed.posts.slice(0, 3).map((x: any) => x.id);
    const [boost] = await rpc<any[]>("sm_feed_boosts", { viewer: uid(req), seen: [...skip, ...top], lim: 1 });
    if (boost) {
      feed.posts = feed.posts.filter((x: any) => x.id !== boost.id);
      feed.posts.splice(Math.min(3, feed.posts.length), 0, { ...boost, sponsored: true });
    }
    return feed;
  }),
);

/** One view per person, per post, per day. */
async function countViews(viewer: string, ids: string[]) {
  const fresh = await firstToday(`viewed:${viewer}`, ids);
  if (fresh.length) await rpc("sm_view_posts", { viewer, ids: fresh });
}
/** Posts that were really on screen, sent by the website and the app in small batches. */
r.post(
  "/views",
  limit("views", 60, 60),
  h(async (req) => {
    const { ids } = parse(z.object({ ids: z.array(uuid).min(1).max(50) }), req.body);
    await countViews(uid(req), [...new Set(ids)]);
    return { ok: true };
  }),
);

const newPost = z
  .object({
    content: z.string().trim().max(5000).default(""),
    visibility: visibility.default("public"),
    feeling: z.enum(PostFeelingType).nullish(),
    location: z.string().trim().max(100).nullish(),
    media: z.array(mediaItem.extend({ type: z.enum(["image", "video"]) })).max(10).default([]),
  })
  .refine((p) => p.content || p.media.length, "Write something or add a photo.");

r.post(
  "/",
  limit("post", 30, 3600),
  h(async (req, res) => {
    const b = parse(newPost, req.body);
    const pid = await rpc<string>("sm_create_post", { author: uid(req), body: b.content, vis: b.visibility, feel: b.feeling ?? null, place: b.location || null, files: b.media });
    if (b.visibility !== "private") {
      const friends = await rpc<string[]>("sm_friend_list", { uid: uid(req) });
      emitTo(friends, "feed", { author_id: uid(req) });
    }
    // Personas may only ever see public posts.
    if (b.visibility === "public") domainEvents.emit("POST_CREATED", { postId: pid, authorId: uid(req) });
    res.status(201);
    return visible(uid(req), pid);
  }),
);
r.get(
  "/:id",
  h(async (req) => {
    const p = await visible(uid(req), id(req));
    if (p.author.id !== uid(req)) void countViews(uid(req), [p.id]).catch(() => 0);
    return p;
  }),
);
r.patch(
  "/:id",
  h(async (req) => {
    await mine("posts", id(req), uid(req));
    const b = parse(z.object({ content: z.string().trim().max(5000), visibility }).partial(), req.body);
    if (b.content === "" && !(await visible(uid(req), id(req))).media.length) throw new HttpError(422, "Write something or delete the post.");
    await q(db.from("posts").update({ ...b, ...(b.content !== undefined && { edited_at: new Date().toISOString() }) }).eq("id", id(req)).select("id"));
    return visible(uid(req), id(req));
  }),
);
r.delete("/:id", h(async (req) => { await mine("posts", id(req), uid(req)); await q(db.from("posts").update({ is_deleted: true }).eq("id", id(req)).select("id")); }));

async function react(kind: "post" | "comment", target: string, owner: string, userId: string, type: string, postId: string) {
  const had: any = await q(db.from("reactions").select("id").eq("user_id", userId).eq("target_type", kind).eq("target_id", target).maybeSingle());
  const row: any = await q(db.from("reactions").upsert({ user_id: userId, target_type: kind, target_id: target, reaction_type: type }, { onConflict: "user_id,target_type,target_id" }).select("id").single());
  if (!had) await notify({ user_id: owner, actor_id: userId, type: "reaction", reference_id: row.id, content: `${await nameOf(userId)} reacted to your ${kind}`, post_id: postId });
  if (!had && kind === "post") domainEvents.emit("POST_INTERACTION", { userId, authorId: owner });
}
const unreact = async (kind: string, target: string, userId: string) => {
  const gone: any[] = await q(db.from("reactions").delete().eq("user_id", userId).eq("target_type", kind).eq("target_id", target).select("id"));
  await unnotify("reaction", gone.map((r) => r.id));
};

r.put("/:id/reaction", limit("react", 120, 60), h(async (req) => { const p = await visible(uid(req), id(req)); await react("post", p.id, p.author.id, uid(req), parse(reaction, req.body).type, p.id); }));
r.delete("/:id/reaction", h(async (req) => void (await unreact("post", id(req), uid(req)))));
r.get(
  "/:id/reactions",
  h(async (req) => {
    await visible(uid(req), id(req));
    return rpc("sm_reactors", { viewer: uid(req), pid: id(req), lim: 50 });
  }),
);
r.put(
  "/:id/save",
  h(async (req) => {
    await visible(uid(req), id(req));
    const had = await q(db.from("saved_items").select("id").eq("user_id", uid(req)).eq("item_type", "post").eq("item_id", id(req)).limit(1));
    if (!had.length) await q(db.from("saved_items").insert({ user_id: uid(req), item_type: "post", item_id: id(req) }).select("id"));
  }),
);
r.delete("/:id/save", h(async (req) => void (await q(db.from("saved_items").delete().eq("user_id", uid(req)).eq("item_type", "post").eq("item_id", id(req)).select("id")))));

// ───────────── comments
r.get(
  "/:id/comments",
  h(async (req) => {
    await visible(uid(req), id(req));
    const p = page(req);
    const parent = req.query.parent ? parse(uuid, req.query.parent) : null;
    return rpc("sm_comments", { viewer: uid(req), pid: id(req), parent, before: p.before, lim: p.lim });
  }),
);
r.post(
  "/:id/comments",
  limit("comment", 30, 60),
  h(async (req, res) => {
    const post = await visible(uid(req), id(req));
    const b = parse(
      z.object({ content: z.string().trim().max(2000).default(""), parent_id: uuid.nullish(), media: z.array(mediaItem).max(1).default([]) }).refine((c) => c.content || c.media.length, "Write a comment first."),
      req.body,
    );
    let parent: any = null;
    if (b.parent_id) {
      parent = await q(db.from("comments").select("id, user_id, post_id, parent_id").eq("id", b.parent_id).eq("is_deleted", false).maybeSingle());
      if (!parent || parent.post_id !== post.id) throw new HttpError(404, "That comment was deleted.");
    }
    // Replies stay one level deep: answering a reply attaches to the same thread.
    const row: any = await q(db.from("comments").insert({ post_id: post.id, user_id: uid(req), content: b.content, media: b.media, parent_id: parent ? parent.parent_id || parent.id : null }).select("id").single());
    const name = await nameOf(uid(req));
    const url = `/posts/${post.id}`;
    if (parent) await notify({ user_id: parent.user_id, actor_id: uid(req), type: "comment", reference_id: row.id, content: `${name} replied to your comment`, url, post_id: post.id });
    if (post.author.id !== parent?.user_id) await notify({ user_id: post.author.id, actor_id: uid(req), type: "comment", reference_id: row.id, content: `${name} commented on your post`, url, post_id: post.id });
    res.status(201);
    return rpc("sm_comment", { viewer: uid(req), cid: row.id });
  }),
);
export const comments = Router();
comments.delete(
  "/:id",
  h(async (req) => {
    const c: any = await q(db.from("comments").select("user_id, post_id, posts!inner(user_id)").eq("id", id(req)).maybeSingle());
    if (!c) return;
    if (c.user_id !== uid(req) && c.posts.user_id !== uid(req)) throw new HttpError(403, "You can only delete your own comments.");
    // The database deletes the replies along with it, so their notifications go too.
    const replies: any[] = await q(db.from("comments").select("id").eq("parent_id", id(req)));
    await q(db.from("comments").update({ is_deleted: true }).eq("id", id(req)).select("id"));
    await unnotify("comment", [id(req), ...replies.map((x) => x.id)]);
    return { comment_count: ((await q(db.from("posts").select("comment_count").eq("id", c.post_id).single())) as any).comment_count };
  }),
);
comments.put(
  "/:id/like",
  limit("react", 120, 60),
  h(async (req) => {
    const c: any = await q(db.from("comments").select("user_id, post_id").eq("id", id(req)).eq("is_deleted", false).maybeSingle());
    if (!c) throw new HttpError(404, "That comment was deleted.");
    await visible(uid(req), c.post_id);
    await react("comment", id(req), c.user_id, uid(req), "like", c.post_id);
  }),
);
comments.delete("/:id/like", h(async (req) => void (await unreact("comment", id(req), uid(req)))));
export default r;
