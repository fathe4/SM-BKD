-- Add password reset fields to users table
ALTER TABLE users
ADD COLUMN IF NOT EXISTS reset_password_token TEXT,
ADD COLUMN IF NOT EXISTS reset_password_expires TIMESTAMP WITH TIME ZONE;

-- Create index for faster token lookups
CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users(reset_password_token);

-- Add comment for documentation
COMMENT ON COLUMN users.reset_password_token IS 'Token for password reset functionality';
COMMENT ON COLUMN users.reset_password_expires IS 'Expiry timestamp for password reset token';


-- Collected from the TypeScript migration scripts in src/scripts
CREATE TYPE relationship_stage_type AS ENUM ('UNKNOWN','NEW_FRIEND','ACQUAINTANCE','CASUAL','FRIEND','CLOSE');
CREATE TYPE opportunity_type AS ENUM ('FRIEND_ACCEPTED','HUMAN_POSTED','HUMAN_COMMENTED','AI_WAS_MENTIONED','NEW_DAY','HUMAN_ONLINE');
CREATE TABLE user_ai_interaction_stats (
  human_user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  first_ai_dm_at timestamptz, last_ai_dm_at timestamptz, last_ai_greeting_at timestamptz,
  total_ai_dms int DEFAULT 0, total_ai_conversations int DEFAULT 0,
  last_ai_sender_id uuid REFERENCES users(id));
CREATE TABLE relationship_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  human_id uuid REFERENCES users(id) ON DELETE CASCADE,
  persona_id uuid REFERENCES persona_identities(id) ON DELETE CASCADE,
  stage relationship_stage_type DEFAULT 'UNKNOWN', interactions_count int DEFAULT 0,
  last_interaction_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  UNIQUE (human_id, persona_id));
CREATE TABLE behavior_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  persona_id uuid REFERENCES persona_identities(id) ON DELETE CASCADE,
  human_id uuid REFERENCES users(id) ON DELETE CASCADE,
  type opportunity_type NOT NULL, context jsonb, created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX idx_unique_friend_accepted_opp ON behavior_opportunities(persona_id, human_id, type) WHERE type = 'FRIEND_ACCEPTED';
CREATE TABLE behavior_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid REFERENCES behavior_opportunities(id) ON DELETE CASCADE,
  decision varchar(50) NOT NULL, probability_score numeric(5,2), reason text, scheduled_at timestamptz,
  algorithm_version varchar(20) DEFAULT 'v1.0', context_snapshot jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now());
CREATE TABLE persona_chat_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  persona_id uuid NOT NULL REFERENCES persona_identities(id) ON DELETE CASCADE,
  human_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category text NOT NULL, key text NOT NULL, value text NOT NULL,
  disclosed_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz,
  UNIQUE (persona_id, human_id, key));
CREATE TABLE ai_conversation_states (
  chat_id uuid PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  persona_id uuid, human_id uuid,
  state text NOT NULL DEFAULT 'AVAILABLE', until timestamptz, reason text NOT NULL,
  updated_at timestamptz DEFAULT now());
CREATE TABLE scraped_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text, source_username text, raw_content jsonb, category text, image_url text,
  moderated_status text DEFAULT 'pending', is_used boolean DEFAULT false,
  expires_at timestamptz, created_at timestamptz DEFAULT now());

ALTER TABLE persona_conversation_profiles ADD COLUMN posting_profile_name text DEFAULT 'standard';
ALTER TABLE persona_states
  ADD COLUMN today_post_budget int DEFAULT 0, ADD COLUMN last_posted_at timestamptz,
  ADD COLUMN presence_state text DEFAULT 'ONLINE', ADD COLUMN current_activity text DEFAULT 'ONLINE';
ALTER TABLE feed_candidates ADD COLUMN is_used boolean DEFAULT false;
ALTER TABLE feed_candidates ADD CONSTRAINT feed_candidates_title_unique UNIQUE (title);
CREATE UNIQUE INDEX posts_source_unique_idx ON posts (source) WHERE (source IS NOT NULL AND source <> '');
ALTER TABLE posts ADD COLUMN prompt_tokens int DEFAULT 0, ADD COLUMN completion_tokens int DEFAULT 0, ADD COLUMN estimated_cost_usd numeric(10,8) DEFAULT 0;
ALTER TABLE comments ADD COLUMN prompt_tokens int DEFAULT 0, ADD COLUMN completion_tokens int DEFAULT 0, ADD COLUMN estimated_cost_usd numeric(10,8) DEFAULT 0;
ALTER TABLE messages ADD COLUMN prompt_tokens int DEFAULT 0, ADD COLUMN completion_tokens int DEFAULT 0, ADD COLUMN estimated_cost_usd numeric(10,8) DEFAULT 0;
-- Start the simulation clock past tick 0 so the X/Twitter scraper does not run on first boot.
UPDATE simulation_state SET current_tick = 1;
