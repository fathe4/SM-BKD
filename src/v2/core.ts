import { NextFunction, Request, RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { supabaseAdmin } from "../config/supabase";
import { redisService } from "../services/redis.service";

export const db = supabaseAdmin!;

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Errors the SQL functions raise on purpose, mapped to what the client should see. */
const DB_ERRORS: Record<string, [number, string]> = {
  NOT_MEMBER: [403, "You are not in this conversation."],
  BLOCKED: [403, "You can't interact with this person."],
  NOT_ALLOWED: [403, "This person's privacy settings don't allow that."],
  SELF: [400, "You can't do that with your own account."],
  NO_USER: [404, "That account is no longer available."],
  NO_LISTING: [404, "This listing is no longer available."],
  NO_REQUEST: [409, "That request is no longer pending."],
};

export async function rpc<T = any>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) fail(error);
  return data as T;
}

export function fail(error: { message: string; code?: string }): never {
  const known = DB_ERRORS[error.message];
  if (known) throw new HttpError(known[0], known[1], error.message);
  if (error.code === "22P02") throw new HttpError(400, "That link is not valid.");
  throw new Error(`db: ${error.message}`);
}

/** Unwraps a query result, turning database errors into exceptions. */
export async function q<T>(query: PromiseLike<{ data: T; error: any }>): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) fail(error);
  return data as NonNullable<T>;
}

export const h =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res)
      .then((out) => {
        if (!res.headersSent) out === undefined ? res.status(204).end() : res.json(out);
      })
      .catch(next);
  };

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new HttpError(422, issue?.message || "Please check what you entered.", String(issue?.path?.[0] ?? ""));
}

export const uuid = z.guid("That link is not valid.");
export const id = (req: Request, name = "id") => parse(uuid, req.params[name]);
export const uid = (req: Request) => req.auth!.id;

const pageSchema = z.object({
  before: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s))).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(50).optional().catch(undefined),
  offset: z.coerce.number().int().min(0).max(5000).optional().catch(undefined),
});
export function page(req: Request, def = 20) {
  const p = pageSchema.parse({ before: req.query.before, limit: req.query.limit, offset: req.query.offset });
  return { before: p.before ?? null, lim: p.limit ?? def, off: p.offset ?? 0 };
}

/**
 * Redis cache for answers that are slow to work out and fine to be a little old. Messages, unread counts and
 * privacy are never cached: those must always be right. Without Redis everything still works, only slower.
 */
const loading = new Map<string, Promise<unknown>>();
export async function cached<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const client = redisService.isReady() ? redisService.getClient() : null;
  const hit = await client?.get(`c:${key}`).catch(() => null);
  if (hit) return JSON.parse(hit);
  // Many people asking at the same moment share one database call.
  let p = loading.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load().finally(() => loading.delete(key));
    loading.set(key, p);
    p.then((v) => client?.set(`c:${key}`, JSON.stringify(v), "EX", seconds)).catch(() => {});
  }
  return p;
}
export const uncache = async (...keys: string[]) => {
  if (redisService.isReady()) await redisService.getClient().del(...keys.map((k) => `c:${k}`)).catch(() => 0);
};

/** Which of these haven't been noted under this key in the last day. Without Redis, all of them. */
export async function firstToday(key: string, ids: string[]): Promise<string[]> {
  if (!redisService.isReady()) return ids;
  try {
    const tx = redisService.getClient().multi();
    ids.forEach((i) => tx.sadd(key, i));
    tx.expire(key, 86400, "NX");
    const out = await tx.exec();
    return ids.filter((_, i) => out?.[i]?.[1] === 1);
  } catch {
    return ids;
  }
}

/** Text used inside LIKE: wildcards typed by the user must be literal. */
export const like = (s: string) => s.trim().slice(0, 60).replace(/[\\%_]/g, "\\$&");

const cloud = process.env.CLOUDINARY_CLOUD_NAME || "";
/** Only files uploaded to our own Cloudinary folder may be attached: no trackers or arbitrary hosts. */
export const mediaUrl = z
  .string()
  .max(600)
  .refine((u) => u.startsWith(`https://res.cloudinary.com/${cloud}/`), "Upload the file first.");
export const mediaItem = z.object({ url: mediaUrl, type: z.enum(["image", "video", "audio", "file"]), name: z.string().max(120).optional() });

// ───────────── auth
export interface Auth {
  id: string;
  role: string;
}
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: Auth;
    }
  }
}

function secret(name: string): string {
  const v = process.env[name];
  if (!v || v.length < 24) throw new Error(`${name} must be set to a random string of at least 24 characters`);
  return v;
}
export const ACCESS_TTL = 60 * 60;
const accessSecret = secret("JWT_SECRET");
const refreshSecret = secret("JWT_REFRESH_SECRET");
if (accessSecret === refreshSecret) throw new Error("JWT_SECRET and JWT_REFRESH_SECRET must be different");

export const signAccess = (user: { id: string; role: string }) =>
  jwt.sign({ id: user.id, role: user.role }, accessSecret, { algorithm: "HS256", expiresIn: ACCESS_TTL });
export const signRefresh = (user: { id: string }) =>
  jwt.sign({ id: user.id }, refreshSecret, { algorithm: "HS256", expiresIn: "60d" });

type Account = { id: string; role: string; is_active: boolean; password_changed_at: string | null };
const accounts = new Map<string, { at: number; user: Account | null }>();
export const forgetAccount = (userId: string) => accounts.delete(userId);

async function account(userId: string): Promise<Account | null> {
  const hit = accounts.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit.user;
  const user = await q(db.from("users").select("id, role, is_active, password_changed_at").eq("id", userId).maybeSingle());
  if (accounts.size > 5000) accounts.clear();
  accounts.set(userId, { at: Date.now(), user: user as Account | null });
  return user as Account | null;
}

export async function verify(token: string | undefined, kind: "access" | "refresh" = "access"): Promise<Auth> {
  const denied = new HttpError(401, "Please sign in again.", "AUTH");
  if (!token) throw denied;
  let claims: { id: string; iat: number };
  try {
    claims = jwt.verify(token, kind === "access" ? accessSecret : refreshSecret, { algorithms: ["HS256"] }) as any;
  } catch {
    throw denied;
  }
  const user = await account(claims.id);
  if (!user || !user.is_active) throw denied;
  // Changing the password signs out every other device.
  if (user.password_changed_at && claims.iat * 1000 < Date.parse(user.password_changed_at) - 1000) throw denied;
  return { id: user.id, role: user.role };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  verify(req.headers.authorization?.replace(/^Bearer /, ""))
    .then((a) => {
      req.auth = a;
      next();
    })
    .catch(next);
};

// ───────────── rate limits (Redis when available, memory otherwise)
const memory = new Map<string, { n: number; until: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of memory) if (v.until < now) memory.delete(k);
}, 60_000).unref();

export async function hit(key: string, max: number, seconds: number): Promise<boolean> {
  if (redisService.isReady()) {
    try {
      const client = redisService.getClient() as any;
      const n = await client.incr(`rl:${key}`);
      if (n === 1) await client.expire(`rl:${key}`, seconds);
      return n <= max;
    } catch {
      /* fall through to memory */
    }
  }
  const now = Date.now();
  const e = memory.get(key);
  if (!e || e.until < now) {
    memory.set(key, { n: 1, until: now + seconds * 1000 });
    return true;
  }
  return ++e.n <= max;
}

export const limit =
  (name: string, max: number, seconds: number, by: (req: Request) => string = (r) => r.auth?.id || r.ip || "?"): RequestHandler =>
  (req, res, next) => {
    hit(`${name}:${by(req)}`, max, seconds)
      .then((ok) => {
        if (ok) return next();
        res.setHeader("Retry-After", String(seconds));
        next(new HttpError(429, "Too many attempts. Please wait a moment and try again.", "RATE"));
      })
      .catch(next);
  };

export function errorResponder(err: any, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(`[error] ${_req.method} ${_req.path}:`, err.stack || err.message);
  res.status(status).json({
    status: "error",
    message: status >= 500 ? "Something went wrong on our side. Please try again." : err.message,
    code: err.code,
  });
}
