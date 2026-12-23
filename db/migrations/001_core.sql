-- 001_core.sql: additive and safe to re-run. Nothing here drops tables, columns or rows.
-- Every hot screen (feed, chat list, messages, profile) is served by ONE function call.

-- ───────────────────────── columns
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS reaction_count int NOT NULL DEFAULT 0;
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS comment_count  int NOT NULL DEFAULT 0;
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS bot_views int NOT NULL DEFAULT 0;
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS source_url  text;
ALTER TABLE posts    ADD COLUMN IF NOT EXISTS source_name text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id uuid REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS forwarded boolean NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text';
ALTER TABLE chats    ADD COLUMN IF NOT EXISTS last_message_at timestamptz;
ALTER TABLE chat_participants ADD COLUMN IF NOT EXISTS cleared_at  timestamptz;
ALTER TABLE chat_participants ADD COLUMN IF NOT EXISTS muted boolean NOT NULL DEFAULT false;
ALTER TABLE users    ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS blocked_by uuid;

CREATE TABLE IF NOT EXISTS push_tokens (
  token text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);

-- ───────────────────────── allowed values
-- The first version's rules are narrower than what the app offers now (text stories, hidden listings, reporting a listing...).
ALTER TABLE stories DROP CONSTRAINT IF EXISTS stories_media_type_check;
ALTER TABLE stories ADD CONSTRAINT stories_media_type_check CHECK (media_type IN ('image','video','text'));
ALTER TABLE marketplace_listings DROP CONSTRAINT IF EXISTS marketplace_listings_status_check;
ALTER TABLE marketplace_listings ADD CONSTRAINT marketplace_listings_status_check CHECK (status IN ('active','sold','expired','inactive','deleted'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_reference_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_reference_type_check CHECK (reference_type IN ('comment','reaction','boost','boost_expired','friend_request','friend_request_accepted'));
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_reported_type_check;
ALTER TABLE reports ADD CONSTRAINT reports_reported_type_check CHECK (reported_type IN ('user','post','comment','message','listing'));
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_reason_check; -- the API checks the length; the wording belongs to the apps

-- ───────────────────────── indexes
CREATE INDEX IF NOT EXISTS idx_posts_public_feed ON posts (created_at DESC) WHERE NOT is_deleted AND visibility = 'public';
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts (user_id, created_at DESC) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS idx_post_media_post ON post_media (post_id, "order");
CREATE INDEX IF NOT EXISTS idx_reactions_target ON reactions (target_type, target_id, reaction_type);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments (post_id, created_at DESC) WHERE NOT is_deleted;
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages (chat_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_expiry ON messages (auto_delete_at) WHERE auto_delete_at IS NOT NULL AND NOT is_deleted;
CREATE INDEX IF NOT EXISTS idx_messages_after_read ON messages (read_at) WHERE retention_policy = 'after_read' AND NOT is_deleted;
CREATE INDEX IF NOT EXISTS idx_notifications_ref ON notifications (reference_id);
-- Text and drawings on a story are kept as data and drawn by the app, so stories stay editable and cost the server nothing.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS design jsonb;
ALTER TABLE stories ALTER COLUMN media_url DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_chats_context ON chats (context_type, context_id);
CREATE INDEX IF NOT EXISTS idx_friend_req ON friendships (requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friend_add ON friendships (addressee_id, status);
CREATE INDEX IF NOT EXISTS idx_boost_active ON post_boosts (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_listings_new ON marketplace_listings (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stories_live ON stories (expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_client ON messages (sender_id, client_id) WHERE client_id IS NOT NULL;

-- Unique rules that existing duplicate rows could violate: warn instead of failing or deleting data.
DO $$ BEGIN CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_member ON chat_participants (chat_id, user_id);
EXCEPTION WHEN unique_violation THEN RAISE WARNING 'duplicate chat_participants rows: uq_chat_member not created'; END $$;
DO $$ BEGIN CREATE UNIQUE INDEX IF NOT EXISTS uq_reaction ON reactions (user_id, target_type, target_id);
EXCEPTION WHEN unique_violation THEN RAISE WARNING 'duplicate reactions: uq_reaction not created'; END $$;
DO $$ BEGIN CREATE UNIQUE INDEX IF NOT EXISTS uq_friend_pair ON friendships (least(requester_id,addressee_id), greatest(requester_id,addressee_id));
EXCEPTION WHEN unique_violation THEN RAISE WARNING 'duplicate friendships: uq_friend_pair not created'; END $$;
DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_users_search ON users USING gin ((lower(username||' '||first_name||' '||last_name)) gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_listings_search ON marketplace_listings USING gin (lower(title) gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_posts_search ON posts USING gin (content gin_trgm_ops) WHERE NOT is_deleted;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'trigram indexes skipped: %', SQLERRM; END $$;

-- ───────────────────────── counters kept by triggers
CREATE OR REPLACE FUNCTION sm_count_reactions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.target_type = 'post' THEN
    UPDATE posts SET reaction_count = reaction_count + 1 WHERE id = NEW.target_id;
  ELSIF TG_OP = 'DELETE' AND OLD.target_type = 'post' THEN
    UPDATE posts SET reaction_count = greatest(reaction_count - 1, 0) WHERE id = OLD.target_id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sm_count_reactions ON reactions;
CREATE TRIGGER trg_sm_count_reactions AFTER INSERT OR DELETE ON reactions FOR EACH ROW EXECUTE FUNCTION sm_count_reactions();

CREATE OR REPLACE FUNCTION sm_count_comments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d int := 0; pid uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN pid := NEW.post_id; IF NOT NEW.is_deleted THEN d := 1; END IF;
  ELSIF TG_OP = 'DELETE' THEN pid := OLD.post_id; IF NOT OLD.is_deleted THEN d := -1; END IF;
  ELSE pid := NEW.post_id; d := (NOT NEW.is_deleted)::int - (NOT OLD.is_deleted)::int; END IF;
  IF d <> 0 THEN UPDATE posts SET comment_count = greatest(comment_count + d, 0) WHERE id = pid; END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sm_count_comments ON comments;
CREATE TRIGGER trg_sm_count_comments AFTER INSERT OR DELETE OR UPDATE OF is_deleted ON comments FOR EACH ROW EXECUTE FUNCTION sm_count_comments();

UPDATE posts p SET reaction_count = r.n FROM (SELECT target_id, count(*) n FROM reactions WHERE target_type='post' GROUP BY 1) r
 WHERE r.target_id = p.id AND p.reaction_count <> r.n;
-- Replies go with the comment they answer, however it was deleted (app, staff panel or a closed account).
CREATE OR REPLACE FUNCTION sm_delete_replies() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE comments SET is_deleted = true WHERE parent_id = NEW.id AND NOT is_deleted;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sm_delete_replies ON comments;
CREATE TRIGGER trg_sm_delete_replies AFTER UPDATE OF is_deleted ON comments FOR EACH ROW WHEN (NEW.is_deleted AND NOT OLD.is_deleted) EXECUTE FUNCTION sm_delete_replies();
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_parent_id_fkey;
ALTER TABLE comments ADD CONSTRAINT comments_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments (parent_id) WHERE parent_id IS NOT NULL;
-- Repairs replies left behind by earlier deletions, then every count.
UPDATE comments r SET is_deleted = true FROM comments c WHERE r.parent_id = c.id AND c.is_deleted AND NOT r.is_deleted;
UPDATE posts p SET comment_count = x.n FROM (SELECT q.id, count(c.id) n FROM posts q LEFT JOIN comments c ON c.post_id = q.id AND NOT c.is_deleted GROUP BY 1) x
 WHERE x.id = p.id AND p.comment_count <> x.n;

CREATE OR REPLACE FUNCTION sm_touch_chat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE chats SET last_message_at = NEW.created_at WHERE id = NEW.chat_id AND (last_message_at IS NULL OR NEW.created_at > last_message_at);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_messages_set_chat_last_message ON messages;
DROP TRIGGER IF EXISTS trg_sm_touch_chat ON messages;
CREATE TRIGGER trg_sm_touch_chat AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION sm_touch_chat();
UPDATE chats c SET last_message_at = coalesce((SELECT max(created_at) FROM messages m WHERE m.chat_id = c.id), c.created_at) WHERE last_message_at IS NULL;

-- Unread is now per person (last_read) rather than one flag per message, so groups count correctly.
-- Seed last_read from the old flag so nobody sees a wall of false unread badges.
UPDATE chat_participants cp SET last_read = x.t
FROM (SELECT cp2.id, max(m.created_at) t FROM chat_participants cp2 JOIN messages m ON m.chat_id = cp2.chat_id
      WHERE m.is_read OR m.sender_id = cp2.user_id GROUP BY cp2.id) x
WHERE x.id = cp.id AND (cp.last_read IS NULL OR cp.last_read < x.t);

-- ───────────────────────── people
CREATE OR REPLACE FUNCTION sm_person(uid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',u.id,'username',u.username,'name',trim(u.first_name||' '||u.last_name),
    'avatar',nullif(u.profile_picture,''),'verified',u.is_verified) FROM users u WHERE u.id = uid $$;

CREATE OR REPLACE FUNCTION sm_friend_ids(uid uuid) RETURNS SETOF uuid LANGUAGE sql STABLE ROWS 50 AS $$
  SELECT addressee_id FROM friendships WHERE requester_id = uid AND status = 'accepted'
  UNION ALL SELECT requester_id FROM friendships WHERE addressee_id = uid AND status = 'accepted' $$;

CREATE OR REPLACE FUNCTION sm_blocked(a uuid, b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM friendships WHERE status = 'blocked'
    AND ((requester_id = a AND addressee_id = b) OR (requester_id = b AND addressee_id = a))) $$;

CREATE OR REPLACE FUNCTION sm_are_friends(a uuid, b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM friendships WHERE status = 'accepted'
    AND ((requester_id = a AND addressee_id = b) OR (requester_id = b AND addressee_id = a))) $$;

CREATE OR REPLACE FUNCTION sm_relation(viewer uuid, other uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT jsonb_build_object('id',f.id,'state', CASE
      WHEN f.status = 'accepted' THEN 'friends'
      WHEN f.status = 'blocked'  THEN 'blocked'
      WHEN f.status = 'pending' AND f.requester_id = viewer THEN 'outgoing'
      WHEN f.status = 'pending' THEN 'incoming' ELSE 'none' END)
    FROM friendships f WHERE (f.requester_id = viewer AND f.addressee_id = other) OR (f.requester_id = other AND f.addressee_id = viewer)
    ORDER BY (f.status='blocked') DESC, (f.status='accepted') DESC LIMIT 1),
    jsonb_build_object('id',NULL,'state', CASE WHEN viewer = other THEN 'self' ELSE 'none' END)) $$;

CREATE OR REPLACE FUNCTION sm_can_view(viewer uuid, author uuid, vis text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT viewer = author OR (NOT sm_blocked(viewer, author) AND (vis = 'public' OR (vis = 'friends' AND sm_are_friends(viewer, author)))) $$;

CREATE OR REPLACE FUNCTION sm_allows(rule text, viewer uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE coalesce(rule,'everyone') WHEN 'everyone' THEN true WHEN 'nobody' THEN false
    WHEN 'friends' THEN sm_are_friends(viewer,target)
    ELSE sm_are_friends(viewer,target) OR EXISTS (SELECT 1 FROM sm_friend_ids(viewer) f JOIN sm_friend_ids(target) g ON f=g) END $$;

CREATE OR REPLACE FUNCTION sm_setting(uid uuid, path text[]) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT settings#>>path FROM user_privacy_settings WHERE user_id=uid $$;

CREATE OR REPLACE FUNCTION sm_may_message(a uuid, b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT sm_blocked(a,b) AND sm_allows(sm_setting(b,'{messageSettings,allowMessagesFrom}'),a,b) $$;

-- Which of these people let the viewer see that they are online (friends or people sharing a chat).
CREATE OR REPLACE FUNCTION sm_presence_allowed(viewer uuid, ids uuid[]) RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(i),'{}') FROM unnest(ids) i WHERE NOT sm_blocked(viewer,i)
    AND coalesce(sm_setting(i,'{baseSettings,showOnlineStatus}'),'true')<>'false'
    AND (sm_are_friends(viewer,i) OR EXISTS (SELECT 1 FROM chat_participants x JOIN chat_participants y ON y.chat_id=x.chat_id AND y.user_id=i WHERE x.user_id=viewer)) $$;

-- Every friendship transition in one place, so an impossible one (accepting your own request, unblocking yourself) cannot happen.
CREATE OR REPLACE FUNCTION sm_friend_action(viewer uuid, other uuid, act text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE f friendships; ev text;
BEGIN
  IF viewer=other THEN RAISE EXCEPTION 'SELF'; END IF;
  IF act<>'unblock' AND NOT EXISTS (SELECT 1 FROM users WHERE id=other AND is_active) THEN RAISE EXCEPTION 'NO_USER'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(least(viewer,other)::text||greatest(viewer,other)::text,3));
  SELECT * INTO f FROM friendships WHERE (requester_id=viewer AND addressee_id=other) OR (requester_id=other AND addressee_id=viewer)
    ORDER BY (status='blocked') DESC,(status='accepted') DESC LIMIT 1;
  IF act='request' THEN
    IF f.status='blocked' THEN RAISE EXCEPTION 'BLOCKED'; END IF;
    IF f.status='pending' AND f.addressee_id=viewer THEN -- they already asked: this is an accept
      UPDATE friendships SET status='accepted',updated_at=now() WHERE id=f.id RETURNING * INTO f; ev:='accepted';
    ELSIF f.id IS NULL OR f.status='rejected' THEN
      IF NOT sm_allows(sm_setting(other,'{allowFriendRequests}'),viewer,other) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
      IF f.id IS NULL THEN INSERT INTO friendships (requester_id,addressee_id,status) VALUES (viewer,other,'pending') RETURNING * INTO f;
      ELSE UPDATE friendships SET requester_id=viewer,addressee_id=other,status='pending',created_at=now(),updated_at=now() WHERE id=f.id RETURNING * INTO f; END IF;
      ev:='requested';
    END IF;
  ELSIF act='accept' THEN
    IF f.status IS DISTINCT FROM 'pending' OR f.addressee_id<>viewer THEN RAISE EXCEPTION 'NO_REQUEST'; END IF;
    UPDATE friendships SET status='accepted',updated_at=now() WHERE id=f.id RETURNING * INTO f; ev:='accepted';
  ELSIF act='remove' THEN -- cancel my request, decline theirs, or unfriend
    IF f.status IN ('pending','accepted','rejected') THEN DELETE FROM friendships WHERE id=f.id; ev:='removed'; END IF;
  ELSIF act='block' THEN
    IF f.status='blocked' THEN NULL;
    ELSIF f.id IS NULL THEN INSERT INTO friendships (requester_id,addressee_id,status,blocked_by) VALUES (viewer,other,'blocked',viewer) RETURNING * INTO f; ev:='blocked';
    ELSE UPDATE friendships SET requester_id=viewer,addressee_id=other,status='blocked',blocked_by=viewer,updated_at=now() WHERE id=f.id RETURNING * INTO f; ev:='blocked'; END IF;
  ELSIF act='unblock' THEN
    IF f.status='blocked' AND coalesce(f.blocked_by,f.requester_id)=viewer THEN DELETE FROM friendships WHERE id=f.id; ev:='unblocked'; END IF;
  ELSE RAISE EXCEPTION 'BAD_ACTION'; END IF;
  RETURN jsonb_build_object('event',ev,'friendship_id',f.id,'requester_id',f.requester_id,'addressee_id',f.addressee_id,'relation',sm_relation(viewer,other));
END $$;

-- ───────────────────────── posts
CREATE OR REPLACE FUNCTION sm_post_json(p posts, viewer uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id',p.id,'content',p.content,'created_at',p.created_at,'edited',p.edited_at IS NOT NULL,'visibility',p.visibility,
    'feeling',p.feeling,'location',p.location,'view_count',p.view_count,'reaction_count',p.reaction_count,'comment_count',p.comment_count,
    'source_name',p.source_name,'source_url',p.source_url,
    'my_reaction',(SELECT r.reaction_type FROM reactions r WHERE r.target_type='post' AND r.target_id=p.id AND r.user_id=viewer LIMIT 1),
    'top_reactions',(SELECT coalesce(jsonb_agg(t.reaction_type),'[]') FROM (SELECT r.reaction_type FROM reactions r
        WHERE r.target_type='post' AND r.target_id=p.id GROUP BY 1 ORDER BY count(*) DESC LIMIT 3) t),
    'saved',EXISTS(SELECT 1 FROM saved_items s WHERE s.user_id=viewer AND s.item_type='post' AND s.item_id=p.id),
    'boosted',EXISTS(SELECT 1 FROM post_boosts b WHERE b.post_id=p.id AND b.status='active' AND b.expires_at>now()),
    'author',sm_person(p.user_id),
    'media',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'url',m.media_url,'type',m.media_type) ORDER BY m."order"),'[]')
        FROM post_media m WHERE m.post_id=p.id)) $$;

CREATE OR REPLACE FUNCTION sm_feed(viewer uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 10) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH fr AS MATERIALIZED (SELECT f AS id FROM sm_friend_ids(viewer) f),
  bl AS MATERIALIZED (SELECT CASE WHEN requester_id=viewer THEN addressee_id ELSE requester_id END id FROM friendships
        WHERE status='blocked' AND viewer IN (requester_id,addressee_id)),
  pub AS (SELECT p.id,p.created_at FROM posts p WHERE NOT p.is_deleted AND p.visibility='public' AND p.created_at < coalesce(before,'infinity')
        AND p.user_id NOT IN (SELECT id FROM bl) ORDER BY p.created_at DESC LIMIT lim),
  own AS (SELECT p.id,p.created_at FROM posts p WHERE NOT p.is_deleted AND p.created_at < coalesce(before,'infinity')
        AND (p.user_id=viewer OR (p.user_id IN (SELECT id FROM fr) AND p.visibility IN ('public','friends'))) ORDER BY p.created_at DESC LIMIT lim),
  page AS (SELECT * FROM (SELECT * FROM pub UNION SELECT * FROM own) u ORDER BY created_at DESC LIMIT lim),
  -- Friends come first: page one opens with their posts from the last 2 days, however busy the public feed is.
  extra AS (SELECT p.id,p.created_at FROM posts p WHERE before IS NULL AND NOT p.is_deleted AND p.visibility IN ('public','friends')
        AND p.user_id IN (SELECT id FROM fr) AND p.created_at > now()-interval '2 days'
        AND p.id NOT IN (SELECT id FROM page) ORDER BY p.created_at DESC LIMIT 10),
  ranked AS (SELECT p, row_number() OVER (ORDER BY (p.user_id=viewer AND p.created_at>now()-interval '10 minutes') DESC,
        (before IS NULL AND p.created_at>now()-interval '2 days' AND p.user_id IN (SELECT id FROM fr)) DESC,
        (CASE WHEN p.user_id IN (SELECT id FROM fr) THEN 2.5 ELSE 0 END) + ln(1+p.reaction_count+2*p.comment_count)
        - extract(epoch FROM now()-p.created_at)/21600 DESC) rn
        FROM posts p WHERE p.id IN (SELECT id FROM page UNION SELECT id FROM extra))
  SELECT jsonb_build_object('posts',coalesce((SELECT jsonb_agg(sm_post_json(r.p,viewer) ORDER BY r.rn) FROM ranked r),'[]'),
    'next_cursor',(SELECT CASE WHEN count(*)=lim THEN min(created_at) END FROM page)) $$;

CREATE OR REPLACE FUNCTION sm_feed_boosts(viewer uuid, seen uuid[] DEFAULT '{}', lim int DEFAULT 2) RETURNS jsonb LANGUAGE sql STABLE AS $$
  -- Country match, or the viewer's country is unknown (otherwise a paid boost would reach nobody there).
  WITH loc AS (SELECT lower(country) c FROM user_locations WHERE user_id=viewer AND is_active ORDER BY created_at DESC LIMIT 1)
  SELECT coalesce(jsonb_agg(sm_post_json(t.p,viewer)),'[]') FROM (
    SELECT p FROM post_boosts b JOIN posts p ON p.id=b.post_id
    WHERE b.status='active' AND b.expires_at>now() AND NOT p.is_deleted AND p.visibility='public' AND p.user_id<>viewer
      AND NOT (p.id = ANY(seen)) AND NOT sm_blocked(viewer,p.user_id)
      AND (coalesce(b.country,'')='' OR (SELECT c FROM loc) IS NULL OR lower(b.country)=(SELECT c FROM loc))
    ORDER BY b.created_at DESC LIMIT lim) t $$;

CREATE OR REPLACE FUNCTION sm_post(viewer uuid, pid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT sm_post_json(p,viewer) FROM posts p WHERE p.id=pid AND NOT p.is_deleted AND sm_can_view(viewer,p.user_id,p.visibility) $$;

CREATE OR REPLACE FUNCTION sm_user_posts(viewer uuid, author uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 10) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH v AS MATERIALIZED (SELECT sm_can_view(viewer,author,'public') pub, sm_can_view(viewer,author,'friends') fri),
  t AS (SELECT p, p.created_at FROM posts p, v WHERE p.user_id=author AND NOT p.is_deleted AND p.created_at < coalesce(before,'infinity')
    AND (viewer=author OR (v.pub AND p.visibility='public') OR (v.fri AND p.visibility='friends')) ORDER BY p.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('posts',coalesce(jsonb_agg(sm_post_json(t.p,viewer) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_saved_posts(viewer uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 10) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p, s.created_at FROM saved_items s JOIN posts p ON p.id=s.item_id WHERE s.user_id=viewer AND s.item_type='post'
    AND NOT p.is_deleted AND sm_can_view(viewer,p.user_id,p.visibility) AND s.created_at < coalesce(before,'infinity') ORDER BY s.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('posts',coalesce(jsonb_agg(sm_post_json(t.p,viewer) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_user_photos(viewer uuid, author uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 30) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT m.id,m.media_url,m.media_type,m.post_id,m."order",p.created_at FROM posts p JOIN post_media m ON m.post_id=p.id
    WHERE p.user_id=author AND NOT p.is_deleted AND sm_can_view(viewer,author,p.visibility) AND p.created_at < coalesce(before,'infinity')
    ORDER BY p.created_at DESC FETCH FIRST lim ROWS WITH TIES) -- ties: a post's photos never split across pages
  SELECT jsonb_build_object('photos',coalesce(jsonb_agg(jsonb_build_object('id',id,'url',media_url,'type',media_type,'post_id',post_id,'created_at',created_at)
    ORDER BY created_at DESC,"order"),'[]'),'next_cursor',CASE WHEN count(*)>=lim THEN min(created_at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_comment_json(c comments, viewer uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',c.id,'post_id',c.post_id,'parent_id',c.parent_id,'content',c.content,'media',coalesce(c.media,'[]'),'created_at',c.created_at,
    'author',sm_person(c.user_id),'reply_count',(SELECT count(*) FROM comments r WHERE r.parent_id=c.id AND NOT r.is_deleted),
    'like_count',(SELECT count(*) FROM reactions r WHERE r.target_type='comment' AND r.target_id=c.id),
    'liked',EXISTS(SELECT 1 FROM reactions r WHERE r.target_type='comment' AND r.target_id=c.id AND r.user_id=viewer)) $$;

CREATE OR REPLACE FUNCTION sm_comments(viewer uuid, pid uuid, parent uuid DEFAULT NULL, before timestamptz DEFAULT NULL, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT c,c.created_at FROM comments c WHERE c.post_id=pid AND c.parent_id IS NOT DISTINCT FROM parent AND NOT c.is_deleted
    AND NOT sm_blocked(viewer,c.user_id) AND c.created_at<coalesce(before,'infinity') ORDER BY c.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('comments',coalesce(jsonb_agg(sm_comment_json(t.c,viewer) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_comment(viewer uuid, cid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT sm_comment_json(c,viewer) FROM comments c WHERE c.id=cid AND NOT c.is_deleted $$;

-- Adds one view to each of these posts, except the viewer's own and any they may not see. Rows are locked in one order so batches never deadlock.
DROP FUNCTION IF EXISTS sm_view_post(uuid);
CREATE OR REPLACE FUNCTION sm_view_posts(viewer uuid, ids uuid[]) RETURNS void LANGUAGE sql AS $$
  WITH l AS MATERIALIZED (SELECT id FROM posts WHERE id=ANY(ids) AND user_id<>viewer AND NOT is_deleted AND sm_can_view(viewer,user_id,visibility) ORDER BY id FOR UPDATE)
  UPDATE posts SET view_count=view_count+1 WHERE id IN (SELECT id FROM l) $$;
DROP FUNCTION IF EXISTS sm_add_views(uuid,int);
-- Every bot visits every public post once, and each visit is one view. On a real person's post the first arrive within seconds
-- and all have been within about half an hour; on a bot's post it takes a day. `bot_views` holds how many have been counted,
-- so this can run at any time, as often as you like, and catches up after a restart.
CREATE OR REPLACE FUNCTION sm_bot_visits() RETURNS int LANGUAGE sql AS $$
  WITH n AS (SELECT count(*) c FROM persona_identities),
  due AS (SELECT p.id, least(n.c-u.is_ai::int, floor(0.5+n.c*sqrt(extract(epoch FROM now()-p.created_at)
        /(CASE WHEN u.is_ai THEN 86400 ELSE 1800 END * (0.7+0.6*(abs(hashtext(p.id::text)::bigint)%100)/100.0)))))::int k
      FROM posts p JOIN users u ON u.id=p.user_id CROSS JOIN n
      WHERE NOT p.is_deleted AND p.visibility='public' AND p.created_at BETWEEN now()-interval '32 hours' AND now()),
  done AS (UPDATE posts p SET view_count=p.view_count+due.k-p.bot_views, bot_views=due.k FROM due WHERE p.id=due.id AND due.k>p.bot_views RETURNING 1)
  SELECT count(*)::int FROM done $$;

-- ───────────────────────── profile, friends, search
CREATE OR REPLACE FUNCTION sm_profile(viewer uuid, uname text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN viewer<>u.id AND sm_blocked(viewer,u.id) THEN NULL ELSE
    sm_person(u.id) || jsonb_build_object('first_name',u.first_name,'last_name',u.last_name,'cover',nullif(u.cover_picture,''),'joined_at',u.created_at,
      'relation',sm_relation(viewer,u.id),
      'friend_count',(SELECT count(*) FROM sm_friend_ids(u.id)),
      'post_count',(SELECT count(*) FROM posts p WHERE p.user_id=u.id AND NOT p.is_deleted AND (p.visibility='public' OR (o.open AND sm_can_view(viewer,u.id,p.visibility)))),
      'locked',NOT o.open)
    || CASE WHEN o.open THEN jsonb_build_object('bio',u.bio,'location',coalesce(pr.location,u.location),'occupation',pr.occupation,
        'education',pr.education,'relationship_status',pr.relationship_status,'interests',pr.interests,
        'birth_date',CASE WHEN viewer=u.id THEN pr.birth_date END) ELSE '{}'::jsonb END END
  FROM users u LEFT JOIN profiles pr ON pr.user_id=u.id
  LEFT JOIN user_privacy_settings s ON s.user_id=u.id
  CROSS JOIN LATERAL (SELECT viewer=u.id OR sm_can_view(viewer,u.id,coalesce(s.settings#>>'{baseSettings,profileVisibility}','public')) AS open) o
  WHERE (lower(u.username)=lower(uname) OR u.id::text=uname) AND u.is_active LIMIT 1 $$;

CREATE OR REPLACE FUNCTION sm_people(viewer uuid, kind text, owner uuid, q text DEFAULT NULL, off int DEFAULT 0, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  -- kind: friends (of owner) | incoming | outgoing | blocked (always the viewer's own)
  WITH t AS (SELECT CASE WHEN f.requester_id=o.id THEN f.addressee_id ELSE f.requester_id END uid, f.updated_at
    FROM (SELECT CASE WHEN kind='friends' THEN owner ELSE viewer END id) o
    JOIN friendships f ON (f.requester_id=o.id OR f.addressee_id=o.id)
    WHERE (kind='friends' AND f.status='accepted') OR (kind='incoming' AND f.status='pending' AND f.addressee_id=o.id)
       OR (kind='outgoing' AND f.status='pending' AND f.requester_id=o.id)
       OR (kind='blocked' AND f.status='blocked' AND coalesce(f.blocked_by,f.requester_id)=o.id)),
  m AS (SELECT t.* FROM t JOIN users u ON u.id=t.uid WHERE u.is_active AND (coalesce(q,'')='' OR lower(u.username||' '||u.first_name||' '||u.last_name) LIKE '%'||lower(q)||'%'))
  SELECT jsonb_build_object('total',(SELECT count(*) FROM m),'people',coalesce((SELECT jsonb_agg(sm_person(x.uid)||jsonb_build_object('relation',sm_relation(viewer,x.uid)) ORDER BY x.updated_at DESC)
    FROM (SELECT * FROM m ORDER BY updated_at DESC OFFSET off LIMIT lim) x),'[]')) $$;

CREATE OR REPLACE FUNCTION sm_suggestions(viewer uuid, lim int DEFAULT 12) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH known AS MATERIALIZED (SELECT CASE WHEN requester_id=viewer THEN addressee_id ELSE requester_id END id FROM friendships
      WHERE viewer IN (requester_id,addressee_id) AND status<>'rejected'),
  fof AS (SELECT x.id, count(*) n FROM sm_friend_ids(viewer) f CROSS JOIN LATERAL sm_friend_ids(f) x(id) GROUP BY 1)
  SELECT coalesce(jsonb_agg(sm_person(t.id)||jsonb_build_object('mutual',t.n,'relation',jsonb_build_object('id',NULL,'state','none')) ORDER BY t.n DESC,t.created_at DESC),'[]')
  FROM (SELECT u.id,u.created_at,coalesce(fof.n,0) n FROM users u LEFT JOIN fof ON fof.id=u.id
    WHERE u.is_active AND u.id<>viewer AND u.id NOT IN (SELECT id FROM known) ORDER BY 3 DESC,u.created_at DESC LIMIT lim) t $$;

CREATE OR REPLACE FUNCTION sm_search_people(viewer uuid, q text, off int DEFAULT 0, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(sm_person(t.id)||jsonb_build_object('relation',sm_relation(viewer,t.id)) ORDER BY t.rank,t.username),'[]') FROM (
    SELECT u.id,u.username,CASE WHEN lower(u.username) LIKE lower(q)||'%' THEN 0 WHEN lower(u.first_name) LIKE lower(q)||'%' THEN 1 ELSE 2 END rank
    FROM users u LEFT JOIN user_privacy_settings s ON s.user_id=u.id
    WHERE u.is_active AND lower(u.username||' '||u.first_name||' '||u.last_name) LIKE '%'||lower(q)||'%'
      AND coalesce(s.settings->>'showInSearch','true')<>'false' AND NOT sm_blocked(viewer,u.id)
    ORDER BY 3,2 OFFSET off LIMIT lim) t $$;

CREATE OR REPLACE FUNCTION sm_search_posts(viewer uuid, q text, before timestamptz DEFAULT NULL, lim int DEFAULT 10) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT p,p.created_at FROM posts p WHERE NOT p.is_deleted AND p.content ILIKE '%'||q||'%' AND p.created_at<coalesce(before,'infinity')
    AND sm_can_view(viewer,p.user_id,p.visibility) ORDER BY p.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('posts',coalesce(jsonb_agg(sm_post_json(t.p,viewer) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) FROM t $$;

-- ───────────────────────── marketplace
CREATE OR REPLACE FUNCTION sm_listing_json(l marketplace_listings) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',l.id,'title',l.title,'description',l.description,'price',l.price,'location',l.location,'status',l.status,
    'created_at',l.created_at,'category_id',l.category_id,'category',(SELECT c.name FROM categories c WHERE c.id=l.category_id),
    'images',coalesce((SELECT jsonb_agg(i.image_url ORDER BY i.position) FROM listing_images i WHERE i.listing_id=l.id),
      CASE WHEN jsonb_typeof(l.images)='array' THEN l.images END,'[]'),
    'seller',sm_person(l.seller_id)) $$;

CREATE OR REPLACE FUNCTION sm_listings(viewer uuid, q text DEFAULT NULL, cat uuid DEFAULT NULL, minp numeric DEFAULT NULL, maxp numeric DEFAULT NULL,
  seller uuid DEFAULT NULL, sort text DEFAULT 'newest', off int DEFAULT 0, lim int DEFAULT 24) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH m AS (SELECT l FROM marketplace_listings l WHERE l.status<>'deleted' AND (l.status='active' OR (seller=viewer AND l.seller_id=viewer)) -- sold and hidden ones are for the seller only
     
      AND l.approval_status<>'rejected' AND (seller IS NULL OR l.seller_id=seller) AND (cat IS NULL OR l.category_id=cat)
      AND (minp IS NULL OR l.price>=minp) AND (maxp IS NULL OR l.price<=maxp) AND (coalesce(q,'')='' OR lower(l.title) LIKE '%'||lower(q)||'%')
      AND (viewer IS NULL OR NOT sm_blocked(viewer,l.seller_id)))
  SELECT jsonb_build_object('total',(SELECT count(*) FROM m),'listings',coalesce((SELECT jsonb_agg(sm_listing_json(x.l) ORDER BY x.rn) FROM (
    SELECT m.l AS l, row_number() OVER (ORDER BY CASE WHEN sort='price_asc' THEN (m.l).price END, CASE WHEN sort='price_desc' THEN (m.l).price END DESC,(m.l).created_at DESC) rn
    FROM m ORDER BY rn OFFSET off LIMIT lim) x),'[]')) $$;

-- ───────────────────────── chat
CREATE OR REPLACE FUNCTION sm_message_json(m messages) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',m.id,'chat_id',m.chat_id,'sender_id',m.sender_id,'kind',m.kind,'client_id',m.client_id,'created_at',m.created_at,
    'edited',m.edited_at IS NOT NULL,'forwarded',m.forwarded,'deleted',m.is_deleted,
    'content',CASE WHEN m.is_deleted THEN NULL ELSE m.content END,'media',CASE WHEN m.is_deleted THEN '[]'::jsonb ELSE coalesce(m.media,'[]') END,
    'sender',sm_person(m.sender_id),
    'reply_to',(SELECT jsonb_build_object('id',r.id,'content',CASE WHEN r.is_deleted THEN NULL ELSE left(r.content,140) END,'sender_name',u.first_name,
        'has_media',jsonb_array_length(CASE WHEN jsonb_typeof(r.media)='array' THEN r.media ELSE '[]' END)>0)
      FROM messages r JOIN users u ON u.id=r.sender_id WHERE r.id=m.reply_to_id)) $$;

CREATE OR REPLACE FUNCTION sm_chat_json(c chats, viewer uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',c.id,'type',CASE WHEN c.is_group_chat THEN 'group' WHEN c.context_type='marketplace' THEN 'listing' ELSE 'direct' END,
    'name',c.name,'avatar',nullif(c.avatar,''),'description',c.description,'last_message_at',coalesce(c.last_message_at,c.created_at),
    'muted',me.muted,'role',me.role,
    'peer',CASE WHEN NOT c.is_group_chat THEN (SELECT sm_person(p.user_id)||jsonb_build_object('last_read',CASE WHEN coalesce(sm_setting(p.user_id,'{messageSettings,allowMessageReadReceipts}'),'true')<>'false' THEN p.last_read END) FROM chat_participants p WHERE p.chat_id=c.id AND p.user_id<>viewer LIMIT 1) END,
    'member_count',(SELECT count(*) FROM chat_participants p WHERE p.chat_id=c.id),
    'members',CASE WHEN c.is_group_chat THEN (SELECT jsonb_agg(sm_person(x.user_id)) FROM (SELECT p.user_id FROM chat_participants p WHERE p.chat_id=c.id AND p.user_id<>viewer ORDER BY p.joined_at LIMIT 3) x) END,
    'listing',CASE WHEN c.context_type='marketplace' THEN (SELECT sm_listing_json(l) - 'description' FROM marketplace_listings l WHERE l.id=c.context_id) END,
    'last_message',(SELECT jsonb_build_object('id',m.id,'sender_id',m.sender_id,'sender_name',u.first_name,'kind',m.kind,'created_at',m.created_at,'deleted',m.is_deleted,
        'content',CASE WHEN m.is_deleted THEN NULL ELSE left(m.content,160) END,
        'has_media',jsonb_array_length(CASE WHEN jsonb_typeof(m.media)='array' THEN m.media ELSE '[]' END)>0)
      FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.chat_id=c.id AND NOT coalesce(m.is_message_auto_deleted,false) AND m.created_at>coalesce(me.cleared_at,'-infinity') ORDER BY m.created_at DESC LIMIT 1),
    'unread',(SELECT count(*) FROM (SELECT 1 FROM messages m WHERE m.chat_id=c.id AND m.sender_id<>viewer AND NOT m.is_deleted AND m.kind<>'system'
        AND m.created_at>greatest(coalesce(me.last_read,me.joined_at),me.cleared_at) LIMIT 99) z),
    'availability',(SELECT jsonb_build_object('state',a.state,'reason',a.reason,'until',a.until) FROM ai_conversation_states a
        WHERE a.chat_id=c.id AND a.state<>'AVAILABLE' AND (a.until IS NULL OR a.until>now()) LIMIT 1))
  FROM chat_participants me WHERE me.chat_id=c.id AND me.user_id=viewer LIMIT 1 $$;

CREATE OR REPLACE FUNCTION sm_chat_list(viewer uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 25) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT c, coalesce(c.last_message_at,c.created_at) at FROM chat_participants me JOIN chats c ON c.id=me.chat_id
    WHERE me.user_id=viewer AND NOT coalesce(c.is_deleted,false) AND coalesce(c.last_message_at,c.created_at)<coalesce(before,'infinity')
      AND (me.cleared_at IS NULL OR coalesce(c.last_message_at,c.created_at)>me.cleared_at)
      AND (c.is_group_chat OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id=c.id))
    ORDER BY 2 DESC LIMIT lim)
  SELECT jsonb_build_object('chats',coalesce(jsonb_agg(sm_chat_json(t.c,viewer) ORDER BY t.at DESC),'[]'),'next_cursor',CASE WHEN count(*)=lim THEN min(t.at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_chat(viewer uuid, cid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT sm_chat_json(c,viewer) FROM chats c WHERE c.id=cid AND NOT coalesce(c.is_deleted,false) $$;

CREATE OR REPLACE FUNCTION sm_chat_unread(viewer uuid) RETURNS int LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM chat_participants me WHERE me.user_id=viewer AND NOT me.muted AND EXISTS (SELECT 1 FROM messages m WHERE m.chat_id=me.chat_id
    AND m.sender_id<>viewer AND NOT m.is_deleted AND m.kind<>'system' AND m.created_at>greatest(coalesce(me.last_read,me.joined_at),me.cleared_at)) $$;

CREATE OR REPLACE FUNCTION sm_messages(viewer uuid, cid uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 30) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE cl timestamptz; out jsonb;
BEGIN
  SELECT coalesce(cleared_at,'-infinity') INTO cl FROM chat_participants WHERE chat_id=cid AND user_id=viewer;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_MEMBER'; END IF;
  SELECT jsonb_build_object('messages',coalesce(jsonb_agg(sm_message_json(t.m) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) INTO out
  FROM (SELECT m,m.created_at FROM messages m WHERE m.chat_id=cid AND m.created_at>cl AND NOT coalesce(m.is_message_auto_deleted,false) AND m.created_at<coalesce(before,'infinity') ORDER BY m.created_at DESC LIMIT lim) t;
  RETURN out;
END $$;

DROP FUNCTION IF EXISTS sm_send_message(uuid,uuid,text,jsonb,uuid,text,text,int,int,numeric);
CREATE OR REPLACE FUNCTION sm_send_message(cid uuid, sender uuid, body text, files jsonb DEFAULT '[]', reply uuid DEFAULT NULL, client text DEFAULT NULL,
  msg_kind text DEFAULT 'text', p_tokens int DEFAULT 0, c_tokens int DEFAULT 0, cost numeric DEFAULT 0, fwd boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE m messages; ch chats; dup boolean := false; policy text; expires timestamptz; peer uuid;
BEGIN
  SELECT c.* INTO ch FROM chats c JOIN chat_participants p ON p.chat_id=c.id AND p.user_id=sender WHERE c.id=cid AND NOT coalesce(c.is_deleted,false);
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_MEMBER'; END IF;
  IF NOT ch.is_group_chat THEN
    SELECT p.user_id INTO peer FROM chat_participants p WHERE p.chat_id=cid AND p.user_id<>sender LIMIT 1;
    IF peer IS NULL THEN RAISE EXCEPTION 'NO_USER'; END IF;
    IF sm_blocked(sender,peer) THEN RAISE EXCEPTION 'BLOCKED'; END IF;
    -- Privacy applies to starting a conversation; someone who has written back can always be answered.
    IF coalesce(ch.context_type,'direct')='direct' AND NOT sm_may_message(sender,peer)
       AND NOT EXISTS (SELECT 1 FROM messages WHERE chat_id=cid AND sender_id=peer) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  END IF;
  policy := coalesce(sm_setting(sender,'{messageSettings,messageRetentionPeriod}'),'forever');
  expires := CASE policy WHEN 'one_day' THEN now()+interval '1 day' WHEN 'one_week' THEN now()+interval '7 days' WHEN 'one_month' THEN now()+interval '1 month'
    WHEN 'three_months' THEN now()+interval '3 months' WHEN 'six_months' THEN now()+interval '6 months' WHEN 'one_year' THEN now()+interval '1 year' END;
  IF reply IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages WHERE id=reply AND chat_id=cid) THEN reply := NULL; END IF;
  INSERT INTO messages (chat_id,sender_id,content,media,reply_to_id,client_id,auto_delete_at,retention_policy,kind,prompt_tokens,completion_tokens,estimated_cost_usd,forwarded,created_at)
  VALUES (cid,sender,body,coalesce(files,'[]'),reply,client,expires,policy,msg_kind,p_tokens,c_tokens,cost,fwd,clock_timestamp())
  ON CONFLICT (sender_id,client_id) WHERE client_id IS NOT NULL DO NOTHING RETURNING * INTO m;
  IF m.id IS NULL THEN SELECT * INTO m FROM messages x WHERE x.sender_id=sender AND x.client_id=client; dup := true; END IF;
  UPDATE chat_participants SET last_read=greatest(coalesce(last_read,m.created_at),m.created_at) WHERE chat_id=cid AND user_id=sender;
  RETURN jsonb_build_object('message',sm_message_json(m),'duplicate',dup,'member_ids',(SELECT jsonb_agg(user_id) FROM chat_participants WHERE chat_id=cid),
    'push_ids',(SELECT coalesce(jsonb_agg(user_id),'[]') FROM chat_participants WHERE chat_id=cid AND user_id<>sender AND NOT muted),
    'chat',jsonb_build_object('type',CASE WHEN ch.is_group_chat THEN 'group' WHEN ch.context_type='marketplace' THEN 'listing' ELSE 'direct' END,'name',ch.name));
END $$;

CREATE OR REPLACE FUNCTION sm_mark_read(viewer uuid, cid uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  UPDATE chat_participants SET last_read=t WHERE chat_id=cid AND user_id=viewer;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_MEMBER'; END IF;
  UPDATE messages SET is_read=true, read_at=t WHERE chat_id=cid AND NOT is_read AND sender_id<>viewer;
  RETURN jsonb_build_object('last_read',t,'receipts',coalesce(sm_setting(viewer,'{messageSettings,allowMessageReadReceipts}'),'true')<>'false','member_ids',(SELECT jsonb_agg(user_id) FROM chat_participants WHERE chat_id=cid));
END $$;

CREATE OR REPLACE FUNCTION sm_open_direct(a uuid, b uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE cid uuid;
BEGIN
  IF a=b THEN RAISE EXCEPTION 'SELF'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id=b AND is_active) THEN RAISE EXCEPTION 'NO_USER'; END IF;
  -- Two people tapping "Message" at once must land in the same chat.
  PERFORM pg_advisory_xact_lock(hashtextextended(least(a,b)::text||greatest(a,b)::text,1));
  SELECT c.id INTO cid FROM chats c JOIN chat_participants x ON x.chat_id=c.id AND x.user_id=a JOIN chat_participants y ON y.chat_id=c.id AND y.user_id=b
   WHERE NOT c.is_group_chat AND coalesce(c.context_type,'direct')='direct' AND NOT coalesce(c.is_deleted,false) ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
  IF cid IS NULL THEN
    IF sm_blocked(a,b) THEN RAISE EXCEPTION 'BLOCKED'; END IF;
    IF NOT sm_may_message(a,b) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
    INSERT INTO chats (context_type,is_group_chat,creator_id) VALUES ('direct',false,a) RETURNING id INTO cid;
    INSERT INTO chat_participants (chat_id,user_id,role) VALUES (cid,a,'member'),(cid,b,'member');
  END IF;
  RETURN cid;
END $$;

CREATE OR REPLACE FUNCTION sm_open_listing(buyer uuid, lid uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE cid uuid; s uuid; t text;
BEGIN
  SELECT seller_id,title INTO s,t FROM marketplace_listings WHERE id=lid AND status<>'deleted';
  IF s IS NULL THEN RAISE EXCEPTION 'NO_LISTING'; END IF;
  IF s=buyer THEN RAISE EXCEPTION 'SELF'; END IF;
  IF sm_blocked(buyer,s) THEN RAISE EXCEPTION 'BLOCKED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(buyer::text||lid::text,2));
  -- One chat per buyer per listing. Previously every buyer was handed the first buyer's chat.
  SELECT c.id INTO cid FROM chats c JOIN chat_participants p ON p.chat_id=c.id AND p.user_id=buyer WHERE c.context_type='marketplace' AND c.context_id=lid LIMIT 1;
  IF cid IS NULL THEN
    INSERT INTO chats (context_type,context_id,is_group_chat,creator_id,name) VALUES ('marketplace',lid,false,buyer,t) RETURNING id INTO cid;
    INSERT INTO chat_participants (chat_id,user_id,role) VALUES (cid,buyer,'member'),(cid,s,'member');
  END IF;
  RETURN cid;
END $$;

CREATE OR REPLACE FUNCTION sm_create_group(creator uuid, title text, pic text, members uuid[]) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE cid uuid;
BEGIN
  INSERT INTO chats (context_type,is_group_chat,creator_id,name,avatar) VALUES ('group',true,creator,title,pic) RETURNING id INTO cid;
  INSERT INTO chat_participants (chat_id,user_id,role) VALUES (cid,creator,'admin');
  INSERT INTO chat_participants (chat_id,user_id,role) SELECT DISTINCT cid,u.id,'member' FROM users u
    WHERE u.id=ANY(members) AND u.id<>creator AND u.is_active AND sm_may_message(creator,u.id);
  RETURN cid;
END $$;

CREATE OR REPLACE FUNCTION sm_leave_chat(viewer uuid, cid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM chat_participants WHERE chat_id=cid AND user_id=viewer;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_MEMBER'; END IF;
  -- A group never ends up without an admin.
  IF NOT EXISTS (SELECT 1 FROM chat_participants WHERE chat_id=cid AND role='admin') THEN
    UPDATE chat_participants SET role='admin' WHERE id=(SELECT id FROM chat_participants WHERE chat_id=cid ORDER BY joined_at LIMIT 1);
  END IF;
END $$;

-- ───────────────────────── notifications, stories, bots
CREATE OR REPLACE FUNCTION sm_notifications(viewer uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT n.*, CASE n.reference_type WHEN 'post' THEN n.reference_id
      WHEN 'boost' THEN (SELECT post_id FROM post_boosts b WHERE b.id=n.reference_id)
      WHEN 'comment' THEN (SELECT post_id FROM comments c WHERE c.id=n.reference_id)
      WHEN 'reaction' THEN (SELECT CASE WHEN r.target_type='post' THEN r.target_id END FROM reactions r WHERE r.id=n.reference_id) END pid
    FROM notifications n WHERE n.user_id=viewer AND n.created_at<coalesce(before,'infinity') ORDER BY n.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('notifications',coalesce(jsonb_agg(jsonb_build_object('id',t.id,'type',t.reference_type,'content',t.content,'is_read',t.is_read,
      'created_at',t.created_at,'reference_id',t.reference_id,'post_id',t.pid,'actor',sm_person(t.actor_id),
      'image',(SELECT m.media_url FROM post_media m WHERE m.post_id=t.pid AND m.media_type LIKE 'image%' ORDER BY m."order" LIMIT 1)) ORDER BY t.created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(t.created_at) END) FROM t $$;

CREATE OR REPLACE FUNCTION sm_stories(viewer uuid, lim int DEFAULT 30) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT s.*, EXISTS(SELECT 1 FROM story_views v WHERE v.story_id=s.id AND v.viewer_id=viewer) seen FROM stories s
    WHERE s.expires_at>now() AND sm_can_view(viewer,s.user_id,s.visibility)),
  g AS (SELECT user_id, max(created_at) latest, bool_and(seen) all_seen,
      jsonb_agg(jsonb_build_object('id',id,'content',content,'url',media_url,'type',media_type,'design',design,'visibility',visibility,'created_at',created_at,'expires_at',expires_at,
        'view_count',CASE WHEN user_id=viewer THEN view_count END,'seen',seen) ORDER BY created_at) items FROM s GROUP BY user_id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('user',sm_person(x.user_id),'seen',x.all_seen,'items',x.items) ORDER BY x.rn),'[]') FROM (
    SELECT g.*, row_number() OVER (ORDER BY user_id=viewer DESC, all_seen, sm_are_friends(viewer,user_id) DESC, latest DESC) rn FROM g ORDER BY rn LIMIT lim) x $$;

-- Human messages waiting for a persona's reply: one query instead of 3 per chat every minute.
CREATE OR REPLACE FUNCTION sm_bot_inbox(lim int DEFAULT 50) RETURNS TABLE (chat_id uuid, ai_user_id uuid, human_user_id uuid) LANGUAGE sql STABLE AS $$
  SELECT m.chat_id, ai.user_id, m.sender_id FROM (SELECT DISTINCT ON (m.chat_id) m.chat_id,m.sender_id,m.created_at FROM messages m
      WHERE NOT m.is_read AND NOT m.is_deleted AND m.created_at>now()-interval '3 days' ORDER BY m.chat_id,m.created_at DESC) m
  JOIN chats c ON c.id=m.chat_id AND NOT c.is_group_chat JOIN users h ON h.id=m.sender_id AND NOT h.is_ai
  JOIN chat_participants ai ON ai.chat_id=m.chat_id AND ai.user_id<>m.sender_id JOIN users a ON a.id=ai.user_id AND a.is_ai
  ORDER BY m.created_at LIMIT lim $$;

CREATE OR REPLACE FUNCTION sm_view_story(viewer uuid, sid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stories s WHERE s.id=sid AND s.user_id<>viewer AND s.expires_at>now() AND sm_can_view(viewer,s.user_id,s.visibility))
     AND NOT EXISTS (SELECT 1 FROM story_views v WHERE v.story_id=sid AND v.viewer_id=viewer) THEN
    INSERT INTO story_views (story_id,viewer_id) VALUES (sid,viewer);
    UPDATE stories SET view_count=view_count+1 WHERE id=sid;
  END IF;
END $$;

-- Boost state changes happen in one transaction.
CREATE OR REPLACE FUNCTION sm_activate_boost(bid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE b post_boosts;
BEGIN
  SELECT * INTO b FROM post_boosts WHERE id=bid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_BOOST'; END IF;
  IF b.status='active' THEN RETURN; END IF; -- Stripe may deliver the same webhook twice
  UPDATE post_boosts SET status='expired' WHERE post_id=b.post_id AND id<>bid AND status IN ('active','pause');
  UPDATE post_boosts SET status='active',created_at=now(),expires_at=now()+make_interval(days=>b.days) WHERE id=bid;
  UPDATE posts SET is_boosted=true,boost_until=now()+make_interval(days=>b.days) WHERE id=b.post_id;
END $$;

CREATE OR REPLACE FUNCTION sm_expire_boosts() RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  WITH e AS (UPDATE post_boosts SET status='expired' WHERE status='active' AND expires_at<now() RETURNING post_id),
  u AS (UPDATE posts SET is_boosted=false WHERE id IN (SELECT post_id FROM e) RETURNING 1) SELECT count(*) INTO n FROM e;
  RETURN n;
END $$;

-- Called by the Stripe webhook. Marking the payment and delivering what was bought succeed or fail together,
-- and a repeated delivery of the same event does nothing.
CREATE OR REPLACE FUNCTION sm_complete_payment(pid uuid, txn text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE p payments; d int;
BEGIN
  SELECT * INTO p FROM payments WHERE id=pid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_PAYMENT'; END IF;
  IF p.status='completed' THEN RETURN false; END IF;
  UPDATE payments SET status='completed',transaction_id=txn,completed_at=now() WHERE id=pid;
  IF p.reference_type='subscription' THEN
    SELECT duration_days INTO d FROM subscription_tiers WHERE id=p.reference_id;
    IF d IS NULL THEN RAISE EXCEPTION 'NO_TIER'; END IF;
    INSERT INTO user_subscriptions (user_id,subscription_tier_id,started_at,expires_at,status)
    SELECT p.user_id,p.reference_id,now(),greatest(now(),coalesce(max(expires_at),now()))+make_interval(days=>d),'active'
      FROM user_subscriptions WHERE user_id=p.user_id AND subscription_tier_id=p.reference_id AND status='active';
  ELSE PERFORM sm_activate_boost(p.reference_id); END IF;
  RETURN true;
END $$;

-- Once a day: records the bots no longer need. What people wrote is never touched. Without this the bots' notes outgrow everything else.
CREATE OR REPLACE FUNCTION sm_cleanup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE a int; b int; c int; d int; e int; f int;
BEGIN
  DELETE FROM feed_items WHERE created_at<now()-interval '7 days'; GET DIAGNOSTICS a=ROW_COUNT;
  DELETE FROM behavior_jobs WHERE status IN ('done','failed') AND created_at<now()-interval '3 days'; GET DIAGNOSTICS b=ROW_COUNT;
  DELETE FROM simulation_decision_logs WHERE created_at<now()-interval '7 days'; GET DIAGNOSTICS c=ROW_COUNT;
  DELETE FROM notifications n USING users u WHERE u.id=n.user_id AND ((u.is_ai AND n.created_at<now()-interval '3 days') OR (n.is_read AND n.created_at<now()-interval '90 days')); GET DIAGNOSTICS d=ROW_COUNT;
  DELETE FROM feed_candidates WHERE expires_at<now()-interval '7 days'; GET DIAGNOSTICS e=ROW_COUNT;
  DELETE FROM scraped_candidates WHERE expires_at<now()-interval '7 days'; GET DIAGNOSTICS f=ROW_COUNT;
  RETURN jsonb_build_object('feed_items',a,'jobs',b,'logs',c,'notifications',d,'candidates',e,'scraped',f);
END $$;

CREATE OR REPLACE FUNCTION sm_housekeeping() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE a jsonb; b int; c int;
BEGIN
  -- "After it's read" means read by everyone in the chat, an hour ago.
  WITH due AS (
    SELECT id FROM messages WHERE NOT is_deleted AND auto_delete_at IS NOT NULL AND auto_delete_at<now()
    UNION SELECT m.id FROM messages m WHERE NOT m.is_deleted AND m.retention_policy='after_read' AND m.read_at<now()-interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM chat_participants p WHERE p.chat_id=m.chat_id AND p.user_id<>m.sender_id AND coalesce(p.last_read,'-infinity')<m.created_at)
    LIMIT 2000),
  gone AS (UPDATE messages m SET is_deleted=true,is_message_auto_deleted=true,content=NULL,media='[]' FROM due WHERE m.id=due.id RETURNING m.id,m.chat_id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('chat_id',g.chat_id,'ids',g.ids,'member_ids',sm_member_ids(g.chat_id))),'[]') INTO a
    FROM (SELECT chat_id,jsonb_agg(id) ids FROM gone GROUP BY chat_id) g;
  b := sm_expire_boosts();
  UPDATE user_subscriptions SET status='expired' WHERE status='active' AND expires_at<now();
  GET DIAGNOSTICS c = ROW_COUNT;
  RETURN jsonb_build_object('messages',a,'boosts',b,'subscriptions',c);
END $$;

-- Payment rows are kept for accounting; everything personal is removed.
CREATE OR REPLACE FUNCTION sm_delete_account(uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE users SET is_active=false,email='deleted-'||id||'@invalid',username='deleted_'||left(replace(id::text,'-',''),12),first_name='Deleted',last_name='user',
    profile_picture=NULL,cover_picture=NULL,bio=NULL,location=NULL,contact_info='{}',settings='{}',password_hash='!',reset_password_token=NULL WHERE id=uid;
  -- The words and pictures go too, not just their visibility.
  DELETE FROM post_media WHERE post_id IN (SELECT id FROM posts WHERE user_id=uid);
  UPDATE posts SET is_deleted=true,content='',location='{}' WHERE user_id=uid;
  UPDATE comments SET is_deleted=true,content='',media='[]' WHERE user_id=uid;
  UPDATE messages SET is_deleted=true,content=NULL,media='[]' WHERE sender_id=uid;
  DELETE FROM listing_images WHERE listing_id IN (SELECT id FROM marketplace_listings WHERE seller_id=uid);
  UPDATE marketplace_listings SET status='deleted',title='Deleted',description='',images='[]',location='' WHERE seller_id=uid;
  DELETE FROM friendships WHERE uid IN (requester_id,addressee_id);
  DELETE FROM stories WHERE user_id=uid; DELETE FROM profiles WHERE user_id=uid; DELETE FROM reactions WHERE user_id=uid;
  DELETE FROM push_tokens WHERE user_id=uid; DELETE FROM saved_items WHERE user_id=uid; DELETE FROM notifications WHERE uid IN (user_id,actor_id);
  DELETE FROM user_locations WHERE user_id=uid; DELETE FROM user_devices WHERE user_id=uid; DELETE FROM user_privacy_settings WHERE user_id=uid;
END $$;

CREATE OR REPLACE FUNCTION sm_member_ids(cid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(user_id),'[]') FROM chat_participants WHERE chat_id=cid $$;
CREATE OR REPLACE FUNCTION sm_friend_list(uid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(jsonb_agg(f),'[]') FROM sm_friend_ids(uid) f $$;
CREATE OR REPLACE FUNCTION sm_message(mid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT sm_message_json(m) FROM messages m WHERE m.id=mid $$;

CREATE OR REPLACE FUNCTION sm_visible_friends(viewer uuid, owner uuid, off int DEFAULT 0, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN sm_can_view(viewer,owner,coalesce(sm_setting(owner,'{showFriendsList}'),'friends')) THEN sm_people(viewer,'friends',owner,NULL,off,lim)
    ELSE '{"total":0,"people":[],"hidden":true}'::jsonb END $$;

CREATE OR REPLACE FUNCTION sm_reactors(viewer uuid, pid uuid, lim int DEFAULT 50) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(sm_person(t.user_id)||jsonb_build_object('reaction',t.reaction_type) ORDER BY t.created_at DESC),'[]')
  FROM (SELECT * FROM reactions r WHERE r.target_type='post' AND r.target_id=pid AND NOT sm_blocked(viewer,r.user_id) ORDER BY r.created_at DESC LIMIT lim) t $$;

-- One story, for a shared link. The same privacy rules apply as in the story row.
CREATE OR REPLACE FUNCTION sm_story(viewer uuid, sid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('user',sm_person(s.user_id),'seen',false,'items',jsonb_build_array(jsonb_build_object('id',s.id,'content',s.content,'url',s.media_url,'type',s.media_type,
    'design',s.design,'visibility',s.visibility,'created_at',s.created_at,'expires_at',s.expires_at,'view_count',CASE WHEN s.user_id=viewer THEN s.view_count END,'seen',false)))
  FROM stories s WHERE s.id=sid AND s.expires_at>now() AND sm_can_view(viewer,s.user_id,s.visibility) $$;

-- The number on the app icon for each person about to get a push.
CREATE OR REPLACE FUNCTION sm_badges(ids uuid[]) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(i, sm_chat_unread(i)+(SELECT count(*) FROM notifications n WHERE n.user_id=i AND NOT n.is_read)),'{}') FROM unnest(ids) i $$;

CREATE OR REPLACE FUNCTION sm_story_viewers(sid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(sm_person(v.viewer_id)||jsonb_build_object('viewed_at',v.viewed_at) ORDER BY v.viewed_at DESC),'[]') FROM story_views v WHERE v.story_id=sid $$;

CREATE OR REPLACE FUNCTION sm_create_post(author uuid, body text, vis text, feel text DEFAULT NULL, place text DEFAULT NULL, files jsonb DEFAULT '[]') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  INSERT INTO posts (user_id,content,visibility,feeling,location) VALUES (author,body,vis,feel,CASE WHEN place IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('name',place) END) RETURNING id INTO pid;
  INSERT INTO post_media (post_id,media_url,media_type,"order") SELECT pid,f->>'url',f->>'type',n-1 FROM jsonb_array_elements(files) WITH ORDINALITY AS x(f,n);
  RETURN pid;
END $$;

CREATE OR REPLACE FUNCTION sm_chat_members(cid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(sm_person(p.user_id)||jsonb_build_object('role',p.role) ORDER BY (p.role='admin') DESC,p.joined_at),'[]') FROM chat_participants p WHERE p.chat_id=cid $$;

CREATE OR REPLACE FUNCTION sm_add_members(cid uuid, actor uuid, members uuid[]) RETURNS jsonb LANGUAGE sql AS $$
  WITH room AS (SELECT greatest(0,100-count(*))::int n FROM chat_participants WHERE chat_id=cid),
  ins AS (INSERT INTO chat_participants (chat_id,user_id,role) SELECT cid,u.id,'member' FROM users u WHERE u.id=ANY(members) AND u.is_active AND sm_may_message(actor,u.id)
    AND NOT EXISTS (SELECT 1 FROM chat_participants p WHERE p.chat_id=cid AND p.user_id=u.id) LIMIT (SELECT n FROM room) RETURNING user_id)
  SELECT coalesce(jsonb_agg(u.first_name),'[]') FROM ins JOIN users u ON u.id=ins.user_id $$;

CREATE OR REPLACE FUNCTION sm_listing(viewer uuid, lid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT sm_listing_json(l)||jsonb_build_object('mine',l.seller_id=viewer) FROM marketplace_listings l WHERE l.id=lid AND l.status<>'deleted'
    AND (l.seller_id=viewer OR (l.status IN ('active','sold') AND l.approval_status<>'rejected' AND NOT sm_blocked(viewer,l.seller_id))) $$;

CREATE OR REPLACE FUNCTION sm_listing_plan(uid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('tier_id',t.id,'name',coalesce(t.name,'Free'),'limit',coalesce(t.listing_limit,5),'expires_at',t.expires_at,
    'used',(SELECT count(*) FROM marketplace_listings WHERE seller_id=uid AND status='active'))
  FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT st.id,st.name,st.listing_limit,us.expires_at FROM user_subscriptions us JOIN subscription_tiers st ON st.id=us.subscription_tier_id
    WHERE us.user_id=uid AND us.status='active' AND us.expires_at>now() ORDER BY st.listing_limit DESC,us.expires_at DESC LIMIT 1) t ON true $$;

-- lid NULL creates (returns NULL when the plan is full); otherwise only the keys present in d are changed.
CREATE OR REPLACE FUNCTION sm_save_listing(seller uuid, lid uuid, d jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE pl jsonb;
BEGIN
  IF lid IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(seller::text,4));
    pl := sm_listing_plan(seller);
    IF (pl->>'used')::int >= (pl->>'limit')::int THEN RETURN NULL; END IF;
    INSERT INTO marketplace_listings (seller_id,title,description,price,category_id,location,images,status)
    VALUES (seller,d->>'title',d->>'description',(d->>'price')::numeric,(d->>'category_id')::uuid,d->>'location',d->'images','active') RETURNING id INTO lid;
  ELSE
    UPDATE marketplace_listings SET title=coalesce(d->>'title',title),description=coalesce(d->>'description',description),price=coalesce((d->>'price')::numeric,price),
      category_id=CASE WHEN d ? 'category_id' THEN (d->>'category_id')::uuid ELSE category_id END,location=coalesce(d->>'location',location),
      images=coalesce(d->'images',images),status=coalesce(d->>'status',status) WHERE id=lid AND seller_id=seller;
  END IF;
  IF d ? 'images' THEN
    DELETE FROM listing_images WHERE listing_id=lid;
    INSERT INTO listing_images (listing_id,image_url,position) SELECT lid,u,n-1 FROM jsonb_array_elements_text(d->'images') WITH ORDINALITY AS x(u,n);
  END IF;
  RETURN lid;
END $$;

CREATE OR REPLACE FUNCTION sm_my_boosts(viewer uuid, before timestamptz DEFAULT NULL, lim int DEFAULT 20) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT b.*,p.content,p.view_count,p.reaction_count,p.comment_count FROM post_boosts b JOIN posts p ON p.id=b.post_id
    WHERE b.user_id=viewer AND (b.status<>'cancelled' OR EXISTS (SELECT 1 FROM payments y WHERE y.reference_id=b.id AND y.status='completed')) -- replaced, never paid attempts stay out
    AND b.created_at<coalesce(before,'infinity') ORDER BY b.created_at DESC LIMIT lim)
  SELECT jsonb_build_object('boosts',coalesce(jsonb_agg(jsonb_build_object('id',id,'post_id',post_id,'content',left(content,120),'status',CASE WHEN status='active' AND expires_at<now() THEN 'expired' ELSE status END,
    'days',days,'amount',amount,'country',country,'created_at',created_at,'expires_at',expires_at,'views',view_count,'reactions',reaction_count,'comments',comment_count,
    'image',(SELECT media_url FROM post_media m WHERE m.post_id=t.post_id ORDER BY "order" LIMIT 1)) ORDER BY created_at DESC),'[]'),
    'next_cursor',CASE WHEN count(*)=lim THEN min(created_at) END) FROM t $$;

-- Uses the database clock on purpose: message times come from it, and mixing in the API server's clock can hide a new message.
CREATE OR REPLACE FUNCTION sm_clear_chat(viewer uuid, cid uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE chat_participants SET cleared_at=clock_timestamp(),last_read=clock_timestamp() WHERE chat_id=cid AND user_id=viewer $$;
