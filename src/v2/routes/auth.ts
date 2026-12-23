import bcrypt from "bcryptjs";
import crypto from "crypto";
import { Router } from "express";
import { z } from "zod";
import { extractClientInfo } from "../../middlewares/ipExtractor";
import { EmailService } from "../../services/emailService";
import { IpLocationService } from "../../services/ipLocationService";
import { ACCESS_TTL, db, forgetAccount, h, HttpError, limit, parse, q, requireAuth, rpc, signAccess, signRefresh, uid, verify } from "../core";
import { kick } from "../realtime";

const r = Router();
const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200);
const password = z.string().min(8, "Use at least 8 characters for your password.").max(72, "That password is too long.");
export const personName = z.string().trim().min(1, "Enter your name.").max(50);
export const username = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.]{3,30}$/, "Usernames are 3–30 letters, numbers, dots or underscores.");
const byEmail = (req: any) => String(req.body?.email || "").toLowerCase().slice(0, 200);

const session = (user: any) => ({ token: signAccess(user), refresh_token: signRefresh(user), expires_in: ACCESS_TTL });

function trackLocation(res: any, userId: string) {
  const c = res.locals.clientInfo;
  if (!c || c.isLocalIp) return;
  IpLocationService.trackLoginLocation(userId, c.ipAddress, c.deviceToken, c.deviceType, undefined).catch((e: Error) => console.error("[location]", e.message));
}

r.use(extractClientInfo);

r.post(
  "/register",
  limit("reg", 30, 3600, (q) => q.ip || "?"),
  h(async (req, res) => {
    const b = parse(z.object({ email, password, username, first_name: personName, last_name: z.string().trim().max(50).default("") }), req.body);
    const taken = await q(db.from("users").select("id").ilike("username", b.username.replace(/_/g, "\\_")).limit(1));
    if (taken.length) throw new HttpError(409, "That username is taken.", "username");
    const { data, error } = await db
      .from("users")
      .insert({
        email: b.email,
        username: b.username,
        first_name: b.first_name,
        last_name: b.last_name,
        password_hash: await bcrypt.hash(b.password, 11),
        role: "user",
        is_active: true,
        is_verified: false,
      })
      .select("id, role")
      .single();
    if (error) {
      if (error.code === "23505") throw new HttpError(409, "An account with this email or username already exists.", "email");
      throw new Error(error.message);
    }
    trackLocation(res, data.id);
    res.status(201);
    return session(data);
  }),
);

const DUMMY = bcrypt.hashSync(crypto.randomBytes(12).toString("hex"), 10);
r.post(
  "/login",
  limit("login-ip", 40, 900, (q) => q.ip || "?"),
  limit("login", 10, 900, byEmail),
  h(async (req, res) => {
    const b = parse(z.object({ email, password: z.string().min(1, "Enter your password.").max(200) }), req.body);
    // ilike: addresses stored with capitals by the old sign-up must keep working.
    const rows: any[] = await q(db.from("users").select("id, role, is_active, password_hash").ilike("email", b.email.replace(/[%_\\]/g, "\\$&")).limit(1));
    const user = rows[0];
    // Same work and same answer whether or not the account exists.
    const ok = await bcrypt.compare(b.password, user?.password_hash || DUMMY);
    if (!user || !ok || !user.is_active) throw new HttpError(401, "That email and password don't match.", "CREDENTIALS");
    trackLocation(res, user.id);
    return session(user);
  }),
);

r.post(
  "/refresh",
  // Keyed by token, not address: the website renews every visitor's session from one server.
  limit("refresh", 60, 900, (q) => hash(String(q.body?.refresh_token || q.ip)).slice(0, 24)),
  h(async (req) => session(await verify(String(req.body?.refresh_token || ""), "refresh"))),
);

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
r.post(
  "/forgot",
  limit("forgot-ip", 10, 3600, (q) => q.ip || "?"),
  limit("forgot", 3, 3600, byEmail),
  h(async (req) => {
    const b = parse(z.object({ email }), req.body);
    const rows: any[] = await q(db.from("users").select("id, email, first_name, is_active").ilike("email", b.email.replace(/[%_\\]/g, "\\$&")).limit(1));
    const user = rows[0];
    if (user?.is_active) {
      const token = crypto.randomBytes(32).toString("hex");
      await q(db.from("users").update({ reset_password_token: hash(token), reset_password_expires: new Date(Date.now() + 3600_000).toISOString() }).eq("id", user.id).select("id"));
      EmailService.sendPasswordResetEmail(user.email, token, user.first_name).catch((e) => console.error("[reset mail]", e.message));
    }
    return { ok: true };
  }),
);

r.post(
  "/reset",
  limit("reset", 10, 3600, (q) => q.ip || "?"),
  h(async (req) => {
    const b = parse(z.object({ token: z.string().regex(/^[a-f0-9]{64}$/, "This reset link is not valid."), password }), req.body);
    const rows: any[] = await q(db.from("users").select("id, reset_password_expires").eq("reset_password_token", hash(b.token)).eq("is_active", true).limit(1));
    if (!rows[0] || Date.parse(rows[0].reset_password_expires) < Date.now()) throw new HttpError(400, "This reset link has expired. Request a new one.");
    await setPassword(rows[0].id, b.password);
    return { ok: true };
  }),
);

async function setPassword(userId: string, plain: string) {
  await q(
    db
      .from("users")
      .update({ password_hash: await bcrypt.hash(plain, 11), password_changed_at: new Date().toISOString(), reset_password_token: null, reset_password_expires: null })
      .eq("id", userId)
      .select("id"),
  );
  forgetAccount(userId);
  kick(userId);
}

async function checkPassword(userId: string, plain: string) {
  const u: any = await q(db.from("users").select("password_hash, role").eq("id", userId).single());
  if (!(await bcrypt.compare(plain, u.password_hash))) throw new HttpError(403, "Your current password is not correct.", "current");
  return u;
}

r.post(
  "/password",
  requireAuth,
  limit("pw", 6, 900),
  h(async (req) => {
    const b = parse(z.object({ current: z.string().max(200), password }), req.body);
    const u = await checkPassword(uid(req), b.current);
    await setPassword(uid(req), b.password);
    return session({ id: uid(req), role: u.role });
  }),
);

r.post(
  "/delete-account",
  requireAuth,
  limit("pw", 6, 900),
  h(async (req) => {
    const b = parse(z.object({ password: z.string().max(200) }), req.body);
    await checkPassword(uid(req), b.password);
    await rpc("sm_delete_account", { uid: uid(req) });
    forgetAccount(uid(req));
    kick(uid(req));
  }),
);
export default r;
