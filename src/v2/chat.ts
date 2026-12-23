import { z } from "zod";
import { db, HttpError, mediaItem, q, rpc, uuid } from "./core";
import { push } from "./push";
import { emitTo, forgetMembers } from "./realtime";
import { domainEvents } from "../events/domainEvents";

export const sendInput = z
  .object({
    content: z.string().trim().max(4000).nullish(),
    media: z.array(mediaItem).max(10).default([]),
    reply_to: uuid.nullish(),
    client_id: z.string().max(64).nullish(),
  })
  .refine((m) => m.content || m.media.length, "Write something first.");
export type SendInput = z.infer<typeof sendInput>;

interface Sent {
  message: any;
  duplicate: boolean;
  member_ids: string[];
  push_ids: string[];
  chat: { type: string; name: string | null };
}

/** The single way a message enters the system: app, web, sockets, REST and personas all go through here. */
export async function sendMessage(
  sender: string,
  chatId: string,
  input: Partial<SendInput>,
  extra: { kind?: string; prompt_tokens?: number; completion_tokens?: number; cost?: number; forwarded?: boolean } = {},
) {
  const out = await rpc<Sent>("sm_send_message", {
    cid: chatId,
    sender,
    body: input.content || null,
    files: input.media ?? [],
    reply: input.reply_to ?? null,
    client: input.client_id ?? null,
    msg_kind: extra.kind ?? "text",
    p_tokens: extra.prompt_tokens ?? 0,
    c_tokens: extra.completion_tokens ?? 0,
    cost: extra.cost ?? 0,
    fwd: extra.forwarded ?? false,
  });
  if (!out.duplicate) {
    emitTo(out.member_ids, "message", out.message);
    if (out.message.kind === "text") {
      if (out.chat.type === "direct") domainEvents.emit("MESSAGE_SENT", { chatId, senderId: sender });
      const who = out.message.sender?.name || "Someone";
      push(out.push_ids, {
        title: out.chat.type === "group" ? `${who} in ${out.chat.name || "your group"}` : who,
        body: out.message.content ? "Sent you a message" : "Sent you a photo or file",
        url: `/chat/${chatId}`,
      });
    }
  }
  return out.message;
}

export async function markRead(userId: string, chatId: string) {
  const r = await rpc<{ last_read: string; receipts: boolean; member_ids: string[] }>("sm_mark_read", { viewer: userId, cid: chatId });
  emitTo(r.receipts ? r.member_ids : userId, "read", { chat_id: chatId, user_id: userId, last_read: r.last_read });
  return { last_read: r.last_read };
}

export const openDirect = (a: string, b: string) => rpc<string>("sm_open_direct", { a, b });
export const openListing = (buyer: string, lid: string) => rpc<string>("sm_open_listing", { buyer, lid });

export const memberIds = async (chatId: string) => (await rpc<string[]>("sm_member_ids", { cid: chatId })) || [];

export async function membership(chatId: string, userId: string) {
  const row: any = await q(db.from("chat_participants").select("role, chats!inner(is_group_chat, name)").eq("chat_id", chatId).eq("user_id", userId).maybeSingle());
  if (!row) throw new HttpError(403, "You are not in this conversation.", "NOT_MEMBER");
  return { role: row.role as string, group: row.chats.is_group_chat as boolean };
}

export async function requireGroupAdmin(chatId: string, userId: string) {
  const m = await membership(chatId, userId);
  if (!m.group) throw new HttpError(400, "This is not a group.");
  if (m.role !== "admin") throw new HttpError(403, "Only group admins can do that.");
}

/** Tells every member's open screens that name, members or settings changed. */
export async function chatChanged(chatId: string, alsoTell: string[] = []) {
  forgetMembers(chatId);
  emitTo([...new Set([...(await memberIds(chatId)), ...alsoTell])], "chat", { chat_id: chatId });
}

export const systemNote = (actor: string, chatId: string, text: string) => sendMessage(actor, chatId, { content: text }, { kind: "system" });
