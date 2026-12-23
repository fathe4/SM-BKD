/**
 * End-to-end checks against a running API and the local database (never point this at production).
 *   BOTS_ENABLED=false yarn dev      then      yarn e2e
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { io, Socket } from "socket.io-client";

const BASE = process.env.E2E_URL || "http://localhost:5050";
if (!/localhost|127\.0\.0\.1/.test(BASE) || !/localhost|127\.0\.0\.1/.test(process.env.SUPABASE_URL || "")) throw new Error("local only");
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!);
const tag = Date.now().toString(36);
const img = (n: string) => `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/v1/${n}.jpg`;

let passed = 0;
const failures: string[] = [];
const check = (name: string, ok: unknown, detail?: unknown) => {
  if (ok) passed++;
  else failures.push(`${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`);
};
type U = { name: string; id: string; token: string; refresh: string; username: string; sock: Socket; got: Record<string, any[]> };

async function call(method: string, path: string, who?: U | null, body?: unknown) {
  const res = await fetch(`${BASE}/api/v2${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(who && { Authorization: `Bearer ${who.token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { s: res.status, b: text ? JSON.parse(text) : null };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const emit = (u: U, ev: string, data: any): Promise<any> => u.sock.timeout(4000).emitWithAck(ev, data);

async function user(name: string): Promise<U> {
  const username = `${name}_${tag}`;
  const r = await call("POST", "/auth/register", null, { email: `${username}@example.test`, password: "local-Test-pass1", username, first_name: name, last_name: "Test" });
  if (r.s !== 201) throw new Error(`register ${r.s} ${JSON.stringify(r.b)}`);
  const u: any = { name, username, token: r.b.token, refresh: r.b.refresh_token, got: {} };
  u.id = (await call("GET", "/me", u)).b.id;
  u.sock = io(BASE, { auth: { token: u.token }, transports: ["websocket"] });
  for (const e of ["message", "message_update", "read", "typing", "chat", "notification", "relation", "presence", "feed"]) {
    u.got[e] = [];
    u.sock.on(e, (d: any) => u.got[e].push(d));
  }
  await new Promise<void>((ok, no) => (u.sock.on("connect", ok), u.sock.on("connect_error", no)));
  return u;
}

async function main() {
  const [ana, ben, cam, dee] = await Promise.all(["ana", "ben", "cam", "dee"].map(user));

  // ── auth
  check("no token is refused", (await call("GET", "/me")).s === 401);
  check("wrong password", (await call("POST", "/auth/login", null, { email: `${ana.username}@example.test`, password: "nope" })).s === 401);
  check("login ignores email case", (await call("POST", "/auth/login", null, { email: `${ana.username}@EXAMPLE.test`, password: "local-Test-pass1" })).s === 200);
  check("refresh works", (await call("POST", "/auth/refresh", null, { refresh_token: ana.refresh })).s === 200);
  check("access token is not a refresh token", (await call("POST", "/auth/refresh", null, { refresh_token: ana.token })).s === 401);
  const dup = await call("POST", "/auth/register", null, { email: `x${tag}@example.test`, password: "local-Test-pass1", username: ana.username.toUpperCase(), first_name: "X" });
  check("username unique ignoring case", dup.s === 409, dup);
  const role = await call("POST", "/auth/register", null, { email: `r${tag}@example.test`, password: "local-Test-pass1", username: `r_${tag}`, first_name: "R", role: "admin" });
  check("cannot register as admin", (await call("GET", "/me", { token: role.b.token } as any)).b.role === "user");
  const v1 = (p: string, t?: string) => fetch(`${BASE}/api/v1${p}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} }).then((r) => r.status);
  check("v1 needs login", (await v1(`/photos/user/${ana.id}`)) === 401);
  check("v1 needs staff", (await v1(`/users/${ana.id}`, ben.token)) === 403);
  check("debug routes are gone", (await fetch(`${BASE}/debug/headers`)).status === 404);
  const bad = await fetch(`${BASE}/api/v2/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad" });
  check("malformed JSON gives clean JSON error", bad.status === 400 && !/stack|node_modules/.test(await bad.text()));

  // ── friends
  let r = await call("POST", `/people/${ben.id}/request`, ana);
  check("request -> outgoing", r.b?.state === "outgoing", r);
  check("other side sees incoming", (await call("GET", `/people/${ana.username}`, ben)).b.relation.state === "incoming");
  check("cannot accept own request", (await call("POST", `/people/${ben.id}/accept`, ana)).s === 409);
  check("cancel", (await call("POST", `/people/${ben.id}/remove`, ana)).b.state === "none");
  await call("POST", `/people/${ben.id}/request`, ana);
  check("decline", (await call("POST", `/people/${ana.id}/remove`, ben)).b.state === "none");
  await call("POST", `/people/${ana.id}/request`, ben);
  check("crossed requests become friends", (await call("POST", `/people/${ben.id}/request`, ana)).b.state === "friends");
  check("friend count", (await call("GET", `/people/${ana.username}`, ben)).b.friend_count === 1);
  await wait(300);
  check("live relation event", ben.got.relation.length >= 3, ben.got.relation.length);
  check("live notification", ana.got.notification.length >= 1);
  await call("POST", `/people/${cam.id}/request`, ana);
  check("request list", (await call("GET", "/people/list/incoming", cam)).b.people[0]?.id === ana.id);
  check("accept", (await call("POST", `/people/${ana.id}/accept`, cam)).b.state === "friends");

  // ── posts
  const pub = (await call("POST", "/posts", ana, { content: `hello ${tag}`, media: [{ url: img("a"), type: "image" }, { url: img("b"), type: "image" }] })).b;
  check("post has its photos in order", pub.media?.length === 2 && pub.media[0].url === img("a"), pub);
  const fr = (await call("POST", "/posts", ana, { content: "friends only", visibility: "friends", media: [{ url: img("f"), type: "image" }] })).b;
  const priv = (await call("POST", "/posts", ana, { content: "secret", visibility: "private", media: [{ url: img("p"), type: "image" }] })).b;
  check("foreign image host refused", (await call("POST", "/posts", ana, { content: "x", media: [{ url: "https://evil.example/x.jpg", type: "image" }] })).s === 422);
  check("empty post refused", (await call("POST", "/posts", ana, { content: "  " })).s === 422);
  check("friend sees friends post", (await call("GET", `/posts/${fr.id}`, ben)).s === 200);
  check("stranger does not", (await call("GET", `/posts/${fr.id}`, dee)).s === 404);
  check("nobody sees private", (await call("GET", `/posts/${priv.id}`, ben)).s === 404);
  const feedIds = async (u: U) => (await call("GET", "/posts/feed", u)).b.posts.map((p: any) => p.id);
  const [fb, fd, fa] = await Promise.all([feedIds(ben), feedIds(dee), feedIds(ana)]);
  check("feed: friend", fb.includes(pub.id) && fb.includes(fr.id) && !fb.includes(priv.id));
  check("feed: stranger", fd.includes(pub.id) && !fd.includes(fr.id));
  check("feed: self", fa.includes(priv.id));
  const ph = async (u: U) => (await call("GET", `/people/${ana.id}/photos`, u)).b.photos.length;
  check("photos: self / friend / stranger", [await ph(ana), await ph(ben), await ph(dee)].join() === "4,3,2", [await ph(ana), await ph(ben), await ph(dee)]);
  check("profile posts respect privacy", (await call("GET", `/people/${ana.id}/posts`, dee)).b.posts.length === 1);
  check("only owner edits", (await call("PATCH", `/posts/${pub.id}`, ben, { content: "hacked" })).s === 403);
  check("only owner deletes", (await call("DELETE", `/posts/${pub.id}`, ben)).s === 403);
  await call("PUT", `/posts/${pub.id}/reaction`, ben, { type: "like" });
  await call("PUT", `/posts/${pub.id}/reaction`, ben, { type: "love" });
  let p = (await call("GET", `/posts/${pub.id}`, ben)).b;
  check("changing a reaction counts once", p.reaction_count === 1 && p.my_reaction === "love", p);
  await call("DELETE", `/posts/${pub.id}/reaction`, ben);
  check("unreact", (await call("GET", `/posts/${pub.id}`, ben)).b.reaction_count === 0);
  check("react to hidden post refused", (await call("PUT", `/posts/${priv.id}/reaction`, ben, { type: "like" })).s === 404);
  const c = (await call("POST", `/posts/${pub.id}/comments`, ben, { content: "nice" })).b;
  await call("POST", `/posts/${pub.id}/comments`, ana, { content: "thanks", parent_id: c.id });
  check("comment count", (await call("GET", `/posts/${pub.id}`, ben)).b.comment_count === 2);
  check("replies", (await call("GET", `/posts/${pub.id}/comments?parent=${c.id}`, ben)).b.comments.length === 1);
  check("delete someone's comment refused", (await call("DELETE", `/comments/${c.id}`, dee)).s === 403);
  await call("PUT", `/posts/${pub.id}/save`, ben);
  check("saved", (await call("GET", "/me/saved", ben)).b.posts[0]?.id === pub.id);

  // ── paging never repeats or skips
  for (let i = 0; i < 12; i++) await call("POST", "/posts", cam, { content: `n${i} ${tag}` });
  const seen: string[] = [];
  let cur: string | null = "";
  while (cur !== null) {
    const pg: any = (await call("GET", `/people/${cam.id}/posts?limit=5${cur ? `&before=${encodeURIComponent(cur)}` : ""}`, ana)).b;
    seen.push(...pg.posts.map((x: any) => x.id));
    cur = pg.next_cursor;
  }
  check("paging", seen.length === 12 && new Set(seen).size === 12, seen.length);

  // ── direct chat
  const [d1, d2] = await Promise.all([call("POST", "/chats/direct", ana, { user_id: ben.id }), call("POST", "/chats/direct", ben, { user_id: ana.id })]);
  check("both open the same chat", d1.b.id === d2.b.id, [d1.b, d2.b]);
  const chat = d1.b.id;
  check("empty chat is not in the list", !(await call("GET", "/chats", ben)).b.chats.some((x: any) => x.id === chat));
  const t0 = Date.now();
  let ack = await emit(ana, "send", { chat_id: chat, content: "hi ben", client_id: `c1${tag}` });
  check("socket send is acknowledged", ack.ok && ack.data.client_id === `c1${tag}`, ack);
  const roundtrip = Date.now() - t0;
  const again = await emit(ana, "send", { chat_id: chat, content: "hi ben", client_id: `c1${tag}` });
  check("retry does not duplicate", again.data.id === ack.data.id);
  await wait(200);
  check("delivered live once", ben.got.message.length === 1 && ben.got.message[0].content === "hi ben", ben.got.message);
  const listed = (await call("GET", "/chats", ben)).b.chats[0];
  check("list: peer, preview, unread", listed.peer.id === ana.id && listed.last_message.content === "hi ben" && listed.unread === 1, listed);
  check("total unread", (await call("GET", "/me", ben)).b.counts.chats === 1);
  await emit(ben, "read", { chat_id: chat });
  await wait(150);
  check("read receipt arrives", ana.got.read.some((x) => x.user_id === ben.id));
  check("unread cleared", (await call("GET", `/chats/${chat}`, ben)).b.unread === 0);
  await emit(ben, "typing", { chat_id: chat, typing: true });
  await wait(100);
  check("typing", ana.got.typing[0]?.user_id === ben.id);
  const rep = await emit(ben, "send", { chat_id: chat, content: "hey", reply_to: ack.data.id });
  check("reply quotes original", rep.data.reply_to?.content === "hi ben", rep);
  // an outsider
  check("outsider: read", (await call("GET", `/chats/${chat}/messages`, dee)).s === 403);
  check("outsider: chat", (await call("GET", `/chats/${chat}`, dee)).s === 404);
  check("outsider: send", (await emit(dee, "send", { chat_id: chat, content: "x" })).ok === false);
  check("outsider: mark read", (await emit(dee, "read", { chat_id: chat })).ok === false);
  dee.sock.emit("room:join", { roomId: chat });
  dee.sock.emit("typing", { chat_id: chat, typing: true });
  await emit(ana, "send", { chat_id: chat, content: "private words" });
  await wait(200);
  check("outsider receives nothing", dee.got.message.length === 0 && !ana.got.typing.some((x) => x.user_id === dee.id));
  check("cannot spoof sender", (await emit(ben, "send", { chat_id: chat, content: "as ana?", sender: { id: ana.id }, sender_id: ana.id })).data.sender_id === ben.id);
  check("edit others' message refused", (await call("PATCH", `/messages/${ack.data.id}`, ben, { content: "x" })).s === 403);
  check("edit", (await call("PATCH", `/messages/${ack.data.id}`, ana, { content: "hi Ben!" })).b.edited === true);
  await call("DELETE", `/messages/${ack.data.id}`, ana);
  await wait(150);
  check("deletion is live and hides text", ben.got.message_update.at(-1)?.deleted === true && ben.got.message_update.at(-1)?.content === null);
  await call("DELETE", `/chats/${chat}`, ben);
  check("delete clears for me only", !(await call("GET", "/chats", ben)).b.chats.some((x: any) => x.id === chat) && (await call("GET", `/chats/${chat}/messages`, ana)).b.messages.length === 4, (await call("GET", `/chats/${chat}/messages`, ana)).b.messages.length);
  await emit(ana, "send", { chat_id: chat, content: "back again" });
  const back = (await call("GET", `/chats/${chat}/messages`, ben)).b.messages;
  check("new message brings it back without old ones", back.length === 1);
  // blocking and privacy
  await call("PATCH", "/me/settings", ben, { messageSettings: { allowMessagesFrom: "friends" } });
  check("privacy: stranger cannot open chat", (await call("POST", "/chats/direct", dee, { user_id: ben.id })).s === 403);
  await call("POST", `/people/${dee.id}/block`, cam);
  check("blocked person sees no profile", (await call("GET", `/people/${cam.username}`, dee)).s === 404);
  check("blocked person cannot unblock", (await call("POST", `/people/${cam.id}/unblock`, dee)).b.state === "blocked");
  check("blocked person cannot message", (await call("POST", "/chats/direct", dee, { user_id: cam.id })).s === 403);
  check("blocker can unblock", (await call("POST", `/people/${dee.id}/unblock`, cam)).b.state === "none");

  // ── group chat
  const g = (await call("POST", "/chats/group", ana, { name: "Trip", member_ids: [ben.id, cam.id] })).b;
  check("group created", g.type === "group" && g.member_count === 3 && g.role === "admin", g);
  await emit(ana, "send", { chat_id: g.id, content: "one" });
  await emit(ana, "send", { chat_id: g.id, content: "two" });
  await emit(ben, "read", { chat_id: g.id });
  const un = async (u: U) => (await call("GET", `/chats/${g.id}`, u)).b.unread;
  check("unread is per person", (await un(ben)) === 0 && (await un(cam)) === 2, [await un(ben), await un(cam)]);
  check("member cannot rename", (await call("PATCH", `/chats/${g.id}`, ben, { name: "x" })).s === 403);
  check("member cannot add", (await call("POST", `/chats/${g.id}/members`, ben, { user_ids: [dee.id] })).s === 403);
  check("admin adds", (await call("POST", `/chats/${g.id}/members`, ana, { user_ids: [dee.id] })).b.length === 4);
  check("admin removes", (await call("DELETE", `/chats/${g.id}/members/${dee.id}`, ana)).s === 204);
  const before = dee.got.message.length;
  await emit(ana, "send", { chat_id: g.id, content: "after dee" });
  await wait(150);
  check("removed member stops receiving", dee.got.message.length === before && (await call("GET", `/chats/${g.id}/messages`, dee)).s === 403);
  await call("DELETE", `/chats/${g.id}/members/${ana.id}`, ana);
  check("admin leaves -> new admin", (await call("GET", `/chats/${g.id}/members`, ben)).b.filter((x: any) => x.role === "admin").length === 1);
  check("mute", (await call("PATCH", `/chats/${g.id}/me`, ben, { muted: true })).s === 204 && (await call("GET", `/chats/${g.id}`, ben)).b.muted === true);

  // ── marketplace
  const cat = (await call("GET", "/market/categories", ana)).b;
  const lst = (await call("POST", "/market/listings", ana, { title: `Bike ${tag}`, description: "Good", price: 120.5, category_id: cat[0].id, location: "Toronto", images: [img("bike")] })).b;
  check("listing", lst.price === 120.5 && lst.images[0] === img("bike") && lst.mine, lst);
  check("search listing", (await call("GET", `/market/listings?q=${tag}`, ben)).b.listings[0]?.id === lst.id);
  check("price filter", (await call("GET", `/market/listings?q=${tag}&max=100`, ben)).b.total === 0);
  for (const [type, id] of [["listing", lst.id], ["user", ana.id]]) check(`report a ${type}`, (await call("POST", "/reports", ben, { type, id, reason: "Spam or scam" })).s === 201);
  check("seller cannot message self", (await call("POST", "/chats/listing", ana, { listing_id: lst.id })).s === 400);
  const [m1, m2] = [(await call("POST", "/chats/listing", ben, { listing_id: lst.id })).b, (await call("POST", "/chats/listing", dee, { listing_id: lst.id })).b];
  check("each buyer gets a separate chat", m1.id !== m2.id && m1.type === "listing" && m1.listing.id === lst.id, [m1.id, m2.id]);
  check("same buyer reuses chat", (await call("POST", "/chats/listing", ben, { listing_id: lst.id })).b.id === m1.id);
  check("buyers cannot read each other", (await call("GET", `/chats/${m1.id}/messages`, dee)).s === 403);
  await emit(ben, "send", { chat_id: m1.id, content: "available?" });
  const sellerList = (await call("GET", "/chats", ana)).b.chats;
  check("seller sees buyer and item", sellerList[0].peer.id === ben.id && sellerList[0].listing.title === `Bike ${tag}` && !sellerList.some((x: any) => x.id === m2.id));
  check("only seller edits", (await call("PATCH", `/market/listings/${lst.id}`, ben, { price: 1 })).s === 403);
  check("mark sold", (await call("PATCH", `/market/listings/${lst.id}`, ana, { status: "sold" })).b.status === "sold");
  check("sold leaves browse", (await call("GET", `/market/listings?q=${tag}`, ben)).b.total === 0);
  let made = 0, last: any;
  for (let i = 0; i < 6; i++) { last = await call("POST", "/market/listings", dee, { title: `Thing ${i}`, price: 1, images: [img("t")] }); if (last.s === 201) made++; }
  check("free plan stops at 5", made === 5 && last.s === 402, [made, last]);

  // ── boost: price from server, paid only through a signed webhook
  const quote = (await call("GET", "/billing/boosts/quote?days=7", ana)).b;
  check("quote 7 days = 12.60", quote.amount === 12.6, quote);
  check("cannot boost another's post", (await call("POST", "/billing/boosts", ben, { post_id: pub.id, days: 1 })).s === 403);
  check("cannot boost private", (await call("POST", "/billing/boosts", ana, { post_id: fr.id, days: 1 })).s === 422);
  const { data: boost } = await db.from("post_boosts").insert({ post_id: pub.id, user_id: ana.id, days: 7, amount: 12.6, estimated_reach: 0, status: "pending_payment", expires_at: new Date(Date.now() + 1e8).toISOString() }).select().single();
  const { data: pay } = await db.from("payments").insert({ user_id: ana.id, amount: 12.6, currency: "usd", status: "pending", reference_id: boost.id, reference_type: "boost", payment_method: "stripe" }).select().single();
  const hook = async (secret: string, id: string) => {
    const payload = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: { id: `cs_${tag}`, object: "checkout.session", payment_status: "paid", metadata: { payment_id: id } } } });
    return (await fetch(`${BASE}/api/v1/payments/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret }) }, body: payload })).status;
  };
  check("forged webhook refused", (await hook("whsec_forged", pay.id)) === 400);
  check("webhook accepted, twice", (await hook(process.env.STRIPE_WEBHOOK_SECRET!, pay.id)) === 200 && (await hook(process.env.STRIPE_WEBHOOK_SECRET!, pay.id)) === 200);
  check("told that the boost started", (await call("GET", "/me/notifications", ana)).b.notifications?.some((n: any) => /boost has started/i.test(n.content)));
  check("boost active", (await call("GET", "/billing/boosts", ana)).b.boosts[0]?.status === "active");
  const spons = (await call("GET", "/posts/feed?limit=5", dee)).b.posts.filter((x: any) => x.sponsored);
  check("stranger sees it as sponsored", spons.length === 1 && spons[0].id === pub.id, spons.map((x: any) => x.id));
  const tier = (await call("GET", "/billing/plans", dee)).b.plans.find((t: any) => t.name === "Standard");
  const { data: sp } = await db.from("payments").insert({ user_id: dee.id, amount: 9.99, currency: "usd", status: "pending", reference_id: tier.id, reference_type: "subscription", payment_method: "stripe" }).select().single();
  await Promise.all([hook(process.env.STRIPE_WEBHOOK_SECRET!, sp.id), hook(process.env.STRIPE_WEBHOOK_SECRET!, sp.id)]);
  const { count } = await db.from("user_subscriptions").select("id", { count: "exact", head: true }).eq("user_id", dee.id).eq("subscription_tier_id", tier.id);
  check("parallel webhooks give one subscription", count === 1, count);
  check("plan lifts the limit", (await call("GET", "/market/plan", dee)).b.limit === 25);

  // ── stories, profile, search, settings
  const st = (await call("POST", "/stories", ana, { url: img("s"), type: "image" })).b;
  const has = async (u: U) => (await call("GET", "/stories", u)).b.some((x: any) => x.user.id === ana.id);
  check("story: friend yes, stranger no", (await has(ben)) && !(await has(dee)));
  await call("POST", `/stories/${st.id}/view`, ben);
  await call("POST", `/stories/${st.id}/view`, ben);
  check("one view per person", (await call("GET", `/stories/${st.id}/viewers`, ana)).b.length === 1);
  check("viewers are private", (await call("GET", `/stories/${st.id}/viewers`, ben)).s === 404);
  const me = (await call("PATCH", "/me", ana, { bio: "Hi", avatar: img("me"), occupation: "Chef" })).b;
  check("profile update", me.avatar === img("me") && me.occupation === "Chef", me);
  check("others never see my email", !JSON.stringify((await call("GET", `/people/${ana.username}`, ben)).b).includes("@example.test"));
  check("search people", (await call("GET", `/search?q=${ana.username.slice(0, 8)}`, ben)).b.people.some((x: any) => x.id === ana.id));
  check("search with special characters", (await call("GET", `/search?q=${encodeURIComponent("%,(x)_'\"")}`, ben)).s === 200);
  await call("PATCH", "/me/settings", ana, { baseSettings: { profileVisibility: "friends" }, showInSearch: false });
  const locked = (await call("GET", `/people/${ana.username}`, dee)).b;
  check("locked profile hides details", locked.locked === true && locked.bio === undefined, locked);
  check("hidden from search", !(await call("GET", `/search?q=${ana.username.slice(0, 8)}`, dee)).b.people.some((x: any) => x.id === ana.id));
  const w = await emit(ben, "watch", { ids: [ana.id] });
  check("presence for friends", w.data?.[0] === ana.id, w);
  check("no presence for strangers", (await emit(dee, "watch", { ids: [cam.id] })).data.length === 0);
  const n = (await call("GET", "/me/notifications", ana)).b.notifications;
  check("notifications carry actor and post", n.some((x: any) => x.type === "comment" && x.post_id === pub.id && x.actor.id === ben.id), n[0]);
  await call("POST", "/me/notifications/read", ana, {});
  check("notifications read", (await call("GET", "/me", ana)).b.counts.notifications === 0);

  // ── password change and account deletion
  const pw = await call("POST", "/auth/password", cam, { current: "local-Test-pass1", password: "another-Pass-22" });
  await wait(1200);
  check("password change ends old sessions", pw.s === 200 && (await call("POST", "/auth/refresh", null, { refresh_token: cam.refresh })).s === 401);
  check("delete needs password", (await call("POST", "/auth/delete-account", dee, { password: "wrong" })).s === 403);
  check("delete account", (await call("POST", "/auth/delete-account", dee, { password: "local-Test-pass1" })).s === 204 && (await call("GET", "/me", dee)).s === 401);

  const { data: left } = await db.from("marketplace_listings").select("title, images").eq("seller_id", dee.id);
  check("deleting an account erases its content", left!.length > 0 && left!.every((l) => l.title === "Deleted" && l.images.length === 0), left);

  [ana, ben, cam, dee].forEach((u) => u.sock.disconnect());
  if (!process.env.E2E_KEEP) await db.from("users").delete().or(`id.in.(${[ana, ben, cam, dee].map((u) => u.id)}),username.eq.r_${tag}`);
  console.log(`${passed} passed, ${failures.length} failed  (message round trip ${roundtrip} ms)`);
  failures.forEach((f) => console.log("  ✗", f));
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
