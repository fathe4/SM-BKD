/**
 * Live behaviour against a running local API: every setting, message expiry, notifications and badges, Redis, stories.
 *   yarn e2e:live     (takes up to a minute: it waits for the real clean-up job)
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import Redis from "ioredis";
import { io, Socket } from "socket.io-client";

const BASE = process.env.E2E_URL || "http://localhost:5050";
const local = /localhost|127\.0\.0\.1/;
if (!local.test(BASE) || !local.test(process.env.SUPABASE_URL || "") || !local.test(process.env.REDIS_URL || "")) throw new Error("local only");
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!);
const redis = new Redis(process.env.REDIS_URL!);
const tag = Date.now().toString(36);
let passed = 0;
const failures: string[] = [];
const check = (name: string, ok: unknown, detail?: unknown) => {
  if (ok) passed++;
  else failures.push(`${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`);
};
type U = { id: string; token: string; username: string; sock: Socket; got: Record<string, any[]> };
async function call(method: string, path: string, who: U | null, body?: unknown) {
  const res = await fetch(`${BASE}/api/v2${path}`, { method, headers: { "Content-Type": "application/json", ...(who && { Authorization: `Bearer ${who.token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { s: res.status, b: text ? JSON.parse(text) : null };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => unknown, ms = 1500) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (await fn()) return true;
  return false;
}
const emit = (u: U, ev: string, data: any): Promise<any> => u.sock.timeout(4000).emitWithAck(ev, data);
async function user(name: string): Promise<U> {
  const username = `${name}_${tag}`;
  const r = await call("POST", "/auth/register", null, { email: `${username}@example.test`, password: "local-Test-pass1", username, first_name: name, last_name: "Test" });
  if (r.s !== 201) throw new Error(`register ${r.s} ${JSON.stringify(r.b)}`);
  const u: any = { username, token: r.b.token, got: {} };
  u.id = (await call("GET", "/me", u)).b.id;
  u.sock = await open(u);
  return u;
}
async function open(u: any): Promise<Socket> {
  const s = io(BASE, { auth: { token: u.token }, transports: ["websocket"], forceNew: true });
  for (const e of ["message", "message_update", "read", "notification", "presence", "expired"]) {
    u.got[e] ??= [];
    s.on(e, (d: any) => u.got[e].push(d));
  }
  await new Promise<void>((ok, no) => (s.on("connect", ok), s.on("connect_error", no)));
  return s;
}

async function main() {
  const [ana, ben, cam] = await Promise.all(["lana", "lben", "lcam"].map(user));
  const set = (u: U, b: any) => call("PATCH", "/me/settings", u, b);
  const counts = async (u: U) => (await call("GET", "/me", u)).b.counts;
  const befriend = async (a: U, b: U) => { await call("POST", `/people/${b.id}/request`, a); return call("POST", `/people/${a.id}/accept`, b); };

  // ── defaults and saving
  const def = (await call("GET", "/me/settings", ana)).b;
  check("settings have defaults", def.messageSettings.messageRetentionPeriod && def.baseSettings.profileVisibility, def);
  const one = (await set(ana, { showInSearch: false })).b;
  check("changing one setting keeps the rest", one.showInSearch === false && one.messageSettings.messageRetentionPeriod === def.messageSettings.messageRetentionPeriod);
  check("settings survive a reload", (await call("GET", "/me/settings", ana)).b.showInSearch === false);
  check("nonsense values are refused", (await set(ana, { allowFriendRequests: "whatever" })).s === 422);
  await set(ana, { showInSearch: true });

  // ── who can reach me
  await set(ana, { allowFriendRequests: "nobody" });
  check("friend requests: no one", (await call("POST", `/people/${ana.id}/request`, ben)).s === 403);
  await set(ana, { allowFriendRequests: "friends_of_friends" });
  check("friend requests: friends of friends blocks strangers", (await call("POST", `/people/${ana.id}/request`, ben)).s === 403);
  await set(ana, { allowFriendRequests: "everyone", messageSettings: { allowMessagesFrom: "friends" } });
  check("messages: friends blocks strangers", (await call("POST", "/chats/direct", ben, { user_id: ana.id })).s === 403);
  const before = (await call("GET", "/people/suggestions?limit=20", ben)).b;
  check("friend request goes through", (await befriend(ben, ana)).b?.state === "friends");
  check("messages: friends lets a friend in", (await call("POST", "/chats/direct", ben, { user_id: ana.id })).s === 200);
  await call("POST", `/people/${cam.id}/request`, ben).then(() => call("POST", `/people/${ben.id}/accept`, cam));
  await set(ana, { allowFriendRequests: "friends_of_friends" });
  check("friend requests: friend of a friend may ask", (await call("POST", `/people/${ana.id}/request`, cam)).b?.state === "outgoing");
  await call("POST", `/people/${ana.id}/remove`, cam);

  // ── visibility
  const listOf = (v: U, o: U) => call("GET", `/people/${o.id}/friends`, v).then((r) => r.b?.people?.length ?? 0);
  await set(ana, { showFriendsList: "public" });
  check("friends list: everyone", (await listOf(cam, ana)) === 1);
  await set(ana, { showFriendsList: "friends" });
  check("friends list: friends", (await listOf(cam, ana)) === 0 && (await listOf(ben, ana)) === 1);
  await set(ana, { showFriendsList: "private" });
  check("friends list: only me", (await listOf(ben, ana)) === 0 && (await listOf(ana, ana)) === 1);

  // ── Redis cache
  const key = `c:suggest:${ben.id}`;
  await call("GET", "/people/suggestions", ben);
  check("suggestions are cached in Redis", (await redis.exists(key)) === 1);
  const stat = async () => Number(/keyspace_hits:(\d+)/.exec(await redis.info("stats"))![1]);
  const h0 = await stat();
  for (let i = 0; i < 5; i++) await call("GET", "/people/suggestions", ben);
  check("repeat visits hit the cache", (await stat()) - h0 >= 5, (await stat()) - h0);
  check("new friends leave the suggestions at once", before.some((p: any) => p.id === ana.id) && !(await call("GET", "/people/suggestions?limit=20", ben)).b.some((p: any) => p.id === ana.id));
  check("the cache expires by itself", (await redis.ttl(key)) > 0);

  // ── presence setting
  await emit(ben, "watch", { ids: [ana.id] });
  check("online shows to a friend", (await emit(ben, "watch", { ids: [ana.id] })).data.includes(ana.id));
  await set(ana, { baseSettings: { showOnlineStatus: false } });
  check("online can be hidden", !(await emit(ben, "watch", { ids: [ana.id] })).data.includes(ana.id));

  // ── live messages: speed, read, receipts, badge on a second device
  const cid = (await call("POST", "/chats/direct", ben, { user_id: ana.id })).b.id;
  const second: any = { ...ana, got: {} };
  second.sock = await open(second);
  const times: number[] = [];
  for (let i = 0; i < 50; i++) {
    const n = ana.got.message.length, t = performance.now();
    void emit(ben, "send", { chat_id: cid, content: `m${i}`, client_id: `c${i}-${tag}` });
    while (ana.got.message.length === n && performance.now() - t < 2000) await new Promise((r) => setImmediate(r));
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  check("50 of 50 messages arrive live, in order", ana.got.message.length === 50 && ana.got.message.every((m, i) => m.content === `m${i}`), ana.got.message.length);
  check("the second device gets them too", await until(() => second.got.message.length === 50));
  check("one unread chat on the badge", (await counts(ana)).chats === 1);
  await emit(ana, "read", { chat_id: cid });
  check("sender sees 'read' live", await until(() => ben.got.read.some((d) => d.user_id === ana.id)));
  check("reading on one device clears the other", await until(() => second.got.read.some((d: any) => d.user_id === ana.id)) && (await counts(ana)).chats === 0);
  await set(ana, { messageSettings: { allowMessageReadReceipts: false } });
  ben.got.read.length = 0;
  await emit(ben, "send", { chat_id: cid, content: "secretly read" });
  await emit(ana, "read", { chat_id: cid });
  await wait(200);
  check("read receipts off: sender is not told", !ben.got.read.some((d) => d.user_id === ana.id) && (await call("GET", `/chats/${cid}`, ben)).b.peer.last_read === null);

  // ── delete and expiry
  const say = async (u: U, content: string) => (await emit(u, "send", { chat_id: cid, content })).data;
  const gone = await say(ben, "delete me");
  await call("DELETE", `/messages/${gone.id}`, ben);
  check("delete for everyone is live", await until(() => ana.got.message_update.some((m) => m.id === gone.id && m.deleted && !m.content)));
  const { data: raw } = await db.from("messages").select("content").eq("id", gone.id).single();
  check("deleted text is erased from the database", raw!.content === null);
  const periods: [string, number][] = [["one_day", 1], ["one_week", 7], ["one_month", 30], ["three_months", 91], ["six_months", 182], ["one_year", 365]];
  for (const [p, days] of periods) {
    await set(ben, { messageSettings: { messageRetentionPeriod: p } });
    const m = await say(ben, p);
    const { data } = await db.from("messages").select("auto_delete_at, created_at").eq("id", m.id).single();
    const d = (Date.parse(data!.auto_delete_at) - Date.parse(data!.created_at)) / 864e5;
    check(`keep messages: ${p}`, Math.abs(d - days) <= 3, d);
  }
  const timed = await say(ben, "expires");
  await db.from("messages").update({ auto_delete_at: new Date(Date.now() - 1000).toISOString() }).eq("id", timed.id);
  await set(ben, { messageSettings: { messageRetentionPeriod: "after_read" } });
  const unreadOne = await say(ben, "read by nobody yet");
  const readOne = await say(ben, "read long ago");
  await emit(ana, "read", { chat_id: cid });
  await db.from("messages").update({ read_at: new Date(Date.now() - 2 * 3600e3).toISOString() }).eq("id", readOne.id);
  const fresh = await say(ben, "after read, still unread");
  await set(ben, { messageSettings: { messageRetentionPeriod: "forever" } });
  const kept = await say(ben, "stays");
  check("the clean-up job removes expired messages from open screens", await until(() => { const ids = ana.got.expired.flatMap((e) => e.ids); return ids.includes(timed.id) && ids.includes(readOne.id); }, 65_000), ana.got.expired);
  const left = (await call("GET", `/chats/${cid}/messages`, ana)).b.messages.map((m: any) => m.id);
  check("only the expired ones are gone", !left.includes(timed.id) && !left.includes(readOne.id) && left.includes(fresh.id) && left.includes(unreadOne.id) && left.includes(kept.id));

  // ── notifications
  const post = (await call("POST", "/posts", ana, { content: "hello", visibility: "public" })).b;
  await call("POST", "/me/notifications/read", ana);
  await until(async () => (await counts(ana)).notifications === 0);
  ana.got.notification.length = second.got.notification.length = 0;
  await call("PUT", `/posts/${post.id}/reaction`, ben, { type: "love" });
  check("a reaction notifies live", await until(() => ana.got.notification.some((n) => n.type === "reaction")));
  check("badge goes up", (await counts(ana)).notifications === 1);
  await call("PUT", `/posts/${post.id}/reaction`, ben, { type: "haha" });
  check("changing a reaction does not notify again", (await counts(ana)).notifications === 1);
  await call("DELETE", `/posts/${post.id}/reaction`, ben);
  check("taking it back removes the notification", (await counts(ana)).notifications === 0);
  const com = (await call("POST", `/posts/${post.id}/comments`, ben, { content: "nice" })).b;
  check("a comment notifies", (await counts(ana)).notifications === 1);
  second.got.notification.length = 0;
  await call("POST", "/me/notifications/read", ana);
  check("reading clears the badge on other devices", (await counts(ana)).notifications === 0 && (await until(() => second.got.notification.some((n: any) => n.quiet))));
  await call("DELETE", `/comments/${com.id}`, ben);
  check("a deleted comment leaves no dead notification", !(await call("GET", "/me/notifications", ana)).b.notifications.some((n: any) => n.reference_id === com.id));
  await call("PUT", `/posts/${post.id}/reaction`, ana, { type: "like" });
  check("my own reaction does not notify me", (await counts(ana)).notifications === 0);

  // ── stories
  const text = { t: "Hello 👋", x: 0.5, y: 0.4, s: 0.09, r: -8, f: 1, c: "#ffffff", a: "center", b: 1 };
  const st = await call("POST", "/stories", ana, { type: "text", design: { bg: 3, texts: [text] } });
  check("text-only story", st.s === 201 && st.b.items[0].design.texts[0].t === text.t && st.b.items[0].url === null, st);
  const sid = st.b?.items?.[0]?.id;
  check("empty story refused", (await call("POST", "/stories", ana, { type: "text", design: { bg: 1, texts: [] } })).s === 422);
  check("off-screen text refused", (await call("POST", "/stories", ana, { type: "text", design: { bg: 1, texts: [{ ...text, x: 4 }] } })).s === 422);
  check("friend opens the shared link", (await call("GET", `/stories/${sid}`, ben)).s === 200);
  check("friends-only story link is closed to others", (await call("GET", `/stories/${sid}`, cam)).s === 404);
  const ed = await call("PATCH", `/stories/${sid}`, ana, { content: "caption", visibility: "public", design: { bg: 5, texts: [{ ...text, t: "Edited" }] } });
  check("edit after posting", ed.b?.items?.[0]?.design.texts[0].t === "Edited" && ed.b.items[0].content === "caption", ed);
  check("made public: the link opens for others", (await call("GET", `/stories/${sid}`, cam)).s === 200);
  check("only the owner edits", (await call("PATCH", `/stories/${sid}`, ben, { content: "x" })).s === 404);
  await db.from("stories").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", sid);
  check("an ended story's link says so", (await call("GET", `/stories/${sid}`, ben)).s === 404);

  for (const u of [ana, ben, cam, second]) u.sock.disconnect();
  await db.from("users").delete().in("id", [ana.id, ben.id, cam.id]);
  console.log(`${passed} passed, ${failures.length} failed  (message delivery: median ${times[25].toFixed(1)} ms, slowest ${times[49].toFixed(1)} ms)`);
  failures.forEach((f) => console.log("  ✗", f));
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
