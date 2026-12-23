import { CronJob } from "cron";
import { rpc } from "../v2/core";
import { emitTo } from "../v2/realtime";

type Gone = { chat_id: string; ids: string[]; member_ids: string[] };

/** Expired messages leave the database and every open screen together. Boosts and subscriptions end here too. */
export async function housekeeping() {
  const out = await rpc<{ messages: Gone[] }>("sm_housekeeping");
  for (const g of out.messages) emitTo(g.member_ids, "expired", { chat_id: g.chat_id, ids: g.ids });
  return out;
}
export function setupHousekeepingJob() {
  new CronJob("* * * * *", () => {
    housekeeping().catch((e) => console.error("[housekeeping]", e.message));
  }, null, true, "UTC");
  // A quiet moment for clearing the bots' old records.
  new CronJob("20 8 * * *", () => {
    rpc("sm_cleanup").then((n) => console.log("[cleanup]", JSON.stringify(n)), (e) => console.error("[cleanup]", e.message));
  }, null, true, "UTC");
}
