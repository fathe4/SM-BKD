-- Rebuilt from the signatures in src/types/supabase.ts and how the services call them.
CREATE FUNCTION find_direct_chat(user_a uuid, user_b uuid) RETURNS SETOF chats LANGUAGE sql STABLE AS $$
  SELECT c.* FROM chats c
  WHERE NOT c.is_group_chat AND c.context_type IS NULL
    AND EXISTS (SELECT 1 FROM chat_participants p WHERE p.chat_id = c.id AND p.user_id = user_a)
    AND EXISTS (SELECT 1 FROM chat_participants p WHERE p.chat_id = c.id AND p.user_id = user_b)
  ORDER BY c.created_at LIMIT 1 $$;

CREATE FUNCTION get_user_friends(user_id uuid) RETURNS TABLE (friend_id uuid) LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
  FROM friendships f WHERE f.status = 'accepted' AND $1 IN (f.requester_id, f.addressee_id) $$;

CREATE FUNCTION suggestion_candidates(uid uuid) RETURNS SETOF users LANGUAGE sql STABLE AS $$
  SELECT u.* FROM users u WHERE u.id <> uid AND u.is_active
    AND NOT EXISTS (SELECT 1 FROM friendships f WHERE (f.requester_id = uid AND f.addressee_id = u.id)
                                                  OR (f.addressee_id = uid AND f.requester_id = u.id)) $$;

CREATE FUNCTION get_suggestion_count(user_id uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM suggestion_candidates($1) $$;

CREATE FUNCTION get_friend_suggestions(user_id uuid, suggestion_limit int, suggestion_offset int)
RETURNS TABLE (id uuid, username text, first_name text, last_name text, profile_picture text, bio text, location text)
LANGUAGE sql STABLE AS $$
  SELECT c.id, c.username, c.first_name, c.last_name, c.profile_picture, c.bio, c.location
  FROM suggestion_candidates($1) c
  JOIN LATERAL (SELECT count(*) n FROM get_user_friends($1) a JOIN get_user_friends(c.id) b USING (friend_id)) m ON m.n > 0
  ORDER BY m.n DESC, c.id LIMIT suggestion_limit OFFSET suggestion_offset $$;

CREATE FUNCTION get_random_user_suggestions(user_id uuid, suggestion_limit int)
RETURNS TABLE (id uuid, username text, first_name text, last_name text, profile_picture text, bio text, location text)
LANGUAGE sql VOLATILE AS $$
  SELECT c.id, c.username, c.first_name, c.last_name, c.profile_picture, c.bio, c.location
  FROM suggestion_candidates($1) c ORDER BY random() LIMIT suggestion_limit $$;

CREATE FUNCTION get_active_stories_paginated(page_number int, page_size int)
RETURNS TABLE (story_id uuid, user_id uuid, username text, profile_picture text, content text, media_url text,
  media_type text, visibility text, created_at timestamptz, expires_at timestamptz, view_count int, total_users bigint)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT s.* FROM stories s WHERE s.expires_at > now()),
  authors AS (SELECT a.user_id, max(a.created_at) latest, count(*) OVER () total FROM active a
              GROUP BY a.user_id ORDER BY latest DESC
              LIMIT page_size OFFSET greatest(page_number - 1, 0) * page_size)
  SELECT s.id, s.user_id, u.username, u.profile_picture, s.content, s.media_url, s.media_type, s.visibility,
         s.created_at, s.expires_at, s.view_count, p.total
  FROM authors p JOIN active s ON s.user_id = p.user_id JOIN users u ON u.id = s.user_id
  ORDER BY p.latest DESC, s.created_at $$;

CREATE FUNCTION get_paginated_story_users(page_number int, page_size int) RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE AS $$
  SELECT s.user_id FROM stories s WHERE s.expires_at > now() GROUP BY s.user_id
  ORDER BY max(s.created_at) DESC LIMIT page_size OFFSET greatest(page_number - 1, 0) * page_size $$;

CREATE FUNCTION get_seller_rating_stats(seller_id uuid) RETURNS TABLE (average_rating numeric, total_ratings bigint)
LANGUAGE sql STABLE AS $$
  SELECT coalesce(avg(r.rating), 0), count(*) FROM seller_ratings r WHERE r.seller_id = $1 $$;

CREATE FUNCTION get_unread_counts_batch(chat_ids uuid[], user_id uuid) RETURNS TABLE (chat_id uuid, unread_count bigint)
LANGUAGE sql STABLE AS $$
  SELECT m.chat_id, count(*) FROM messages m
  WHERE m.chat_id = ANY(chat_ids) AND m.sender_id <> $2 AND NOT m.is_read AND NOT m.is_deleted GROUP BY m.chat_id $$;

CREATE FUNCTION increment(table_name text, row_id uuid, x int, field_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE format('UPDATE %I SET %I = coalesce(%I,0) + $1 WHERE id = $2', table_name, field_name, field_name) USING x, row_id; END $$;

CREATE FUNCTION claim_next_job()
RETURNS TABLE (r_id uuid, r_persona_id uuid, r_action_type text, r_payload jsonb, r_priority int, r_attempts int, r_run_at timestamptz, r_status text)
LANGUAGE sql AS $$
  UPDATE behavior_jobs b SET status = 'processing', attempts = b.attempts + 1
  WHERE b.id = (SELECT j.id FROM behavior_jobs j WHERE j.status = 'pending' AND j.run_at <= now()
                ORDER BY j.priority DESC, j.run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING b.id, b.persona_id, b.action_type, b.payload, b.priority, b.attempts, b.run_at, b.status $$;
