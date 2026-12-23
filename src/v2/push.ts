import { db, rpc } from "./core";
import { isOnline } from "./realtime";

/**
 * Phone notifications through Expo's push service. Message text is deliberately not included:
 * private conversations should not pass through a third party or sit on a lock screen.
 */
export function push(userIds: string[], n: { title: string; body: string; url: string }): void {
  const targets = (userIds || []).filter((i) => !isOnline(i));
  if (!targets.length) return;
  void (async () => {
    const { data } = await db.from("push_tokens").select("token, user_id").in("user_id", targets);
    if (!data?.length) return;
    const badges = await rpc<Record<string, number>>("sm_badges", { ids: [...new Set(data.map((t) => t.user_id))] });
    const res = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data.slice(0, 100).map((t) => ({ to: t.token, title: n.title, body: n.body, sound: "default", badge: badges[t.user_id], data: { url: n.url } }))),
      signal: AbortSignal.timeout(8000),
    });
    const out: any = await res.json().catch(() => null);
    const dead = data.filter((_, i) => out?.data?.[i]?.details?.error === "DeviceNotRegistered").map((t) => t.token);
    if (dead.length) await db.from("push_tokens").delete().in("token", dead);
  })().catch((e) => console.error("[push]", e.message));
}
