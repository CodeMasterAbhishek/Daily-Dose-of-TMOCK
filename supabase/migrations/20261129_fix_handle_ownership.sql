-- ==============================================================================
-- Migration: 20261129_fix_handle_ownership
-- Purpose:
--   1. Deduplicate any legacy pre-migration custom handle collisions (keep the
--      most active user per handle and reset abandoned 0-watch duplicates).
--   2. Prevent false "already taken" errors when a user re-saves their own
--      existing handle or when an inactive 0-watch ghost row (>24h old) holds it.
--   3. Enforce case-insensitive uniqueness for active custom handles via a
--      partial unique index (excluding placeholder handles).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Clean up existing legacy duplicate custom handles (keep highest activity)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    dup_rec RECORD;
    loser_rec RECORD;
    loser_idx INTEGER := 0;
BEGIN
    FOR dup_rec IN
        SELECT lower(trim(handle)) AS norm_handle
        FROM public.leaderboard
        WHERE lower(trim(handle)) NOT LIKE 'gokuldham resident%'
          AND handle <> '@TMKOCSuperfan'
        GROUP BY lower(trim(handle))
        HAVING COUNT(*) > 1
    LOOP
        FOR loser_rec IN
            SELECT user_id
            FROM public.leaderboard
            WHERE lower(trim(handle)) = dup_rec.norm_handle
            ORDER BY COALESCE(watched_count, 0) DESC,
                     COALESCE(watch_hours, 0) DESC,
                     updated_at DESC NULLS LAST,
                     user_id ASC
            OFFSET 1
        LOOP
            loser_idx := loser_idx + 1;
            UPDATE public.leaderboard
            SET handle = 'Gokuldham resident ' || substr(loser_rec.user_id, 1, 6) || '_' || loser_idx::text
            WHERE user_id = loser_rec.user_id;
        END LOOP;
    END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_leaderboard_unique_custom_handle
ON public.leaderboard (lower(trim(handle)))
WHERE lower(trim(handle)) NOT LIKE 'gokuldham resident%'
  AND handle <> '@TMKOCSuperfan';

-- ------------------------------------------------------------------------------
-- 2. Update is_handle_available() to respect caller ownership & ignore stale
--    abandoned 0-watch ghost rows (>24h old)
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
    v_already_owned BOOLEAN := false;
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

    -- If caller already owns this handle, never mark it taken
    IF v_clean_user <> '' THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.leaderboard
            WHERE user_id = v_clean_user
              AND lower(trim(handle)) = lower(v_clean_handle)
        ) INTO v_already_owned;

        IF v_already_owned THEN
            RETURN jsonb_build_object('available', true);
        END IF;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.leaderboard
        WHERE lower(trim(handle)) = lower(v_clean_handle)
          AND (v_clean_user = '' OR user_id <> v_clean_user)
          AND (
              COALESCE(watched_count, 0) > 0
              OR COALESCE(watch_hours, 0) > 0
              OR updated_at > (NOW() - INTERVAL '24 hours')
          )
    ) INTO v_taken;

    RETURN jsonb_build_object('available', NOT v_taken);
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Update sync_fan_stats() to allow caller's existing handle and reclaim
--    abandoned 0-watch ghost rows (>24h old) cleanly
-- ------------------------------------------------------------------------------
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
    v_already_owned BOOLEAN := false;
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
        v_clean_handle := 'Gokuldham resident ' || substr(v_clean_user, 1, 6);
    ELSIF length(v_clean_handle) > 30 THEN
        v_clean_handle := substring(v_clean_handle from 1 for 30);
    END IF;

    IF lower(v_clean_handle) NOT LIKE 'gokuldham resident%' AND v_clean_handle <> '@TMKOCSuperfan' THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.leaderboard
            WHERE user_id = v_clean_user
              AND lower(trim(handle)) = lower(v_clean_handle)
        ) INTO v_already_owned;

        IF NOT v_already_owned THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.leaderboard
                WHERE lower(trim(handle)) = lower(v_clean_handle)
                  AND user_id <> v_clean_user
                  AND (
                      COALESCE(watched_count, 0) > 0
                      OR COALESCE(watch_hours, 0) > 0
                      OR updated_at > (NOW() - INTERVAL '24 hours')
                  )
            ) INTO v_handle_taken;

            IF v_handle_taken THEN
                RETURN jsonb_build_object(
                    'success', false,
                    'code', 'handle_taken',
                    'error', 'This handle is already claimed by another fan.'
                );
            END IF;

            -- Evict stale abandoned 0-watch ghost holder before claiming handle
            UPDATE public.leaderboard
            SET handle = 'Gokuldham resident ' || substr(user_id, 1, 6)
            WHERE lower(trim(handle)) = lower(v_clean_handle)
              AND user_id <> v_clean_user
              AND COALESCE(watched_count, 0) = 0
              AND COALESCE(watch_hours, 0) = 0
              AND updated_at <= (NOW() - INTERVAL '24 hours');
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
