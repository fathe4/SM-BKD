import { Router } from "express";
import { z } from "zod";
import { ALLOW_LEVELS, DEFAULT_EXTENDED_PRIVACY_SETTINGS, MessageRetentionPeriod, VISIBILITY_LEVELS } from "../../models/privacy-settings.model";
import { redisService } from "../../services/redis.service";
import { db, h, HttpError, mediaUrl, page, parse, q, rpc, uid, uuid } from "../core";
import { refreshBadge } from "../notify";
import { personName, username } from "./auth";

const r = Router();

const me = async (userId: string) => {
  const [profile, row, unread, chatUnread, requests] = await Promise.all([
    rpc("sm_profile", { viewer: userId, uname: userId }),
    q(db.from("users").select("email, role").eq("id", userId).single()) as Promise<any>,
    db.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("is_read", false),
    rpc<number>("sm_chat_unread", { viewer: userId }),
    db.from("friendships").select("id", { count: "exact", head: true }).eq("addressee_id", userId).eq("status", "pending"),
  ]);
  return { ...profile, email: row.email, role: row.role, counts: { notifications: unread.count ?? 0, chats: chatUnread, requests: requests.count ?? 0 } };
};
r.get("/", h((req) => me(uid(req))));

r.patch(
  "/",
  h(async (req) => {
    const text = (n: number) => z.string().trim().max(n).nullable().optional();
    const b = parse(
      z.object({
        first_name: personName.optional(),
        last_name: z.string().trim().max(50).optional(),
        username: username.optional(),
        bio: text(300),
        avatar: mediaUrl.nullable().optional(),
        cover: mediaUrl.nullable().optional(),
        location: text(100),
        occupation: text(100),
        education: text(100),
        relationship_status: text(40),
        birth_date: z.iso.date("Enter a valid date.").refine((d) => Date.parse(d) < Date.now(), "Enter a valid date.").nullable().optional(),
        interests: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      }),
      req.body,
    );
    const { avatar, cover, location, occupation, education, relationship_status, birth_date, interests, ...names } = b;
    const user: any = { ...names };
    if (avatar !== undefined) user.profile_picture = avatar;
    if (cover !== undefined) user.cover_picture = cover;
    if (location !== undefined) user.location = location;
    if (Object.values(user).some((v) => v !== undefined)) {
      const { error } = await db.from("users").update(user).eq("id", uid(req));
      if (error?.code === "23505") throw new HttpError(409, "That username is taken.", "username");
      if (error) throw new Error(error.message);
    }
    const profile = Object.fromEntries(Object.entries({ location, occupation, education, relationship_status, birth_date, interests }).filter(([, v]) => v !== undefined));
    if (Object.keys(profile).length) await q(db.from("profiles").upsert({ user_id: uid(req), ...profile }, { onConflict: "user_id" }).select("user_id"));
    await redisService.delete(redisService.keys.userBasic(uid(req))).catch(() => 0);
    return me(uid(req));
  }),
);

// ───────────── privacy settings
const vis = z.enum(VISIBILITY_LEVELS as [string, ...string[]]);
const allow = z.enum(ALLOW_LEVELS as [string, ...string[]]);
const settingsSchema = z
  .object({
    baseSettings: z.object({ profileVisibility: vis, showOnlineStatus: z.boolean(), showLastActive: z.boolean() }).partial(),
    allowFriendRequests: allow,
    showInSearch: z.boolean(),
    postsDefaultVisibility: vis,
    showFriendsList: vis,
    messageSettings: z
      .object({ allowMessagesFrom: allow, messageRetentionPeriod: z.enum(MessageRetentionPeriod), allowMessageReadReceipts: z.boolean(), allowForwarding: z.boolean() })
      .partial(),
  })
  .partial();
const merge = (a: any, b: any) => ({
  ...a,
  ...b,
  baseSettings: { ...a.baseSettings, ...b?.baseSettings },
  messageSettings: { ...a.messageSettings, ...b?.messageSettings },
});
const settingsOf = async (userId: string) => {
  const row: any = await q(db.from("user_privacy_settings").select("settings").eq("user_id", userId).maybeSingle());
  return merge(DEFAULT_EXTENDED_PRIVACY_SETTINGS, row?.settings);
};
r.get("/settings", h((req) => settingsOf(uid(req))));
r.patch(
  "/settings",
  h(async (req) => {
    const next = merge(await settingsOf(uid(req)), parse(settingsSchema, req.body));
    await q(db.from("user_privacy_settings").upsert({ user_id: uid(req), settings: next }, { onConflict: "user_id" }).select("id"));
    return next;
  }),
);

// ───────────── notifications
r.get("/notifications", h((req) => { const p = page(req); return rpc("sm_notifications", { viewer: uid(req), before: p.before, lim: p.lim }); }));
r.post(
  "/notifications/read",
  h(async (req) => {
    const b = parse(z.object({ id: uuid.optional() }), req.body ?? {});
    let query = db.from("notifications").update({ is_read: true }).eq("user_id", uid(req)).eq("is_read", false);
    if (b.id) query = query.eq("id", b.id);
    if ((await q(query.select("id"))).length) refreshBadge(uid(req));
  }),
);

r.get("/saved", h((req) => { const p = page(req, 10); return rpc("sm_saved_posts", { viewer: uid(req), before: p.before, lim: p.lim }); }));

r.post(
  "/push",
  h(async (req) => {
    const b = parse(z.object({ token: z.string().regex(/^Expo(nent)?PushToken\[[^\]]+\]$/), platform: z.enum(["ios", "android"]) }), req.body);
    await q(db.from("push_tokens").upsert({ ...b, user_id: uid(req), updated_at: new Date().toISOString() }).select("token"));
  }),
);
r.delete("/push", h(async (req) => void (await q(db.from("push_tokens").delete().eq("user_id", uid(req)).eq("token", String(req.body?.token || "")).select("token")))));
export default r;
