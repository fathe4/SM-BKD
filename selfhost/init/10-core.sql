CREATE TYPE subscription_status AS ENUM ('active','pending','past_due','cancelled','expired');
CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
CREATE TABLE public.boost_pricing (
  "base_price_per_day" numeric NOT NULL,
  "created_at" timestamptz DEFAULT now(),
  "discount_percent" numeric,
  "id" serial PRIMARY KEY,
  "is_active" boolean DEFAULT true,
  "max_days" integer,
  "min_days" integer NOT NULL,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_boost_pricing_updated_at BEFORE UPDATE ON public.boost_pricing FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.categories (
  "category_type" text NOT NULL,
  "created_at" timestamptz DEFAULT now(),
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "parent_id" uuid,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_categories_updated_at BEFORE UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.chat_participants (
  "chat_id" uuid NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "joined_at" timestamptz DEFAULT now(),
  "last_read" timestamptz,
  "role" text NOT NULL DEFAULT 'member',
  "user_id" uuid NOT NULL
);
CREATE TABLE public.chats (
  "auto_delete_at" timestamptz,
  "avatar" text,
  "context_id" uuid,
  "context_type" text,
  "created_at" timestamptz DEFAULT now(),
  "creator_id" uuid,
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_deleted" boolean DEFAULT false,
  "is_group_chat" boolean NOT NULL DEFAULT false,
  "name" text
);
CREATE TABLE public.comments (
  "content" text NOT NULL,
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_deleted" boolean NOT NULL DEFAULT false,
  "media" jsonb DEFAULT '[]',
  "parent_id" uuid,
  "post_id" uuid NOT NULL,
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL
);
CREATE TRIGGER update_comments_updated_at BEFORE UPDATE ON public.comments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.friendships (
  "addressee_id" uuid NOT NULL,
  "chat_id" uuid,
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requester_id" uuid NOT NULL,
  "status" text NOT NULL,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_friendships_updated_at BEFORE UPDATE ON public.friendships FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.group_members (
  "group_id" uuid NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "joined_at" timestamptz DEFAULT now(),
  "role" text NOT NULL DEFAULT 'member',
  "user_id" uuid NOT NULL
);
CREATE TABLE public.groups (
  "category_id" uuid,
  "cover_picture" text,
  "created_at" timestamptz DEFAULT now(),
  "creator_id" uuid NOT NULL,
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "updated_at" timestamptz DEFAULT now(),
  "visibility" text NOT NULL DEFAULT 'public'
);
CREATE TRIGGER update_groups_updated_at BEFORE UPDATE ON public.groups FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.invoices (
  "created_at" timestamptz DEFAULT now(),
  "details" jsonb NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_number" text NOT NULL,
  "payment_id" uuid NOT NULL,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.listing_images (
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "image_url" text NOT NULL,
  "listing_id" uuid NOT NULL,
  "position" integer DEFAULT 0
);
CREATE TABLE public.marketplace_listings (
  "approval_status" text NOT NULL DEFAULT 'pending',
  "approved_at" timestamptz,
  "approved_by" uuid,
  "category_id" uuid,
  "coordinates" geography(Point),
  "created_at" timestamptz DEFAULT now(),
  "description" text NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "images" jsonb NOT NULL DEFAULT '[]',
  "location" text,
  "price" numeric NOT NULL,
  "seller_id" uuid NOT NULL,
  "status" text NOT NULL DEFAULT 'active',
  "subscription_tier_id" uuid,
  "title" text NOT NULL,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_marketplace_listings_updated_at BEFORE UPDATE ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.messages (
  "auto_delete_at" timestamptz,
  "chat_id" uuid NOT NULL,
  "content" text,
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_deleted" boolean NOT NULL DEFAULT false,
  "is_deprecated_deleted" boolean NOT NULL DEFAULT false,
  "is_forwarded" boolean DEFAULT false,
  "is_message_auto_deleted" boolean DEFAULT false,
  "is_message_deleted" boolean DEFAULT false,
  "is_read" boolean NOT NULL DEFAULT false,
  "media" jsonb DEFAULT '[]',
  "read_at" timestamptz,
  "retention_policy" text,
  "sender_id" uuid NOT NULL
);
CREATE TABLE public.notifications (
  "actor_id" uuid NOT NULL,
  "content" text NOT NULL,
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_read" boolean NOT NULL DEFAULT false,
  "reference_id" uuid NOT NULL,
  "reference_type" text NOT NULL,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.page_followers (
  "followed_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "page_id" uuid NOT NULL,
  "role" text NOT NULL DEFAULT 'follower',
  "user_id" uuid NOT NULL
);
CREATE TABLE public.pages (
  "category_id" uuid,
  "cover_picture" text,
  "created_at" timestamptz DEFAULT now(),
  "creator_id" uuid NOT NULL,
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "profile_picture" text,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_pages_updated_at BEFORE UPDATE ON public.pages FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.payments (
  "amount" numeric NOT NULL,
  "completed_at" timestamptz,
  "created_at" timestamptz DEFAULT now(),
  "currency" text NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "payment_method" text NOT NULL,
  "reference_id" uuid NOT NULL,
  "reference_type" text NOT NULL,
  "status" text NOT NULL,
  "transaction_id" text,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.post_boosts (
  "amount" numeric NOT NULL,
  "city" text,
  "coordinates" jsonb DEFAULT '{}',
  "country" text,
  "created_at" timestamptz DEFAULT now(),
  "days" integer NOT NULL,
  "estimated_reach" integer NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "post_id" uuid NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "user_id" uuid NOT NULL
);
CREATE TABLE public.post_media (
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "media_type" text NOT NULL,
  "media_url" text NOT NULL,
  "order" integer NOT NULL,
  "post_id" uuid NOT NULL
);
CREATE TABLE public.posts (
  "boost_until" timestamptz,
  "content" text,
  "created_at" timestamptz DEFAULT now(),
  "feeling" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_boosted" boolean NOT NULL DEFAULT false,
  "is_deleted" boolean NOT NULL DEFAULT false,
  "location" jsonb DEFAULT '{}',
  "media" jsonb DEFAULT '[]',
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL,
  "view_count" integer NOT NULL DEFAULT 0,
  "visibility" text NOT NULL DEFAULT 'public'
);
CREATE TRIGGER update_posts_updated_at BEFORE UPDATE ON public.posts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.profiles (
  "birth_date" date,
  "coordinates" geography(Point),
  "created_at" timestamptz DEFAULT now(),
  "education" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "interests" jsonb DEFAULT '[]',
  "location" text,
  "occupation" text,
  "relationship_status" text,
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL
);
CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.reactions (
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "reaction_type" text NOT NULL,
  "target_id" uuid NOT NULL,
  "target_type" text NOT NULL,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.reports (
  "created_at" timestamptz DEFAULT now(),
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "reason" text NOT NULL,
  "reported_id" uuid NOT NULL,
  "reported_type" text NOT NULL,
  "reporter_id" uuid NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_reports_updated_at BEFORE UPDATE ON public.reports FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.save_collections (
  "created_at" timestamptz DEFAULT now(),
  "description" text,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL
);
CREATE TRIGGER update_save_collections_updated_at BEFORE UPDATE ON public.save_collections FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.saved_items (
  "collection_id" uuid,
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "item_id" uuid NOT NULL,
  "item_type" text NOT NULL,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.seller_ratings (
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "rater_id" uuid NOT NULL,
  "rating" integer NOT NULL,
  "review" text,
  "seller_id" uuid NOT NULL
);
CREATE TABLE public.stories (
  "content" text,
  "created_at" timestamptz DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "media_type" text NOT NULL,
  "media_url" text NOT NULL,
  "user_id" uuid NOT NULL,
  "view_count" integer NOT NULL DEFAULT 0,
  "visibility" text NOT NULL DEFAULT 'public'
);
CREATE TABLE public.story_views (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "story_id" uuid NOT NULL,
  "viewed_at" timestamptz DEFAULT now(),
  "viewer_id" uuid NOT NULL
);
CREATE TABLE public.subscription_tiers (
  "created_at" timestamptz DEFAULT now(),
  "description" text NOT NULL,
  "duration_days" integer NOT NULL,
  "featured_listings" boolean NOT NULL DEFAULT false,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "listing_limit" integer NOT NULL,
  "name" text NOT NULL,
  "price" numeric NOT NULL,
  "priority_search" boolean NOT NULL DEFAULT false,
  "updated_at" timestamptz DEFAULT now()
);
CREATE TRIGGER update_subscription_tiers_updated_at BEFORE UPDATE ON public.subscription_tiers FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.user_devices (
  "created_at" timestamptz DEFAULT now(),
  "device_token" text NOT NULL,
  "device_type" text NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ip_address" text,
  "last_active" text,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.user_locations (
  "accuracy" numeric,
  "additional_metadata" jsonb DEFAULT '{}',
  "city" text,
  "coordinates" geography(Point) NOT NULL,
  "country" text,
  "created_at" timestamptz DEFAULT now(),
  "device_id" uuid NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ip_address" text,
  "is_active" boolean NOT NULL DEFAULT true,
  "location_source" text NOT NULL,
  "user_id" uuid NOT NULL
);
CREATE TABLE public.user_privacy_settings (
  "created_at" timestamptz DEFAULT now(),
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "settings" jsonb NOT NULL DEFAULT '{}',
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL
);
CREATE TRIGGER update_user_privacy_settings_updated_at BEFORE UPDATE ON public.user_privacy_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.user_subscriptions (
  "created_at" timestamptz DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "started_at" timestamptz NOT NULL,
  "status" subscription_status NOT NULL DEFAULT 'active',
  "subscription_tier_id" uuid NOT NULL,
  "updated_at" timestamptz DEFAULT now(),
  "user_id" uuid NOT NULL
);
CREATE TRIGGER update_user_subscriptions_updated_at BEFORE UPDATE ON public.user_subscriptions FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TABLE public.users (
  "bio" text,
  "contact_info" jsonb DEFAULT '{}',
  "cover_picture" text,
  "created_at" timestamptz DEFAULT now(),
  "email" text NOT NULL,
  "first_name" text NOT NULL,
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_active" boolean NOT NULL DEFAULT true,
  "is_verified" boolean NOT NULL DEFAULT false,
  "last_name" text NOT NULL,
  "location" text,
  "password_hash" text NOT NULL,
  "profile_picture" text,
  "reset_password_expires" text,
  "reset_password_token" text,
  "role" text NOT NULL DEFAULT 'user',
  "settings" jsonb DEFAULT '{}',
  "updated_at" timestamptz DEFAULT now(),
  "username" text NOT NULL
);
CREATE TRIGGER update_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
ALTER TABLE public.categories ADD CONSTRAINT categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL;
CREATE INDEX ON public.categories (parent_id);
ALTER TABLE public.chat_participants ADD CONSTRAINT chat_participants_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chats(id) ON DELETE CASCADE;
CREATE INDEX ON public.chat_participants (chat_id);
ALTER TABLE public.chat_participants ADD CONSTRAINT chat_participants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.chat_participants (user_id);
ALTER TABLE public.chats ADD CONSTRAINT chats_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.users(id) ON DELETE SET NULL;
CREATE INDEX ON public.chats (creator_id);
ALTER TABLE public.comments ADD CONSTRAINT comments_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.comments(id) ON DELETE SET NULL;
CREATE INDEX ON public.comments (parent_id);
ALTER TABLE public.comments ADD CONSTRAINT comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;
CREATE INDEX ON public.comments (post_id);
ALTER TABLE public.comments ADD CONSTRAINT comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.comments (user_id);
ALTER TABLE public.friendships ADD CONSTRAINT fk_chat FOREIGN KEY (chat_id) REFERENCES public.chats(id) ON DELETE SET NULL;
CREATE INDEX ON public.friendships (chat_id);
ALTER TABLE public.friendships ADD CONSTRAINT friendships_addressee_id_fkey FOREIGN KEY (addressee_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.friendships (addressee_id);
ALTER TABLE public.friendships ADD CONSTRAINT friendships_requester_id_fkey FOREIGN KEY (requester_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.friendships (requester_id);
ALTER TABLE public.group_members ADD CONSTRAINT group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id) ON DELETE CASCADE;
CREATE INDEX ON public.group_members (group_id);
ALTER TABLE public.group_members ADD CONSTRAINT group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.group_members (user_id);
ALTER TABLE public.groups ADD CONSTRAINT fk_groups_category FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
CREATE INDEX ON public.groups (category_id);
ALTER TABLE public.groups ADD CONSTRAINT groups_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.groups (creator_id);
ALTER TABLE public.invoices ADD CONSTRAINT invoices_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES public.payments(id) ON DELETE CASCADE;
CREATE INDEX ON public.invoices (payment_id);
ALTER TABLE public.invoices ADD CONSTRAINT invoices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.invoices (user_id);
ALTER TABLE public.listing_images ADD CONSTRAINT listing_images_listing_id_fkey FOREIGN KEY (listing_id) REFERENCES public.marketplace_listings(id) ON DELETE CASCADE;
CREATE INDEX ON public.listing_images (listing_id);
ALTER TABLE public.marketplace_listings ADD CONSTRAINT fk_marketplace_listings_subscription FOREIGN KEY (subscription_tier_id) REFERENCES public.subscription_tiers(id) ON DELETE SET NULL;
CREATE INDEX ON public.marketplace_listings (subscription_tier_id);
ALTER TABLE public.marketplace_listings ADD CONSTRAINT marketplace_listings_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;
CREATE INDEX ON public.marketplace_listings (approved_by);
ALTER TABLE public.marketplace_listings ADD CONSTRAINT marketplace_listings_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
CREATE INDEX ON public.marketplace_listings (category_id);
ALTER TABLE public.marketplace_listings ADD CONSTRAINT marketplace_listings_seller_id_fkey FOREIGN KEY (seller_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.marketplace_listings (seller_id);
ALTER TABLE public.messages ADD CONSTRAINT messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chats(id) ON DELETE CASCADE;
CREATE INDEX ON public.messages (chat_id);
ALTER TABLE public.messages ADD CONSTRAINT messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.messages (sender_id);
ALTER TABLE public.notifications ADD CONSTRAINT notifications_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.notifications (actor_id);
ALTER TABLE public.notifications ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.notifications (user_id);
ALTER TABLE public.page_followers ADD CONSTRAINT page_followers_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.pages(id) ON DELETE CASCADE;
CREATE INDEX ON public.page_followers (page_id);
ALTER TABLE public.page_followers ADD CONSTRAINT page_followers_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.page_followers (user_id);
ALTER TABLE public.pages ADD CONSTRAINT fk_pages_category FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
CREATE INDEX ON public.pages (category_id);
ALTER TABLE public.pages ADD CONSTRAINT pages_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.pages (creator_id);
ALTER TABLE public.payments ADD CONSTRAINT payments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.payments (user_id);
ALTER TABLE public.post_boosts ADD CONSTRAINT post_boosts_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;
CREATE INDEX ON public.post_boosts (post_id);
ALTER TABLE public.post_boosts ADD CONSTRAINT post_boosts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.post_boosts (user_id);
ALTER TABLE public.post_media ADD CONSTRAINT post_media_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;
CREATE INDEX ON public.post_media (post_id);
ALTER TABLE public.posts ADD CONSTRAINT posts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.posts (user_id);
ALTER TABLE public.profiles ADD CONSTRAINT profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.profiles (user_id);
ALTER TABLE public.reactions ADD CONSTRAINT reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.reactions (user_id);
ALTER TABLE public.reports ADD CONSTRAINT reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.reports (reporter_id);
ALTER TABLE public.save_collections ADD CONSTRAINT save_collections_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.save_collections (user_id);
ALTER TABLE public.saved_items ADD CONSTRAINT fk_saved_items_collection FOREIGN KEY (collection_id) REFERENCES public.save_collections(id) ON DELETE SET NULL;
CREATE INDEX ON public.saved_items (collection_id);
ALTER TABLE public.saved_items ADD CONSTRAINT saved_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.saved_items (user_id);
ALTER TABLE public.seller_ratings ADD CONSTRAINT seller_ratings_rater_id_fkey FOREIGN KEY (rater_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.seller_ratings (rater_id);
ALTER TABLE public.seller_ratings ADD CONSTRAINT seller_ratings_seller_id_fkey FOREIGN KEY (seller_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.seller_ratings (seller_id);
ALTER TABLE public.stories ADD CONSTRAINT stories_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.stories (user_id);
ALTER TABLE public.story_views ADD CONSTRAINT story_views_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;
CREATE INDEX ON public.story_views (story_id);
ALTER TABLE public.story_views ADD CONSTRAINT story_views_viewer_id_fkey FOREIGN KEY (viewer_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.story_views (viewer_id);
ALTER TABLE public.user_devices ADD CONSTRAINT user_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_devices (user_id);
ALTER TABLE public.user_locations ADD CONSTRAINT user_locations_device_id_fkey FOREIGN KEY (device_id) REFERENCES public.user_devices(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_locations (device_id);
ALTER TABLE public.user_locations ADD CONSTRAINT user_locations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_locations (user_id);
ALTER TABLE public.user_privacy_settings ADD CONSTRAINT user_privacy_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_privacy_settings (user_id);
ALTER TABLE public.user_subscriptions ADD CONSTRAINT user_subscriptions_subscription_tier_id_fkey FOREIGN KEY (subscription_tier_id) REFERENCES public.subscription_tiers(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_subscriptions (subscription_tier_id);
ALTER TABLE public.user_subscriptions ADD CONSTRAINT user_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX ON public.user_subscriptions (user_id);
ALTER TABLE public.profiles ADD UNIQUE (user_id);
ALTER TABLE public.user_privacy_settings ADD UNIQUE (user_id);
ALTER TABLE public.users ADD UNIQUE (email);
ALTER TABLE public.users ADD UNIQUE (username);
ALTER TABLE public.friendships ADD UNIQUE (requester_id, addressee_id);
