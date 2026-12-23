import { supabaseAdmin } from "../config/supabase";
import { logger } from "../utils/logger";

/** Bots look at new posts: one small query every 10 seconds, however many bots there are. */
export function setupBotVisitsJob() {
  let busy = false;
  const visit = async () => {
    if (busy) return;
    busy = true;
    try {
      const { error } = await supabaseAdmin!.rpc("sm_bot_visits" as any);
      if (error) logger.error(`Bot visits failed: ${error.message}`);
    } catch (err: any) {
      logger.error(`Bot visits failed: ${err.message}`);
    } finally {
      busy = false;
    }
  };
  void visit();
  return setInterval(visit, 10_000);
}
