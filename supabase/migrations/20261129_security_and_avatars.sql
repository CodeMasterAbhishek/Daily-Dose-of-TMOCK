-- ==============================================================================
-- Migration: Security Hardening & Full 37 Character Avatar Support (Phase 1)
-- Date: 2026-11-29
-- Description:
--   1. Locks down public.dead_links (drops unauthenticated public DELETE & direct
--      INSERT; adds format constraint, uniqueness deduplication, and rate-limited
--      SECURITY DEFINER RPC public.report_dead_link).
--   2. Expands public._sanitize_avatar_id() from 10 to all 37 character avatars
--      in js/avatars.js (plus 'default').
--   3. Prevents legacy user_id takeover in _verify_or_register_client_token(),
--      sync_fan_stats(), and set_episode_reaction().
--   4. Enforces case-insensitive unique custom handles server-side inside
--      sync_fan_stats() and exposes safe public.is_handle_available() RPC.
-- Run this in your Supabase Dashboard: SQL Editor -> New Query -> Run
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Lock down public.dead_links & create rate-limited public.report_dead_link()
-- ------------------------------------------------------------------------------
ALTER TABLE public.dead_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow delete access" ON public.dead_links;
DROP POLICY IF EXISTS "Allow public insert access" ON public.dead_links;
DROP POLICY IF EXISTS "Allow public read access" ON public.dead_links;

CREATE POLICY "Allow public read access"
ON public.dead_links
FOR SELECT
USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.dead_links FROM anon, authenticated;

-- Remove invalid or duplicate historical rows safely before adding stricter constraints
DELETE FROM public.dead_links
WHERE video_id !~ '^[A-Za-z0-9_-]{11}$';

DELETE FROM public.dead_links a
USING public.dead_links b
WHERE a.id > b.id
  AND a.episode_number = b.episode_number
  AND a.video_id = b.video_id;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.dead_links'::regclass
          AND conname = 'dead_links_video_id_format_chk'
    ) THEN
        ALTER TABLE public.dead_links
            ADD CONSTRAINT dead_links_video_id_format_chk
            CHECK (video_id ~ '^[A-Za-z0-9_-]{11}$');
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_dead_links_ep_video_unique
ON public.dead_links (episode_number, video_id);

-- Private rate-limit log for dead-link reports (hidden from public API roles)
CREATE TABLE IF NOT EXISTS public.dead_link_report_log (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    episode_number INTEGER NOT NULL,
    video_id TEXT NOT NULL,
    reported_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

CREATE INDEX IF NOT EXISTS idx_dead_link_report_log_user_time
ON public.dead_link_report_log (user_id, reported_at DESC);

ALTER TABLE public.dead_link_report_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dead_link_report_log FROM anon, authenticated;

-- Index to accelerate case-insensitive handle checks on leaderboard
CREATE INDEX IF NOT EXISTS idx_leaderboard_lower_handle
ON public.leaderboard (lower(trim(handle)));

-- ------------------------------------------------------------------------------
-- 2. Harden token ownership check to prevent claiming legacy public user_ids
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._verify_or_register_client_token(
    p_user_id TEXT,
    p_client_token TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_user TEXT;
    v_token_hash TEXT;
    v_existing_token_hash TEXT;
    v_legacy_exists BOOLEAN := false;
BEGIN
    v_clean_user := trim(COALESCE(p_user_id, ''));
    IF length(v_clean_user) < 8 OR length(v_clean_user) > 64 THEN
        RETURN 'Invalid user ID';
    END IF;

    IF p_client_token IS NULL OR length(trim(p_client_token)) < 16 OR length(p_client_token) > 128 THEN
        RETURN 'Invalid client token';
    END IF;

    v_token_hash := md5(p_client_token || ':tmkoc_salt_2026');

    SELECT token_hash INTO v_existing_token_hash
    FROM public.user_secrets
    WHERE user_id = v_clean_user;

    IF v_existing_token_hash IS NOT NULL THEN
        IF v_existing_token_hash <> v_token_hash THEN
            RETURN 'Unauthorized: invalid token for user';
        END IF;
        RETURN NULL;
    END IF;

    -- Prevent an unauthenticated caller from hijacking pre-existing rows created
    -- before secret registration existed (public.leaderboard exposes user_id via SELECT).
    SELECT (
        EXISTS (SELECT 1 FROM public.leaderboard WHERE user_id = v_clean_user)
        OR EXISTS (SELECT 1 FROM public.episode_comments WHERE user_id = v_clean_user)
        OR EXISTS (SELECT 1 FROM public.episode_reactions WHERE user_id = v_clean_user)
    ) INTO v_legacy_exists;

    IF v_legacy_exists THEN
        RETURN 'Unauthorized: existing account cannot be claimed without its registered token';
    END IF;

    INSERT INTO public.user_secrets (user_id, token_hash)
    VALUES (v_clean_user, v_token_hash)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT token_hash INTO v_existing_token_hash
    FROM public.user_secrets
    WHERE user_id = v_clean_user;

    IF v_existing_token_hash <> v_token_hash THEN
        RETURN 'Unauthorized: token mismatch';
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._verify_or_register_client_token(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Expand _sanitize_avatar_id() to all 37 character avatars + 'default'
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sanitize_avatar_id(p_avatar_id TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_val TEXT;
BEGIN
    v_val := lower(trim(COALESCE(p_avatar_id, '')));
    IF v_val IN (
        'default',
        'jethalal', 'daya', 'champaklal', 'tapu', 'mehta', 'anjali',
        'bhide', 'madhavi', 'sonu', 'sodhi', 'roshan', 'gogi',
        'hathi', 'komal', 'goli', 'iyer', 'babita', 'popatlal',
        'pinku', 'abdul', 'nattukaka', 'bagha', 'bawri', 'chalupandey',
        'sundar', 'magan', 'rita', 'asitmodi', 'baka', 'gafur',
        'mohanlal', 'jaldevta', 'mrdiwan', 'ratan', 'roopa', 'veer', 'bansari'
    ) THEN
        RETURN v_val;
    END IF;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._sanitize_avatar_id(TEXT) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 4. Validated, deduplicated & rate-limited RPC for dead link reporting
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.report_dead_link(
    p_user_id TEXT,
    p_client_token TEXT,
    p_episode_number INTEGER,
    p_video_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_auth_err TEXT;
    v_clean_user TEXT;
    v_clean_vid TEXT;
    v_recent_count INTEGER := 0;
BEGIN
    v_auth_err := public._verify_or_register_client_token(p_user_id, p_client_token);
    IF v_auth_err IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', v_auth_err);
    END IF;

    v_clean_user := trim(p_user_id);

    IF p_episode_number IS NULL OR p_episode_number <= 0 OR p_episode_number > 6000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid episode number');
    END IF;

    v_clean_vid := trim(COALESCE(p_video_id, ''));
    IF v_clean_vid !~ '^[A-Za-z0-9_-]{11}$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid video ID');
    END IF;

    -- Prune caller's old log entries (>1h) and enforce sliding-window rate limit
    DELETE FROM public.dead_link_report_log
    WHERE user_id = v_clean_user
      AND reported_at < (NOW() - INTERVAL '1 hour');

    SELECT COUNT(*)::INTEGER INTO v_recent_count
    FROM public.dead_link_report_log
    WHERE user_id = v_clean_user
      AND reported_at > (NOW() - INTERVAL '10 minutes');

    IF v_recent_count >= 20 THEN
        RETURN jsonb_build_object('success', false, 'code', 'rate_limited', 'error', 'Too many dead-link reports. Please try again later.');
    END IF;

    INSERT INTO public.dead_link_report_log (user_id, episode_number, video_id)
    VALUES (v_clean_user, p_episode_number, v_clean_vid);

    INSERT INTO public.dead_links (episode_number, video_id)
    VALUES (p_episode_number, v_clean_vid)
    ON CONFLICT (episode_number, video_id) DO NOTHING;

    RETURN jsonb_build_object('success', true);
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. Safe server-side handle availability check & sync_fan_stats enforcement
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_handle_available(
    p_handle TEXT,
    p_user_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_handle TEXT;
    v_clean_user TEXT;
    v_taken BOOLEAN := false;
BEGIN
    v_clean_handle := trim(regexp_replace(COALESCE(p_handle, ''), '[<>"''&\\/]', '', 'g'));
    IF length(v_clean_handle) = 0 OR length(v_clean_handle) > 30 THEN
        RETURN jsonb_build_object('available', false, 'reason', 'invalid');
    END IF;

    IF lower(v_clean_handle) LIKE 'gokuldham resident%' OR v_clean_handle = '@TMKOCSuperfan' THEN
        RETURN jsonb_build_object('available', true);
    END IF;

    v_clean_user := trim(COALESCE(p_user_id, ''));

    SELECT EXISTS (
        SELECT 1
        FROM public.leaderboard
        WHERE lower(trim(handle)) = lower(v_clean_handle)
          AND (v_clean_user = '' OR user_id <> v_clean_user)
    ) INTO v_taken;

    RETURN jsonb_build_object('available', NOT v_taken);
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_fan_stats(
    p_user_id TEXT,
    p_client_token TEXT,
    p_handle TEXT,
    p_watched_count INTEGER,
    p_watch_hours NUMERIC,
    p_fan_tier TEXT DEFAULT 'Gokuldham Resident',
    p_avatar_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_auth_err TEXT;
    v_clean_user TEXT;
    v_clean_handle TEXT;
    v_existing_user_id TEXT;
    v_handle_taken BOOLEAN := false;
    v_sanitized_count INTEGER;
    v_sanitized_hours NUMERIC;
    v_clean_tier TEXT;
    v_clean_avatar TEXT;
BEGIN
    v_auth_err := public._verify_or_register_client_token(p_user_id, p_client_token);
    IF v_auth_err IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', v_auth_err);
    END IF;

    v_clean_user := trim(p_user_id);

    v_clean_handle := trim(regexp_replace(COALESCE(p_handle, ''), '[<>"''&\\/]', '', 'g'));
    IF length(v_clean_handle) = 0 THEN
        v_clean_handle := 'Gokuldham resident ' || ((SELECT count(*) FROM public.leaderboard) + 1);
    ELSIF length(v_clean_handle) > 30 THEN
        v_clean_handle := substring(v_clean_handle from 1 for 30);
    END IF;

    -- Enforce unique custom handles server-side (placeholders remain unrestricted)
    IF lower(v_clean_handle) NOT LIKE 'gokuldham resident%' AND v_clean_handle <> '@TMKOCSuperfan' THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.leaderboard
            WHERE lower(trim(handle)) = lower(v_clean_handle)
              AND user_id <> v_clean_user
        ) INTO v_handle_taken;

        IF v_handle_taken THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'handle_taken',
                'error', 'This handle is already claimed by another fan.'
            );
        END IF;
    END IF;

    IF p_fan_tier IN ('Gokuldham Legend', 'Bapuji''s Favorite', 'Soda Shop Regular', 'Gokuldham Resident') THEN
        v_clean_tier := p_fan_tier;
    ELSE
        v_clean_tier := 'Gokuldham Resident';
    END IF;

    v_sanitized_count := GREATEST(0, LEAST(5000, COALESCE(p_watched_count, 0)));
    v_sanitized_hours := GREATEST(0, LEAST(2500, ROUND(COALESCE(p_watch_hours, 0)::numeric, 4)));
    v_clean_avatar := public._sanitize_avatar_id(p_avatar_id);

    SELECT user_id INTO v_existing_user_id
    FROM public.leaderboard
    WHERE user_id = v_clean_user;

    IF v_existing_user_id IS NOT NULL THEN
        UPDATE public.leaderboard
        SET
            handle = v_clean_handle,
            watched_count = GREATEST(watched_count, v_sanitized_count),
            watch_hours = GREATEST(watch_hours, v_sanitized_hours),
            fan_tier = v_clean_tier,
            avatar_id = COALESCE(v_clean_avatar, avatar_id, 'default'),
            updated_at = TIMEZONE('utc'::text, NOW())
        WHERE user_id = v_clean_user;
    ELSE
        INSERT INTO public.leaderboard (
            user_id,
            handle,
            watched_count,
            watch_hours,
            fan_tier,
            avatar_id
        )
        VALUES (
            v_clean_user,
            v_clean_handle,
            v_sanitized_count,
            v_sanitized_hours,
            v_clean_tier,
            COALESCE(v_clean_avatar, 'default')
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'user_id', v_clean_user,
        'handle', v_clean_handle,
        'watched_count', v_sanitized_count,
        'avatar_id', COALESCE(v_clean_avatar, 'default')
    );
END;
$$;

-- Unify set_episode_reaction to reuse hardened _verify_or_register_client_token
CREATE OR REPLACE FUNCTION public.set_episode_reaction(
    p_user_id TEXT,
    p_client_token TEXT,
    p_episode_id TEXT,
    p_reaction SMALLINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_auth_err TEXT;
    v_clean_user TEXT;
    v_clean_ep TEXT;
    v_likes BIGINT := 0;
    v_dislikes BIGINT := 0;
BEGIN
    v_auth_err := public._verify_or_register_client_token(p_user_id, p_client_token);
    IF v_auth_err IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', v_auth_err);
    END IF;

    v_clean_user := trim(p_user_id);
    v_clean_ep := trim(COALESCE(p_episode_id, ''));
    IF length(v_clean_ep) = 0 OR length(v_clean_ep) > 32 OR v_clean_ep !~ '^[A-Za-z0-9_-]+$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid episode ID');
    END IF;

    IF p_reaction NOT IN (-1, 0, 1) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid reaction value');
    END IF;

    IF p_reaction = 0 THEN
        DELETE FROM public.episode_reactions
        WHERE user_id = v_clean_user AND episode_id = v_clean_ep;
    ELSE
        INSERT INTO public.episode_reactions (user_id, episode_id, reaction, updated_at)
        VALUES (v_clean_user, v_clean_ep, p_reaction, TIMEZONE('utc'::text, NOW()))
        ON CONFLICT (user_id, episode_id) DO UPDATE
        SET reaction = EXCLUDED.reaction,
            updated_at = TIMEZONE('utc'::text, NOW());
    END IF;

    SELECT
        COUNT(*) FILTER (WHERE reaction = 1),
        COUNT(*) FILTER (WHERE reaction = -1)
    INTO v_likes, v_dislikes
    FROM public.episode_reactions
    WHERE episode_id = v_clean_ep;

    RETURN jsonb_build_object(
        'success', true,
        'episode_id', v_clean_ep,
        'likes_count', COALESCE(v_likes, 0),
        'dislikes_count', COALESCE(v_dislikes, 0),
        'user_reaction', p_reaction
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.report_dead_link(TEXT, TEXT, INTEGER, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_handle_available(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_fan_stats(TEXT, TEXT, TEXT, INTEGER, NUMERIC, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_episode_reaction(TEXT, TEXT, TEXT, SMALLINT) TO anon, authenticated;
