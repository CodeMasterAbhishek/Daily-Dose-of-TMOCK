-- ==============================================================================
-- Supabase Base SQL Schema for Daily Dose of TMKOC Global Leaderboard
-- Note: Incremental schema updates, RLS lockouts, and SECURITY DEFINER RPCs
--       (including reactions, comments, 37 avatars, and dead_links hardening)
--       live in supabase/migrations/ in chronological order.
-- ==============================================================================

-- 1. Create the leaderboard table
CREATE TABLE IF NOT EXISTS public.leaderboard (
    user_id TEXT PRIMARY KEY,
    handle TEXT NOT NULL,
    watched_count INTEGER DEFAULT 0 CHECK (watched_count >= 0),
    watch_hours NUMERIC(10, 6) DEFAULT 0 CHECK (watch_hours >= 0),
    fan_tier TEXT DEFAULT 'Gokuldham Resident',
    avatar_id VARCHAR(30) DEFAULT 'default',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW())
);

-- Auto-update updated_at on row modification
CREATE OR REPLACE FUNCTION update_modified_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = TIMEZONE('utc'::text, NOW());
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_updated_at ON public.leaderboard;
CREATE TRIGGER set_updated_at
    BEFORE UPDATE ON public.leaderboard
    FOR EACH ROW
    EXECUTE FUNCTION update_modified_column();

-- 2. Enable Row Level Security (RLS) and keep leaderboard strictly read-only for REST
ALTER TABLE public.leaderboard ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public read access" ON public.leaderboard;
DROP POLICY IF EXISTS "Public read access" ON public.leaderboard;
CREATE POLICY "Public read access"
ON public.leaderboard
FOR SELECT
USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.leaderboard FROM anon, authenticated;

-- 3. Create performance indexes
CREATE INDEX IF NOT EXISTS idx_leaderboard_rank
ON public.leaderboard (watched_count DESC, watch_hours DESC);

CREATE INDEX IF NOT EXISTS idx_leaderboard_lower_handle
ON public.leaderboard (lower(trim(handle)));
