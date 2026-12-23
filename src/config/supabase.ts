import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { logger } from "../utils/logger";

config();

// Get Supabase credentials from environment variables
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;

// Validate environment variables
if (!supabaseUrl || !supabaseServiceKey) {
  logger.error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required. Check your .env file");
  process.exit(1);
}

// This is a server: every query uses the service key, so the database can refuse the public anon key
// entirely (see db/migrations/002_lockdown.sql). Access rules live in the API and the sm_* functions.
export const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
}) as ReturnType<typeof createClient<any>> | null;
export const supabase = supabaseAdmin!;

// Function to check if the Supabase connection is working
export const checkSupabaseConnection = async () => {
  try {
    const { error } = await supabase.from("users").select("count").limit(1);

    if (error) {
      throw error;
    }

    logger.info("Supabase connection successful");
    return true;
  } catch (error) {
    logger.error("Supabase connection failed", error);
    return false;
  }
};
