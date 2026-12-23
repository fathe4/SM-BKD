import { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { notify } from "../notify";
import { db, h, HttpError, id, limit, page, parse, q, rpc, uid, uuid } from "../core";

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_not_configured", { typescript: true, maxNetworkRetries: 1, timeout: 15_000 });
const site = () => (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
const r = Router();

const cents = (n: number) => Math.round(n * 100);
/** Prices come from the boost_pricing table only; nothing the client sends about money is used. */
async function price(days: number) {
  const tiers: any[] = await q(db.from("boost_pricing").select("*").eq("is_active", true));
  const t = tiers.find((x) => days >= x.min_days && (x.max_days == null || days <= x.max_days));
  if (!t) throw new HttpError(422, "That length isn't available.");
  const full = Number(t.base_price_per_day) * days;
  return { days, full: cents(full) / 100, discount_percent: t.discount_percent, amount: cents(full * (1 - t.discount_percent / 100)) / 100 };
}
const days = z.coerce.number().int().min(1, "Choose at least 1 day.").max(30, "Choose up to 30 days.");

r.get("/boosts/quote", h((req) => price(parse(days, req.query.days))));
r.get("/boosts", h((req) => { const p = page(req, 20); return rpc("sm_my_boosts", { viewer: uid(req), before: p.before, lim: p.lim }); }));

async function checkout(req: any, p: { amount: number; type: "boost" | "subscription"; reference: string; name: string; back: string }) {
  const user: any = await q(db.from("users").select("email").eq("id", uid(req)).single());
  const payment: any = await q(
    db.from("payments").insert({ user_id: uid(req), amount: p.amount, currency: "usd", status: "pending", reference_id: p.reference, reference_type: p.type, payment_method: "stripe" }).select("id").single(),
  );
  // The phone app pays in the browser too. /app-return then opens the app again. "exp://" is the app inside Expo Go, for development only.
  const app = typeof req.body?.app === "string" && (/^dambala:\/\/\/?$/.test(req.body.app) || (process.env.NODE_ENV !== "production" && /^exp:\/\/[\w.:-]+\/--\/$/.test(req.body.app))) ? req.body.app : req.body?.app ? "dambala://" : null;
  const back = (ok: number) => `${site()}${app ? `/app-return?app=${encodeURIComponent(app)}&to=${encodeURIComponent(p.back)}&` : `${p.back}?`}paid=${ok}${ok ? "&session={CHECKOUT_SESSION_ID}" : ""}`;
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: cents(p.amount), product_data: { name: p.name } } }],
    customer_email: user.email,
    client_reference_id: payment.id,
    success_url: back(1),
    cancel_url: back(0),
    metadata: { payment_id: payment.id },
  });
  return { url: session.url };
}

r.post(
  "/boosts",
  limit("boost", 20, 3600),
  h(async (req) => {
    const b = parse(z.object({ post_id: uuid, days, country: z.string().trim().max(80).nullish() }), req.body);
    const post: any = await q(db.from("posts").select("user_id, visibility, is_deleted").eq("id", b.post_id).maybeSingle());
    if (!post || post.is_deleted) throw new HttpError(404, "This post is not available.");
    if (post.user_id !== uid(req)) throw new HttpError(403, "You can only boost your own posts.");
    if (post.visibility !== "public") throw new HttpError(422, "Make the post public before boosting it.");
    const active = await q(db.from("post_boosts").select("id").eq("post_id", b.post_id).eq("status", "active").gt("expires_at", new Date().toISOString()).limit(1));
    if (active.length) throw new HttpError(409, "This post is already being boosted.");
    const p = await price(b.days);
    // Unpaid attempts for the same post are replaced, not piled up.
    await q(db.from("post_boosts").update({ status: "cancelled" }).eq("post_id", b.post_id).eq("status", "pending_payment").select("id"));
    const boost: any = await q(
      db
        .from("post_boosts")
        .insert({ post_id: b.post_id, user_id: uid(req), days: b.days, amount: p.amount, country: b.country || null, estimated_reach: 0, status: "pending_payment", expires_at: new Date(Date.now() + b.days * 864e5).toISOString() })
        .select("id")
        .single(),
    );
    return checkout(req, { amount: p.amount, type: "boost", reference: boost.id, name: `Post boost · ${b.days} day${b.days > 1 ? "s" : ""}`, back: "/boost" });
  }),
);
r.delete(
  "/boosts/:id",
  h(async (req) => {
    const rows = await q(db.from("post_boosts").update({ status: "cancelled" }).eq("id", id(req)).eq("user_id", uid(req)).in("status", ["pending_payment", "active", "pause"]).select("post_id"));
    if (!rows.length) throw new HttpError(404, "That boost has already ended.");
    await q(db.from("posts").update({ is_boosted: false }).eq("id", (rows as any)[0].post_id).select("id"));
  }),
);

r.get(
  "/plans",
  h(async (req) => ({
    plans: await q(db.from("subscription_tiers").select("*").order("price")),
    current: await rpc("sm_listing_plan", { uid: uid(req) }),
  })),
);
r.post(
  "/plans/:id/checkout",
  limit("boost", 20, 3600),
  h(async (req) => {
    const t: any = await q(db.from("subscription_tiers").select("id, name, price").eq("id", id(req)).maybeSingle());
    if (!t || Number(t.price) <= 0) throw new HttpError(422, "Choose a paid plan.");
    return checkout(req, { amount: Number(t.price), type: "subscription", reference: t.id, name: `${t.name} seller plan`, back: "/market/plans" });
  }),
);
r.get(
  "/payments",
  h((req) => q(db.from("payments").select("id, amount, currency, status, reference_type, created_at").eq("user_id", uid(req)).neq("status", "pending").order("created_at", { ascending: false }).limit(50))),
);

/** Stripe's webhook and the returning customer can both get here first; only the first one counts. */
async function settle(s: Stripe.Checkout.Session) {
  const pid = s.metadata?.payment_id;
  if (s.payment_status !== "paid" || !pid || !(await rpc("sm_complete_payment", { pid, txn: s.id }))) return;
  const p: any = await q(db.from("payments").select("user_id, reference_type, reference_id").eq("id", pid).single());
  if (p.reference_type === "boost") await notify({ user_id: p.user_id, actor_id: p.user_id, type: "boost", reference_id: p.reference_id, content: "Your boost has started. More people will see your post.", url: "/boost" });
}
/** Asked when someone comes back from paying, so a slow or missed webhook never leaves a paid boost waiting. */
r.post(
  "/confirm",
  limit("confirm", 30, 600),
  h(async (req) => {
    const { session } = parse(z.object({ session: z.string().regex(/^cs_\w{10,200}$/) }), req.body);
    const s = await stripe.checkout.sessions.retrieve(session).catch(() => null);
    const pid = s?.metadata?.payment_id;
    const mine = pid && (await q(db.from("payments").select("id").eq("id", pid).eq("user_id", uid(req)).maybeSingle()));
    if (!s || !mine) throw new HttpError(404, "We couldn't find that payment.");
    await settle(s);
    return { paid: s.payment_status === "paid" };
  }),
);

export async function stripeWebhook(body: Buffer, signature: string) {
  const event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") return;
  await settle(event.data.object as Stripe.Checkout.Session);
}
export default r;
