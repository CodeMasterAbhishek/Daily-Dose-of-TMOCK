/**
 * Client-side persistence, watch progress tracking, geo/availability cache, and master catalog state.
 */
import { fetchKnownDeadLinks } from './supabase.js?v=73';
import { formatTimestampShort, parseDurationSeconds } from './utils.js?v=68';

export const STORAGE_COUNTRY = 'tmkoc_user_country';

export const STORAGE_COMPLETED = 'tmkoc_completed_watched_eps';
export const STORAGE_COMPLETED_SHORTS = 'tmkoc_completed_shorts';
export const STORAGE_TIMESTAMPS = 'tmkoc_timestamps';
export const STORAGE_EXACT_WATCH_SECONDS = 'tmkoc_exact_watch_seconds';
export const STORAGE_HANDLE = 'tmkoc_user_handle';
export const STORAGE_CUSTOM_NAME_SET = 'tmkoc_custom_name_set';
export const STORAGE_STREAK = 'tmkoc_streak_data';
export const STORAGE_ACTIVITY = 'tmkoc_activity_log';
export const STORAGE_LAST_OPENED = 'tmkoc_last_opened';
export const STORAGE_WATCH_HISTORY = 'tmkoc_watch_history';
export const STORAGE_BIO = 'tmkoc_user_bio';
export const STORAGE_FAVORITE_TAG = 'tmkoc_favorite_tag';
export const STORAGE_SAVED_EPISODES = 'tmkoc_saved_episodes';
export const STORAGE_PLAYLISTS = 'tmkoc_playlists';
export const STORAGE_MOMENTS = 'tmkoc_moments';
const MAX_WATCH_HISTORY = 250;
const MAX_SAVED_EPISODES = 500;
const MAX_PLAYLISTS = 50;
const MAX_PLAYLIST_ITEMS = 250;
const MAX_MOMENTS = 300;

const allArticlesMap = {};
const masterEpNumberMap = {};
let masterArticlesList = [];
let masterStorylinesList = [];
let memoryCheckerCache = null;
let geoCountryUncertain = false;
let pendingCloudDeadVideoIds = [];

export function registerMasterArticles(articles) {
    masterArticlesList = Array.isArray(articles) ? articles : [];
    masterArticlesList.forEach((art) => {
        allArticlesMap[art.id] = art;
        masterEpNumberMap[art.epNumber] = art;
    });
    if (pendingCloudDeadVideoIds.length > 0) {
        applyCloudDeadLinks(pendingCloudDeadVideoIds);
    }
}

export function registerMasterStorylines(storylines) {
    masterStorylinesList = Array.isArray(storylines) ? storylines : [];
}

export function getMasterArticlesList() {
    return masterArticlesList;
}

export function getMasterStorylinesList() {
    return masterStorylinesList;
}

export function getArticleById(id) {
    return allArticlesMap[id] || masterEpNumberMap[id] || null;
}

export function getArticleByEpNumber(epNum) {
    return masterEpNumberMap[epNum] || allArticlesMap[`ep_${epNum}`] || allArticlesMap[epNum] || null;
}

export function resolveArticleByParam(epParam) {
    if (!epParam) return null;
    const clean = String(epParam).trim();
    const numMatch = clean.match(/^(?:ep_)?(\d+)$/i);
    const numericEp = numMatch ? parseInt(numMatch[1], 10) : parseInt(clean, 10);
    return (numericEp && masterEpNumberMap[numericEp]) || allArticlesMap[clean] || (numericEp && allArticlesMap[`ep_${numericEp}`]) || null;
}

export function getCompletedWatchedList() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_COMPLETED) || '[]');
    } catch (e) {
        return [];
    }
}

export function getCompletedShortsList() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_COMPLETED_SHORTS) || '[]');
    } catch (e) {
        return [];
    }
}

export function getExactWatchSeconds() {
    try {
        let secs = parseInt(localStorage.getItem(STORAGE_EXACT_WATCH_SECONDS) || '0', 10);
        const completed = getCompletedWatchedList();
        const completedShorts = getCompletedShortsList();
        const minSecs = (completed.length * 1260 * 0.90) + (completedShorts.length * 600 * 0.90);
        if (secs < minSecs) {
            secs = Math.round(minSecs);
            localStorage.setItem(STORAGE_EXACT_WATCH_SECONDS, secs);
        }
        return secs;
    } catch (e) {
        return 0;
    }
}

export function getTimestamps() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_TIMESTAMPS) || '{}');
    } catch (e) {
        return {};
    }
}

export function getStreakData() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_STREAK) || '{}');
    } catch (e) {
        return {};
    }
}

function formatLocalDateStr(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export function updateStreak() {
    const data = getStreakData();
    const today = formatLocalDateStr();

    if (data.lastWatchDate === today) return data;

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = formatLocalDateStr(yesterday);

    let currentStreak = data.currentStreak || 0;
    let longestStreak = data.longestStreak || 0;

    if (data.lastWatchDate === yesterdayStr) {
        currentStreak += 1;
    } else {
        currentStreak = 1;
    }

    if (currentStreak > longestStreak) {
        longestStreak = currentStreak;
    }

    const updated = { currentStreak, longestStreak, lastWatchDate: today };
    localStorage.setItem(STORAGE_STREAK, JSON.stringify(updated));

    if (currentStreak > 1) {
        logActivity('streak', `${currentStreak} days in a row`);
    }

    return updated;
}

export function logActivity(type, title, durationSecs = null) {
    try {
        const log = JSON.parse(localStorage.getItem(STORAGE_ACTIVITY) || '[]');
        if (log.length > 0 && log[0].type === type && log[0].title === title) {
            log[0].date = new Date().toISOString();
            if (durationSecs !== null) log[0].duration = durationSecs;
        } else {
            log.unshift({ type, title, date: new Date().toISOString(), duration: durationSecs });
            if (log.length > 20) log.length = 20;
        }
        localStorage.setItem(STORAGE_ACTIVITY, JSON.stringify(log));
    } catch (e) {}
}

export function getRecentActivity(limit = 10) {
    try {
        const log = JSON.parse(localStorage.getItem(STORAGE_ACTIVITY) || '[]');
        return log.slice(0, limit);
    } catch (e) {
        return [];
    }
}

function writeWatchHistoryRaw(entries) {
    try {
        localStorage.setItem(STORAGE_WATCH_HISTORY, JSON.stringify(entries.slice(0, MAX_WATCH_HISTORY)));
    } catch (e) {}
}

function buildLegacyWatchHistory() {
    const entries = [];
    const seen = new Set();
    const timestamps = getTimestamps();
    const completedSet = new Set(getCompletedWatchedList());
    const completedShortsSet = new Set(getCompletedShortsList());
    const now = Date.now();

    // 1. Pull chronological watch items from existing activity log first
    try {
        const log = JSON.parse(localStorage.getItem(STORAGE_ACTIVITY) || '[]');
        log.forEach((item, idx) => {
            if (!item || item.type !== 'watch' || !item.title) return;
            const match = String(item.title).match(/Episode\s+(\d+)/i);
            if (!match) return;
            const art = getArticleByEpNumber(parseInt(match[1], 10));
            const epId = art ? art.id : `ep_${match[1]}`;
            if (seen.has(epId)) return;
            seen.add(epId);
            entries.push({
                id: epId,
                epNumber: art ? art.epNumber : parseInt(match[1], 10),
                watchedAt: item.date || new Date(now - idx * 60000).toISOString(),
                durationSecs: Number(timestamps[epId] ?? item.duration) || 0,
                completed: completedSet.has(epId),
                isShort: completedShortsSet.has(epId) && !completedSet.has(epId)
            });
        });
    } catch (e) {}

    // 2. Include older started timestamps or completed items not in recent 20 activity events
    const appendById = (epId, offsetIdx) => {
        if (!epId || seen.has(epId)) return;
        const art = getArticleById(epId) || resolveArticleByParam(epId);
        const canonicalId = art ? art.id : epId;
        if (seen.has(canonicalId)) return;
        seen.add(canonicalId);
        entries.push({
            id: canonicalId,
            epNumber: art ? art.epNumber : (parseInt(String(canonicalId).replace(/\D+/g, ''), 10) || 0),
            watchedAt: new Date(now - (entries.length + offsetIdx + 1) * 60000).toISOString(),
            durationSecs: Number(timestamps[canonicalId]) || 0,
            completed: completedSet.has(canonicalId),
            isShort: completedShortsSet.has(canonicalId) && !completedSet.has(canonicalId)
        });
    };

    Object.keys(timestamps).reverse().forEach((id, i) => appendById(id, i));
    getCompletedWatchedList().slice().reverse().forEach((id, i) => appendById(id, i));
    getCompletedShortsList().slice().reverse().forEach((id, i) => appendById(id, i));

    return entries.slice(0, MAX_WATCH_HISTORY);
}

function readWatchHistoryRaw() {
    try {
        const raw = localStorage.getItem(STORAGE_WATCH_HISTORY);
        if (raw === null) {
            const migrated = buildLegacyWatchHistory();
            writeWatchHistoryRaw(migrated);
            return migrated;
        }
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function notifyWatchHistoryUpdated() {
    try {
        window.dispatchEvent(new CustomEvent('tmkoc:history-updated'));
    } catch (e) {}
}

export function recordWatchHistory(id, { durationSecs = null, completed = null, isShort = null, touchTimestamp = true } = {}) {
    if (!id) return;
    try {
        const article = getArticleById(id) || resolveArticleByParam(id);
        const canonicalId = article ? article.id : String(id);
        const epNum = article ? article.epNumber : (parseInt(String(canonicalId).replace(/\D+/g, ''), 10) || 0);
        const list = readWatchHistoryRaw();
        const existingIdx = list.findIndex((item) => item && item.id === canonicalId);
        const existing = existingIdx >= 0 ? list[existingIdx] : null;
        const timestamps = getTimestamps();
        const completedFull = getCompletedWatchedList().includes(canonicalId);

        const nextDuration = durationSecs !== null
            ? Math.max(0, Math.floor(Number(durationSecs) || 0))
            : (existing ? existing.durationSecs : Math.max(0, Math.floor(Number(timestamps[canonicalId]) || 0)));

        const entry = {
            id: canonicalId,
            epNumber: epNum,
            watchedAt: (touchTimestamp || !existing?.watchedAt) ? new Date().toISOString() : existing.watchedAt,
            durationSecs: nextDuration,
            completed: completed !== null ? Boolean(completed || completedFull) : Boolean(existing?.completed || completedFull),
            isShort: isShort !== null ? Boolean(isShort) : Boolean(existing?.isShort)
        };

        if (existingIdx >= 0) {
            list.splice(existingIdx, 1);
        }
        if (touchTimestamp || existingIdx < 0) {
            list.unshift(entry);
        } else {
            list.splice(existingIdx, 0, entry);
        }

        writeWatchHistoryRaw(list);
        notifyWatchHistoryUpdated();
    } catch (e) {}
}

export function getWatchHistory() {
    const rawList = readWatchHistoryRaw();
    const timestamps = getTimestamps();
    const completedSet = new Set(getCompletedWatchedList());
    const completedShortsSet = new Set(getCompletedShortsList());

    return rawList
        .map((item) => {
            if (!item || !item.id) return null;
            const article = getArticleById(item.id) || (item.epNumber ? getArticleByEpNumber(item.epNumber) : null);
            const liveSecs = timestamps[item.id] !== undefined ? Number(timestamps[item.id]) : (Number(item.durationSecs) || 0);
            const isFullCompleted = completedSet.has(item.id);
            const isShortCompleted = !isFullCompleted && (completedShortsSet.has(item.id) || Boolean(item.isShort));
            return {
                id: item.id,
                epNumber: article ? article.epNumber : item.epNumber,
                watchedAt: item.watchedAt,
                durationSecs: Math.max(0, Math.floor(liveSecs || 0)),
                completed: isFullCompleted || Boolean(item.completed),
                isShortCompleted,
                article
            };
        })
        .filter((entry) => entry && entry.article);
}

export function removeWatchHistoryItem(id) {
    if (!id) return;
    const next = readWatchHistoryRaw().filter((item) => item && item.id !== id);
    writeWatchHistoryRaw(next);
    notifyWatchHistoryUpdated();
}

export function clearWatchHistory() {
    writeWatchHistoryRaw([]);
    notifyWatchHistoryUpdated();
}

export function getUserBio() {
    try {
        return (localStorage.getItem(STORAGE_BIO) || '').trim();
    } catch (e) {
        return '';
    }
}

export function setUserBio(bio) {
    try {
        const clean = String(bio || '').trim().slice(0, 140);
        if (clean) {
            localStorage.setItem(STORAGE_BIO, clean);
        } else {
            localStorage.removeItem(STORAGE_BIO);
        }
        return clean;
    } catch (e) {
        return '';
    }
}

export function getUserFavoriteTag() {
    try {
        return (localStorage.getItem(STORAGE_FAVORITE_TAG) || '').trim();
    } catch (e) {
        return '';
    }
}

export function setUserFavoriteTag(tag) {
    try {
        const clean = String(tag || '').trim().slice(0, 40);
        if (clean) {
            localStorage.setItem(STORAGE_FAVORITE_TAG, clean);
        } else {
            localStorage.removeItem(STORAGE_FAVORITE_TAG);
        }
        return clean;
    } catch (e) {
        return '';
    }
}

export function notifyLibraryUpdated() {
    try {
        window.dispatchEvent(new CustomEvent('tmkoc:library-updated'));
    } catch (e) {}
}

function readSavedEpisodesRaw() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_SAVED_EPISODES) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (e) {
        return [];
    }
}

function writeSavedEpisodesRaw(entries) {
    try {
        localStorage.setItem(STORAGE_SAVED_EPISODES, JSON.stringify(entries.slice(0, MAX_SAVED_EPISODES)));
    } catch (e) {}
}

function resolveCanonicalEpisode(id) {
    if (!id && id !== 0) return { canonicalId: '', article: null, epNumber: 0 };
    const article = getArticleById(id) || resolveArticleByParam(id);
    const canonicalId = article ? article.id : String(id).trim();
    const epNumber = article ? article.epNumber : (parseInt(canonicalId.replace(/\D+/g, ''), 10) || 0);
    return { canonicalId, article, epNumber };
}

export function isEpisodeSaved(id) {
    const { canonicalId } = resolveCanonicalEpisode(id);
    if (!canonicalId) return false;
    return readSavedEpisodesRaw().some((item) => item && item.id === canonicalId);
}

export function toggleSaveEpisode(id) {
    const { canonicalId, epNumber } = resolveCanonicalEpisode(id);
    if (!canonicalId) return false;
    const list = readSavedEpisodesRaw();
    const existsIdx = list.findIndex((item) => item && item.id === canonicalId);
    let savedNow = false;
    if (existsIdx >= 0) {
        list.splice(existsIdx, 1);
        savedNow = false;
    } else {
        list.unshift({
            id: canonicalId,
            epNumber,
            savedAt: new Date().toISOString()
        });
        savedNow = true;
    }
    writeSavedEpisodesRaw(list);
    notifyLibraryUpdated();
    return savedNow;
}

export function getSavedEpisodes() {
    const timestamps = getTimestamps();
    const completedSet = new Set(getCompletedWatchedList());
    const completedShortsSet = new Set(getCompletedShortsList());
    return readSavedEpisodesRaw()
        .map((item) => {
            if (!item || !item.id) return null;
            const article = getArticleById(item.id) || resolveArticleByParam(item.epNumber || item.id);
            if (!article) return null;
            return {
                id: article.id,
                epNumber: article.epNumber,
                savedAt: item.savedAt || '',
                durationSecs: Math.max(0, Math.floor(Number(timestamps[article.id]) || 0)),
                completed: completedSet.has(article.id),
                isShortCompleted: completedShortsSet.has(article.id) && !completedSet.has(article.id),
                article
            };
        })
        .filter(Boolean);
}

export function getLikedEpisodes() {
    let map = {};
    try {
        map = JSON.parse(localStorage.getItem('tmkoc_episode_reactions') || '{}');
    } catch (e) {
        map = {};
    }
    if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
    const timestamps = getTimestamps();
    const completedSet = new Set(getCompletedWatchedList());
    const completedShortsSet = new Set(getCompletedShortsList());
    return Object.entries(map)
        .filter(([, vote]) => Number(vote) === 1)
        .map(([id]) => {
            const article = getArticleById(id) || resolveArticleByParam(id);
            if (!article) return null;
            return {
                id: article.id,
                epNumber: article.epNumber,
                durationSecs: Math.max(0, Math.floor(Number(timestamps[article.id]) || 0)),
                completed: completedSet.has(article.id),
                isShortCompleted: completedShortsSet.has(article.id) && !completedSet.has(article.id),
                article
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.epNumber - a.epNumber);
}

export function notifyPlaylistsUpdated() {
    try {
        window.dispatchEvent(new CustomEvent('tmkoc:playlists-updated'));
    } catch (e) {}
    notifyLibraryUpdated();
}

function readPlaylistsRaw() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_PLAYLISTS) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (e) {
        return [];
    }
}

function writePlaylistsRaw(entries) {
    try {
        localStorage.setItem(STORAGE_PLAYLISTS, JSON.stringify(entries.slice(0, MAX_PLAYLISTS)));
    } catch (e) {}
}

function dedupeValidEpisodeIds(rawIds) {
    const seen = new Set();
    const result = [];
    if (!Array.isArray(rawIds)) return result;
    for (const rawId of rawIds) {
        const { canonicalId, article } = resolveCanonicalEpisode(rawId);
        if (!canonicalId || (!article && !/^ep_\d+$/i.test(canonicalId)) || seen.has(canonicalId)) continue;
        seen.add(canonicalId);
        result.push(canonicalId);
        if (result.length >= MAX_PLAYLIST_ITEMS) break;
    }
    return result;
}

function enrichPlaylistEntry(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const name = String(raw.name || '').trim() || 'Untitled Playlist';
    const description = String(raw.description || '').trim();
    const cleanIds = dedupeValidEpisodeIds(raw.episodeIds);
    const episodes = cleanIds
        .map((epId) => getArticleById(epId) || resolveArticleByParam(epId))
        .filter(Boolean);
    const coverImages = episodes
        .map((art) => art.image)
        .filter(Boolean)
        .slice(0, 4);

    return {
        id: String(raw.id),
        name,
        description,
        episodeIds: episodes.length > 0 ? episodes.map((a) => a.id) : cleanIds,
        episodes,
        episodeCount: episodes.length > 0 ? episodes.length : cleanIds.length,
        coverImages,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString()
    };
}

/**
 * Return all user-created custom playlists with resolved episode objects.
 */
export function getPlaylists() {
    return readPlaylistsRaw().map(enrichPlaylistEntry).filter(Boolean);
}

/**
 * Return a single enriched playlist by ID, or null if not found.
 */
export function getPlaylistById(playlistId) {
    if (!playlistId) return null;
    const match = readPlaylistsRaw().find((pl) => pl && String(pl.id) === String(playlistId));
    return match ? enrichPlaylistEntry(match) : null;
}

/**
 * Create a new custom playlist and persist it to localStorage.
 */
export function createPlaylist(name, description = '', initialEpisodeIds = []) {
    const cleanName = String(name || '').trim().slice(0, 60);
    if (!cleanName) return null;
    const cleanDesc = String(description || '').trim().slice(0, 160);
    const now = new Date().toISOString();
    const list = readPlaylistsRaw();
    if (list.length >= MAX_PLAYLISTS) return null;

    const entry = {
        id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        description: cleanDesc,
        episodeIds: dedupeValidEpisodeIds(initialEpisodeIds),
        createdAt: now,
        updatedAt: now
    };
    list.unshift(entry);
    writePlaylistsRaw(list);
    notifyPlaylistsUpdated();
    return enrichPlaylistEntry(entry);
}

/**
 * Rename or update description for an existing playlist.
 */
export function updatePlaylist(playlistId, { name, description } = {}) {
    if (!playlistId) return null;
    const list = readPlaylistsRaw();
    const idx = list.findIndex((pl) => pl && String(pl.id) === String(playlistId));
    if (idx < 0) return null;

    const current = list[idx];
    const cleanName = name !== undefined ? String(name || '').trim().slice(0, 60) : current.name;
    if (!cleanName) return null;
    const cleanDesc = description !== undefined ? String(description || '').trim().slice(0, 160) : (current.description || '');

    list[idx] = {
        ...current,
        name: cleanName,
        description: cleanDesc,
        updatedAt: new Date().toISOString()
    };
    writePlaylistsRaw(list);
    notifyPlaylistsUpdated();
    return enrichPlaylistEntry(list[idx]);
}

/**
 * Delete a custom playlist by ID.
 */
export function deletePlaylist(playlistId) {
    if (!playlistId) return false;
    const list = readPlaylistsRaw();
    const filtered = list.filter((pl) => pl && String(pl.id) !== String(playlistId));
    if (filtered.length === list.length) return false;
    writePlaylistsRaw(filtered);
    notifyPlaylistsUpdated();
    return true;
}

/**
 * Return a Set of playlist IDs that contain the given episode.
 */
export function getPlaylistsContainingEpisode(episodeId) {
    const { canonicalId } = resolveCanonicalEpisode(episodeId);
    const matching = new Set();
    if (!canonicalId) return matching;
    readPlaylistsRaw().forEach((pl) => {
        if (pl && Array.isArray(pl.episodeIds) && pl.episodeIds.includes(canonicalId)) {
            matching.add(String(pl.id));
        }
    });
    return matching;
}

/**
 * Add or remove an episode inside a specific playlist.
 */
export function toggleEpisodeInPlaylist(playlistId, episodeId, forceInPlaylist = null) {
    const { canonicalId } = resolveCanonicalEpisode(episodeId);
    if (!playlistId || !canonicalId) return { inPlaylist: false, playlist: null };

    const list = readPlaylistsRaw();
    const idx = list.findIndex((pl) => pl && String(pl.id) === String(playlistId));
    if (idx < 0) return { inPlaylist: false, playlist: null };

    const pl = list[idx];
    const epIds = Array.isArray(pl.episodeIds) ? [...pl.episodeIds] : [];
    const existingPos = epIds.indexOf(canonicalId);
    const currentlyIn = existingPos >= 0;
    const targetIn = forceInPlaylist === null ? !currentlyIn : Boolean(forceInPlaylist);

    if (targetIn && !currentlyIn) {
        if (epIds.length >= MAX_PLAYLIST_ITEMS) {
            return { inPlaylist: false, limitReached: true, playlist: enrichPlaylistEntry(pl) };
        }
        epIds.push(canonicalId);
    } else if (!targetIn && currentlyIn) {
        epIds.splice(existingPos, 1);
    }

    list[idx] = {
        ...pl,
        episodeIds: epIds,
        updatedAt: new Date().toISOString()
    };
    writePlaylistsRaw(list);
    notifyPlaylistsUpdated();
    return { inPlaylist: targetIn, playlist: enrichPlaylistEntry(list[idx]) };
}

/**
 * Shift an episode up (-1) or down (+1) within a playlist's playback order.
 */
export function moveEpisodeInPlaylist(playlistId, episodeId, direction) {
    const { canonicalId } = resolveCanonicalEpisode(episodeId);
    const step = direction < 0 ? -1 : 1;
    if (!playlistId || !canonicalId) return false;

    const list = readPlaylistsRaw();
    const idx = list.findIndex((pl) => pl && String(pl.id) === String(playlistId));
    if (idx < 0) return false;

    const epIds = Array.isArray(list[idx].episodeIds) ? [...list[idx].episodeIds] : [];
    const pos = epIds.indexOf(canonicalId);
    const nextPos = pos + step;
    if (pos < 0 || nextPos < 0 || nextPos >= epIds.length) return false;

    [epIds[pos], epIds[nextPos]] = [epIds[nextPos], epIds[pos]];
    list[idx] = {
        ...list[idx],
        episodeIds: epIds,
        updatedAt: new Date().toISOString()
    };
    writePlaylistsRaw(list);
    notifyPlaylistsUpdated();
    return true;
}

export function notifyMomentsUpdated() {
    try {
        window.dispatchEvent(new CustomEvent('tmkoc:moments-updated'));
    } catch (e) {}
    notifyLibraryUpdated();
}

function readMomentsRaw() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_MOMENTS) || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (e) {
        return [];
    }
}

function writeMomentsRaw(entries) {
    try {
        localStorage.setItem(STORAGE_MOMENTS, JSON.stringify(entries.slice(0, MAX_MOMENTS)));
    } catch (e) {}
}

function enrichMomentEntry(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const { canonicalId, article, epNumber } = resolveCanonicalEpisode(raw.episodeId || raw.epNumber);
    if (!canonicalId || !article) return null;
    const seconds = Math.max(0, Math.floor(Number(raw.seconds) || 0));
    return {
        id: String(raw.id),
        episodeId: canonicalId,
        epNumber,
        seconds,
        timeLabel: formatTimestampShort(seconds),
        note: String(raw.note || '').trim(),
        createdAt: raw.createdAt || new Date().toISOString(),
        article
    };
}

/**
 * Return all bookmarked timestamp Moments ordered newest first.
 */
export function getSavedMoments() {
    return readMomentsRaw().map(enrichMomentEntry).filter(Boolean);
}

/**
 * Return bookmarked Moments belonging to a specific episode.
 */
export function getMomentsForEpisode(episodeId) {
    const { canonicalId } = resolveCanonicalEpisode(episodeId);
    if (!canonicalId) return [];
    return getSavedMoments().filter((m) => m.episodeId === canonicalId);
}

/**
 * Save a timestamp Moment highlight for an episode with optional fan note.
 */
export function saveMoment(episodeId, seconds, note = '') {
    const { canonicalId, article, epNumber } = resolveCanonicalEpisode(episodeId);
    if (!canonicalId || !article) return null;

    const cleanSecs = Math.max(0, Math.floor(Number(seconds) || 0));
    const cleanNote = String(note || '').trim().slice(0, 120);
    const list = readMomentsRaw();
    const entry = {
        id: `mom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        episodeId: canonicalId,
        epNumber,
        seconds: cleanSecs,
        note: cleanNote,
        createdAt: new Date().toISOString()
    };
    list.unshift(entry);
    writeMomentsRaw(list);
    notifyMomentsUpdated();
    return enrichMomentEntry(entry);
}

/**
 * Remove a saved Moment highlight by its ID.
 */
export function deleteMoment(momentId) {
    if (!momentId) return false;
    const list = readMomentsRaw();
    const next = list.filter((m) => m && String(m.id) !== String(momentId));
    if (next.length === list.length) return false;
    writeMomentsRaw(next);
    notifyMomentsUpdated();
    return true;
}

/**
 * Return the most recent in-progress paused episode from Watch History for the Home Continue Watching shelf.
 */
export function getContinueWatchingEpisodes(limit = 1) {
    return getWatchHistory()
        .filter((entry) => !entry.completed && !entry.isShortCompleted && entry.durationSecs >= 1)
        .slice(0, Math.max(1, limit));
}

export function getCurrentCommentHandle() {
    const saved = (localStorage.getItem(STORAGE_HANDLE) || '').trim();
    return saved || 'Gokuldham Resident';
}

export function getFanLevel(watchedCount) {
    if (watchedCount >= 1000) return { title: 'Gokuldham Legend', color: 'var(--text-primary)' };
    if (watchedCount >= 301) return { title: "Bapuji's Favorite", color: 'var(--text-primary)' };
    if (watchedCount >= 51) return { title: 'Soda Shop Regular', color: 'var(--text-primary)' };
    return { title: 'Gokuldham Resident', color: 'var(--text-primary)' };
}

export function recordCompletedEpisode(id) {
    let newlyAdded = false;
    try {
        const completed = getCompletedWatchedList();
        if (!completed.includes(id)) {
            const prevLevel = getFanLevel(completed.length).title;
            completed.push(id);
            localStorage.setItem(STORAGE_COMPLETED, JSON.stringify(completed));

            updateStreak();

            const article = getArticleById(id);
            const epTitle = article ? `Episode ${article.epNumber}` : 'Episode';
            logActivity('watch', epTitle);

            const newLevel = getFanLevel(completed.length).title;
            if (newLevel !== prevLevel) {
                logActivity('level', newLevel);
            }
            newlyAdded = true;
        }
        recordWatchHistory(id, { completed: true, isShort: false, touchTimestamp: true });
        const elements = document.querySelectorAll(`[data-id="${id}"]`);
        elements.forEach((el) => {
            el.classList.remove('watched-clip-article', 'clip-watched-upgrade-article');
            el.classList.add('read-article', 'watched-article');
        });
    } catch (e) {}
    return newlyAdded;
}

export function recordCompletedShort(id) {
    let newlyAdded = false;
    try {
        const completedShorts = getCompletedShortsList();
        if (!completedShorts.includes(id)) {
            completedShorts.push(id);
            localStorage.setItem(STORAGE_COMPLETED_SHORTS, JSON.stringify(completedShorts));

            updateStreak();

            const article = getArticleById(id);
            const epTitle = article ? `Episode ${article.epNumber} (Clip)` : 'Episode Clip';
            logActivity('watch', epTitle);
            newlyAdded = true;
        }
        recordWatchHistory(id, { isShort: true, touchTimestamp: true });

        const completedFull = getCompletedWatchedList();
        if (!completedFull.includes(id)) {
            const elements = document.querySelectorAll(`[data-id="${id}"]`);
            elements.forEach((el) => {
                el.classList.remove('watched-article', 'clip-watched-upgrade-article');
                el.classList.add('watched-clip-article');
            });
        }
    } catch (e) {}
    return newlyAdded;
}

export function getCheckerCache() {
    if (memoryCheckerCache) return memoryCheckerCache;
    try {
        const cache = JSON.parse(localStorage.getItem('tmkoc_checker_cache') || '{}');
        const now = Date.now();
        let changed = false;
        for (const key in cache) {
            if (now - cache[key].timestamp > 86400000) {
                delete cache[key];
                changed = true;
            }
        }
        if (changed) {
            localStorage.setItem('tmkoc_checker_cache', JSON.stringify(cache));
        }
        memoryCheckerCache = cache;
        return cache;
    } catch (e) {
        return {};
    }
}

// Official TMKOC clips run ~9-12 min (< 15 min), while full episodes are 15-23+ min (>= 900s).
export const CLIP_DURATION_THRESHOLD_SECS = 900;

export function getUserCountryCode() {
    try {
        const stored = (localStorage.getItem(STORAGE_COUNTRY) || '').trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(stored)) return stored;
    } catch (e) {}
    if (!geoCountryUncertain) {
        try {
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
            if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'IN';
        } catch (e) {}
    }
    return '';
}

export function isBlockedInUserCountry(article, countryCode = getUserCountryCode()) {
    return Boolean(
        article &&
        countryCode &&
        Array.isArray(article.blockedIn) &&
        article.blockedIn.includes(countryCode)
    );
}

export function isVideoBlockedInCountry(article, videoId, tier = 'main', countryCode = getUserCountryCode()) {
    if (!article || !videoId || !countryCode) return false;
    const meta = article.videoMeta && article.videoMeta[videoId];
    if (meta && typeof meta === 'object') {
        if (Array.isArray(meta.allow) && meta.allow.length > 0) {
            return !meta.allow.includes(countryCode);
        }
        if (Array.isArray(meta.blocked)) {
            return meta.blocked.includes(countryCode);
        }
        return false;
    }
    return tier !== 'short' && isBlockedInUserCountry(article, countryCode);
}

export function getCandidateDurationSeconds(article, videoId, tier = 'main', cache = getCheckerCache()) {
    const cachedDur = Number(cache?.[videoId]?.durationSeconds) || 0;
    if (cachedDur > 0) return cachedDur;
    const metaDur = Number(article?.videoMeta?.[videoId]?.len) || 0;
    if (metaDur > 0) return metaDur;
    if (tier === 'main') {
        const mainDur = parseDurationSeconds(article?.durationText, 0);
        if (mainDur > 0) return mainDur;
    }
    if (tier === 'short') {
        const shortDur = Number(article?.shortDurationSeconds) || 0;
        if (shortDur > 0) return shortDur;
    }
    return 0;
}

export function setCheckerCache(videoId, isUnavailable, durationSeconds = null) {
    if (!videoId) return;
    try {
        const cache = getCheckerCache();
        const prev = cache[videoId] || {};
        const parsedDur = Number(durationSeconds);
        const validDur = Number.isFinite(parsedDur) && parsedDur > 0 ? Math.floor(parsedDur) : (prev.durationSeconds || 0);
        cache[videoId] = {
            isUnavailable: Boolean(isUnavailable),
            ...(validDur > 0 ? { durationSeconds: validDur } : {}),
            timestamp: Date.now()
        };
        memoryCheckerCache = cache;
        localStorage.setItem('tmkoc_checker_cache', JSON.stringify(cache));
    } catch (e) {}
}

export function isVideoKnownUnavailable(videoId, cache = getCheckerCache()) {
    return Boolean(videoId && cache[videoId] && cache[videoId].isUnavailable === true);
}

export function isVideoKnownAvailable(videoId, cache = getCheckerCache()) {
    return Boolean(videoId && cache[videoId] && cache[videoId].isUnavailable === false);
}

export function getEpisodeCandidates(article, cache = getCheckerCache(), countryCode = getUserCountryCode()) {
    if (!article) return [];
    const seen = new Set();
    const list = [];
    const add = (videoId, tier) => {
        if (videoId && !seen.has(videoId)) {
            seen.add(videoId);
            const durationSeconds = getCandidateDurationSeconds(article, videoId, tier, cache);
            const isClip = tier === 'short'
                ? !(durationSeconds >= CLIP_DURATION_THRESHOLD_SECS)
                : (durationSeconds > 0 && durationSeconds < CLIP_DURATION_THRESHOLD_SECS);
            const isGeoBlocked = isVideoBlockedInCountry(article, videoId, tier, countryCode);
            const isUnavailable = isGeoBlocked || isVideoKnownUnavailable(videoId, cache);
            const isKnownAvailable = !isGeoBlocked && isVideoKnownAvailable(videoId, cache);
            list.push({
                videoId,
                tier,
                durationSeconds,
                isClip,
                isGeoBlocked,
                isUnavailable,
                isKnownAvailable
            });
        }
    };
    add(article.videoId, 'main');
    if (Array.isArray(article.robustFallbacks)) {
        article.robustFallbacks.forEach((id) => add(id, 'backup'));
    }
    if (Array.isArray(article.robustShorts)) {
        article.robustShorts.forEach((id) => add(id, 'short'));
    }
    return list;
}

/**
 * Select the single best playable video candidate for the user's current country:
 * always prefer a playable full-length episode (>=15m) over clips, falling back to clips only when no full video is playable.
 */
export function selectBestCandidate(article, cache = getCheckerCache(), countryCode = getUserCountryCode(), triedSet = null) {
    const candidates = getEpisodeCandidates(article, cache, countryCode);
    const remaining = triedSet ? candidates.filter((c) => !triedSet.has(c.videoId)) : candidates;
    if (remaining.length === 0) return null;

    const playable = remaining.filter((c) => !c.isUnavailable);
    const playableFull = playable.filter((c) => !c.isClip);
    if (playableFull.length > 0) {
        return playableFull.find((c) => c.isKnownAvailable) || playableFull[0];
    }

    const playableClips = playable.filter((c) => c.isClip);
    if (playableClips.length > 0) {
        return playableClips.find((c) => c.isKnownAvailable) || playableClips[0];
    }

    return remaining.find((c) => !c.isGeoBlocked) || remaining[0];
}

export function getArticleAvailabilityState(article, cache = getCheckerCache(), countryCode = getUserCountryCode()) {
    const candidates = getEpisodeCandidates(article, cache, countryCode);
    if (candidates.length === 0) {
        return {
            allUnavailable: false,
            isFallbackShort: false,
            blockedByCountry: false,
            hasFullCandidate: false,
            fullDurationSeconds: 0,
            shortDurationSeconds: 0
        };
    }
    const fullCandidates = candidates.filter((c) => !c.isClip);
    const playableFull = fullCandidates.find((c) => !c.isUnavailable);
    const clipCandidates = candidates.filter((c) => c.isClip);
    const playableClip = clipCandidates.find((c) => !c.isUnavailable);

    const hasFullCandidate = fullCandidates.length > 0;
    const hasPlayableFull = Boolean(playableFull);
    const hasPlayableShort = Boolean(playableClip);
    const fullDurationSeconds = playableFull ? playableFull.durationSeconds : 0;
    const shortDurationSeconds = playableClip
        ? (playableClip.durationSeconds || Number(article.shortDurationSeconds) || 0)
        : (Number(article.shortDurationSeconds) || 0);
    const blockedByCountry = Boolean(
        hasFullCandidate &&
        !hasPlayableFull &&
        hasPlayableShort &&
        fullCandidates.some((c) => c.isGeoBlocked)
    );

    return {
        allUnavailable: !hasPlayableFull && !hasPlayableShort,
        isFallbackShort: hasFullCandidate && !hasPlayableFull && hasPlayableShort,
        blockedByCountry,
        hasFullCandidate,
        fullDurationSeconds,
        shortDurationSeconds
    };
}

export function getEffectiveDurationInfo(article, cache = getCheckerCache(), countryCode = getUserCountryCode()) {
    const durText = (article && article.durationText) || '21:45';
    const rawMainSecs = parseDurationSeconds(durText, 1260);
    const avail = getArticleAvailabilityState(article, cache, countryCode);

    if (avail.isFallbackShort) {
        const clipSecs = avail.shortDurationSeconds > 0
            ? avail.shortDurationSeconds
            : (rawMainSecs > 0 && rawMainSecs < CLIP_DURATION_THRESHOLD_SECS ? rawMainSecs : 0);
        return {
            timeText: clipSecs > 0 ? formatTimestampShort(clipSecs) : '~10:00',
            secs: clipSecs > 0 ? clipSecs : 600,
            isClip: true,
            allUnavailable: avail.allUnavailable,
            blockedByCountry: avail.blockedByCountry,
            hasFullCandidate: avail.hasFullCandidate
        };
    }

    if (!avail.allUnavailable && avail.fullDurationSeconds > 0) {
        return {
            timeText: formatTimestampShort(avail.fullDurationSeconds),
            secs: avail.fullDurationSeconds,
            isClip: false,
            allUnavailable: false,
            blockedByCountry: false,
            hasFullCandidate: true
        };
    }

    const fallbackSecs = (!avail.hasFullCandidate && avail.shortDurationSeconds > 0)
        ? avail.shortDurationSeconds
        : rawMainSecs;
    const isShortFull = fallbackSecs > 0 && fallbackSecs < CLIP_DURATION_THRESHOLD_SECS;
    return {
        timeText: fallbackSecs > 0 ? formatTimestampShort(fallbackSecs) : durText,
        secs: fallbackSecs || 1260,
        isClip: isShortFull,
        allUnavailable: avail.allUnavailable,
        blockedByCountry: avail.blockedByCountry,
        hasFullCandidate: avail.hasFullCandidate
    };
}

function isVideoRegionallyAllowedForCountry(videoId, countryCode) {
    if (!videoId || !countryCode || masterArticlesList.length === 0) return false;
    for (const art of masterArticlesList) {
        if (!art) continue;
        const meta = art.videoMeta && art.videoMeta[videoId];
        if (meta && typeof meta === 'object') {
            if (Array.isArray(meta.allow) && meta.allow.length > 0) {
                return meta.allow.includes(countryCode);
            }
            if (Array.isArray(meta.blocked) && meta.blocked.length > 0) {
                return !meta.blocked.includes(countryCode);
            }
            return false;
        }
        const isMainOrBackup = art.videoId === videoId || (Array.isArray(art.robustFallbacks) && art.robustFallbacks.includes(videoId));
        if (isMainOrBackup && Array.isArray(art.blockedIn) && art.blockedIn.length > 0) {
            return !art.blockedIn.includes(countryCode);
        }
    }
    return false;
}

function applyCloudDeadLinks(deadVideoIds) {
    if (!Array.isArray(deadVideoIds) || deadVideoIds.length === 0) return false;
    try {
        const cache = getCheckerCache();
        const now = Date.now();
        const countryCode = getUserCountryCode();
        let changed = false;
        deadVideoIds.forEach((vidId) => {
            // Do not let dead-link reports from geo-blocked regions poison countries where the video is playable
            if (isVideoRegionallyAllowedForCountry(vidId, countryCode)) {
                return;
            }
            if (!cache[vidId] || !cache[vidId].isUnavailable) {
                cache[vidId] = { isUnavailable: true, timestamp: now };
                changed = true;
            }
        });
        if (changed) {
            memoryCheckerCache = cache;
            localStorage.setItem('tmkoc_checker_cache', JSON.stringify(cache));
        }
        return changed;
    } catch (e) {
        return false;
    }
}

async function fetchGeoEndpoint(url, timeoutMs = 1800, requireCountry = true) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const country = String(data.country || '').trim().toUpperCase();
        const validCountry = /^[A-Z]{2}$/.test(country) ? country : '';
        const ip = data.ip ? String(data.ip).trim() : '';
        if (requireCountry && !validCountry) {
            throw new Error('Missing valid country code');
        }
        if (!validCountry && !ip) {
            throw new Error('Empty geo payload');
        }
        return { country: validCountry, ip };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export async function initializeIpCache() {
    let regionChanged = false;
    let prevCountry = '';
    let resolvedCountry = '';

    const geoFetchPromise = (async () => {
        try {
            prevCountry = (localStorage.getItem(STORAGE_COUNTRY) || '').trim().toUpperCase();
        } catch (e) {}

        let payload = null;
        try {
            payload = await Promise.any([
                fetchGeoEndpoint('https://api.country.is/', 1800, true),
                fetchGeoEndpoint('https://get.geojs.io/v1/ip/country.json', 1800, true)
            ]);
        } catch (e) {
            try {
                payload = await fetchGeoEndpoint('https://api.ipify.org?format=json', 1500, false);
            } catch (e2) {
                payload = null;
            }
        }

        if (!payload) return;

        let changedRegion = false;
        if (payload.country) {
            resolvedCountry = payload.country;
            if (prevCountry && prevCountry !== payload.country) {
                changedRegion = true;
            }
            try { localStorage.setItem(STORAGE_COUNTRY, payload.country); } catch (e) {}
            geoCountryUncertain = false;
        }

        if (payload.ip) {
            try {
                const encoder = new TextEncoder();
                const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(payload.ip));
                const hashArray = Array.from(new Uint8Array(hashBuffer));
                const ipHash = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
                const lastHash = localStorage.getItem('tmkoc_last_ip_hash');
                if (lastHash && lastHash !== ipHash) {
                    changedRegion = true;
                }
                localStorage.setItem('tmkoc_last_ip_hash', ipHash);
                localStorage.removeItem('tmkoc_last_ip');
            } catch (e) {}
        }

        if (changedRegion && !payload.country) {
            // IP changed (e.g. VPN toggled) and country lookup failed; clear stale stored country
            try { localStorage.removeItem(STORAGE_COUNTRY); } catch (e) {}
            geoCountryUncertain = true;
            resolvedCountry = '';
        }

        if (changedRegion) {
            try { localStorage.removeItem('tmkoc_checker_cache'); } catch (e) {}
            memoryCheckerCache = null;
        }

        regionChanged = changedRegion || Boolean(resolvedCountry && resolvedCountry !== prevCountry);
    })();

    const deadLinksPromise = fetchKnownDeadLinks()
        .then(async (deadVideoIds) => {
            await geoFetchPromise;
            pendingCloudDeadVideoIds = Array.isArray(deadVideoIds) ? deadVideoIds : [];
            const applied = applyCloudDeadLinks(pendingCloudDeadVideoIds);
            if (applied) {
                try {
                    window.dispatchEvent(new CustomEvent('tmkoc:region-updated', {
                        detail: {
                            country: getUserCountryCode(),
                            prevCountry
                        }
                    }));
                } catch (e) {}
            }
        })
        .catch(() => []);

    await geoFetchPromise;

    if (pendingCloudDeadVideoIds.length > 0) {
        applyCloudDeadLinks(pendingCloudDeadVideoIds);
    }

    if (regionChanged) {
        try {
            window.dispatchEvent(new CustomEvent('tmkoc:region-updated', {
                detail: {
                    country: getUserCountryCode(),
                    prevCountry
                }
            }));
        } catch (e) {}
    }

    void deadLinksPromise;
}
