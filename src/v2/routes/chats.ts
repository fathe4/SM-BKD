import { Router } from "express";
import { z } from "zod";
import { chatChanged, markRead, membership, openDirect, openListing, requireGroupAdmin, sendInput, sendMessage, systemNote } from "../chat";
import { db, h, HttpError, id, limit, mediaUrl, page, parse, q, rpc, uid, uuid } from "../core";
import { nameOf } from "../notify";
import { emitTo } from "../realtime";

const r = Router();
const chat = async (viewer: string, cid: string) => {
  const c = await rpc("sm_chat", { viewer, cid });
  if (!c) throw new HttpError(404, "This conversation is not available.");
  return c;
};
const groupInfo = z.object({ name: z.string().trim().min(1, "Give the group a name.").max(80), avatar: mediaUrl.nullable(), description: z.string().trim().max(300).nullable() });

r.get("/", h((req) => { const p = page(req, 25); return rpc("sm_chat_list", { viewer: uid(req), before: p.before, lim: p.lim }); }));
r.post("/direct", limit("newchat", 40, 3600), h(async (req) => chat(uid(req), await openDirect(uid(req), parse(uuid, req.body?.user_id)))));
r.post("/listing", limit("newchat", 40, 3600), h(async (req) => chat(uid(req), await openListing(uid(req), parse(uuid, req.body?.listing_id)))));
r.post(
  "/group",
  limit("newgroup", 20, 3600),
  h(async (req, res) => {
    const b = parse(groupInfo.partial({ avatar: true, description: true }).extend({ member_ids: z.array(uuid).min(1, "Add at least one person.").max(99) }), req.body);
    const cid = await rpc<string>("sm_create_group", { creator: uid(req), title: b.name, pic: b.avatar ?? null, members: b.member_ids });
    await systemNote(uid(req), cid, `${await nameOf(uid(req))} created the group`);
    await chatChanged(cid);
    res.status(201);
    return chat(uid(req), cid);
  }),
);
r.get("/:id", h((req) => chat(uid(req), id(req))));
r.patch(
  "/:id",
  h(async (req) => {
    await requireGroupAdmin(id(req), uid(req));
    const b = parse(groupInfo.partial(), req.body);
    await q(db.from("chats").update(b).eq("id", id(req)).select("id"));
    if (b.name) await systemNote(uid(req), id(req), `${await nameOf(uid(req))} renamed the group to “${b.name}”`);
    await chatChanged(id(req));
    return chat(uid(req), id(req));
  }),
);

r.get("/:id/messages", h((req) => { const p = page(req, 30); return rpc("sm_messages", { viewer: uid(req), cid: id(req), before: p.before, lim: p.lim }); }));
r.post("/:id/messages", limit("send", 90, 60), h(async (req, res) => { const m = await sendMessage(uid(req), id(req), parse(sendInput, req.body)); res.status(201); return m; }));
r.post("/:id/read", h((req) => markRead(uid(req), id(req))));

r.patch(
  "/:id/me",
  h(async (req) => {
    const b = parse(z.object({ muted: z.boolean() }), req.body);
    await membership(id(req), uid(req));
    await q(db.from("chat_participants").update(b).eq("chat_id", id(req)).eq("user_id", uid(req)).select("id"));
  }),
);
/** Clears the conversation for me only. The other person keeps theirs. */
r.delete(
  "/:id",
  h(async (req) => {
    await membership(id(req), uid(req));
    await rpc("sm_clear_chat", { viewer: uid(req), cid: id(req) });
    emitTo(uid(req), "chat", { chat_id: id(req) });
  }),
);

// ───────────── members
r.get("/:id/members", h(async (req) => { await membership(id(req), uid(req)); return rpc("sm_chat_members", { cid: id(req) }); }));
r.post(
  "/:id/members",
  h(async (req) => {
    await requireGroupAdmin(id(req), uid(req));
    const b = parse(z.object({ user_ids: z.array(uuid).min(1).max(50) }), req.body);
    const names = await rpc<string[]>("sm_add_members", { cid: id(req), actor: uid(req), members: b.user_ids });
    if (!names.length) throw new HttpError(409, "They are already here, or their privacy settings don't allow it.");
    await systemNote(uid(req), id(req), `${await nameOf(uid(req))} added ${names.join(", ")}`);
    await chatChanged(id(req));
    return rpc("sm_chat_members", { cid: id(req) });
  }),
);
r.patch(
  "/:id/members/:userId",
  h(async (req) => {
    await requireGroupAdmin(id(req), uid(req));
    const target = id(req, "userId");
    if (target === uid(req)) throw new HttpError(400, "Ask another admin to change your role.");
    const b = parse(z.object({ role: z.enum(["admin", "member"]) }), req.body);
    await q(db.from("chat_participants").update(b).eq("chat_id", id(req)).eq("user_id", target).select("id"));
    await chatChanged(id(req));
  }),
);
r.delete(
  "/:id/members/:userId",
  h(async (req) => {
    const target = id(req, "userId");
    const name = await nameOf(target);
    if (target === uid(req)) {
      if (!(await membership(id(req), uid(req))).group) throw new HttpError(400, "Delete the conversation instead.");
      await systemNote(uid(req), id(req), `${name} left the group`);
    } else {
      await requireGroupAdmin(id(req), uid(req));
      await systemNote(uid(req), id(req), `${await nameOf(uid(req))} removed ${name}`);
    }
    await rpc("sm_leave_chat", { viewer: target, cid: id(req) });
    await chatChanged(id(req), [target]);
  }),
);

// ───────────── single messages
export const messages = Router();
async function own(messageId: string, userId: string) {
  const m: any = await q(db.from("messages").select("id, chat_id, sender_id, is_deleted, created_at, kind").eq("id", messageId).maybeSingle());
  if (!m || m.is_deleted) throw new HttpError(404, "This message was deleted.");
  if (m.sender_id !== userId || m.kind !== "text") throw new HttpError(403, "You can only change your own messages.");
  return m;
}
async function broadcast(messageId: string, chatId: string) {
  const msg = await rpc("sm_message", { mid: messageId });
  emitTo(await rpc<string[]>("sm_member_ids", { cid: chatId }), "message_update", msg);
  return msg;
}
messages.patch(
  "/:id",
  h(async (req) => {
    const m = await own(id(req), uid(req));
    if (Date.now() - Date.parse(m.created_at) > 24 * 3600_000) throw new HttpError(403, "Messages can be edited for 24 hours.");
    const b = parse(z.object({ content: z.string().trim().min(1, "Write something first.").max(4000) }), req.body);
    await q(db.from("messages").update({ content: b.content, edited_at: new Date().toISOString() }).eq("id", m.id).select("id"));
    return broadcast(m.id, m.chat_id);
  }),
);
messages.delete(
  "/:id",
  h(async (req) => {
    const m = await own(id(req), uid(req));
    await q(db.from("messages").update({ is_deleted: true, content: null, media: [] }).eq("id", m.id).select("id"));
    await broadcast(m.id, m.chat_id);
  }),
);
messages.post(
  "/:id/forward",
  limit("send", 90, 60),
  h(async (req) => {
    const b = parse(z.object({ chat_ids: z.array(uuid).min(1).max(5) }), req.body);
    const m: any = await q(db.from("messages").select("chat_id, sender_id, content, media, is_deleted").eq("id", id(req)).maybeSingle());
    if (!m || m.is_deleted) throw new HttpError(404, "This message was deleted.");
    await membership(m.chat_id, uid(req));
    if (m.sender_id !== uid(req) && (await rpc("sm_setting", { uid: m.sender_id, path: ["messageSettings", "allowForwarding"] })) === "false")
      throw new HttpError(403, "This person doesn't allow their messages to be forwarded.");
    for (const c of b.chat_ids) await sendMessage(uid(req), c, { content: m.content, media: m.media }, { forwarded: true });
  }),
);
export default r;
