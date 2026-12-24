import { db } from "./core";
import { push } from "./push";
import { emitTo } from "./realtime";

export async function notify(n: { user_id: string; actor_id: string; type: string; reference_id: string; content: string; url?: string; post_id?: string }) {
  if (n.user_id === n.actor_id && n.type !== "boost") return;
  const { data, error } = await db
    .from("notifications")
    .insert({ user_id: n.user_id, actor_id: n.actor_id, reference_type: n.type, reference_id: n.reference_id, content: n.content })
    .select("id")
    .single();
  if (error) return console.error("[notify]", error.message);
  emitTo(n.user_id, "notification", { id: data.id, type: n.type, content: n.content, post_id: n.post_id });
  push([n.user_id], { title: n.content, body: "", url: n.url || "/notifications" });
}

/** The badge on this person's other screens should follow. Carries no text, so nothing pops up. */
export const refreshBadge = (userId: string) => emitTo(userId, "notification", { quiet: true });

/** Undoing something also takes back the notification about it. */
export async function unnotify(type: string, referenceIds: string[]) {
  if (!referenceIds.length) return;
  const { data } = await db.from("notifications").delete().eq("reference_type", type).in("reference_id", referenceIds).select("user_id");
  new Set((data ?? []).map((n) => n.user_id as string)).forEach(refreshBadge);
}

export async function nameOf(userId: string): Promise<string> {
  const { data } = await db.from("users").select("first_name, last_name").eq("id", userId).maybeSingle();
  return data ? `${data.first_name} ${data.last_name}`.trim() : "Someone";
}
