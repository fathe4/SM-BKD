import "dotenv/config";
import compression from "compression";
import cors from "cors";
import express, { Application, Request, Response } from "express";
import helmet from "helmet";
import http from "http";
import { corsOrigins } from "./config/origins";
import { setupHousekeepingJob } from "./jobs/housekeepingJob";
import { requireAdmin } from "./middlewares/adminAuth";
import { authenticate } from "./middlewares/authenticate";
import { errorHandler } from "./middlewares/errorHandler";
import { redisService } from "./services/redis.service";
import v2 from "./v2";
import { db, errorResponder, hit, HttpError, limit } from "./v2/core";
import { startRealtime } from "./v2/realtime";
import { stripeWebhook } from "./v2/routes/billing";

import authRoutes from "./routes/authRoutes";
import chatRoutes from "./routes/chatRoutes";
import commentRoutes from "./routes/commentRoutes";
import friendshipRoutes from "./routes/friendshipRoutes";
import marketplaceRoutes from "./routes/marketplaceRoutes";
import messageRoutes from "./routes/messageRoutes";
import notificationRoutes from "./routes/notificationRoutes";
import photoRoutes from "./routes/photoRoutes";
import postRoutes from "./routes/postRoutes";
import privacySettingsRoutes from "./routes/privacySettingsRoutes";
import profilePictureRoutes from "./routes/profilePictureRoutes";
import profileRoutes from "./routes/profileRoutes";
import searchRoutes from "./routes/searchRoutes";
import standaloneCommentRoutes from "./routes/standaloneCommentRoutes";
import statsRoutes from "./routes/statsRoutes";
import storyRoutes from "./routes/story.routes";
import subscriptionRoutes from "./routes/subscription.routes";
import transactionRoutes from "./routes/transactionRoutes";
import userRoutes from "./routes/userRoutes";

redisService.initialize();

const app: Application = express();
export const server = http.createServer(app);
const port = Number(process.env.PORT) || 5000;
const v1 = process.env.API_PREFIX || "/api/v1";

// Exactly one proxy (nginx) sits in front, so req.ip is the visitor and cannot be faked with a header.
app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));
app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" }, contentSecurityPolicy: false }));
app.use(cors({ origin: corsOrigins, credentials: true, maxAge: 86400 }));

app.get("/health", async (_req, res) => {
  const { error } = await db.from("subscription_tiers").select("id").limit(1);
  res.status(error ? 503 : 200).json({ status: error ? "error" : "success" });
});

// Stripe signs the raw bytes, so this must run before any body parser. The old address keeps working.
const webhook = async (req: Request, res: Response) => {
  try {
    await stripeWebhook(req.body, String(req.headers["stripe-signature"] || ""));
    res.json({ received: true });
  } catch (e: any) {
    console.error("[stripe]", e.message);
    // 400 for a bad signature; 500 makes Stripe retry when our side failed.
    res.status(e.type === "StripeSignatureVerificationError" ? 400 : 500).json({ received: false });
  }
};
app.post([`${v1}/payments/webhook`, "/api/v2/billing/webhook"], express.raw({ type: "application/json", limit: "1mb" }), webhook);

app.use(express.json({ limit: "256kb" }));
app.use(compression());

app.use("/api/v2", v2);

/**
 * v1 only serves the admin panel now. Members use v2.
 * Everything except signing in requires a staff account, which closes the open and unowned routes v1 had.
 */
app.use(`${v1}/auth/register`, (_req, _res, next) => next(new HttpError(410, "Please update the app.")));
app.use(`${v1}/auth`, limit("v1auth", 60, 900, (r) => r.ip || "?"), (req, _res, next) => {
  const email = String(req.body?.email || "").toLowerCase().slice(0, 200);
  if (!email) return next();
  hit(`login:${email}`, 10, 900).then((ok) => next(ok ? undefined : new HttpError(429, "Too many attempts. Please wait and try again.")), next);
}, authRoutes);
app.use(v1, authenticate, requireAdmin);
app.use(`${v1}/profiles`, profileRoutes);
app.use(`${v1}/profile-pictures`, profilePictureRoutes);
app.use(`${v1}/search`, searchRoutes);
app.use(`${v1}/users`, userRoutes);
app.use(`${v1}/posts`, postRoutes);
app.use(`${v1}/posts`, commentRoutes);
app.use(`${v1}/comments`, standaloneCommentRoutes);
app.use(`${v1}/friendships`, friendshipRoutes);
app.use(`${v1}/privacy-settings`, privacySettingsRoutes);
app.use(`${v1}/messages`, messageRoutes);
app.use(`${v1}/chats`, chatRoutes);
app.use(`${v1}/photos`, photoRoutes);
app.use(`${v1}/notifications`, notificationRoutes);
app.use(`${v1}/marketplace`, marketplaceRoutes);
app.use(`${v1}/stories`, storyRoutes);
app.use(`${v1}/subscriptions`, subscriptionRoutes);
app.use(`${v1}/transactions`, transactionRoutes);
app.use(`${v1}/stats`, statsRoutes);

app.use((_req, _res, next) => next(new HttpError(404, "Not found")));
app.use("/api/v2", errorResponder);
app.use(errorHandler);

if (process.env.NODE_ENV !== "test") {
  startRealtime(server);
  setupHousekeepingJob();
  if (process.env.BOTS_ENABLED !== "false") {
    // Loaded only when needed: the bot code and its LLM clients are a large part of the server's memory.
    require("./jobs/aiEngagementJob").setupAiEngagementJob();
    require("./jobs/botVisitsJob").setupBotVisitsJob();
    require("./services/simulation/behaviorPlanner.service").BehaviorPlannerService.init();
    void require("./services/simulation/aiPresenceService").AiPresenceService.init();
  }
  server.listen(port, () => console.log(`API ready on :${port} (bots ${process.env.BOTS_ENABLED !== "false" ? "on" : "off"})`));

  const stop = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.on("unhandledRejection", (e: any) => console.error("[unhandled]", e?.stack || e));
}

export default app;
