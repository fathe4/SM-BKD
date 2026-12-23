import { Router } from "express";
import { z } from "zod";
import { domainEvents } from "../../events/domainEvents";
import { cached, h, HttpError, id, like, limit, page, parse, rpc, uid, uncache } from "../core";
import { nameOf, notify, unnotify } from "../notify";
import { emitTo } from "../realtime";

const r = Router();
const kinds = z.enum(["friends", "incoming", "outgoing", "blocked"]);

// Walks friends of friends, which grows with every member, so each person's list is kept for five minutes.
r.get("/suggestions", h(async (req) => (await cached<unknown[]>(`suggest:${uid(req)}`, 300, () => rpc("sm_suggestions", { viewer: uid(req), lim: 20 }))).slice(0, page(req, 12).lim)));
r.get(
  "/list/:kind",
  h((req) => {
    const p = page(req);
    return rpc("sm_people", { viewer: uid(req), kind: parse(kinds, req.params.kind), owner: uid(req), q: like(String(req.query.q || "")), off: p.off, lim: p.lim });
  }),
);
r.get(
  "/:username",
  h(async (req) => {
    const p = await rpc("sm_profile", { viewer: uid(req), uname: String(req.params.username).slice(0, 60) });
    if (!p) throw new HttpError(404, "We couldn't find that person.");
    return p;
  }),
);
r.get("/:id/posts", h((req) => { const p = page(req, 10); return rpc("sm_user_posts", { viewer: uid(req), author: id(req), before: p.before, lim: p.lim }); }));
r.get("/:id/photos", h((req) => { const p = page(req, 30); return rpc("sm_user_photos", { viewer: uid(req), author: id(req), before: p.before, lim: p.lim }); }));
r.get(
  "/:id/friends",
  h((req) => {
    const p = page(req);
    return rpc("sm_visible_friends", { viewer: uid(req), owner: id(req), off: p.off, lim: p.lim });
  }),
);

r.post(
  "/:id/:action(request|accept|remove|block|unblock)",
  limit("friend", 60, 600),
  h(async (req) => {
    const me = uid(req);
    const other = id(req);
    const out = await rpc("sm_friend_action", { viewer: me, other, act: req.params.action });
    if (out.event) {
      await uncache(`suggest:${me}`, `suggest:${other}`);
      emitTo([me, other], "relation", { user_ids: [me, other], friends: out.event === "accepted" });
    }
    if (out.event === "removed" && out.friendship_id) await unnotify("friend_request", [out.friendship_id]);
    if (out.event === "requested") {
      await notify({ user_id: other, actor_id: me, type: "friend_request", reference_id: out.friendship_id, content: `${await nameOf(me)} sent you a friend request`, url: "/friends" });
    } else if (out.event === "accepted") {
      await notify({ user_id: other, actor_id: me, type: "friend_request_accepted", reference_id: out.friendship_id, content: `${await nameOf(me)} accepted your friend request` });
      domainEvents.emit("FRIENDSHIP_ACCEPTED", { requesterId: out.requester_id, addresseeId: out.addressee_id, friendshipId: out.friendship_id });
    }
    return out.relation;
  }),
);
export default r;
