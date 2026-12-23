import http from "http";
import { Server, Socket } from "socket.io";
import { corsOrigins } from "../config/origins";
import { hit, rpc, uuid, verify } from "./core";
import { markRead, sendInput, sendMessage } from "./chat";

/**
 * Rooms are joined by the server only:
 *   u:<id>  every device of one person (all private events go here)
 *   p:<id>  people allowed to see that person's presence
 */
let io: Server | null = null;
const online = new Map<string, number>();
export const isOnline = (userId: string) => (online.get(userId) ?? 0) > 0;

export function emitTo(userIds: string | string[], event: string, payload: unknown) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (io && ids.length) io.to(ids.map((i) => `u:${i}`)).emit(event, payload);
}
export const emitPresence = (userId: string, isOn: boolean) => io?.to(`p:${userId}`).emit("presence", { user_id: userId, online: isOn });

// Typing fires on every keystroke burst, so membership is cached briefly instead of queried each time.
const members = new Map<string, { at: number; ids: string[] }>();
export const forgetMembers = (chatId: string) => members.delete(chatId);
async function chatMembers(chatId: string): Promise<string[]> {
  const c = members.get(chatId);
  if (c && Date.now() - c.at < 30_000) return c.ids;
  const ids = (await rpc<string[]>("sm_member_ids", { cid: chatId })) || [];
  if (members.size > 2000) members.clear();
  members.set(chatId, { at: Date.now(), ids });
  return ids;
}

type Ack = ((r: { ok: boolean; error?: string; code?: string; data?: unknown }) => void) | undefined;

export function startRealtime(server: http.Server): Server {
  io = new Server(server, {
    path: "/socket.io",
    cors: { origin: corsOrigins, credentials: true },
    transports: ["websocket", "polling"],
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 64_000,
    perMessageDeflate: false, // a deflate context per socket costs far more RAM than it saves here
  });

  io.use((socket, next) => {
    verify(socket.handshake.auth?.token)
      .then((a) => {
        socket.data.id = a.id;
        next();
      })
      .catch(() => next(new Error("AUTH")));
  });

  io.on("connection", (socket) => {
    const me: string = socket.data.id;
    socket.join(`u:${me}`);
    online.set(me, (online.get(me) ?? 0) + 1);
    if (online.get(me) === 1) emitPresence(me, true);

    const on = (event: string, max: number, fn: (data: any) => Promise<unknown>) =>
      socket.on(event, async (data: any, ack: Ack) => {
        const reply = typeof ack === "function" ? ack : undefined;
        try {
          if (!(await hit(`ws:${event}:${me}`, max, 60))) return reply?.({ ok: false, error: "Slow down a little.", code: "RATE" });
          reply?.({ ok: true, data: await fn(data) });
        } catch (e: any) {
          if (!e.status) console.error(`[socket] ${event}:`, e.message);
          reply?.({ ok: false, error: e.status ? e.message : "Something went wrong.", code: e.code });
        }
      });

    on("send", 90, async (d) => sendMessage(me, uuid.parse(d?.chat_id), sendInput.parse(d)));
    on("read", 240, async (d) => markRead(me, uuid.parse(d?.chat_id)));
    on("typing", 120, async (d) => {
      const ids = await chatMembers(uuid.parse(d?.chat_id));
      if (!ids.includes(me)) return;
      emitTo(ids.filter((i) => i !== me), "typing", { chat_id: d.chat_id, user_id: me, typing: !!d.typing });
    });
    on("watch", 60, async (d) => {
      const wanted = (Array.isArray(d?.ids) ? d.ids : []).filter((i: unknown) => uuid.safeParse(i).success).slice(0, 100);
      for (const room of socket.rooms) if (room.startsWith("p:")) socket.leave(room);
      const allowed = await rpc<string[]>("sm_presence_allowed", { viewer: me, ids: wanted });
      allowed.forEach((i) => socket.join(`p:${i}`));
      return allowed.filter((i) => isOnline(i) || personaOnline(i));
    });

    socket.on("disconnect", () => {
      const left = (online.get(me) ?? 1) - 1;
      if (left > 0) online.set(me, left);
      else {
        online.delete(me);
        emitPresence(me, false);
      }
    });
  });
  return io;
}

let personaOnline: (id: string) => boolean = () => false;
export const setPersonaPresence = (fn: (id: string) => boolean) => (personaOnline = fn);

/** Drops live connections, e.g. after a password change or account deletion. */
export const kick = (userId: string) => io?.in(`u:${userId}`).disconnectSockets(true);
export const getServer = () => io;
export type { Socket };
