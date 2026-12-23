/**
 * People using the platform together: groups, marketplace chats, story audiences, friend requests, comments with replies, listings and boosts.
 * Against a running local API and database only:  yarn e2e:social
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { io, Socket } from "socket.io-client";

const BASE = process.env.E2E_URL || "http://localhost:5050";
if (!/localhost|127\.0\.0\.1/.test(BASE) || !/localhost|127\.0\.0\.1/.test(process.env.SUPABASE_URL || "")) throw new Error("local only");
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!);
const tag = Date.now().toString(36);
const img = (n: string) => `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/v1/${n}.jpg`;
let passed = 0;
const failures: string[] = [];
const check = (name: string, ok: unknown, detail?: unknown) => { if (ok) passed++; else failures.push(`${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`); };
type U = { id: string; token: string; username: string; sock: Socket; got: any[]; deleted: any[] };
async function call(method: string, path: string, who: U | null, body?: unknown) {
  const res = await fetch(`${BASE}/api/v2${path}`, { method, headers: { "Content-Type": "application/json", ...(who && { Authorization: `Bearer ${who.token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { s: res.status, b: text ? JSON.parse(text) : null };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (u: U, chat_id: string, content: string): Promise<any> => u.sock.timeout(4000).emitWithAck("send", { chat_id, content });
async function user(name: string): Promise<U> {
  const username = `${name}_${tag}`;
  const r = await call("POST", "/auth/register", null, { email: `${username}@example.test`, password: "local-Test-pass1", username, first_name: name, last_name: "Test" });
  if (r.s !== 201) throw new Error(`register ${r.s} ${JSON.stringify(r.b)}`);
  const u: any = { username, token: r.b.token, got: [], deleted: [] };
  u.id = (await call("GET", "/me", u)).b.id;
  u.sock = io(BASE, { auth: { token: u.token }, transports: ["websocket"] });
  u.sock.on("message", (m: any) => u.got.push(m));
  await new Promise<void>((ok, no) => (u.sock.on("connect", ok), u.sock.on("connect_error", no)));
  return u;
}
const befriend = async (a: U, b: U) => { await call("POST", `/people/${b.id}/request`, a); return call("POST", `/people/${a.id}/accept`, b); };

async function main() {
  const [ana, ben, cam, dee, eli, fay] = await Promise.all(["ana", "ben", "cam", "dee", "eli", "fay"].map(user));
  const everyone = [ana, ben, cam, dee, eli];
  // ana is friends with ben, cam, dee, eli. ben and fay are friends, so fay is a friend of a friend.
  for (const u of [ben, cam, dee, eli]) check("friend request accepted", (await befriend(ana, u)).s < 300);
  await befriend(ben, fay);

  // ── a group of five, everyone writing at once
  const g = (await call("POST", "/chats/group", ana, { name: "Five", member_ids: [ben.id, cam.id, dee.id, eli.id] })).b;
  check("group of five", g.member_count === 5, g);
  everyone.forEach((u) => (u.got.length = 0));
  const sent = await Promise.all(everyone.flatMap((u, i) => [0, 1, 2, 3].map((n) => send(u, g.id, `${i}-${n}`))));
  check("20 messages accepted", sent.every((x) => x?.data?.id || x?.ok), sent.find((x) => !x?.data?.id));
  await wait(300);
  for (const [i, u] of everyone.entries()) {
    const others = u.got.filter((m) => m.chat_id === g.id && m.sender_id !== u.id).map((m) => m.content);
    check(`member ${i} got the other 16 live, each once`, others.length === 16 && new Set(others).size === 16, others.length);
    const page = (await call("GET", `/chats/${g.id}/messages?limit=50`, u)).b.messages.filter((m: any) => m.kind !== "system" && /^\d-\d$/.test(m.content));
    check(`member ${i} sees all 20 in history`, new Set(page.map((m: any) => m.id)).size === 20, page.length);
  }
  check("outsider got none", fay.got.length === 0);
  check("outsider cannot write", !(await send(fay, g.id, "hi").catch(() => null))?.data?.id);
  check("each sender keeps their own name", (await call("GET", `/chats/${g.id}/messages?limit=50`, ana)).b.messages.filter((m: any) => m.content?.startsWith("2-")).every((m: any) => m.sender.id === cam.id));

  // ── forwarding, and quotes that follow an edit
  const other = (await call("POST", "/chats/direct", ana, { user_id: ben.id })).b;
  const orig = (await send(ana, g.id, "yeahh")).data;
  ana.got.length = 0;
  await call("POST", `/messages/${orig.id}/forward`, ana, { chat_ids: [other.id] });
  await wait(150);
  check("the sender's own screens hear about it", ana.got.some((m) => m.chat_id === other.id && m.forwarded === true), ana.got);
  check("that chat is now on top, for both", (await call("GET", "/chats", ana)).b.chats[0].id === other.id && (await call("GET", "/chats", ben)).b.chats[0].id === other.id);
  const answer: any = (await ben.sock.timeout(4000).emitWithAck("send", { chat_id: g.id, content: "jjj", reply_to: orig.id })).data;
  await call("PATCH", `/messages/${orig.id}`, ana, { content: "hhhyeahh" });
  const quoted = (await call("GET", `/chats/${g.id}/messages`, cam)).b.messages.find((m: any) => m.id === answer.id);
  check("a reply quotes the edited text", quoted.reply_to.content === "hhhyeahh", quoted.reply_to);

  // ── friends first in the feed, both ways, even against popular public posts
  const loud = await Promise.all([0, 1, 2].map((n) => call("POST", "/posts", fay, { content: `loud ${n} ${tag}`, visibility: "public" })));
  for (const l of loud) await db.from("posts").update({ reaction_count: 5000 }).eq("id", l.b.id);
  const byAna = (await call("POST", "/posts", ana, { content: `from ana ${tag}`, visibility: "friends" })).b;
  const byCam = (await call("POST", "/posts", cam, { content: `from cam ${tag}`, visibility: "public" })).b;
  await db.from("posts").update({ created_at: new Date(Date.now() - 20 * 36e5).toISOString() }).in("id", [byAna.id, byCam.id]);
  const top = async (u: U) => (await call("GET", "/posts/feed?limit=10", u)).b.posts.filter((x: any) => !x.sponsored)[0]?.id;
  check("ana's day-old post opens cam's feed", (await top(cam)) === byAna.id);
  check("cam's day-old post opens ana's feed", (await top(ana)) === byCam.id);

  // ── a running boost reaches a stranger, marked as sponsored, once per page, in the 4th place at the latest
  const paidPost = loud[0].b;
  const { data: running, error: boostErr } = await db.from("post_boosts").insert({ post_id: paidPost.id, user_id: fay.id, days: 7, amount: 12.6, estimated_reach: 0, status: "active", expires_at: new Date(Date.now() + 6048e5).toISOString() }).select().single();
  if (boostErr) throw boostErr;
  await db.from("posts").update({ reaction_count: 0, created_at: new Date(Date.now() - 6 * 36e5).toISOString() }).eq("id", paidPost.id);
  const seenBy = (await call("GET", "/posts/feed?limit=10", ana)).b.posts;
  const at = seenBy.findIndex((x: any) => x.id === paidPost.id);
  check("a boosted post reaches someone who isn't a friend", at >= 0 && at <= 3 && (at < 3 || seenBy[at].sponsored === true), { at, sponsored: seenBy[at]?.sponsored });
  check("and appears only once on the page", seenBy.filter((x: any) => x.id === paidPost.id).length === 1);
  await db.from("post_boosts").delete().eq("id", running.id);

  // ── views: one per person per day, never the author's own, nor from someone who may not see the post
  const watched = (await call("POST", "/posts", ana, { content: `views ${tag}`, visibility: "friends" })).b;
  const look = (u: U, ids = [watched.id]) => call("POST", "/posts/views", u, { ids });
  const views = async () => (await db.from("posts").select("view_count").eq("id", watched.id).single()).data!.view_count;
  await Promise.all([look(ana), look(ben), look(ben), look(ben, [watched.id, watched.id]), look(cam)]);
  await look(fay); // not a friend
  await call("GET", `/posts/${watched.id}`, ben); // opening it after reading it in the feed is still one view
  await wait(150);
  check("two friends looked, so two views", (await views()) === 2, await views());
  check("the number is on the post", (await call("GET", `/posts/${watched.id}`, cam)).b.view_count === 2);
  check("a bad list is refused", (await look(ben, ["nope"])).s === 400 || (await look(ben, ["nope"])).s === 422);

  // ── marketplace: two buyers, one seller, both directions
  const cat = (await call("GET", "/market/categories", ana)).b;
  const sell = (title: string) => call("POST", "/market/listings", ana, { title: `${title} ${tag}`, price: 20, category_id: cat[0].id, images: [img("x")] });
  const [bike, lamp, desk] = [(await sell("Bike")).b, (await sell("Lamp")).b, (await sell("Desk")).b];
  const c1 = (await call("POST", "/chats/listing", fay, { listing_id: bike.id })).b;
  const c2 = (await call("POST", "/chats/listing", cam, { listing_id: bike.id })).b;
  [ana, fay, cam].forEach((u) => (u.got.length = 0));
  await send(fay, c1.id, "still there?"); await send(cam, c2.id, "lower price?"); await wait(150);
  check("seller gets both buyers", ana.got.length === 2, ana.got.length);
  await send(ana, c1.id, "yes"); await send(ana, c2.id, "no"); await wait(150);
  const to = (u: U, c: string) => u.got.filter((m) => m.chat_id === c && m.sender_id === ana.id).map((m) => m.content).join();
  check("each buyer gets only their answer", to(fay, c1.id) === "yes" && to(cam, c2.id) === "no" && !fay.got.some((m) => m.chat_id === c2.id), [to(fay, c1.id), to(cam, c2.id)]);

  // ── listings on a profile
  await call("PATCH", `/market/listings/${lamp.id}`, ana, { status: "sold" });
  await db.from("marketplace_listings").update({ status: "inactive" }).eq("id", desk.id);
  const shown = async (u: U, seller = ana.id) => (await call("GET", `/market/listings?seller=${seller}`, u)).b;
  check("visitors see only what is for sale", (await shown(fay)).total === 1 && (await shown(fay)).listings[0].id === bike.id, (await shown(fay)).total);
  check("the seller sees sold and hidden too", (await shown(ana)).total === 3, (await shown(ana)).total);

  // ── who can see a story
  const story = async (visibility: string) => (await call("POST", "/stories", ana, { type: "text", visibility, design: { bg: 1, texts: [{ t: visibility, x: 0.5, y: 0.5, s: 0.1, r: 0, f: 0, c: "#ffffff", a: "center", b: 0 }] } })).b.id;
  const sees = async (u: U, sid: string) => (await call("GET", "/stories", u)).b.some((x: any) => x.items.some((i: any) => i.id === sid));
  const opens = async (u: U, sid: string) => (await call("GET", `/stories/${sid}`, u)).s === 200;
  const [sf, sp] = [await story("friends"), await story("public")];
  check("friends story: a friend sees it", (await sees(ben, sf)) && (await opens(ben, sf)));
  check("friends story: others don't, even with the link", !(await sees(fay, sf)) && !(await opens(fay, sf)));
  check("public story: anyone with the link", await opens(fay, sp));
  await call("PATCH", `/stories/${sp}`, ana, { visibility: "friends" });
  check("changed to friends: the link closes", !(await opens(fay, sp)) && (await opens(ben, sp)));
  await call("POST", `/people/${eli.id}/block`, ana);
  check("blocked person loses it", !(await opens(eli, sf)) && !(await sees(eli, sf)));

  // ── who can send a friend request
  const allow = (v: string) => call("PATCH", "/me/settings", ana, { allowFriendRequests: v });
  const ask = async (u: U) => { const s = (await call("POST", `/people/${ana.id}/request`, u)).s; if (s < 300) await call("POST", `/people/${ana.id}/remove`, u); return s; };
  const gus = await user("gus"); // knows nobody
  await allow("everyone"); check("everyone: a stranger can", (await ask(gus)) < 300);
  await allow("friends_of_friends"); check("friends of friends: fay can, gus cannot", (await ask(fay)) < 300 && (await ask(gus)) === 403);
  await allow("nobody"); check("no one: neither can", (await ask(fay)) === 403 && (await ask(gus)) === 403);
  await allow("everyone"); check("a blocked person never can", (await ask(eli)) >= 400);

  // ── deleting a comment takes its replies
  const post = (await call("POST", "/posts", ana, { content: `Comments ${tag}`, visibility: "public" })).b;
  const say = async (u: U, content: string, parent_id?: string) => (await call("POST", `/posts/${post.id}/comments`, u, { content, parent_id })).b;
  const count = async () => (await call("GET", `/posts/${post.id}`, ana)).b.comment_count;
  const p1 = await say(ben, "parent"), p2 = await say(cam, "stays");
  await say(cam, "r1", p1.id); await say(dee, "r2", p1.id); await say(ana, "r3", p1.id);
  check("five comments", (await count()) === 5, await count());
  const del = await call("DELETE", `/comments/${p1.id}`, ben);
  check("the answer carries the new count", del.b?.comment_count === 1, del);
  check("count drops by the comment and its three replies", (await count()) === 1, await count());
  const left = (await call("GET", `/posts/${post.id}/comments`, ana)).b.comments;
  check("only the other comment is left", left.length === 1 && left[0].id === p2.id);
  check("no replies left", (await call("GET", `/posts/${post.id}/comments?parent=${p1.id}`, ana)).b.comments.length === 0);
  check("their notifications are gone", !(await call("GET", "/me/notifications", ana)).b.notifications.some((n: any) => n.type === "comment" && n.actor.id !== cam.id), "left over");
  await call("DELETE", `/comments/${p1.id}`, ben);
  check("deleting twice changes nothing", (await count()) === 1);

  // ── boost checkout (only when a Stripe test key is set)
  if (process.env.STRIPE_SECRET_KEY?.startsWith("sk_test")) {
    const start = await call("POST", "/billing/boosts", ana, { post_id: post.id, days: 3, app: "https://evil.example/" });
    check("Stripe page opens", start.s < 300 && /^https:\/\/checkout\.stripe\.com\//.test(start.b.url), start);
    const sid = /(cs_test_\w+)/.exec(start.b.url)?.[1];
    check("unpaid is not started", (await call("POST", "/billing/confirm", ana, { session: sid })).b.paid === false);
    check("someone else's payment is not theirs to confirm", (await call("POST", "/billing/confirm", ben, { session: sid })).s === 404);
    check("made-up payment refused", (await call("POST", "/billing/confirm", ana, { session: "cs_test_madeup0000000" })).s === 404);
    check("shown as not paid", (await call("GET", "/billing/boosts", ana)).b.boosts[0]?.status === "pending_payment");
  }

  const all = [...everyone, fay, gus];
  all.forEach((u) => u.sock.disconnect());
  await db.from("users").delete().in("id", all.map((u) => u.id));
  console.log(`${passed} passed, ${failures.length} failed`);
  failures.forEach((f) => console.log("  ✗", f));
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
