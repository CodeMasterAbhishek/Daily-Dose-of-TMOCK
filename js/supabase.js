/**
 * Supabase client and sync module for Daily Dose of TMKOC Global Leaderboard.
 * 100% Serverless, $0/month, powered by Supabase REST API.
 * Uses native fetch for zero latency and zero CDN dependency.
 */
import { getSelectedAvatarId, normalizeAvatarId } from './avatars.js?v=68';

export const SUPABASE_CONFIG = {
    url: 'https://rxubsmawvuigofveqyza.supabase.co',
    anonKey: 'sb_publishable_xbOMi4flq-JXLJNzkkoypA_ADaz12T0'
};

const STORAGE_USER_ID = 'tmkoc_user_uuid';
const STORAGE_USER_TOKEN = 'tmkoc_user_token';
const STORAGE_LOCAL_REACTIONS = 'tmkoc_episode_reactions';
const STORAGE_LOCAL_COMMENTS = 'tmkoc_episode_comments_local';

let reactionsBackendMissing = false;
let commentsBackendMissing = false;
let redditCommentsRpcUnsupported = false;
let avatarColumnMissing = false;
let avatarRpcParamUnsupported = false;
let handleCheckRpcMissing = false;
let privateBrowsingProbePromise = null;
let cachedPrivateBrowsing = null;
let trustedUserGestureSeen = false;
let gestureListenersBound = false;
const reactionSummaryCache = new Map();

const BOT_UA_PATTERN = /HeadlessChrome|PhantomJS|SlimerJS|Nightmare|Lighthouse|PTST|Googlebot|Bingbot|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|Exabot|Applebot|Bytespider|GPTBot|ClaudeBot|CCBot|PerplexityBot|SemrushBot|AhrefsBot|MJ12bot|DotBot|facebookexternalhit|facebot|Twitterbot|Slackbot|Discordbot|TelegramBot|WhatsApp|ia_archiver|curl\/|wget\/|python-requests/i;

function ensureTrustedGestureTracking() {
    if (gestureListenersBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return;
    }
    gestureListenersBound = true;
    const markTrusted = (ev) => {
        if (ev && ev.isTrusted) {
            trustedUserGestureSeen = true;
            if (typeof window.removeEventListener === 'function') {
                ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((type) => {
                    window.removeEventListener(type, markTrusted, true);
                });
            }
        }
    };
    ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((type) => {
        window.addEventListener(type, markTrusted, { capture: true, passive: true });
    });
}

ensureTrustedGestureTracking();

export function hasTrustedUserGesture() {
    return trustedUserGestureSeen;
}

/**
 * IP-free client-side detection for headless browsers, WebDriver automation, and JS crawlers.
 */
export function isAutomatedClient() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
        return false;
    }
    if (navigator.webdriver === true) {
        return true;
    }
    const ua = navigator.userAgent || '';
    if (BOT_UA_PATTERN.test(ua)) {
        return true;
    }
    if (
        window.callPhantom
        || window._phantom
        || window.__nightmare
        || window.Cypress
        || window.__playwright__binding__
        || window.__pwInitScripts
        || window.domAutomation
        || window.domAutomationController
    ) {
        return true;
    }
    if (typeof document !== 'undefined') {
        if (
            document.__webdriver_script_fn
            || document.__driver_evaluate
            || document.__webdriver_evaluate
            || document.__selenium_evaluate
            || document.__fxdriver_evaluate
        ) {
            return true;
        }
        try {
            if (Object.keys(document).some((k) => /^\$?(?:cdc|wdc)_/.test(k))) {
                return true;
            }
        } catch (e) {}
    }
    return false;
}

function testLocalStorageWritable() {
    try {
        const probeKey = '__tmkoc_storage_probe__';
        localStorage.setItem(probeKey, '1');
        localStorage.removeItem(probeKey);
        return true;
    } catch (e) {
        return false;
    }
}

function probeSafariBlobIndexedDb() {
    return new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') {
            resolve(false);
            return;
        }
        const dbName = `__tmkoc_pb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            try { indexedDB.deleteDatabase(dbName); } catch (e) {}
            resolve(Boolean(val));
        };
        try {
            const req = indexedDB.open(dbName, 1);
            req.onupgradeneeded = () => {
                try {
                    const db = req.result;
                    const store = db.createObjectStore('t');
                    store.put(new Blob(), 'k');
                } catch (err) {
                    const msg = String(err && err.message ? err.message : err || '');
                    finish(/not yet supported|DataCloneError|UnknownError/i.test(msg));
                }
            };
            req.onsuccess = () => {
                try { req.result.close(); } catch (e) {}
                finish(false);
            };
            req.onerror = () => finish(true);
            setTimeout(() => finish(false), 350);
        } catch (e) {
            finish(true);
        }
    });
}

function probeFirefoxIndexedDb() {
    return new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') {
            resolve(false);
            return;
        }
        const dbName = `__tmkoc_ff_pb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            try { indexedDB.deleteDatabase(dbName); } catch (e) {}
            resolve(Boolean(val));
        };
        try {
            const req = indexedDB.open(dbName);
            req.onsuccess = () => {
                try { req.result.close(); } catch (e) {}
                finish(false);
            };
            req.onerror = () => finish(true);
            setTimeout(() => finish(false), 350);
        } catch (e) {
            finish(true);
        }
    });
}

async function runPrivateBrowsingHeuristics() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
        return false;
    }

    if (!testLocalStorageWritable()) {
        return true;
    }

    let engineErrLen = 0;
    try {
        (-1).toFixed(-1);
    } catch (e) {
        engineErrLen = e && typeof e.message === 'string' ? e.message.length : 0;
    }

    const ua = navigator.userAgent || '';
    const vendor = navigator.vendor || '';
    const isWebKit = vendor.includes('Apple') || engineErrLen === 43 || engineErrLen === 44;
    const isFirefox = !isWebKit && (engineErrLen === 25 || /Firefox\//i.test(ua));
    const isChromium = !isWebKit && !isFirefox && (
        'webkitRequestFileSystem' in window
        || 'webkitTemporaryStorage' in navigator
        || engineErrLen === 51
    );

    if (isWebKit || isFirefox) {
        if (window.isSecureContext && navigator.storage && typeof navigator.storage.getDirectory === 'function') {
            try {
                await navigator.storage.getDirectory();
                return false;
            } catch (e) {
                return true;
            }
        }
        return isWebKit ? probeSafariBlobIndexedDb() : probeFirefoxIndexedDb();
    }

    if (isChromium) {
        const heapLimit = (typeof performance !== 'undefined' && performance.memory && Number(performance.memory.jsHeapSizeLimit)) || 1073741824;
        if (navigator.webkitTemporaryStorage && typeof navigator.webkitTemporaryStorage.queryUsageAndQuota === 'function') {
            const quotaBlocked = await new Promise((resolve) => {
                let done = false;
                const finish = (val) => {
                    if (!done) {
                        done = true;
                        resolve(Boolean(val));
                    }
                };
                try {
                    navigator.webkitTemporaryStorage.queryUsageAndQuota(
                        (_usage, quota) => {
                            const q = Number(quota) || 0;
                            finish(q > 0 && q < heapLimit);
                        },
                        () => finish(false)
                    );
                } catch (e) {
                    finish(false);
                }
                setTimeout(() => finish(false), 350);
            });
            if (quotaBlocked) return true;
        }
        if (navigator.storage && typeof navigator.storage.estimate === 'function') {
            try {
                const est = await navigator.storage.estimate();
                const q = Number(est && est.quota) || 0;
                if (q > 0 && q < heapLimit) return true;
            } catch (e) {}
        }
    }

    return false;
}

/**
 * Best-effort async detection for Incognito / Private Browsing sessions.
 * Cached once per page load and fails open (false) after a short timeout.
 */
export function isPrivateBrowsingSession() {
    if (cachedPrivateBrowsing !== null) {
        return Promise.resolve(cachedPrivateBrowsing);
    }
    if (!privateBrowsingProbePromise) {
        privateBrowsingProbePromise = Promise.race([
            runPrivateBrowsingHeuristics().catch(() => false),
            new Promise((resolve) => setTimeout(() => resolve(false), 600))
        ]).then((result) => {
            cachedPrivateBrowsing = Boolean(result);
            return cachedPrivateBrowsing;
        });
    }
    return privateBrowsingProbePromise;
}

function escapeLikePattern(str) {
    return String(str || '').replace(/[\\%_]/g, '\\$&');
}

async function shouldFallbackWithoutAvatarParam(response) {
    if (!response) return false;
    if (response.status === 404) return true;
    if (response.status !== 400) return false;
    try {
        const errText = await response.clone().text();
        return /p_avatar_id|Could not find the function|PGRST202/i.test(errText);
    } catch (e) {
        return false;
    }
}

async function shouldFallbackWithoutRedditRpc(response) {
    if (!response) return false;
    if (response.status === 404) return true;
    if (response.status !== 400) return false;
    try {
        const errText = await response.clone().text();
        return /p_parent_id|p_vote|toggle_comment_vote|Could not find the function|PGRST202/i.test(errText);
    } catch (e) {
        return false;
    }
}

function readLocalReactionsMap() {
    try {
        const raw = localStorage.getItem(STORAGE_LOCAL_REACTIONS);
        const parsed = raw ? JSON.parse(raw) : {};
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        return {};
    }
}

function writeLocalReaction(episodeId, reaction) {
    if (!episodeId) return;
    try {
        const map = readLocalReactionsMap();
        if (reaction === 1 || reaction === -1) {
            map[episodeId] = reaction;
        } else {
            delete map[episodeId];
        }
        localStorage.setItem(STORAGE_LOCAL_REACTIONS, JSON.stringify(map));
    } catch (e) {}
}

export function getLocalEpisodeReaction(episodeId) {
    if (!episodeId) return 0;
    const map = readLocalReactionsMap();
    const val = Number(map[episodeId]);
    return (val === 1 || val === -1) ? val : 0;
}

export function getCachedEpisodeReactionSummary(episodeId) {
    if (!episodeId) return { likes: 0, dislikes: 0, userReaction: 0, synced: false };
    const cached = reactionSummaryCache.get(episodeId);
    if (cached) return { ...cached };
    const localVote = getLocalEpisodeReaction(episodeId);
    return {
        likes: localVote === 1 ? 1 : 0,
        dislikes: localVote === -1 ? 1 : 0,
        userReaction: localVote,
        synced: false
    };
}

export function setCachedEpisodeReactionSummary(episodeId, summary) {
    if (!episodeId || !summary) return;
    reactionSummaryCache.set(episodeId, {
        likes: Math.max(0, Number(summary.likes) || 0),
        dislikes: Math.max(0, Number(summary.dislikes) || 0),
        userReaction: (summary.userReaction === 1 || summary.userReaction === -1) ? summary.userReaction : 0,
        synced: Boolean(summary.synced)
    });
}

export function isSupabaseConfigured() {
    return Boolean(
        SUPABASE_CONFIG.url && 
        SUPABASE_CONFIG.anonKey && 
        !SUPABASE_CONFIG.url.includes('YOUR_') &&
        SUPABASE_CONFIG.url.startsWith('https://')
    );
}

function getCleanBaseUrl() {
    return SUPABASE_CONFIG.url.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
}

export function getExistingUserId() {
    try {
        return (localStorage.getItem(STORAGE_USER_ID) || '').trim() || null;
    } catch (e) {
        return null;
    }
}

export function getOrCreateUserId() {
    try {
        let userId = localStorage.getItem(STORAGE_USER_ID);
        if (!userId) {
            if (typeof crypto !== 'undefined' && crypto.randomUUID) {
                userId = crypto.randomUUID();
            } else {
                userId = 'usr_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
            }
            localStorage.setItem(STORAGE_USER_ID, userId);
        }
        return userId;
    } catch (e) {
        return 'temp_user_' + Math.random().toString(36).substring(2, 9);
    }
}

export function getOrCreateUserToken() {
    try {
        let token = localStorage.getItem(STORAGE_USER_TOKEN);
        if (!token) {
            if (typeof crypto !== 'undefined' && crypto.randomUUID) {
                token = crypto.randomUUID() + '-' + crypto.randomUUID();
            } else {
                token = 'tok_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
            }
            localStorage.setItem(STORAGE_USER_TOKEN, token);
        }
        return token;
    } catch (e) {
        return 'temp_tok_' + Math.random().toString(36).substring(2, 15);
    }
}

/**
 * Check if a username / handle is already taken by another registered user.
 * Prefers server-side exact case-insensitive RPC; falls back to escaped ilike REST check.
 */
export async function isHandleTaken(handle, currentUserId, _myWatchedCount = 0) {
    if (!isSupabaseConfigured() || !handle) return false;
    const cleanHandle = handle.trim();
    if (!cleanHandle) return false;

    // Default placeholder handles are not restricted as unique custom names
    if (cleanHandle.toLowerCase().startsWith('gokuldham resident') || cleanHandle === '@TMKOCSuperfan') {
        return false;
    }

    const cleanBaseUrl = getCleanBaseUrl();
    const myId = currentUserId || getExistingUserId() || '';

    try {
        if (!handleCheckRpcMissing) {
            const rpcRes = await callSupabaseRpc('is_handle_available', {
                p_handle: cleanHandle,
                p_user_id: myId
            });
            if (rpcRes.status === 404) {
                handleCheckRpcMissing = true;
            } else if (rpcRes.ok) {
                const rpcData = await rpcRes.json();
                if (rpcData && rpcData.available === true) {
                    return false;
                }
            }
        }

        const escapedHandle = escapeLikePattern(cleanHandle);
        const response = await fetch(
            `${cleanBaseUrl}/rest/v1/leaderboard?select=user_id,handle,watched_count,watch_hours,updated_at&handle=ilike.${encodeURIComponent(escapedHandle)}`,
            {
                method: 'GET',
                headers: {
                    'apikey': SUPABASE_CONFIG.anonKey,
                    'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                    'Accept': 'application/json'
                }
            }
        );

        if (!response.ok) return false;
        const matches = await response.json();
        if (Array.isArray(matches) && matches.length > 0) {
            const normalizedTarget = cleanHandle.toLowerCase();
            const exactMatches = matches.filter(
                (m) => m && String(m.handle || '').trim().toLowerCase() === normalizedTarget
            );
            // If this user already holds the handle in the DB, never treat it as taken
            if (exactMatches.some((m) => m.user_id === myId)) {
                return false;
            }
            const staleCutoffMs = Date.now() - (24 * 60 * 60 * 1000);
            return exactMatches.some((m) => {
                if (m.user_id === myId) return false;
                const hasActivity = (Number(m.watched_count) || 0) > 0 || (Number(m.watch_hours) || 0) > 0;
                const updatedMs = Date.parse(m.updated_at || '') || 0;
                return hasActivity || updatedMs > staleCutoffMs;
            });
        }
        return false;
    } catch (e) {
        console.warn('Handle uniqueness check error:', e);
        return false;
    }
}

/**
 * Upsert current user's statistics to Supabase via secure RPC function.
 * Validates token ownership, sanitizes handle, and prevents row takeover.
 */
export async function syncUserToCloud({ handle, watchedCount, watchHours, fanTier, avatarId }) {
    if (!isSupabaseConfigured()) return { success: false, reason: 'unconfigured' };
    if (isAutomatedClient()) return { success: false, reason: 'bot_skipped' };
    if (await isPrivateBrowsingSession()) return { success: false, reason: 'incognito_skipped' };

    const userId = getOrCreateUserId();
    const clientToken = getOrCreateUserToken();
    const cleanHandle = (handle || '@TMKOCSuperfan').trim();
    const resolvedAvatar = normalizeAvatarId(avatarId || getSelectedAvatarId());

    // Guard against syncing a duplicate handle if taken by someone else
    if (!cleanHandle.startsWith('Gokuldham resident') && cleanHandle !== '@TMKOCSuperfan') {
        const taken = await isHandleTaken(cleanHandle, userId, Number(watchedCount) || 0);
        if (taken) {
            console.warn(`Cannot sync: handle "${cleanHandle}" is already taken by another user.`);
            return { success: false, reason: 'handle_taken' };
        }
    }

    const cleanBaseUrl = getCleanBaseUrl();
    const basePayload = {
        p_user_id: userId,
        p_client_token: clientToken,
        p_handle: cleanHandle,
        p_watched_count: Math.max(0, Math.min(5000, Number(watchedCount) || 0)),
        p_watch_hours: Math.max(0, Math.min(2500, Number(watchHours) || 0)),
        p_fan_tier: fanTier || 'Gokuldham Resident'
    };

    try {
        const postSync = (payload) => fetch(`${cleanBaseUrl}/rest/v1/rpc/sync_fan_stats`, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_CONFIG.anonKey,
                'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        let response = await postSync(
            avatarRpcParamUnsupported ? basePayload : { ...basePayload, p_avatar_id: resolvedAvatar }
        );

        if (!avatarRpcParamUnsupported && await shouldFallbackWithoutAvatarParam(response)) {
            avatarRpcParamUnsupported = true;
            response = await postSync(basePayload);
        }

        if (!response.ok) {
            const errText = await response.text();
            console.warn('Leaderboard sync returned HTTP status:', response.status, errText);
            return { success: false, error: errText };
        }

        const data = await response.json();
        if (data && data.success === false) {
            return {
                success: false,
                code: data.code,
                reason: data.code || 'rpc_rejected',
                error: data.error,
                data
            };
        }
        return { success: true, data };
    } catch (err) {
        console.warn('Network error syncing stats:', err);
        return { success: false, error: err.message };
    }
}

/**
 * Report a dead/blocked YouTube link via validated RPC (with pre-migration REST fallback).
 */
export async function reportDeadLinkToCloud(epNumber, videoId) {
    if (!isSupabaseConfigured()) return { success: false };

    const cleanEp = parseInt(epNumber, 10);
    const cleanVid = String(videoId || '').trim();
    if (!Number.isFinite(cleanEp) || cleanEp <= 0 || cleanEp > 6000) {
        return { success: false };
    }
    if (!/^[A-Za-z0-9_-]{11}$/.test(cleanVid)) {
        return { success: false };
    }

    try {
        let response = await callSupabaseRpc('report_dead_link', {
            p_user_id: getOrCreateUserId(),
            p_client_token: getOrCreateUserToken(),
            p_episode_number: cleanEp,
            p_video_id: cleanVid
        });

        if (response.status === 404) {
            const baseUrl = getCleanBaseUrl();
            response = await fetch(`${baseUrl}/rest/v1/dead_links`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_CONFIG.anonKey,
                    'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=minimal'
                },
                body: JSON.stringify({
                    episode_number: cleanEp,
                    video_id: cleanVid
                })
            });
            return { success: response.ok };
        }

        if (!response.ok) return { success: false };
        const data = await response.json().catch(() => ({}));
        return { success: Boolean(!data || data.success !== false) };
    } catch (e) {
        console.error('Failed to report dead link:', e);
        return { success: false };
    }
}

/**
 * Fetch crowdsourced dead/blocked YouTube links so visitors share verification state.
 */
export async function fetchKnownDeadLinks() {
    if (!isSupabaseConfigured()) return [];
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
    try {
        const baseUrl = getCleanBaseUrl();
        const fetchOpts = {
            method: 'GET',
            headers: {
                'apikey': SUPABASE_CONFIG.anonKey,
                'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                'Accept': 'application/json'
            }
        };
        if (controller) fetchOpts.signal = controller.signal;
        const response = await fetch(`${baseUrl}/rest/v1/dead_links?select=video_id`, fetchOpts);
        if (!response.ok) return [];
        const rows = await response.json();
        return [...new Set((rows || []).map(r => r.video_id).filter(Boolean))];
    } catch (e) {
        return [];
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Fetch top fans for the global leaderboard via standard REST API
 */
export async function fetchGlobalLeaderboard(limit = 50) {
    if (!isSupabaseConfigured()) return null;

    const cleanBaseUrl = getCleanBaseUrl();

    try {
        const fetchLb = (includeAvatar) => {
            const cols = includeAvatar
                ? 'user_id,handle,watched_count,watch_hours,fan_tier,avatar_id,updated_at'
                : 'user_id,handle,watched_count,watch_hours,fan_tier,updated_at';
            return fetch(
                `${cleanBaseUrl}/rest/v1/leaderboard?select=${cols}&order=watched_count.desc,watch_hours.desc&limit=${limit}`,
                {
                    method: 'GET',
                    headers: {
                        'apikey': SUPABASE_CONFIG.anonKey,
                        'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                        'Accept': 'application/json',
                        'Prefer': 'count=exact'
                    }
                }
            );
        };

        let response = await fetchLb(!avatarColumnMissing);
        if (!avatarColumnMissing && response.status === 400) {
            avatarColumnMissing = true;
            response = await fetchLb(false);
        }

        if (!response.ok) {
            console.warn('Leaderboard fetch returned HTTP status:', response.status);
            return null;
        }

        let totalCount = 0;
        const rangeHeader = response.headers.get('content-range');
        if (rangeHeader) {
            const parts = rangeHeader.split('/');
            if (parts.length === 2) {
                totalCount = parseInt(parts[1], 10);
            }
        }

        const data = await response.json();
        const myUserId = getExistingUserId();

        const fans = (data || []).map((row, index) => ({
            rank: (index + 1).toString(),
            handle: row.handle,
            count: Number(row.watched_count) || 0,
            hours: Number(row.watch_hours) || 0,
            level: row.fan_tier,
            avatarId: normalizeAvatarId(row.avatar_id || 'default'),
            isUser: Boolean(myUserId && row.user_id === myUserId)
        }));
        
        return { fans, totalCount };
    } catch (err) {
        console.warn('Failed to fetch leaderboard:', err);
        return null;
    }
}

export async function fetchUserGlobalRank(watchedCount, watchHours) {
    if (!isSupabaseConfigured()) return null;
    const cleanBaseUrl = getCleanBaseUrl();
    const myUserId = getExistingUserId();
    try {
        // Prefer exact displayed position when the user is within Top 50 so Certificate & Leaderboard always agree
        const topData = await fetchGlobalLeaderboard(50);
        if (topData && Array.isArray(topData.fans)) {
            const topMatch = topData.fans.find((f) => f.isUser);
            if (topMatch) {
                const parsedRank = parseInt(topMatch.rank, 10);
                if (Number.isFinite(parsedRank) && parsedRank > 0) {
                    return parsedRank;
                }
            }
        }

        const headers = {
            'apikey': SUPABASE_CONFIG.anonKey,
            'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
            'Prefer': 'count=exact',
            'Range-Unit': 'items',
            'Range': '0-0'
        };

        let effectiveCount = Number(watchedCount) || 0;
        let effectiveHours = Math.max(0, Number(watchHours) || 0);

        // Read caller's stored row (matching DB ROUND(..., 4) precision) so rounding never shifts rank
        if (myUserId) {
            try {
                const selfRes = await fetch(
                    `${cleanBaseUrl}/rest/v1/leaderboard?select=watched_count,watch_hours&user_id=eq.${encodeURIComponent(myUserId)}&limit=1`,
                    {
                        method: 'GET',
                        headers: {
                            'apikey': SUPABASE_CONFIG.anonKey,
                            'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                            'Accept': 'application/json'
                        }
                    }
                );
                if (selfRes.ok) {
                    const selfRows = await selfRes.json();
                    if (Array.isArray(selfRows) && selfRows[0]) {
                        effectiveCount = Math.max(effectiveCount, Number(selfRows[0].watched_count) || 0);
                        effectiveHours = Math.max(effectiveHours, Number(selfRows[0].watch_hours) || 0);
                    }
                }
            } catch (e) {}
        }

        const hoursParam = effectiveHours.toFixed(4);
        const excludeSelf = myUserId ? `&user_id=neq.${encodeURIComponent(myUserId)}` : '';
        const res1 = await fetch(`${cleanBaseUrl}/rest/v1/leaderboard?select=user_id&watched_count=gt.${effectiveCount}${excludeSelf}`, { headers });
        const res2 = await fetch(`${cleanBaseUrl}/rest/v1/leaderboard?select=user_id&watched_count=eq.${effectiveCount}&watch_hours=gt.${hoursParam}${excludeSelf}`, { headers });
        const getCount = (r) => {
            const cr = r.headers.get('Content-Range');
            const parsed = cr ? parseInt(cr.split('/')[1], 10) : 0;
            return Number.isFinite(parsed) ? parsed : 0;
        };
        return getCount(res1) + getCount(res2) + 1;
    } catch (e) {
        return null;
    }
}

/**
 * Fetch aggregated community likes/dislikes and current user's vote for an episode.
 * Falls back gracefully to localStorage if the Supabase RPC is not yet deployed or offline.
 */
export async function fetchEpisodeReactions(episodeId) {
    const cleanEp = String(episodeId || '').trim();
    const localFallback = getCachedEpisodeReactionSummary(cleanEp);
    if (!cleanEp || !isSupabaseConfigured() || reactionsBackendMissing) {
        return localFallback;
    }

    const cleanBaseUrl = getCleanBaseUrl();
    const userId = getOrCreateUserId();

    try {
        const response = await fetch(`${cleanBaseUrl}/rest/v1/rpc/get_episode_reactions`, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_CONFIG.anonKey,
                'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                p_episode_id: cleanEp,
                p_user_id: userId
            })
        });

        if (response.status === 404) {
            reactionsBackendMissing = true;
            console.info('Episode reactions RPC not initialized on Supabase yet; using local reactions fallback.');
            return localFallback;
        }

        if (!response.ok) {
            return localFallback;
        }

        const data = await response.json();
        if (data && data.success) {
            const userReaction = (data.user_reaction === 1 || data.user_reaction === -1) ? data.user_reaction : 0;
            writeLocalReaction(cleanEp, userReaction);
            const summary = {
                likes: Math.max(0, Number(data.likes_count) || 0),
                dislikes: Math.max(0, Number(data.dislikes_count) || 0),
                userReaction,
                synced: true
            };
            setCachedEpisodeReactionSummary(cleanEp, summary);
            return summary;
        }
        return localFallback;
    } catch (e) {
        return localFallback;
    }
}

/**
 * Submit or clear a Like (1), Dislike (-1), or Neutral (0) vote for an episode.
 */
export async function setEpisodeReaction(episodeId, reaction) {
    const cleanEp = String(episodeId || '').trim();
    const normalized = (reaction === 1 || reaction === -1) ? reaction : 0;
    if (!cleanEp) return { success: false, reason: 'invalid_episode' };

    writeLocalReaction(cleanEp, normalized);
    const fallbackSummary = getCachedEpisodeReactionSummary(cleanEp);

    if (!isSupabaseConfigured() || reactionsBackendMissing) {
        return { success: true, ...fallbackSummary, synced: false };
    }

    const cleanBaseUrl = getCleanBaseUrl();
    const userId = getOrCreateUserId();
    const clientToken = getOrCreateUserToken();

    try {
        const response = await fetch(`${cleanBaseUrl}/rest/v1/rpc/set_episode_reaction`, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_CONFIG.anonKey,
                'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                p_user_id: userId,
                p_client_token: clientToken,
                p_episode_id: cleanEp,
                p_reaction: normalized
            })
        });

        if (response.status === 404) {
            reactionsBackendMissing = true;
            console.info('Episode reactions RPC not initialized on Supabase yet; stored reaction locally.');
            return { success: true, ...fallbackSummary, synced: false };
        }

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            console.warn('Episode reaction sync failed:', response.status, errText);
            return { success: false, ...fallbackSummary, synced: false };
        }

        const data = await response.json();
        if (data && data.success) {
            const serverVote = (data.user_reaction === 1 || data.user_reaction === -1) ? data.user_reaction : 0;
            writeLocalReaction(cleanEp, serverVote);
            const summary = {
                likes: Math.max(0, Number(data.likes_count) || 0),
                dislikes: Math.max(0, Number(data.dislikes_count) || 0),
                userReaction: serverVote,
                synced: true
            };
            setCachedEpisodeReactionSummary(cleanEp, summary);
            return { success: true, ...summary };
        }

        return { success: false, error: data && data.error, ...fallbackSummary, synced: false };
    } catch (err) {
        return { success: true, ...fallbackSummary, synced: false };
    }
}

const CLIENT_COMMENT_PROFANITY_RE = /\b(fuck|fucking|fucker|shit|bitch|asshole|cunt|whore|slut|bastard|madarchod|behenchod|bhenchod|bhosdike|chutiya|gandu|randi)\b/i;
const STORAGE_LOCAL_VOTE_OVERRIDES = 'tmkoc_comment_votes_fallback';

function readLocalCommentsStore() {
    try {
        const raw = localStorage.getItem(STORAGE_LOCAL_COMMENTS);
        const parsed = raw ? JSON.parse(raw) : {};
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        return {};
    }
}

function writeLocalCommentsStore(store) {
    try {
        localStorage.setItem(STORAGE_LOCAL_COMMENTS, JSON.stringify(store));
    } catch (e) {}
}

function readLocalVoteOverrides() {
    try {
        const raw = localStorage.getItem(STORAGE_LOCAL_VOTE_OVERRIDES);
        const parsed = raw ? JSON.parse(raw) : {};
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        return {};
    }
}

function writeLocalVoteOverride(commentId, vote) {
    if (!commentId) return;
    try {
        const map = readLocalVoteOverrides();
        if (vote === 1 || vote === -1) {
            map[commentId] = vote;
        } else {
            delete map[commentId];
        }
        localStorage.setItem(STORAGE_LOCAL_VOTE_OVERRIDES, JSON.stringify(map));
    } catch (e) {}
}

function normalizeCommentRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const likes = Math.max(0, Number(raw.likes_count) || 0);
    const downvotes = Math.max(0, Number(raw.downvotes_count) || 0);
    let userVote = Number(raw.user_vote);
    if (userVote !== 1 && userVote !== -1 && userVote !== 0) {
        userVote = raw.user_liked ? 1 : 0;
    }
    const baseScore = Number.isFinite(Number(raw.score)) ? Number(raw.score) : (likes - downvotes);
    return {
        ...raw,
        parent_id: raw.parent_id ? String(raw.parent_id) : null,
        likes_count: likes,
        downvotes_count: downvotes,
        score: baseScore,
        user_vote: userVote,
        user_liked: userVote === 1
    };
}

function applyVoteOverrideToComment(comment, overridesMap) {
    if (!comment || !overridesMap || !(comment.id in overridesMap)) return comment;
    const overrideVote = Number(overridesMap[comment.id]);
    if (overrideVote !== 1 && overrideVote !== -1) return comment;
    if (comment.user_vote === overrideVote) return comment;

    let likes = comment.likes_count;
    let downvotes = comment.downvotes_count;
    if (comment.user_vote === 1) likes = Math.max(0, likes - 1);
    if (comment.user_vote === -1) downvotes = Math.max(0, downvotes - 1);
    if (overrideVote === 1) likes += 1;
    if (overrideVote === -1) downvotes += 1;

    return {
        ...comment,
        likes_count: likes,
        downvotes_count: downvotes,
        score: likes - downvotes,
        user_vote: overrideVote,
        user_liked: overrideVote === 1
    };
}

function computeCommentBestRank(c) {
    const up = Math.max(0, Number(c.likes_count) || 0);
    const down = Math.max(0, Number(c.downvotes_count) || 0);
    const total = up + down;
    const ratio = total > 0 ? up / total : 0;
    return (Number(c.score) || 0) + ratio;
}

function compareRootComments(a, b, sort) {
    if (sort === 'best') {
        const diff = computeCommentBestRank(b) - computeCommentBestRank(a);
        if (Math.abs(diff) > 0.0001) return diff;
    } else if (sort === 'top') {
        const diff = (Number(b.score) || 0) - (Number(a.score) || 0);
        if (diff !== 0) return diff;
        const upDiff = (Number(b.likes_count) || 0) - (Number(a.likes_count) || 0);
        if (upDiff !== 0) return upDiff;
    }
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
}

function collectDescendantsForRoots(allComments, pagedRoots) {
    const childrenByParent = new Map();
    allComments.forEach((c) => {
        if (!c.parent_id) return;
        const pid = String(c.parent_id);
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(c);
    });

    const collected = [];
    const seen = new Set();
    const queue = [];

    pagedRoots.forEach((root) => {
        const rid = String(root.id);
        if (!seen.has(rid)) {
            seen.add(rid);
            collected.push(root);
            queue.push(rid);
        }
    });

    while (queue.length > 0) {
        const curId = queue.shift();
        const kids = childrenByParent.get(curId) || [];
        kids.forEach((kid) => {
            const kidId = String(kid.id);
            if (!seen.has(kidId)) {
                seen.add(kidId);
                collected.push(kid);
                queue.push(kidId);
            }
        });
    }
    return collected;
}

async function callSupabaseRpc(rpcName, payload) {
    const cleanBaseUrl = getCleanBaseUrl();
    return fetch(`${cleanBaseUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: {
            'apikey': SUPABASE_CONFIG.anonKey,
            'Authorization': `Bearer ${SUPABASE_CONFIG.anonKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
}

function sortAndPaginateLocalComments(episodeId, sort, limit, offset) {
    const store = readLocalCommentsStore();
    const rawList = Array.isArray(store[episodeId]) ? store[episodeId] : [];
    const normalized = rawList.map(normalizeCommentRecord).filter(Boolean);
    const idSet = new Set(normalized.map((c) => String(c.id)));
    const roots = normalized.filter((c) => !c.parent_id || !idSet.has(String(c.parent_id)));
    roots.sort((a, b) => compareRootComments(a, b, sort));

    const pagedRoots = roots.slice(offset, offset + limit);
    const threadSlice = collectDescendantsForRoots(normalized, pagedRoots);

    return {
        success: true,
        episode_id: episodeId,
        total_count: normalized.length,
        root_count: roots.length,
        comments: threadSlice,
        synced: false
    };
}

/**
 * Fetch paginated comment threads and nested replies for an episode.
 */
export async function fetchEpisodeComments(episodeId, { sort = 'best', limit = 30, offset = 0 } = {}) {
    const cleanEp = String(episodeId || '').trim();
    const cleanSort = (sort === 'newest' || sort === 'top') ? sort : 'best';
    if (!cleanEp) return { success: false, total_count: 0, root_count: 0, comments: [], synced: false };

    if (!isSupabaseConfigured() || commentsBackendMissing) {
        return sortAndPaginateLocalComments(cleanEp, cleanSort, limit, offset);
    }

    try {
        const response = await callSupabaseRpc('get_episode_comments', {
            p_episode_id: cleanEp,
            p_user_id: getOrCreateUserId(),
            p_sort: cleanSort,
            p_limit: limit,
            p_offset: offset
        });

        if (response.status === 404) {
            commentsBackendMissing = true;
            console.info('Episode comments RPC not initialized on Supabase yet; using local comments fallback.');
            return sortAndPaginateLocalComments(cleanEp, cleanSort, limit, offset);
        }

        if (!response.ok) {
            return sortAndPaginateLocalComments(cleanEp, cleanSort, limit, offset);
        }

        const data = await response.json();
        if (data && data.success) {
            const voteOverrides = readLocalVoteOverrides();
            const serverComments = (Array.isArray(data.comments) ? data.comments : [])
                .map(normalizeCommentRecord)
                .filter(Boolean)
                .map((c) => applyVoteOverrideToComment(c, voteOverrides));

            const store = readLocalCommentsStore();
            const localList = (Array.isArray(store[cleanEp]) ? store[cleanEp] : [])
                .map(normalizeCommentRecord)
                .filter(Boolean);

            const seenIds = new Set(serverComments.map((c) => String(c.id)));
            const extraLocal = offset === 0
                ? localList.filter((c) => String(c.id).startsWith('local_') && !seenIds.has(String(c.id)))
                : [];
            const merged = [...serverComments, ...extraLocal];
            const extraRootCount = extraLocal.filter((c) => !c.parent_id).length;

            return {
                success: true,
                episode_id: cleanEp,
                total_count: (Number(data.total_count) || 0) + extraLocal.length,
                root_count: (Number(data.root_count ?? data.total_count) || 0) + extraRootCount,
                comments: merged,
                synced: true
            };
        }
        return sortAndPaginateLocalComments(cleanEp, cleanSort, limit, offset);
    } catch (e) {
        return sortAndPaginateLocalComments(cleanEp, cleanSort, limit, offset);
    }
}

/**
 * Post a sanitized comment or nested reply for an episode with client + server validation.
 */
export async function postEpisodeComment(episodeId, handle, content, avatarId = null, parentId = null) {
    const cleanEp = String(episodeId || '').trim();
    const cleanContent = String(content || '').trim();
    const cleanHandle = (String(handle || 'Gokuldham Resident').trim() || 'Gokuldham Resident').slice(0, 30);
    const resolvedAvatar = normalizeAvatarId(avatarId || getSelectedAvatarId());
    const cleanParentId = parentId ? String(parentId).trim() : null;

    if (!cleanEp) return { success: false, error: 'Invalid episode ID.' };
    if (cleanContent.length < 2) return { success: false, code: 'too_short', error: 'Comment must be at least 2 characters.' };
    if (cleanContent.length > 500) return { success: false, code: 'too_long', error: 'Comment must be 500 characters or fewer.' };
    if (CLIENT_COMMENT_PROFANITY_RE.test(cleanContent)) {
        return { success: false, code: 'profanity', error: 'Please keep Gokuldham comments respectful and family-friendly!' };
    }

    const postLocalFallback = () => {
        const store = readLocalCommentsStore();
        const existingList = Array.isArray(store[cleanEp]) ? store[cleanEp] : [];
        const allLocal = Object.values(store).flat();
        const latestOwn = allLocal
            .filter(c => c && c.is_own && c.created_at)
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
        if (latestOwn) {
            const elapsed = (Date.now() - new Date(latestOwn.created_at).getTime()) / 1000;
            if (elapsed < 30) {
                const wait = Math.max(1, Math.ceil(30 - elapsed));
                return { success: false, code: 'rate_limited', retry_after: wait, error: `Please wait ${wait}s before posting another comment.`, synced: false };
            }
        }
        const localComment = normalizeCommentRecord({
            id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            episode_id: cleanEp,
            parent_id: cleanParentId,
            user_handle: cleanHandle,
            avatar_id: resolvedAvatar,
            content: cleanContent,
            likes_count: 0,
            downvotes_count: 0,
            score: 0,
            user_vote: 0,
            user_liked: false,
            is_own: true,
            created_at: new Date().toISOString()
        });
        store[cleanEp] = [localComment, ...existingList];
        writeLocalCommentsStore(store);
        return { success: true, comment: localComment, synced: false };
    };

    if (
        !isSupabaseConfigured()
        || commentsBackendMissing
        || (cleanParentId && (cleanParentId.startsWith('local_') || redditCommentsRpcUnsupported))
    ) {
        return postLocalFallback();
    }

    const basePayload = {
        p_user_id: getOrCreateUserId(),
        p_client_token: getOrCreateUserToken(),
        p_episode_id: cleanEp,
        p_handle: cleanHandle,
        p_content: cleanContent
    };

    const buildPayload = ({ includeAvatar, includeParent }) => ({
        ...basePayload,
        ...(includeAvatar ? { p_avatar_id: resolvedAvatar } : {}),
        ...(includeParent && cleanParentId ? { p_parent_id: cleanParentId } : {})
    });

    try {
        let response = await callSupabaseRpc(
            'post_episode_comment',
            buildPayload({
                includeAvatar: !avatarRpcParamUnsupported,
                includeParent: Boolean(cleanParentId && !redditCommentsRpcUnsupported)
            })
        );

        if (cleanParentId && !redditCommentsRpcUnsupported && await shouldFallbackWithoutRedditRpc(response)) {
            redditCommentsRpcUnsupported = true;
            console.info('Reddit threaded reply RPC not initialized on Supabase yet; stored reply locally.');
            return postLocalFallback();
        }

        if (!avatarRpcParamUnsupported && await shouldFallbackWithoutAvatarParam(response)) {
            avatarRpcParamUnsupported = true;
            response = await callSupabaseRpc(
                'post_episode_comment',
                buildPayload({
                    includeAvatar: false,
                    includeParent: Boolean(cleanParentId && !redditCommentsRpcUnsupported)
                })
            );
        }

        if (response.status === 404) {
            commentsBackendMissing = true;
            console.info('Episode comments RPC not initialized on Supabase yet; stored comment locally.');
            return postLocalFallback();
        }

        if (!response.ok) {
            return { success: false, error: 'Unable to post comment right now. Please try again.' };
        }

        const data = await response.json();
        if (data && data.comment) {
            data.comment = normalizeCommentRecord(data.comment);
        }
        return { ...(data || { success: false }), synced: true };
    } catch (e) {
        return { success: false, error: 'Network error while posting comment. Please try again.' };
    }
}

/**
 * Save selected Gokuldham character avatar locally and sync via set_user_avatar RPC.
 */
export async function saveUserAvatarToCloud(avatarId) {
    const cleanAvatar = normalizeAvatarId(avatarId);
    if (!isSupabaseConfigured() || isAutomatedClient() || await isPrivateBrowsingSession()) {
        return { success: true, avatar_id: cleanAvatar, synced: false };
    }

    try {
        const response = await callSupabaseRpc('set_user_avatar', {
            p_user_id: getOrCreateUserId(),
            p_client_token: getOrCreateUserToken(),
            p_avatar_id: cleanAvatar
        });

        if (response.status === 404) {
            console.info('set_user_avatar RPC not initialized on Supabase yet; stored avatar locally.');
            return { success: true, avatar_id: cleanAvatar, synced: false };
        }

        if (!response.ok) {
            return { success: false, avatar_id: cleanAvatar, synced: false };
        }

        const data = await response.json();
        return { ...(data || { success: true, avatar_id: cleanAvatar }), synced: true };
    } catch (e) {
        return { success: true, avatar_id: cleanAvatar, synced: false };
    }
}

/**
 * Toggle upvote (+1), downvote (-1), or clear (0 / repeat click) on a comment.
 */
export async function toggleCommentVote(commentId, vote = 1) {
    const cleanId = String(commentId || '').trim();
    const cleanVote = vote === -1 ? -1 : vote === 0 ? 0 : 1;
    if (!cleanId) return { success: false, error: 'Invalid comment ID' };

    const toggleLocal = () => {
        const store = readLocalCommentsStore();
        for (const epId of Object.keys(store)) {
            const arr = store[epId];
            if (!Array.isArray(arr)) continue;
            const idx = arr.findIndex((c) => String(c.id) === cleanId);
            if (idx >= 0) {
                const target = normalizeCommentRecord(arr[idx]);
                const prevVote = target.user_vote;
                const nextVote = (cleanVote === 0 || prevVote === cleanVote) ? 0 : cleanVote;
                let likes = target.likes_count;
                let downvotes = target.downvotes_count;
                if (prevVote === 1) likes = Math.max(0, likes - 1);
                if (prevVote === -1) downvotes = Math.max(0, downvotes - 1);
                if (nextVote === 1) likes += 1;
                if (nextVote === -1) downvotes += 1;

                const updated = {
                    ...target,
                    likes_count: likes,
                    downvotes_count: downvotes,
                    score: likes - downvotes,
                    user_vote: nextVote,
                    user_liked: nextVote === 1
                };
                arr[idx] = updated;
                writeLocalCommentsStore(store);
                return {
                    success: true,
                    comment_id: cleanId,
                    likes_count: updated.likes_count,
                    downvotes_count: updated.downvotes_count,
                    score: updated.score,
                    user_vote: updated.user_vote,
                    user_liked: updated.user_liked,
                    synced: false
                };
            }
        }
        return { success: false, error: 'Comment not found' };
    };

    if (cleanId.startsWith('local_') || !isSupabaseConfigured() || commentsBackendMissing) {
        return toggleLocal();
    }

    const legacyLikeFallback = async () => {
        if (cleanVote === -1) {
            const overrides = readLocalVoteOverrides();
            const currentOverride = Number(overrides[cleanId]) || 0;
            const nextOverride = currentOverride === -1 ? 0 : -1;
            writeLocalVoteOverride(cleanId, nextOverride);
            return { success: true, comment_id: cleanId, user_vote: nextOverride, local_override: true, synced: false };
        }
        const likeRes = await callSupabaseRpc('toggle_comment_like', {
            p_user_id: getOrCreateUserId(),
            p_client_token: getOrCreateUserToken(),
            p_comment_id: cleanId
        });
        if (likeRes.status === 404) {
            commentsBackendMissing = true;
            return toggleLocal();
        }
        if (!likeRes.ok) return { success: false, error: 'Failed to update comment vote' };
        const likeData = await likeRes.json();
        if (likeData && likeData.success) {
            writeLocalVoteOverride(cleanId, 0);
            const nextVote = likeData.user_liked ? 1 : 0;
            const likes = Math.max(0, Number(likeData.likes_count) || 0);
            return {
                ...likeData,
                downvotes_count: 0,
                score: likes,
                user_vote: nextVote,
                synced: true
            };
        }
        return { ...(likeData || { success: false }), synced: true };
    };

    if (redditCommentsRpcUnsupported) {
        try {
            return await legacyLikeFallback();
        } catch (e) {
            return { success: false, error: 'Network error while updating vote' };
        }
    }

    try {
        const response = await callSupabaseRpc('toggle_comment_vote', {
            p_user_id: getOrCreateUserId(),
            p_client_token: getOrCreateUserToken(),
            p_comment_id: cleanId,
            p_vote: cleanVote
        });

        if (await shouldFallbackWithoutRedditRpc(response)) {
            redditCommentsRpcUnsupported = true;
            return await legacyLikeFallback();
        }

        if (!response.ok) return { success: false, error: 'Failed to update comment vote' };
        const data = await response.json();
        if (data && data.success) {
            writeLocalVoteOverride(cleanId, 0);
        }
        return { ...(data || { success: false }), synced: true };
    } catch (e) {
        return { success: false, error: 'Network error while updating vote' };
    }
}

/**
 * Backward-compatible wrapper preserving upvote behavior.
 */
export async function toggleCommentLike(commentId) {
    return toggleCommentVote(commentId, 1);
}

/**
 * Delete own comment (and its nested replies) from an episode.
 */
export async function deleteEpisodeComment(commentId) {
    const cleanId = String(commentId || '').trim();
    if (!cleanId) return { success: false, error: 'Invalid comment ID' };

    const deleteLocal = () => {
        const store = readLocalCommentsStore();
        for (const epId of Object.keys(store)) {
            const arr = store[epId];
            if (!Array.isArray(arr)) continue;
            if (!arr.some((c) => String(c.id) === cleanId)) continue;

            const toDelete = new Set([cleanId]);
            let added = true;
            while (added) {
                added = false;
                arr.forEach((c) => {
                    if (c.parent_id && toDelete.has(String(c.parent_id)) && !toDelete.has(String(c.id))) {
                        toDelete.add(String(c.id));
                        added = true;
                    }
                });
            }

            const next = arr.filter((c) => !toDelete.has(String(c.id)));
            store[epId] = next;
            writeLocalCommentsStore(store);
            return { success: true, deleted_id: cleanId, deleted_count: toDelete.size, synced: false };
        }
        return { success: false, error: 'Comment not found' };
    };

    if (cleanId.startsWith('local_') || !isSupabaseConfigured() || commentsBackendMissing) {
        return deleteLocal();
    }

    try {
        const response = await callSupabaseRpc('delete_episode_comment', {
            p_user_id: getOrCreateUserId(),
            p_client_token: getOrCreateUserToken(),
            p_comment_id: cleanId
        });

        if (response.status === 404) {
            commentsBackendMissing = true;
            return deleteLocal();
        }

        if (!response.ok) return { success: false, error: 'Failed to delete comment' };
        const data = await response.json();
        return { ...(data || { success: false }), synced: true };
    } catch (e) {
        return { success: false, error: 'Network error while deleting comment' };
    }
}
