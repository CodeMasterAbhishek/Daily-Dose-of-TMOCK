-- ==============================================================================
-- Migration: Reddit-Style Threaded Comments (Upvotes, Downvotes & Nested Replies)
-- Date: 2026-11-29
-- Description:
--   1. Adds parent_id, downvotes_count, and net score columns to episode_comments.
--   2. Adds vote SMALLINT (-1 | 1) column to comment_likes (renamed semantically
--      via RPC while keeping existing table & CASCADE FKs intact).
--   3. Adds public.toggle_comment_vote() atomic upvote/downvote/unvote RPC.
--   4. Extends post_episode_comment() with optional p_parent_id verification.
--   5. Extends get_episode_comments() to return paginated root threads with their
--      entire nested descendant trees, supporting 'best', 'top', and 'newest' sorts.
-- Run this in your Supabase Dashboard: SQL Editor -> New Query -> Run
-- ==============================================================================

-- 1. Extend public.episode_comments safely
ALTER TABLE public.episode_comments
    ADD COLUMN IF NOT EXISTS avatar_id VARCHAR(30) DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES public.episode_comments(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS downvotes_count INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS score INTEGER DEFAULT 0;

UPDATE public.episode_comments
SET
    downvotes_count = COALESCE(downvotes_count, 0),
    score = COALESCE(likes_count, 0) - COALESCE(downvotes_count, 0)
WHERE downvotes_count IS NULL
   OR score IS DISTINCT FROM (COALESCE(likes_count, 0) - COALESCE(downvotes_count, 0));

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.episode_comments'::regclass
          AND conname = 'episode_comments_downvotes_nonneg_chk'
    ) THEN
        ALTER TABLE public.episode_comments
            ADD CONSTRAINT episode_comments_downvotes_nonneg_chk
            CHECK (downvotes_count >= 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_episode_comments_ep_parent_created
ON public.episode_comments (episode_id, parent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_episode_comments_ep_score
ON public.episode_comments (episode_id, score DESC, created_at DESC);

-- 2. Extend public.comment_likes to store +1 upvotes and -1 downvotes
ALTER TABLE public.comment_likes
    ADD COLUMN IF NOT EXISTS vote SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.comment_likes'::regclass
          AND conname = 'comment_likes_vote_chk'
    ) THEN
        ALTER TABLE public.comment_likes
            ADD CONSTRAINT comment_likes_vote_chk
            CHECK (vote IN (1, -1));
    END IF;
END $$;

-- 3. Toggle upvote (+1), downvote (-1), or clear (0 / repeat click) atomically
CREATE OR REPLACE FUNCTION public.toggle_comment_vote(
    p_user_id TEXT,
    p_client_token TEXT,
    p_comment_id UUID,
    p_vote SMALLINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_auth_err TEXT;
    v_clean_user TEXT;
    v_exists BOOLEAN := false;
    v_existing_vote SMALLINT := NULL;
    v_next_vote SMALLINT := 0;
    v_likes_count INTEGER := 0;
    v_downvotes_count INTEGER := 0;
    v_score INTEGER := 0;
BEGIN
    v_auth_err := public._verify_or_register_client_token(p_user_id, p_client_token);
    IF v_auth_err IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', v_auth_err);
    END IF;

    IF p_vote NOT IN (-1, 0, 1) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid vote value');
    END IF;

    v_clean_user := trim(p_user_id);

    SELECT EXISTS (
        SELECT 1 FROM public.episode_comments WHERE id = p_comment_id
    ) INTO v_exists;

    IF NOT v_exists THEN
        RETURN jsonb_build_object('success', false, 'error', 'Comment not found');
    END IF;

    SELECT vote INTO v_existing_vote
    FROM public.comment_likes
    WHERE comment_id = p_comment_id AND user_id = v_clean_user;

    IF p_vote = 0 OR v_existing_vote = p_vote THEN
        DELETE FROM public.comment_likes
        WHERE comment_id = p_comment_id AND user_id = v_clean_user;
        v_next_vote := 0;
    ELSE
        INSERT INTO public.comment_likes (comment_id, user_id, vote)
        VALUES (p_comment_id, v_clean_user, p_vote)
        ON CONFLICT (comment_id, user_id) DO UPDATE
        SET vote = EXCLUDED.vote,
            created_at = TIMEZONE('utc'::text, NOW());
        v_next_vote := p_vote;
    END IF;

    SELECT
        COALESCE(COUNT(*) FILTER (WHERE vote = 1), 0)::INTEGER,
        COALESCE(COUNT(*) FILTER (WHERE vote = -1), 0)::INTEGER
    INTO v_likes_count, v_downvotes_count
    FROM public.comment_likes
    WHERE comment_id = p_comment_id;

    v_score := v_likes_count - v_downvotes_count;

    UPDATE public.episode_comments
    SET likes_count = v_likes_count,
        downvotes_count = v_downvotes_count,
        score = v_score
    WHERE id = p_comment_id;

    RETURN jsonb_build_object(
        'success', true,
        'comment_id', p_comment_id,
        'likes_count', v_likes_count,
        'downvotes_count', v_downvotes_count,
        'score', v_score,
        'user_vote', v_next_vote,
        'user_liked', (v_next_vote = 1)
    );
END;
$$;

-- Keep legacy 3-arg toggle_comment_like working cleanly via toggle_comment_vote
CREATE OR REPLACE FUNCTION public.toggle_comment_like(
    p_user_id TEXT,
    p_client_token TEXT,
    p_comment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN public.toggle_comment_vote(p_user_id, p_client_token, p_comment_id, 1::SMALLINT);
END;
$$;

-- 4. Fetch paginated root comment threads + nested replies recursively
CREATE OR REPLACE FUNCTION public.get_episode_comments(
    p_episode_id TEXT,
    p_user_id TEXT DEFAULT NULL,
    p_sort TEXT DEFAULT 'top',
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_ep TEXT;
    v_clean_user TEXT;
    v_sort TEXT;
    v_limit INTEGER;
    v_offset INTEGER;
    v_total BIGINT := 0;
    v_root_total BIGINT := 0;
    v_comments JSONB := '[]'::jsonb;
BEGIN
    v_clean_ep := trim(COALESCE(p_episode_id, ''));
    IF length(v_clean_ep) = 0 OR length(v_clean_ep) > 32 OR v_clean_ep !~ '^[A-Za-z0-9_-]+$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid episode ID');
    END IF;

    v_clean_user := trim(COALESCE(p_user_id, ''));
    v_sort := CASE
        WHEN lower(COALESCE(p_sort, 'top')) IN ('best', 'top', 'newest') THEN lower(COALESCE(p_sort, 'top'))
        ELSE 'top'
    END;
    v_limit := GREATEST(1, LEAST(100, COALESCE(p_limit, 30)));
    v_offset := GREATEST(0, COALESCE(p_offset, 0));

    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE parent_id IS NULL)
    INTO v_total, v_root_total
    FROM public.episode_comments
    WHERE episode_id = v_clean_ep;

    WITH RECURSIVE paged_roots AS (
        SELECT
            c.id,
            c.episode_id,
            c.parent_id,
            c.user_id,
            c.user_handle,
            c.avatar_id,
            c.content,
            COALESCE(c.likes_count, 0) AS likes_count,
            COALESCE(c.downvotes_count, 0) AS downvotes_count,
            COALESCE(c.score, COALESCE(c.likes_count, 0) - COALESCE(c.downvotes_count, 0)) AS score,
            c.created_at
        FROM public.episode_comments c
        WHERE c.episode_id = v_clean_ep
          AND c.parent_id IS NULL
        ORDER BY
            CASE
                WHEN v_sort = 'best' THEN
                    (COALESCE(c.score, 0)::numeric + CASE WHEN (COALESCE(c.likes_count, 0) + COALESCE(c.downvotes_count, 0)) > 0 THEN COALESCE(c.likes_count, 0)::numeric / (COALESCE(c.likes_count, 0) + COALESCE(c.downvotes_count, 0)) ELSE 0 END)
            END DESC NULLS LAST,
            CASE WHEN v_sort = 'top' THEN COALESCE(c.score, 0) END DESC NULLS LAST,
            c.created_at DESC
        LIMIT v_limit
        OFFSET v_offset
    ),
    thread_tree AS (
        SELECT
            r.id, r.episode_id, r.parent_id, r.user_id, r.user_handle, r.avatar_id,
            r.content, r.likes_count, r.downvotes_count, r.score, r.created_at,
            0 AS depth
        FROM paged_roots r
        UNION ALL
        SELECT
            ch.id,
            ch.episode_id,
            ch.parent_id,
            ch.user_id,
            ch.user_handle,
            ch.avatar_id,
            ch.content,
            COALESCE(ch.likes_count, 0) AS likes_count,
            COALESCE(ch.downvotes_count, 0) AS downvotes_count,
            COALESCE(ch.score, COALESCE(ch.likes_count, 0) - COALESCE(ch.downvotes_count, 0)) AS score,
            ch.created_at,
            pt.depth + 1 AS depth
        FROM public.episode_comments ch
        INNER JOIN thread_tree pt ON ch.parent_id = pt.id
        WHERE ch.episode_id = v_clean_ep
          AND pt.depth < 12
    )
    SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb)
    INTO v_comments
    FROM (
        SELECT jsonb_build_object(
            'id', t.id,
            'episode_id', t.episode_id,
            'parent_id', t.parent_id,
            'user_handle', COALESCE(NULLIF(trim(lb.handle), ''), t.user_handle),
            'avatar_id', COALESCE(NULLIF(trim(lb.avatar_id), ''), NULLIF(trim(t.avatar_id), ''), 'default'),
            'content', t.content,
            'likes_count', t.likes_count,
            'downvotes_count', t.downvotes_count,
            'score', t.score,
            'user_vote', COALESCE((
                SELECT cl.vote
                FROM public.comment_likes cl
                WHERE cl.comment_id = t.id
                  AND v_clean_user <> ''
                  AND cl.user_id = v_clean_user
                LIMIT 1
            ), 0),
            'user_liked', COALESCE((
                SELECT (cl.vote = 1)
                FROM public.comment_likes cl
                WHERE cl.comment_id = t.id
                  AND v_clean_user <> ''
                  AND cl.user_id = v_clean_user
                LIMIT 1
            ), false),
            'is_own', (v_clean_user <> '' AND t.user_id = v_clean_user),
            'created_at', t.created_at
        ) AS row_obj
        FROM thread_tree t
        LEFT JOIN public.leaderboard lb ON lb.user_id = t.user_id
        ORDER BY
            t.depth ASC,
            CASE WHEN v_sort IN ('best', 'top') THEN t.score END DESC NULLS LAST,
            CASE WHEN v_sort = 'newest' THEN t.created_at END DESC NULLS LAST,
            t.created_at ASC
    ) sub;

    RETURN jsonb_build_object(
        'success', true,
        'episode_id', v_clean_ep,
        'total_count', COALESCE(v_total, 0),
        'root_count', COALESCE(v_root_total, 0),
        'comments', v_comments
    );
END;
$$;

-- 5. Post a root comment OR nested reply cleanly (drops old 6-arg overload unambiguously)
DROP FUNCTION IF EXISTS public.post_episode_comment(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.post_episode_comment(
    p_user_id TEXT,
    p_client_token TEXT,
    p_episode_id TEXT,
    p_handle TEXT,
    p_content TEXT,
    p_avatar_id TEXT DEFAULT NULL,
    p_parent_id UUID DEFAULT NULL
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
    v_clean_handle TEXT;
    v_clean_content TEXT;
    v_clean_avatar TEXT;
    v_lb_handle TEXT;
    v_lb_avatar TEXT;
    v_last_comment_at TIMESTAMPTZ;
    v_wait_secs INTEGER;
    v_parent_valid BOOLEAN := false;
    v_inserted public.episode_comments%ROWTYPE;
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

    IF p_parent_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.episode_comments
            WHERE id = p_parent_id AND episode_id = v_clean_ep
        ) INTO v_parent_valid;

        IF NOT v_parent_valid THEN
            RETURN jsonb_build_object('success', false, 'code', 'invalid_parent', 'error', 'Parent comment no longer exists.');
        END IF;
    END IF;

    v_clean_content := regexp_replace(COALESCE(p_content, ''), '<[^>]*>', '', 'g');
    v_clean_content := replace(v_clean_content, E'\r\n', E'\n');
    v_clean_content := regexp_replace(v_clean_content, E'\n{3,}', E'\n\n', 'g');
    v_clean_content := trim(v_clean_content);

    IF length(v_clean_content) < 2 THEN
        RETURN jsonb_build_object('success', false, 'code', 'too_short', 'error', 'Comment must be at least 2 characters.');
    END IF;
    IF length(v_clean_content) > 500 THEN
        RETURN jsonb_build_object('success', false, 'code', 'too_long', 'error', 'Comment must be 500 characters or fewer.');
    END IF;

    IF v_clean_content ~* '\m(fuck|fucking|fucker|shit|bitch|asshole|cunt|whore|slut|bastard|madarchod|behenchod|bhenchod|bhosdike|chutiya|gandu|randi)\M' THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'profanity',
            'error', 'Please keep Gokuldham comments respectful and family-friendly!'
        );
    END IF;

    SELECT created_at INTO v_last_comment_at
    FROM public.episode_comments
    WHERE user_id = v_clean_user
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_last_comment_at IS NOT NULL AND (NOW() - v_last_comment_at) < INTERVAL '30 seconds' THEN
        v_wait_secs := GREATEST(1, CEIL(30 - EXTRACT(EPOCH FROM (NOW() - v_last_comment_at)))::INTEGER);
        RETURN jsonb_build_object(
            'success', false,
            'code', 'rate_limited',
            'retry_after', v_wait_secs,
            'error', 'Please wait ' || v_wait_secs || 's before posting another comment.'
        );
    END IF;

    SELECT handle, avatar_id INTO v_lb_handle, v_lb_avatar
    FROM public.leaderboard
    WHERE user_id = v_clean_user
    LIMIT 1;

    v_clean_handle := COALESCE(NULLIF(trim(v_lb_handle), ''), trim(regexp_replace(COALESCE(p_handle, ''), '[<>"''&\\/]', '', 'g')));
    IF length(v_clean_handle) = 0 THEN
        v_clean_handle := 'Gokuldham Resident';
    ELSIF length(v_clean_handle) > 30 THEN
        v_clean_handle := substring(v_clean_handle from 1 for 30);
    END IF;

    v_clean_avatar := COALESCE(
        public._sanitize_avatar_id(p_avatar_id),
        public._sanitize_avatar_id(v_lb_avatar),
        'default'
    );

    INSERT INTO public.episode_comments (
        episode_id,
        parent_id,
        user_id,
        user_handle,
        avatar_id,
        content,
        likes_count,
        downvotes_count,
        score
    )
    VALUES (
        v_clean_ep,
        p_parent_id,
        v_clean_user,
        v_clean_handle,
        v_clean_avatar,
        v_clean_content,
        0,
        0,
        0
    )
    RETURNING * INTO v_inserted;

    RETURN jsonb_build_object(
        'success', true,
        'comment', jsonb_build_object(
            'id', v_inserted.id,
            'episode_id', v_inserted.episode_id,
            'parent_id', v_inserted.parent_id,
            'user_handle', v_inserted.user_handle,
            'avatar_id', v_inserted.avatar_id,
            'content', v_inserted.content,
            'likes_count', v_inserted.likes_count,
            'downvotes_count', v_inserted.downvotes_count,
            'score', v_inserted.score,
            'user_vote', 0,
            'user_liked', false,
            'is_own', true,
            'created_at', v_inserted.created_at
        )
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.toggle_comment_vote(TEXT, TEXT, UUID, SMALLINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.toggle_comment_like(TEXT, TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_episode_comments(TEXT, TEXT, TEXT, INTEGER, INTEGER) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_episode_comment(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) TO anon, authenticated;
