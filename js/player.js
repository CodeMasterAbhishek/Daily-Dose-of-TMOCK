/**
 * Watch view player, YouTube IFrame API lifecycle, background geo-probe pool, watch-time tracker, and recommendations.
 */
import { reportDeadLinkToCloud } from './supabase.js?v=73';
import {
    clearCommentError,
    collapseCommentComposer,
    initComments,
    loadEpisodeComments,
    resetPendingCommentsOnClose,
    updateCommentInsertTimestampLabel,
    updateCommentSubmitButtonState,
    updateComposerIdentity
} from './comments.js?v=73';
import { registerFeedHooks, refreshAllSavedButtons, updateCardElementStatus } from './feed.js?v=73';
import { openSaveToPlaylistModal } from './playlists-ui.js?v=73';
import { registerProfileWatchChecker, selectAndPersistAvatar, syncCurrentUserStats, updateFanDashboard } from './profile.js?v=73';
import { initReactions, loadEpisodeReactions } from './reactions.js?v=73';
import { initShare, resetShareModalState, updateShareTimestampLabel } from './share.js?v=68';
import {
    CLIP_DURATION_THRESHOLD_SECS,
    getArticleAvailabilityState,
    getArticleByEpNumber,
    getArticleById,
    getCheckerCache,
    getCompletedShortsList,
    getCompletedWatchedList,
    getEffectiveDurationInfo,
    getEpisodeCandidates,
    getExactWatchSeconds,
    getMasterArticlesList,
    getMomentsForEpisode,
    getPlaylistById,
    getPlaylistsContainingEpisode,
    getTimestamps,
    getUserCountryCode,
    isBlockedInUserCountry,
    isEpisodeSaved,
    isVideoBlockedInCountry,
    isVideoKnownAvailable,
    isVideoKnownUnavailable,
    logActivity,
    recordCompletedEpisode,
    recordCompletedShort,
    recordWatchHistory,
    resolveArticleByParam,
    saveMoment,
    selectBestCandidate,
    setCheckerCache,
    STORAGE_EXACT_WATCH_SECONDS,
    STORAGE_LAST_OPENED,
    STORAGE_TIMESTAMPS,
    toggleSaveEpisode
} from './storage.js?v=73';
import {
    attachImageFallbackHandler,
    escapeHTML,
    formatTimestampShort,
    parseDurationSeconds,
    showCustomToast
} from './utils.js?v=68';

const DEFAULT_PAGE_TITLE = document.title || 'Daily Dose of TMKOC | Taarak Mehta Ka Ooltah Chashmah';
const PROBE_POOL_SIZE = 2;
const MAX_LOW_PRIORITY_WORKERS = 1;

const probeWorkers = [];
const highPriorityQueue = [];
const lowPriorityQueue = [];
const inFlightProbes = new Map();
const reportedDeadVideoIds = new Set();
const verifiedVideos = new Set();

let checkObserver = null;
let currentModalEpNum = null;
let savedFeedScrollY = 0;
let returnViewAfterClose = 'episodes-view';
let activeQueue = null;
let playlistsListenerBound = false;
const STORAGE_THEATRE_MODE = 'tmkoc_theatre_mode';
let sleepTimerMode = 'off';
let sleepTimerInterval = null;
let sleepTimerDeadline = 0;
let pendingMomentCapture = null;
let shortcutsBound = false;
let pendingManualSeek = { sec: 0, until: 0 };
let activeWatchTrackerTimer = null;
let flushTimer = null;
let pendingExactWatchSeconds = null;
let pendingTimestamps = null;
let currentActiveEpId = null;
let currentModalArticle = null;
let ytPlayer = null;
let bgKeepAliveAudio = null;

let isMainPlayerLoading = false;
let isMainPlayerReady = false;
let mutedForWarmReuse = false;
let lastPlayerHadEndTime = false;
let pendingMainPlayerLoad = null;
let pendingAttachIframeSessionId = null;
let mainLoadingTimeout = null;
let jsapiWatchdogTimer = null;
let adjPrecheckTimer = null;
let hasPlaybackStartedThisSession = false;
let loaderSubMessageTimer = null;
let loaderAutoHideTimer = null;
let loaderUnstartedGraceTimer = null;
const AUTOPLAY_COUNTDOWN_SECONDS = 5;

let probeDrainTimer = null;
let autoplayCountdownTimer = null;
let initialProbeUnlockTime = Date.now() + 3000;
let playbackSessionId = 0;
let ytPlayerInstanceToken = 0;
let currentResumeSeconds = 0;
let currentCandidates = [];
let currentActiveCandidate = null;
let currentPlayingVideoId = '';
let sessionTriedVideoIds = new Set();

window.userIsIndia = false;

// Load YouTube IFrame API dynamically only if not already declared in index.html
if (!(window.YT && window.YT.Player) && !document.querySelector('script[src*="youtube.com/iframe_api"]')) {
    const ytScript = document.createElement('script');
    ytScript.src = 'https://www.youtube.com/iframe_api';
    const firstScriptTag = document.getElementsByTagName('script')[0];
    if (firstScriptTag) {
        firstScriptTag.parentNode.insertBefore(ytScript, firstScriptTag);
    } else {
        document.head.appendChild(ytScript);
    }
}

export function isWatchViewOpen() {
    const watchView = document.getElementById('watch-view');
    return Boolean(watchView && watchView.style.display !== 'none');
}

function ensureBackgroundAudioKeepAlive() {
    try {
        if (!bgKeepAliveAudio) {
            bgKeepAliveAudio = document.createElement('audio');
            bgKeepAliveAudio.id = 'tmkoc-bg-keepalive';
            bgKeepAliveAudio.loop = true;
            bgKeepAliveAudio.volume = 0.001;
            bgKeepAliveAudio.src = 'data:audio/wav;base64,UklGRjIAAABXQVZFZm10IBIAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
            document.body.appendChild(bgKeepAliveAudio);
        }
        if (bgKeepAliveAudio.paused) {
            bgKeepAliveAudio.play().catch(() => {});
        }
    } catch (e) {}
}

function stopBackgroundAudioKeepAlive() {
    try {
        if (bgKeepAliveAudio && !bgKeepAliveAudio.paused) {
            bgKeepAliveAudio.pause();
        }
    } catch (e) {}
}

function updateMediaSession(article) {
    if (!('mediaSession' in navigator)) return;
    try {
        if (window.MediaMetadata) {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: `EP ${article.epNumber}: ${article.title}`,
                artist: 'Taarak Mehta Ka Ooltah Chashmah',
                album: 'Daily Dose of TMKOC',
                artwork: [
                    { src: article.image || 'assets/default_thumb.jpg', sizes: '512x512', type: 'image/jpeg' }
                ]
            });
        }
        navigator.mediaSession.playbackState = 'playing';

        navigator.mediaSession.setActionHandler('play', () => {
            if (ytPlayer && typeof ytPlayer.playVideo === 'function') ytPlayer.playVideo();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
            if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') ytPlayer.pauseVideo();
        });
        navigator.mediaSession.setActionHandler('nexttrack', () => window.navCleanEp(1));
        navigator.mediaSession.setActionHandler('previoustrack', () => window.navCleanEp(-1));
        navigator.mediaSession.setActionHandler('seekto', (details) => {
            if (ytPlayer && typeof ytPlayer.seekTo === 'function' && details.seekTime !== undefined) {
                ytPlayer.seekTo(details.seekTime, true);
            }
        });
    } catch (e) {}
}

// --- Gentle Probe Pool ---

function createProbeWorker(id) {
    return {
        id,
        player: null,
        wrapperEl: null,
        ready: false,
        busy: false,
        priority: null,
        currentVideoId: null,
        timer: null,
        jobToken: 0
    };
}

function destroyProbeWorker(worker) {
    if (worker.timer) {
        clearTimeout(worker.timer);
        worker.timer = null;
    }
    try { if (worker.player && typeof worker.player.destroy === 'function') worker.player.destroy(); } catch (e) {}
    try {
        if (worker.wrapperEl && worker.wrapperEl.parentNode) {
            worker.wrapperEl.parentNode.removeChild(worker.wrapperEl);
        }
    } catch (e) {}
    worker.player = null;
    worker.wrapperEl = null;
    worker.ready = false;
    worker.busy = false;
    worker.priority = null;
    worker.currentVideoId = null;
}

function hasPendingProbeWork() {
    if (highPriorityQueue.length > 0) return true;
    return !isMainPlayerLoading && !currentModalArticle && lowPriorityQueue.length > 0;
}

function preemptLowPriorityWorkersIfNeeded() {
    if (highPriorityQueue.length === 0) return;
    const idleCount = probeWorkers.filter((w) => !w.busy).length;
    const canSpawn = probeWorkers.length < PROBE_POOL_SIZE;
    if (idleCount > 0 || canSpawn) return;

    let needed = highPriorityQueue.length;
    for (const worker of probeWorkers) {
        if (needed <= 0) break;
        if (worker.busy && worker.priority === 'low' && worker.ready && worker.currentVideoId) {
            const preemptedId = worker.currentVideoId;
            worker.jobToken += 1;
            if (worker.timer) {
                clearTimeout(worker.timer);
                worker.timer = null;
            }
            worker.busy = false;
            worker.priority = null;
            worker.currentVideoId = null;
            if (!lowPriorityQueue.includes(preemptedId)) {
                lowPriorityQueue.unshift(preemptedId);
            }
            needed -= 1;
        }
    }
}

function stopAllProbeWorkers() {
    if (probeDrainTimer) {
        clearTimeout(probeDrainTimer);
        probeDrainTimer = null;
    }
    while (highPriorityQueue.length > 0) {
        const droppedId = highPriorityQueue.shift();
        const entry = inFlightProbes.get(droppedId);
        if (entry && !probeWorkers.some((w) => w.busy && w.currentVideoId === droppedId)) {
            inFlightProbes.delete(droppedId);
            entry.resolve(false);
        }
    }
    for (const worker of probeWorkers) {
        if (worker.busy && worker.currentVideoId) {
            const preemptedId = worker.currentVideoId;
            const prevPriority = worker.priority;
            worker.jobToken += 1;
            if (prevPriority === 'low') {
                if (!lowPriorityQueue.includes(preemptedId)) {
                    lowPriorityQueue.unshift(preemptedId);
                }
            } else {
                const entry = inFlightProbes.get(preemptedId);
                if (entry) {
                    inFlightProbes.delete(preemptedId);
                    entry.resolve(false);
                }
            }
            destroyProbeWorker(worker);
            continue;
        }
        if (!worker.ready && worker.player) {
            worker.jobToken += 1;
            destroyProbeWorker(worker);
        } else if (worker.ready && worker.player && typeof worker.player.stopVideo === 'function') {
            try { worker.player.stopVideo(); } catch (e) {}
        }
    }
}

function finishWorkerJob(worker, expectedToken, isUnavailable, persist, detectedDuration = 0) {
    if (worker.jobToken !== expectedToken || !worker.busy) return;
    const videoId = worker.currentVideoId;
    if (worker.timer) {
        clearTimeout(worker.timer);
        worker.timer = null;
    }
    worker.busy = false;
    worker.priority = null;
    worker.currentVideoId = null;

    if (videoId) {
        if (persist) {
            setCheckerCache(videoId, isUnavailable, isUnavailable ? 0 : detectedDuration);
        }

        const entry = inFlightProbes.get(videoId);
        if (entry) {
            inFlightProbes.delete(videoId);
            entry.resolve(isUnavailable);
        }
    }

    if (!worker.ready) {
        destroyProbeWorker(worker);
    } else if (!hasPendingProbeWork()) {
        try { worker.player.stopVideo(); } catch (e) {}
    }

    if (probeDrainTimer) clearTimeout(probeDrainTimer);
    const delay = highPriorityQueue.length > 0 ? 20 : 120;
    probeDrainTimer = setTimeout(() => {
        probeDrainTimer = null;
        drainProbeQueues();
    }, delay);
}

function runProbeOnWorker(worker, videoId, priority = 'low') {
    worker.busy = true;
    worker.priority = priority;
    worker.currentVideoId = videoId;
    worker.jobToken += 1;
    const token = worker.jobToken;

    if (!worker.player) {
        const wrapperDiv = document.createElement('div');
        wrapperDiv.id = `bg-checker-wrapper-${worker.id}`;
        wrapperDiv.style.position = 'fixed';
        wrapperDiv.style.bottom = '0';
        wrapperDiv.style.right = '0';
        wrapperDiv.style.width = '1px';
        wrapperDiv.style.height = '1px';
        wrapperDiv.style.overflow = 'hidden';
        wrapperDiv.style.opacity = '0';
        wrapperDiv.style.zIndex = '-9999';
        wrapperDiv.style.pointerEvents = 'none';

        const playerEl = document.createElement('div');
        const playerDomId = `bg-checker-player-${worker.id}`;
        playerEl.id = playerDomId;
        wrapperDiv.appendChild(playerEl);
        document.body.appendChild(wrapperDiv);
        worker.wrapperEl = wrapperDiv;

        worker.timer = setTimeout(() => finishWorkerJob(worker, token, false, false), 4500);

        try {
            worker.player = new window.YT.Player(playerDomId, {
                host: 'https://www.youtube-nocookie.com',
                height: '200',
                width: '200',
                videoId,
                playerVars: {
                    playsinline: 1,
                    controls: 0,
                    disablekb: 1,
                    rel: 0,
                    mute: 1,
                    autoplay: 1
                },
                events: {
                    onReady() {
                        worker.ready = true;
                        try { worker.player.mute(); } catch (e) {}
                        if (worker.busy && worker.currentVideoId) {
                            const activeToken = worker.jobToken;
                            if (worker.timer) clearTimeout(worker.timer);
                            worker.timer = setTimeout(() => finishWorkerJob(worker, activeToken, false, false), 1100);
                        }
                    },
                    onStateChange(event) {
                        if (!worker.busy || !worker.currentVideoId) return;
                        if (event.data === window.YT.PlayerState.PLAYING || event.data === window.YT.PlayerState.BUFFERING) {
                            let probedDur = 0;
                            try {
                                const vd = typeof worker.player.getVideoData === 'function' ? worker.player.getVideoData() : null;
                                if (vd && vd.video_id && vd.video_id !== worker.currentVideoId) return;
                                if (typeof worker.player.getDuration === 'function') {
                                    probedDur = Math.floor(Number(worker.player.getDuration()) || 0);
                                }
                            } catch (e) {}
                            finishWorkerJob(worker, worker.jobToken, false, true, probedDur);
                        }
                    },
                    onError() {
                        if (!worker.busy || !worker.currentVideoId) return;
                        try {
                            const vd = typeof worker.player.getVideoData === 'function' ? worker.player.getVideoData() : null;
                            if (vd && vd.video_id && vd.video_id !== worker.currentVideoId) return;
                        } catch (e) {}
                        finishWorkerJob(worker, worker.jobToken, true, true);
                    }
                }
            });
        } catch (e) {
            finishWorkerJob(worker, token, false, false);
        }
        return;
    }

    worker.timer = setTimeout(() => {
        try { worker.player.stopVideo(); } catch (e) {}
        finishWorkerJob(worker, token, false, false);
    }, 1200);

    try {
        worker.player.mute();
        worker.player.loadVideoById(videoId);
    } catch (e) {
        destroyProbeWorker(worker);
        finishWorkerJob(worker, token, false, false);
    }
}

function clearLowPriorityQueue() {
    while (lowPriorityQueue.length > 0) {
        const droppedId = lowPriorityQueue.shift();
        const entry = inFlightProbes.get(droppedId);
        if (entry && entry.priority !== 'high' && !probeWorkers.some((w) => w.busy && w.currentVideoId === droppedId)) {
            inFlightProbes.delete(droppedId);
            entry.resolve(false);
        }
    }
}

function drainProbeQueues() {
    if (!window.YT || !window.YT.Player) return;

    preemptLowPriorityWorkersIfNeeded();

    while (true) {
        let nextVideoId = null;
        let nextPriority = 'low';

        if (highPriorityQueue.length > 0) {
            nextVideoId = highPriorityQueue[0];
            nextPriority = 'high';
        } else if (!isMainPlayerLoading && !currentModalArticle && lowPriorityQueue.length > 0) {
            if (Date.now() < initialProbeUnlockTime) {
                if (!probeDrainTimer) {
                    const waitMs = Math.max(50, initialProbeUnlockTime - Date.now() + 20);
                    probeDrainTimer = setTimeout(() => {
                        probeDrainTimer = null;
                        drainProbeQueues();
                    }, waitMs);
                }
                break;
            }
            const activeLowCount = probeWorkers.filter((w) => w.busy && w.priority === 'low').length;
            if (activeLowCount >= MAX_LOW_PRIORITY_WORKERS) break;
            nextVideoId = lowPriorityQueue[0];
            nextPriority = 'low';
        } else {
            break;
        }

        let worker = probeWorkers.find((w) => !w.busy);
        if (!worker && probeWorkers.length < PROBE_POOL_SIZE) {
            worker = createProbeWorker(probeWorkers.length);
            probeWorkers.push(worker);
        }
        if (!worker) break;

        if (nextPriority === 'high') {
            highPriorityQueue.shift();
        } else {
            lowPriorityQueue.shift();
        }

        if (!nextVideoId) continue;

        const cache = getCheckerCache();
        if (cache[nextVideoId]) {
            const entry = inFlightProbes.get(nextVideoId);
            if (entry) {
                inFlightProbes.delete(nextVideoId);
                entry.resolve(Boolean(cache[nextVideoId].isUnavailable));
            }
            continue;
        }

        runProbeOnWorker(worker, nextVideoId, nextPriority);
    }
}

function probeVideoId(videoId, priority = 'low') {
    if (!videoId) return Promise.resolve(true);

    const cache = getCheckerCache();
    if (cache[videoId]) {
        return Promise.resolve(Boolean(cache[videoId].isUnavailable));
    }

    if (inFlightProbes.has(videoId)) {
        const existing = inFlightProbes.get(videoId);
        if (priority === 'high' && existing.priority !== 'high') {
            existing.priority = 'high';
            const lowIdx = lowPriorityQueue.indexOf(videoId);
            if (lowIdx !== -1) lowPriorityQueue.splice(lowIdx, 1);
            if (!highPriorityQueue.includes(videoId) && !probeWorkers.some((w) => w.busy && w.currentVideoId === videoId)) {
                highPriorityQueue.push(videoId);
                drainProbeQueues();
            }
        }
        return existing.promise;
    }

    let resolveFn;
    const promise = new Promise((resolve) => {
        resolveFn = resolve;
    });

    inFlightProbes.set(videoId, { promise, resolve: resolveFn, priority });

    if (priority === 'high') {
        highPriorityQueue.push(videoId);
    } else {
        if (lowPriorityQueue.length >= 24) {
            const droppedId = lowPriorityQueue.shift();
            const droppedEntry = inFlightProbes.get(droppedId);
            if (droppedEntry) {
                inFlightProbes.delete(droppedId);
                droppedEntry.resolve(false);
            }
        }
        lowPriorityQueue.push(videoId);
    }

    drainProbeQueues();
    return promise;
}

async function resolveArticleLinks(article, priority = 'low', skipVideoId = null) {
    if (!article) return;
    const candidates = getEpisodeCandidates(article);
    if (candidates.length === 0) return;

    // First verify non-geo-blocked full-length candidates in priority order
    const fullCandidates = candidates.filter((c) => !c.isClip && !c.isGeoBlocked && c.videoId !== skipVideoId);
    for (const cand of fullCandidates) {
        const unavailable = await probeVideoId(cand.videoId, priority);
        updateCardElementStatus(article);
        const cache = getCheckerCache();
        const probedDur = Number(cache[cand.videoId]?.durationSeconds) || 0;
        const confirmedFull = !unavailable && (probedDur === 0 || probedDur >= CLIP_DURATION_THRESHOLD_SECS);
        if (confirmedFull) return;
    }

    // Re-evaluate in case a probed "full" candidate turned out to be a clip (<15m)
    const clipCandidates = getEpisodeCandidates(article).filter((c) => c.isClip && !c.isGeoBlocked && c.videoId !== skipVideoId);
    if (clipCandidates.length > 0) {
        await Promise.all(clipCandidates.map((c) => probeVideoId(c.videoId, priority)));
        updateCardElementStatus(article);
    }
}

function scheduleAdjacentPrecheck(article, expectedSessionId) {
    if (adjPrecheckTimer) {
        clearTimeout(adjPrecheckTimer);
        adjPrecheckTimer = null;
    }
    if (!article) return;
    const base = parseInt(article.epNumber, 10);
    adjPrecheckTimer = setTimeout(() => {
        adjPrecheckTimer = null;
        if (playbackSessionId !== expectedSessionId || !currentModalArticle || isMainPlayerLoading) return;
        const candidates = getEpisodeCandidates(article);
        if (candidates.length > 1) {
            resolveArticleLinks(article, 'high', currentPlayingVideoId).catch(() => {});
        }
        if (!Number.isNaN(base)) {
            [base + 1, base - 1].forEach((num) => {
                const adjArt = getArticleByEpNumber(num);
                if (adjArt && !verifiedVideos.has(adjArt.id)) {
                    verifiedVideos.add(adjArt.id);
                    resolveArticleLinks(adjArt, 'high', null).catch(() => {});
                }
            });
        }
    }, 4500);
}

function initIntersectionObserver() {
    if (checkObserver) return;
    checkObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                const card = entry.target;
                const id = card.getAttribute('data-id');
                const article = getArticleById(id);
                if (article && article.videoId) {
                    updateCardElementStatus(article);
                    if (!verifiedVideos.has(article.id)) {
                        verifiedVideos.add(article.id);
                        resolveArticleLinks(article, 'low', null).catch(() => {});
                    }
                }
                checkObserver.unobserve(card);
            }
        });
    }, { rootMargin: '200px' });
}

// --- Watch Time & Completion Tracker ---

function syncLivePlaybackTimestampBeforeFlush() {
    if (!currentActiveEpId || !ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
    try {
        const state = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() : -1;
        if (state !== window.YT?.PlayerState?.PLAYING && state !== window.YT?.PlayerState?.PAUSED) return;
        const liveSecs = Math.floor(Number(ytPlayer.getCurrentTime()) || 0);
        if (liveSecs > 0) {
            const timestamps = pendingTimestamps || getTimestamps();
            timestamps[currentActiveEpId] = liveSecs;
            pendingTimestamps = timestamps;
            currentResumeSeconds = liveSecs;
        }
    } catch (e) {}
}

function flushWatchTracker() {
    syncLivePlaybackTimestampBeforeFlush();
    if (pendingExactWatchSeconds !== null) {
        localStorage.setItem(STORAGE_EXACT_WATCH_SECONDS, pendingExactWatchSeconds.toString());
        pendingExactWatchSeconds = null;
    }
    if (pendingTimestamps !== null) {
        localStorage.setItem(STORAGE_TIMESTAMPS, JSON.stringify(pendingTimestamps));
        if (currentActiveEpId && currentModalEpNum) {
            const secs = pendingTimestamps[currentActiveEpId] || 0;
            logActivity('watch', `Episode ${currentModalEpNum}`, secs);
            recordWatchHistory(currentActiveEpId, { durationSecs: secs, touchTimestamp: false });
        }
        pendingTimestamps = null;
    }
}

function saveCompletedEpisode(id) {
    if (recordCompletedEpisode(id)) {
        syncCurrentUserStats();
    }
}

function saveCompletedShort(id) {
    if (recordCompletedShort(id)) {
        syncCurrentUserStats();
    }
}

function clearAutoplayCountdown() {
    if (autoplayCountdownTimer) {
        clearInterval(autoplayCountdownTimer);
        autoplayCountdownTimer = null;
    }
    const existing = document.getElementById('autoplay-countdown-overlay');
    if (existing) existing.remove();
}

function normalizeQueueSpec(spec) {
    if (!spec || !Array.isArray(spec.episodeIds)) return null;
    const validIds = spec.episodeIds
        .map((id) => getArticleById(id) || resolveArticleByParam(id))
        .filter(Boolean)
        .map((art) => art.id);
    if (validIds.length === 0) return null;
    const idx = Math.max(0, Math.min(validIds.length - 1, Number(spec.startIndex ?? spec.index) || 0));
    return {
        id: String(spec.id || spec.sourceType || 'queue'),
        sourceType: spec.sourceType || 'playlist',
        title: String(spec.title || 'Playlist').trim() || 'Playlist',
        episodeIds: validIds,
        index: idx,
        returnView: spec.returnView || 'profile-view'
    };
}

function getQueueSourceLabel(sourceType) {
    if (sourceType === 'saved') return 'Saved Queue';
    if (sourceType === 'storyline') return 'Storyline Arc';
    return 'Playlist';
}

function getQueueNeighbors(article) {
    if (!article) {
        return { prevArticle: null, prevIdx: -1, nextArticle: null, nextIdx: -1, currentIndex: -1 };
    }
    if (activeQueue && Array.isArray(activeQueue.episodeIds) && activeQueue.episodeIds.length > 0) {
        let idx = activeQueue.index;
        if (idx < 0 || idx >= activeQueue.episodeIds.length || activeQueue.episodeIds[idx] !== article.id) {
            idx = activeQueue.episodeIds.indexOf(article.id);
        }
        if (idx < 0) idx = 0;
        const prevIdx = idx > 0 ? idx - 1 : -1;
        const nextIdx = idx < activeQueue.episodeIds.length - 1 ? idx + 1 : -1;
        return {
            prevArticle: prevIdx >= 0 ? getArticleById(activeQueue.episodeIds[prevIdx]) : null,
            prevIdx,
            nextArticle: nextIdx >= 0 ? getArticleById(activeQueue.episodeIds[nextIdx]) : null,
            nextIdx,
            currentIndex: idx
        };
    }
    return {
        prevArticle: findAdjacentEpisode(article.epNumber, -1),
        prevIdx: -1,
        nextArticle: findAdjacentEpisode(article.epNumber, 1),
        nextIdx: -1,
        currentIndex: -1
    };
}

function updateWatchPlaylistButton(articleId) {
    const btn = document.getElementById('ep-playlist-btn');
    const labelEl = document.getElementById('ep-playlist-label');
    if (!btn) return;
    const count = articleId ? getPlaylistsContainingEpisode(articleId).size : 0;
    btn.classList.toggle('is-active', count > 0);
    btn.title = count > 0 ? `In ${count} playlist${count === 1 ? '' : 's'} — manage` : 'Add to playlist';
    if (labelEl) {
        labelEl.textContent = count > 0 ? `In ${count} Playlist${count === 1 ? '' : 's'}` : 'Playlist';
    }
}

function renderWatchQueuePanel(article) {
    const panel = document.getElementById('watch-queue-panel');
    if (!panel) return;
    if (!activeQueue || !article || activeQueue.episodeIds.length === 0) {
        panel.style.display = 'none';
        panel.innerHTML = '';
        return;
    }

    attachImageFallbackHandler(panel);
    const neighbors = getQueueNeighbors(article);
    const activeIdx = neighbors.currentIndex >= 0 ? neighbors.currentIndex : activeQueue.index;
    activeQueue.index = activeIdx;

    const rowsHTML = activeQueue.episodeIds.map((epId, idx) => {
        const itemArt = getArticleById(epId);
        if (!itemArt) return '';
        const isCurrent = idx === activeIdx;
        const durInfo = getEffectiveDurationInfo(itemArt);
        const durLabel = durInfo.isClip ? `${durInfo.timeText} (CLIP)` : (durInfo.timeText || '21:45');
        return `
            <button type="button" class="yt-queue-item${isCurrent ? ' is-active' : ''}" data-queue-idx="${idx}" aria-current="${isCurrent ? 'true' : 'false'}">
                <span class="yt-queue-item__num">${isCurrent ? '▶' : idx + 1}</span>
                <div class="yt-queue-item__thumb-wrap">
                    <img src="${escapeHTML(itemArt.image)}" alt="${escapeHTML(itemArt.title)}" loading="lazy" class="yt-queue-item__thumb">
                    <span class="yt-rec-dur">${escapeHTML(durLabel)}</span>
                </div>
                <div class="yt-queue-item__info">
                    <div class="yt-queue-item__title">${escapeHTML(itemArt.title)}</div>
                    <span class="yt-queue-item__meta">EP ${itemArt.epNumber}</span>
                </div>
            </button>
        `;
    }).join('');

    panel.innerHTML = `
        <div class="yt-queue-header">
            <div class="yt-queue-header__text">
                <span class="yt-queue-kicker">${escapeHTML(getQueueSourceLabel(activeQueue.sourceType))}</span>
                <h3 class="yt-queue-title">${escapeHTML(activeQueue.title)}</h3>
                <span class="yt-queue-progress">${activeIdx + 1} / ${activeQueue.episodeIds.length}</span>
            </div>
            <button type="button" id="watch-queue-exit-btn" class="yt-queue-exit-btn" title="Exit queue playback" aria-label="Exit queue">✕</button>
        </div>
        <div class="yt-queue-items" role="list">
            ${rowsHTML}
        </div>
    `;
    panel.style.display = 'block';
    const activeItem = panel.querySelector('.yt-queue-item.is-active');
    if (activeItem && typeof activeItem.scrollIntoView === 'function') {
        activeItem.scrollIntoView({ block: 'nearest' });
    }
}

function syncActiveQueueFromStorage() {
    if (activeQueue && activeQueue.sourceType === 'playlist') {
        const fresh = getPlaylistById(activeQueue.id);
        if (!fresh || fresh.episodeIds.length === 0) {
            activeQueue = null;
        } else {
            activeQueue.title = fresh.name;
            activeQueue.episodeIds = fresh.episodeIds;
            const currentId = currentModalArticle ? currentModalArticle.id : null;
            const newIdx = currentId ? fresh.episodeIds.indexOf(currentId) : 0;
            activeQueue.index = newIdx >= 0 ? newIdx : Math.min(activeQueue.index, fresh.episodeIds.length - 1);
        }
    }
    if (currentModalArticle && isWatchViewOpen()) {
        updateWatchPlaylistButton(currentModalArticle.id);
        renderWatchQueuePanel(currentModalArticle);
        updateAdjacentNavButtons(currentModalArticle);
        renderWatchRecommendations(currentModalArticle);
    }
}

function startAutoplayCountdown(finishedArticle, activeSessionId) {
    clearAutoplayCountdown();
    if (!finishedArticle || localStorage.getItem('autoplayNext') === 'false') return;
    const { nextArticle, nextIdx } = getQueueNeighbors(finishedArticle);
    if (!nextArticle) return;

    const inQueueMode = Boolean(activeQueue);
    const openNextFromAutoplay = () => {
        openCleanPlayer(
            nextArticle,
            inQueueMode ? { fromAutoplay: true, keepQueue: true, queueIndex: nextIdx } : { fromAutoplay: true }
        );
    };

    const viewport = document.querySelector('.tmkoc-video-viewport');
    if (!viewport) {
        openNextFromAutoplay();
        return;
    }

    let remaining = AUTOPLAY_COUNTDOWN_SECONDS;
    const upNextDur = getEffectiveDurationInfo(nextArticle);
    const upNextBadgeDur = upNextDur.isClip ? `${upNextDur.timeText} (CLIP)` : upNextDur.timeText;
    const kickerLabel = inQueueMode
        ? `Up Next in ${escapeHTML(activeQueue.title)} in <strong id="upnext-countdown-secs">${remaining}</strong>s`
        : `Up Next in <strong id="upnext-countdown-secs">${remaining}</strong>s`;
    const overlay = document.createElement('div');
    overlay.id = 'autoplay-countdown-overlay';
    overlay.className = 'yt-upnext-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Up Next Autoplay');
    overlay.innerHTML = `
        <div class="yt-upnext-card">
            <div class="yt-upnext-kicker">${kickerLabel}</div>
            <div class="yt-upnext-ep">
                <img src="${escapeHTML(nextArticle.image)}" alt="${escapeHTML(nextArticle.title)}" class="yt-upnext-thumb">
                <div class="yt-upnext-info">
                    <span class="yt-upnext-badge">EP ${nextArticle.epNumber} • ${escapeHTML(upNextBadgeDur || '21:45')}</span>
                    <div class="yt-upnext-title">${escapeHTML(nextArticle.title)}</div>
                </div>
            </div>
            <div class="yt-upnext-actions">
                <button type="button" id="upnext-cancel-btn" class="yt-upnext-btn yt-upnext-btn--cancel">Cancel</button>
                <button type="button" id="upnext-playnow-btn" class="yt-upnext-btn yt-upnext-btn--play">Play Now</button>
            </div>
        </div>
    `;
    attachImageFallbackHandler(overlay);
    viewport.appendChild(overlay);

    const playNext = () => {
        if (playbackSessionId !== activeSessionId || !currentModalArticle) {
            clearAutoplayCountdown();
            return;
        }
        clearAutoplayCountdown();
        openNextFromAutoplay();
    };

    overlay.querySelector('#upnext-cancel-btn')?.addEventListener('click', clearAutoplayCountdown);
    overlay.querySelector('#upnext-playnow-btn')?.addEventListener('click', playNext);

    const secsEl = overlay.querySelector('#upnext-countdown-secs');
    autoplayCountdownTimer = setInterval(() => {
        if (playbackSessionId !== activeSessionId || !currentModalArticle || localStorage.getItem('autoplayNext') === 'false') {
            clearAutoplayCountdown();
            return;
        }
        remaining -= 1;
        if (remaining <= 0) {
            playNext();
            return;
        }
        if (secsEl) secsEl.textContent = String(remaining);
    }, 1000);
}

function getSegmentBounds(article) {
    if (!article || article.endTime === null || article.endTime === undefined) {
        return null;
    }
    const start = Math.max(0, Number(article.startTime) || 0);
    const end = Number(article.endTime);
    if (!Number.isFinite(end) || end <= start) return null;
    return { start, end, duration: end - start };
}

function isShortPlayback(candidate, article, durationSecs = 0) {
    if (getSegmentBounds(article)) return false;
    if (durationSecs > 0) return durationSecs < CLIP_DURATION_THRESHOLD_SECS;
    if (candidate) {
        if (typeof candidate.isClip === 'boolean') return candidate.isClip;
        if (candidate.tier === 'short') return true;
        if (candidate.durationSeconds > 0) return candidate.durationSeconds < CLIP_DURATION_THRESHOLD_SECS;
    }
    const effectiveDur = parseDurationSeconds(article?.durationText, 1260);
    return effectiveDur > 0 && effectiveDur < CLIP_DURATION_THRESHOLD_SECS;
}

function findAdjacentEpisode(epNum, dir) {
    if (!epNum) return null;
    let targetEp = parseInt(epNum, 10) + dir;
    let iterations = 0;
    while (iterations < 50 && targetEp > 0) {
        const targetArticle = getArticleByEpNumber(targetEp);
        if (targetArticle) return targetArticle;
        targetEp += dir;
        iterations++;
    }
    return null;
}

function updateAdjacentNavButtons(articleOrEpNum) {
    const targetArticle = typeof articleOrEpNum === 'object' ? articleOrEpNum : getArticleByEpNumber(articleOrEpNum);
    const { prevArticle, nextArticle } = getQueueNeighbors(targetArticle || currentModalArticle);
    const prevBtn = document.getElementById('watch-prev-ep-btn');
    const nextBtn = document.getElementById('watch-next-ep-btn');
    if (prevBtn) {
        const hasPrev = Boolean(prevArticle);
        prevBtn.disabled = !hasPrev;
        prevBtn.setAttribute('aria-disabled', String(!hasPrev));
    }
    if (nextBtn) {
        const hasNext = Boolean(nextArticle);
        nextBtn.disabled = !hasNext;
        nextBtn.setAttribute('aria-disabled', String(!hasNext));
    }
}

function startActiveWatchTracker(articleId) {
    stopActiveWatchTracker();
    currentActiveEpId = articleId;

    let totalSecs = getExactWatchSeconds();
    const timestamps = getTimestamps();
    let currentEpSecs = timestamps[articleId] || 0;

    activeWatchTrackerTimer = setInterval(() => {
        if (typeof ytPlayer !== 'undefined' && ytPlayer && typeof ytPlayer.getPlayerState === 'function' && ytPlayer.getPlayerState() === window.YT.PlayerState.PLAYING) {
            totalSecs += 1;

            if (typeof ytPlayer.getCurrentTime === 'function') {
                const liveSecs = Math.floor(ytPlayer.getCurrentTime());
                const waitingForSeek = Date.now() < pendingManualSeek.until && Math.abs(liveSecs - pendingManualSeek.sec) > 5;
                if (!waitingForSeek) {
                    currentEpSecs = liveSecs;
                    pendingManualSeek.until = 0;
                } else {
                    currentEpSecs = pendingManualSeek.sec;
                }
            } else {
                currentEpSecs += 1;
            }

            pendingExactWatchSeconds = totalSecs;
            currentResumeSeconds = currentEpSecs;
            timestamps[articleId] = currentEpSecs;
            pendingTimestamps = timestamps;
            updateShareTimestampLabel();
            updateCommentInsertTimestampLabel();

            let totalEpSecs = 1260;
            let segmentOffset = 0;

            const currentArticle = getArticleById(articleId) || (currentModalEpNum ? getArticleByEpNumber(currentModalEpNum) : null);
            const bounds = getSegmentBounds(currentArticle);
            if (bounds) {
                segmentOffset = bounds.start;
                totalEpSecs = bounds.duration;
            } else if (typeof ytPlayer.getDuration === 'function') {
                const duration = ytPlayer.getDuration();
                if (duration > 0) {
                    totalEpSecs = duration;
                } else if (currentArticle && currentArticle.durationText) {
                    totalEpSecs = parseDurationSeconds(currentArticle.durationText, 1260);
                }
            } else if (currentArticle && currentArticle.durationText) {
                totalEpSecs = parseDurationSeconds(currentArticle.durationText, 1260);
            }

            const effectiveWatchedSecs = currentEpSecs - segmentOffset;
            if (effectiveWatchedSecs >= totalEpSecs * 0.90) {
                if (isShortPlayback(currentActiveCandidate, currentArticle, totalEpSecs)) {
                    saveCompletedShort(articleId);
                } else {
                    saveCompletedEpisode(articleId);
                }
            }
        }
    }, 1000);

    flushTimer = setInterval(flushWatchTracker, 15000);
}

function stopActiveWatchTracker() {
    if (activeWatchTrackerTimer) {
        clearInterval(activeWatchTrackerTimer);
        activeWatchTrackerTimer = null;
        if (flushTimer) {
            clearInterval(flushTimer);
            flushTimer = null;
        }
        flushWatchTracker();
        syncCurrentUserStats();
    }
}

// --- Main YouTube Player Lifecycle ---

function getWarningBannerForCandidate(candidate, article = currentModalArticle, durationSecs = 0) {
    if (!candidate) return '';
    const isClip = isShortPlayback(candidate, article, durationSecs);
    if (isClip) {
        const avail = article ? getArticleAvailabilityState(article) : null;
        if (avail && avail.hasFullCandidate) {
            const cc = getUserCountryCode();
            const regionLabel = cc === 'IN' ? 'India' : (cc || 'your country');
            const info = article ? getEffectiveDurationInfo(article) : null;
            const clipDur = durationSecs > 0 ? formatTimestampShort(durationSecs) : (info?.timeText || '');
            const clipText = clipDur && clipDur !== '~10:00' ? ` (${clipDur} clip)` : '';
            return `⚠️ <strong>Region Notice:</strong> Full episode is geo-blocked in ${escapeHTML(regionLabel)}. Playing available clip${escapeHTML(clipText)}.`;
        }
        return '';
    }
    if (candidate.tier === 'backup') {
        const mainCand = article ? getEpisodeCandidates(article).find((c) => c.tier === 'main') : null;
        // Only show "alternate source" note when replacing another full video, not when upgrading from a clip main
        if (mainCand && !mainCand.isClip) {
            return '⚠️ <strong>Note:</strong> Playing from an alternate source.';
        }
    }
    return '';
}

function syncWatchMetadataForCandidate(article, candidate, durationSecs = 0) {
    if (!article || !currentModalArticle || currentModalArticle.id !== article.id) return;
    const badgeEl = document.getElementById('clean-badge');
    const descMetaEl = document.getElementById('watch-description-meta');
    const isShort = isShortPlayback(candidate, article, durationSecs);
    const info = getEffectiveDurationInfo(article);
    const durStr = durationSecs > 0
        ? formatTimestampShort(durationSecs)
        : (candidate?.durationSeconds > 0 ? formatTimestampShort(candidate.durationSeconds) : info.timeText);

    if (badgeEl) {
        badgeEl.textContent = isShort ? `EP ${article.epNumber} • CLIP` : `EP ${article.epNumber}`;
    }
    if (descMetaEl) {
        const durPart = isShort ? `${durStr} Clip` : (durStr || '21:45');
        descMetaEl.textContent = `Episode ${article.epNumber}  •  ${article.category}  •  ${durPart}${article.airDate ? `  •  Aired ${article.airDate}` : ''}`;
    }
    setModalWarningBanner(getWarningBannerForCandidate(candidate, article, durationSecs));
}

function getBestStartCandidate(candidates, article = null) {
    if (!candidates || candidates.length === 0) return null;
    if (article) {
        const picked = selectBestCandidate(article, getCheckerCache(), getUserCountryCode(), null);
        if (picked) return picked;
    }
    const cache = getCheckerCache();
    const playableFull = candidates.find((c) => !c.isClip && !c.isGeoBlocked && !isVideoKnownUnavailable(c.videoId, cache));
    if (playableFull) return playableFull;
    const playableClip = candidates.find((c) => !c.isGeoBlocked && !isVideoKnownUnavailable(c.videoId, cache));
    return playableClip || candidates[0];
}

function pickNextFallbackCandidate(candidates, triedSet, article = currentModalArticle) {
    if (article) {
        return selectBestCandidate(article, getCheckerCache(), getUserCountryCode(), triedSet);
    }
    const cache = getCheckerCache();
    const remaining = (candidates || []).filter((c) => !triedSet.has(c.videoId) && !isVideoKnownUnavailable(c.videoId, cache));
    if (remaining.length === 0) return null;
    return remaining.find((c) => !c.isClip) || remaining[0];
}

function buildLoadOptions(candidate, resumeSecs, article) {
    let startSeconds = resumeSecs || 0;
    if ((candidate.isClip || candidate.tier === 'short') && startSeconds >= 540) {
        startSeconds = 0;
    }
    const bounds = candidate.tier === 'main' ? getSegmentBounds(article) : null;
    if (bounds) {
        if (startSeconds < bounds.start) startSeconds = bounds.start;
        if (startSeconds > bounds.end) startSeconds = bounds.start;
    }
    const opts = {
        videoId: candidate.videoId,
        startSeconds
    };
    if (bounds) {
        opts.endSeconds = bounds.end;
    }
    return opts;
}

function destroyMainPlayer() {
    ytPlayerInstanceToken += 1;
    mutedForWarmReuse = false;
    pendingMainPlayerLoad = null;
    if (ytPlayer) {
        try { ytPlayer.destroy(); } catch (e) {}
        ytPlayer = null;
    }
    isMainPlayerReady = false;
    lastPlayerHadEndTime = false;
}

function getPlayerStageElement() {
    return document.getElementById('yt-player-stage') || document.querySelector('.tmkoc-video-viewport');
}

function getCleanIframeElement() {
    const stageEl = getPlayerStageElement();
    if (!stageEl) return null;
    let iframeEl = null;
    if (ytPlayer && typeof ytPlayer.getIframe === 'function') {
        try { iframeEl = ytPlayer.getIframe(); } catch (e) {}
    }
    if (!iframeEl) {
        iframeEl = stageEl.querySelector('#clean-iframe-container, #clean-iframe');
    }
    return iframeEl;
}

function clearPlayerLoaderTimers() {
    if (loaderSubMessageTimer) {
        clearTimeout(loaderSubMessageTimer);
        loaderSubMessageTimer = null;
    }
    if (loaderAutoHideTimer) {
        clearTimeout(loaderAutoHideTimer);
        loaderAutoHideTimer = null;
    }
    if (loaderUnstartedGraceTimer) {
        clearTimeout(loaderUnstartedGraceTimer);
        loaderUnstartedGraceTimer = null;
    }
}

function hidePlayerLoading(expectedSessionId = null) {
    if (expectedSessionId !== null && expectedSessionId !== playbackSessionId) return;
    clearPlayerLoaderTimers();
    const loaderEl = document.getElementById('yt-player-loader');
    if (!loaderEl) return;
    loaderEl.classList.remove('is-active', 'is-initial', 'is-buffering', 'has-thumb');
    loaderEl.setAttribute('aria-hidden', 'true');
}

function showPlayerLoading(mode, article, expectedSessionId = playbackSessionId, candidate = null) {
    if (expectedSessionId !== playbackSessionId) return;
    const loaderEl = document.getElementById('yt-player-loader');
    if (!loaderEl) return;

    clearPlayerLoaderTimers();

    const thumbEl = document.getElementById('yt-loader-thumb');
    const textEl = document.getElementById('yt-loader-text');
    const isInitial = mode !== 'buffering';

    if (isInitial) {
        loaderEl.classList.remove('is-buffering');
        loaderEl.classList.add('is-initial', 'is-active');
        loaderEl.setAttribute('aria-hidden', 'false');

        if (textEl) {
            textEl.textContent = 'Loading episode...';
        }

        const vid = candidate?.videoId || article?.videoId || '';
        const thumbUrl = vid
            ? `https://i.ytimg.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`
            : (article?.image || '');

        if (thumbEl) {
            const thumbToken = String(expectedSessionId);
            thumbEl.dataset.loaderSession = thumbToken;
            loaderEl.classList.remove('has-thumb');

            if (thumbUrl && (/^https?:\/\//i.test(thumbUrl) || thumbUrl.startsWith('images/') || thumbUrl.startsWith('./'))) {
                thumbEl.onload = () => {
                    if (thumbEl.dataset.loaderSession === thumbToken && playbackSessionId === expectedSessionId && loaderEl.classList.contains('is-initial')) {
                        loaderEl.classList.add('has-thumb');
                    }
                };
                thumbEl.onerror = () => {
                    loaderEl.classList.remove('has-thumb');
                };
                thumbEl.src = thumbUrl;
                if (thumbEl.complete && thumbEl.naturalWidth > 0) {
                    loaderEl.classList.add('has-thumb');
                }
            } else {
                thumbEl.removeAttribute('src');
            }
        }

        loaderSubMessageTimer = setTimeout(() => {
            loaderSubMessageTimer = null;
            if (playbackSessionId !== expectedSessionId) return;
            if (textEl && loaderEl.classList.contains('is-initial')) {
                textEl.textContent = 'Connecting to video stream...';
            }
        }, 2200);

        loaderAutoHideTimer = setTimeout(() => {
            loaderAutoHideTimer = null;
            hidePlayerLoading(expectedSessionId);
            if (playbackSessionId === expectedSessionId) {
                isMainPlayerLoading = false;
            }
        }, 6000);
    } else {
        loaderEl.classList.remove('is-initial', 'has-thumb');
        loaderEl.classList.add('is-buffering', 'is-active');
        loaderEl.setAttribute('aria-hidden', 'false');
        if (textEl) {
            textEl.textContent = '';
        }

        loaderAutoHideTimer = setTimeout(() => {
            loaderAutoHideTimer = null;
            hidePlayerLoading(expectedSessionId);
            if (playbackSessionId === expectedSessionId) {
                isMainPlayerLoading = false;
            }
        }, 5000);
    }
}

function handleMainPlayerBuffering(article) {
    if (loaderUnstartedGraceTimer) {
        clearTimeout(loaderUnstartedGraceTimer);
        loaderUnstartedGraceTimer = null;
    }
    const loaderEl = document.getElementById('yt-player-loader');
    if (!hasPlaybackStartedThisSession && loaderEl && loaderEl.classList.contains('is-active') && loaderEl.classList.contains('is-initial')) {
        return;
    }
    showPlayerLoading(
        hasPlaybackStartedThisSession ? 'buffering' : 'initial',
        article,
        playbackSessionId,
        currentActiveCandidate
    );
}

function scheduleUnstartedLoaderCheck(playerToken, expectedSessionId, delayMs = 650, attempt = 0) {
    if (loaderUnstartedGraceTimer) {
        clearTimeout(loaderUnstartedGraceTimer);
        loaderUnstartedGraceTimer = null;
    }
    loaderUnstartedGraceTimer = setTimeout(() => {
        loaderUnstartedGraceTimer = null;
        if (ytPlayerInstanceToken !== playerToken || playbackSessionId !== expectedSessionId || !currentModalArticle) {
            return;
        }
        try {
            const state = typeof ytPlayer?.getPlayerState === 'function' ? ytPlayer.getPlayerState() : -1;
            if (state === window.YT?.PlayerState?.BUFFERING && attempt < 4) {
                scheduleUnstartedLoaderCheck(playerToken, expectedSessionId, 450, attempt + 1);
                return;
            }
            if (state === window.YT?.PlayerState?.PLAYING) {
                hasPlaybackStartedThisSession = true;
            }
            hidePlayerLoading(expectedSessionId);
            isMainPlayerLoading = false;
        } catch (e) {
            hidePlayerLoading(expectedSessionId);
            isMainPlayerLoading = false;
        }
    }, delayMs);
}

function setModalWarningBanner(htmlMsg) {
    const modalWarning = document.getElementById('clean-modal-warning');
    if (!modalWarning) return;
    if (htmlMsg) {
        modalWarning.style.display = 'block';
        modalWarning.innerHTML = htmlMsg;
    } else {
        modalWarning.style.display = 'none';
        modalWarning.innerHTML = '';
    }
}

function getCurrentPlayerSeconds() {
    if (Date.now() < pendingManualSeek.until) {
        return Math.max(0, Math.floor(pendingManualSeek.sec || 0));
    }
    try {
        if (ytPlayer && typeof ytPlayer.getCurrentTime === 'function' && !isMainPlayerLoading) {
            const vd = typeof ytPlayer.getVideoData === 'function' ? ytPlayer.getVideoData() : null;
            const matchesCurrentVideo = !vd || !vd.video_id || !currentPlayingVideoId || vd.video_id === currentPlayingVideoId;
            if (matchesCurrentVideo) {
                const t = Math.floor(ytPlayer.getCurrentTime());
                if (t > 0) return t;
            }
        }
    } catch (e) {}
    return Math.max(0, Math.floor(currentResumeSeconds || 0));
}

function seekPlayerToSeconds(targetSeconds) {
    clearAutoplayCountdown();
    let seekSec = Math.max(0, Math.floor(Number(targetSeconds) || 0));
    const bounds = getSegmentBounds(currentModalArticle);
    if (bounds) {
        if (seekSec < bounds.start) {
            seekSec = bounds.start + seekSec;
        }
        if (seekSec > bounds.end) {
            seekSec = bounds.start;
        }
    }

    pendingManualSeek = { sec: seekSec, until: Date.now() + 2500 };
    currentResumeSeconds = seekSec;
    updateShareTimestampLabel();
    updateCommentInsertTimestampLabel();

    if (window.scrollY > 120) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    if (ytPlayer && typeof ytPlayer.seekTo === 'function') {
        if (mutedForWarmReuse) {
            mutedForWarmReuse = false;
            try { ytPlayer.unMute(); } catch (e) {}
        }
        try { ytPlayer.seekTo(seekSec, true); } catch (e) {}
        try {
            if (typeof ytPlayer.playVideo === 'function') ytPlayer.playVideo();
        } catch (e) {}
    } else if (pendingMainPlayerLoad) {
        pendingMainPlayerLoad.startSeconds = seekSec;
    } else {
        const directIframe = document.getElementById('clean-iframe');
        if (directIframe && directIframe.src && directIframe.src.includes('/embed/')) {
            try {
                const iframeUrl = new URL(directIframe.src);
                iframeUrl.searchParams.set('start', String(seekSec));
                iframeUrl.searchParams.set('autoplay', '1');
                directIframe.src = iframeUrl.toString();
            } catch (e) {}
        }
    }
}

function renderAllSourcesFailedFallback(article) {
    isMainPlayerLoading = false;
    pendingMainPlayerLoad = null;
    hidePlayerLoading();
    if (mainLoadingTimeout) {
        clearTimeout(mainLoadingTimeout);
        mainLoadingTimeout = null;
    }
    if (jsapiWatchdogTimer) {
        clearTimeout(jsapiWatchdogTimer);
        jsapiWatchdogTimer = null;
    }
    drainProbeQueues();

    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(article.videoId || '')}`;
    setModalWarningBanner(`<div style="display: flex; align-items: center; justify-content: center; gap: 15px; flex-wrap: wrap;">
        <span>⚠️ <strong>Disclaimer:</strong> This video cannot be played embedded directly.</span>
        <a href="${watchUrl}" target="_blank" rel="noopener noreferrer" style="padding: 6px 12px; background: #ef4444; color: white; border-radius: 6px; text-decoration: none; font-weight: bold; box-shadow: 0 2px 4px rgba(0,0,0,0.2); white-space: nowrap;">Watch on YouTube</a>
    </div>`);

    destroyMainPlayer();

    const stageEl = getPlayerStageElement();
    if (stageEl) {
        stageEl.innerHTML = '';
        const bgDiv = document.createElement('div');
        bgDiv.style.cssText = 'width: 100%; height: 100%; background-size: cover; background-position: center; position: relative; display: flex; align-items: center; justify-content: center;';
        if (/^https?:\/\//i.test(String(article.image || ''))) {
            bgDiv.style.backgroundImage = `url("${article.image}")`;
        }
        bgDiv.innerHTML = `
            <div style="background: rgba(0,0,0,0.5); position: absolute; top: 0; left: 0; width: 100%; height: 100%;"></div>
            <a href="${watchUrl}" target="_blank" rel="noopener noreferrer" style="z-index: 2; display: flex; flex-direction: column; align-items: center; text-decoration: none; transition: transform 0.2s;">
                <div style="width: 68px; height: 48px; background-color: #ef4444; border-radius: 14px; display: flex; justify-content: center; align-items: center; margin-bottom: 12px; box-shadow: 0 4px 15px rgba(239, 68, 68, 0.5);">
                    <svg viewBox="0 0 24 24" fill="white" style="width: 32px; height: 32px;"><path d="M8 5v14l11-7z"></path></svg>
                </div>
                <span style="color: white; font-weight: bold; font-size: 1.1rem; text-shadow: 0 2px 4px rgba(0,0,0,0.8);">Click to Watch on YouTube</span>
            </a>
        `;
        stageEl.appendChild(bgDiv);
    }

    try {
        verifiedVideos.add(article.id);
        updateCardElementStatus(article);
    } catch (e) {}
}

function renderDirectIframeFallback(viewport, chosenCandidate, resumeSeconds, article, activeSessionId = playbackSessionId) {
    const stageEl = getPlayerStageElement() || viewport;
    if (!stageEl) return;
    isMainPlayerLoading = Boolean(chosenCandidate);
    if (mainLoadingTimeout) {
        clearTimeout(mainLoadingTimeout);
        mainLoadingTimeout = null;
    }
    if (jsapiWatchdogTimer) {
        clearTimeout(jsapiWatchdogTimer);
        jsapiWatchdogTimer = null;
    }
    destroyMainPlayer();

    if (chosenCandidate) {
        const opts = buildLoadOptions(chosenCandidate, resumeSeconds, article);
        const sParam = opts.startSeconds > 0 ? `&start=${opts.startSeconds}` : '';
        const eParam = opts.endSeconds ? `&end=${opts.endSeconds}` : '';
        const originParam = window.location.protocol.startsWith('http')
            ? `&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`
            : '';
        pendingAttachIframeSessionId = originParam ? activeSessionId : null;
        stageEl.innerHTML = `<iframe id="clean-iframe" src="https://www.youtube-nocookie.com/embed/${opts.videoId}?autoplay=1&rel=0&controls=1&modestbranding=1&iv_load_policy=3&color=white&playsinline=1${originParam}${sParam}${eParam}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
        const cleanIframe = document.getElementById('clean-iframe');
        if (cleanIframe) {
            cleanIframe.addEventListener('load', () => {
                setTimeout(() => {
                    if (playbackSessionId !== activeSessionId || !currentModalArticle) return;
                    if (!ytPlayer) {
                        isMainPlayerLoading = false;
                        hidePlayerLoading(activeSessionId);
                    } else {
                        try {
                            const st = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() : -1;
                            if (st !== window.YT?.PlayerState?.BUFFERING) {
                                isMainPlayerLoading = false;
                                hidePlayerLoading(activeSessionId);
                            } else {
                                scheduleUnstartedLoaderCheck(ytPlayerInstanceToken, activeSessionId, 500, 0);
                            }
                        } catch (e) {
                            isMainPlayerLoading = false;
                            hidePlayerLoading(activeSessionId);
                        }
                    }
                }, 300);
            }, { once: true });
        }
        if (window.YT && window.YT.Player && pendingAttachIframeSessionId === activeSessionId) {
            handleYouTubeApiAvailable();
        }
    } else {
        pendingAttachIframeSessionId = null;
        stageEl.innerHTML = `<iframe id="clean-iframe" src="https://www.youtube-nocookie.com/embed?listType=search&list=Taarak+Mehta+Ka+Ooltah+Chashmah+Episode+${article.epNumber}&modestbranding=1&rel=0&iv_load_policy=3&color=white&playsinline=1" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
        const cleanIframe = document.getElementById('clean-iframe');
        if (cleanIframe) {
            cleanIframe.addEventListener('load', () => {
                setTimeout(() => hidePlayerLoading(activeSessionId), 350);
            }, { once: true });
        }
    }
}

function createMainPlayerEvents(playerToken) {
    return {
        onReady() {
            if (ytPlayerInstanceToken !== playerToken) return;
            if (jsapiWatchdogTimer) {
                clearTimeout(jsapiWatchdogTimer);
                jsapiWatchdogTimer = null;
            }
            isMainPlayerReady = true;
            if (!currentModalArticle) {
                try { ytPlayer.stopVideo(); } catch (e) {}
                return;
            }
            if (pendingMainPlayerLoad) {
                const queued = pendingMainPlayerLoad;
                pendingMainPlayerLoad = null;
                if (mutedForWarmReuse) {
                    mutedForWarmReuse = false;
                    try { ytPlayer.unMute(); } catch (e) {}
                }
                try {
                    ytPlayer.loadVideoById(queued);
                } catch (e) {
                    ytPlayer.loadVideoById(queued.videoId, queued.startSeconds);
                }
                try { ytPlayer.playVideo(); } catch (e) {}
            }
            try {
                const state = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() : -1;
                if (state === window.YT.PlayerState.PLAYING) {
                    isMainPlayerLoading = false;
                    hasPlaybackStartedThisSession = true;
                    hidePlayerLoading(playbackSessionId);
                    if (mainLoadingTimeout) {
                        clearTimeout(mainLoadingTimeout);
                        mainLoadingTimeout = null;
                    }
                    if (currentPlayingVideoId) {
                        setCheckerCache(currentPlayingVideoId, false);
                        updateCardElementStatus(currentModalArticle);
                    }
                    verifiedVideos.add(currentModalArticle.id);
                    scheduleAdjacentPrecheck(currentModalArticle, playbackSessionId);
                } else if (state === window.YT.PlayerState.CUED || state === window.YT.PlayerState.PAUSED) {
                    isMainPlayerLoading = false;
                    hidePlayerLoading(playbackSessionId);
                } else if (state === window.YT.PlayerState.BUFFERING) {
                    handleMainPlayerBuffering(currentModalArticle);
                    scheduleUnstartedLoaderCheck(playerToken, playbackSessionId, 750, 0);
                } else {
                    scheduleUnstartedLoaderCheck(playerToken, playbackSessionId, 500, 0);
                }
            } catch (e) {}
            updateMediaSession(currentModalArticle);
        },
        onError(event) {
            if (ytPlayerInstanceToken !== playerToken) return;
            if (jsapiWatchdogTimer) {
                clearTimeout(jsapiWatchdogTimer);
                jsapiWatchdogTimer = null;
            }
            const currentArt = currentModalArticle;
            if (!currentArt) return;

            try {
                const vd = typeof ytPlayer.getVideoData === 'function' ? ytPlayer.getVideoData() : null;
                if (vd && vd.video_id && currentPlayingVideoId && vd.video_id !== currentPlayingVideoId) {
                    return;
                }
            } catch (e) {}

            const errCode = event.data;
            if (errCode === 150 || errCode === 101 || errCode === 100 || errCode === 2 || errCode === 5) {
                const failedVideoId = currentPlayingVideoId || currentArt.videoId;
                const failedTier = currentActiveCandidate ? currentActiveCandidate.tier : 'main';

                if (failedVideoId) {
                    setCheckerCache(failedVideoId, true);
                    updateCardElementStatus(currentArt);
                    const knownGeoBlocked = isVideoBlockedInCountry(currentArt, failedVideoId, failedTier) || isBlockedInUserCountry(currentArt);
                    if (!knownGeoBlocked && (failedTier === 'main' || failedTier === 'backup') && !reportedDeadVideoIds.has(failedVideoId)) {
                        reportedDeadVideoIds.add(failedVideoId);
                        reportDeadLinkToCloud(currentArt.epNumber, failedVideoId).catch(() => {});
                    }
                }

                const nextCandidate = pickNextFallbackCandidate(currentCandidates, sessionTriedVideoIds, currentArt);
                if (nextCandidate) {
                    sessionTriedVideoIds.add(nextCandidate.videoId);
                    currentActiveCandidate = nextCandidate;
                    currentPlayingVideoId = nextCandidate.videoId;
                    syncWatchMetadataForCandidate(currentArt, nextCandidate);
                    showPlayerLoading(
                        hasPlaybackStartedThisSession ? 'buffering' : 'initial',
                        currentArt,
                        playbackSessionId,
                        nextCandidate
                    );

                    const nextOpts = buildLoadOptions(nextCandidate, currentResumeSeconds, currentArt);
                    if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
                        try {
                            ytPlayer.loadVideoById(nextOpts);
                        } catch (err) {
                            ytPlayer.loadVideoById(nextOpts.videoId, nextOpts.startSeconds);
                        }
                        try { ytPlayer.playVideo(); } catch (e) {}
                    }
                    return;
                }
            }

            renderAllSourcesFailedFallback(currentArt);
        },
        onStateChange(event) {
            if (ytPlayerInstanceToken !== playerToken) return;
            if (event.data !== -1 && jsapiWatchdogTimer) {
                clearTimeout(jsapiWatchdogTimer);
                jsapiWatchdogTimer = null;
            }
            const currentArt = currentModalArticle;
            if (!currentArt) {
                if (event.data === window.YT.PlayerState.PLAYING || event.data === window.YT.PlayerState.BUFFERING) {
                    try { ytPlayer.stopVideo(); } catch (e) {}
                }
                return;
            }

            if (event.data === window.YT.PlayerState.PLAYING) {
                isMainPlayerLoading = false;
                hasPlaybackStartedThisSession = true;
                hidePlayerLoading(playbackSessionId);
                if (mainLoadingTimeout) {
                    clearTimeout(mainLoadingTimeout);
                    mainLoadingTimeout = null;
                }
                let actualDurSecs = 0;
                try {
                    if (typeof ytPlayer.getDuration === 'function') {
                        actualDurSecs = Math.floor(Number(ytPlayer.getDuration()) || 0);
                    }
                } catch (e) {}
                if (currentPlayingVideoId) {
                    setCheckerCache(currentPlayingVideoId, false, actualDurSecs);
                    updateCardElementStatus(currentArt);
                }
                // If active video turns out to be a clip (<15m) while a full-length candidate is playable, upgrade live
                if (actualDurSecs > 0 && actualDurSecs < CLIP_DURATION_THRESHOLD_SECS) {
                    const refreshed = getEpisodeCandidates(currentArt);
                    const betterFull = refreshed.find((c) => !c.isClip && !c.isUnavailable && !sessionTriedVideoIds.has(c.videoId));
                    if (betterFull && betterFull.videoId !== currentPlayingVideoId) {
                        currentCandidates = refreshed;
                        currentActiveCandidate = betterFull;
                        currentPlayingVideoId = betterFull.videoId;
                        sessionTriedVideoIds.add(betterFull.videoId);
                        syncWatchMetadataForCandidate(currentArt, betterFull);
                        showPlayerLoading('buffering', currentArt, playbackSessionId, betterFull);
                        const nextOpts = buildLoadOptions(betterFull, currentResumeSeconds, currentArt);
                        try {
                            ytPlayer.loadVideoById(nextOpts);
                        } catch (err) {
                            ytPlayer.loadVideoById(nextOpts.videoId, nextOpts.startSeconds);
                        }
                        try { ytPlayer.playVideo(); } catch (e) {}
                        return;
                    }
                }
                syncWatchMetadataForCandidate(currentArt, currentActiveCandidate, actualDurSecs);
                verifiedVideos.add(currentArt.id);
                scheduleAdjacentPrecheck(currentArt, playbackSessionId);
                drainProbeQueues();

                currentActiveEpId = currentArt.id;
                if ('mediaSession' in navigator) {
                    try { navigator.mediaSession.playbackState = 'playing'; } catch (e) {}
                }
            } else if (event.data === window.YT.PlayerState.BUFFERING) {
                handleMainPlayerBuffering(currentArt);
            } else if (event.data === window.YT.PlayerState.CUED) {
                isMainPlayerLoading = false;
                hidePlayerLoading(playbackSessionId);
                if (mainLoadingTimeout) {
                    clearTimeout(mainLoadingTimeout);
                    mainLoadingTimeout = null;
                }
                drainProbeQueues();
            } else if (event.data === window.YT.PlayerState.PAUSED) {
                isMainPlayerLoading = false;
                hidePlayerLoading(playbackSessionId);
                drainProbeQueues();
                if ('mediaSession' in navigator) {
                    try { navigator.mediaSession.playbackState = 'paused'; } catch (e) {}
                }
            } else if (event.data === window.YT.PlayerState.ENDED) {
                hidePlayerLoading(playbackSessionId);
                let dur = 0;
                try {
                    dur = (ytPlayer && typeof ytPlayer.getDuration === 'function') ? ytPlayer.getDuration() : 0;
                } catch (e) {}
                if (isShortPlayback(currentActiveCandidate, currentArt, dur)) {
                    saveCompletedShort(currentArt.id);
                } else {
                    saveCompletedEpisode(currentArt.id);
                }
                flushWatchTracker();
                if (sleepTimerMode === 'episode') {
                    resetSleepTimer();
                    clearAutoplayCountdown();
                    showCustomToast('Sleep timer paused playback after episode.', 'success');
                } else if (localStorage.getItem('autoplayNext') !== 'false') {
                    startAutoplayCountdown(currentArt, playbackSessionId);
                }
            }
        }
    };
}

function handleYouTubeApiAvailable() {
    if (!(window.YT && window.YT.Player)) return;
    if (pendingAttachIframeSessionId && pendingAttachIframeSessionId === playbackSessionId && currentModalArticle && !ytPlayer) {
        const directIframe = document.getElementById('clean-iframe');
        if (directIframe) {
            pendingAttachIframeSessionId = null;
            const playerToken = ++ytPlayerInstanceToken;
            try {
                ytPlayer = new window.YT.Player('clean-iframe', {
                    host: 'https://www.youtube-nocookie.com',
                    events: createMainPlayerEvents(playerToken)
                });
                scheduleUnstartedLoaderCheck(playerToken, playbackSessionId, 650);
            } catch (e) {}
        }
    }
    drainProbeQueues();
}

function syncUrlWithEpisode(epNumberOrNull, usePushState = false) {
    if (!window.location.protocol.startsWith('http') || !window.history || typeof window.history.replaceState !== 'function') {
        return;
    }
    try {
        const url = new URL(window.location.href);
        url.searchParams.delete('t');
        if (epNumberOrNull) {
            url.searchParams.set('ep', String(epNumberOrNull));
        } else {
            url.searchParams.delete('ep');
        }
        const nextUrl = url.pathname + url.search + url.hash;
        if (epNumberOrNull && usePushState && typeof window.history.pushState === 'function') {
            window.history.pushState({ view: 'watch', ep: epNumberOrNull }, '', nextUrl);
        } else {
            window.history.replaceState({ view: epNumberOrNull ? 'watch' : 'feed' }, '', nextUrl);
        }
    } catch (e) {}
}

function getWatchRecommendationGroups(article) {
    const masterList = getMasterArticlesList();
    const upNext = [];
    const more = [];
    const inQueueMode = Boolean(activeQueue && Array.isArray(activeQueue.episodeIds) && activeQueue.episodeIds.length > 0);
    const seen = new Set([article.id]);
    if (inQueueMode) {
        activeQueue.episodeIds.forEach((epId) => {
            if (epId) seen.add(epId);
        });
    }
    const currentEp = Number(article.epNumber) || 0;

    if (!inQueueMode) {
        const upcomingAscending = masterList
            .filter((a) => Number(a.epNumber) > currentEp && !seen.has(a.id))
            .sort((a, b) => Number(a.epNumber) - Number(b.epNumber))
            .slice(0, 5);

        for (const nextEp of upcomingAscending) {
            upNext.push(nextEp);
            seen.add(nextEp.id);
        }
    }

    const pool = masterList.filter((a) => !seen.has(a.id));
    const sameCategory = pool.filter((a) => a.category === article.category);
    const sourcePool = sameCategory.length >= 8 ? sameCategory : pool;
    const stepSize = Math.max(1, Math.floor(sourcePool.length / 10));
    const offset = currentEp % stepSize;

    for (let i = offset; i < sourcePool.length && more.length < 10; i += stepSize) {
        const pick = sourcePool[i];
        if (pick && !seen.has(pick.id)) {
            more.push(pick);
            seen.add(pick.id);
        }
    }

    return { upNext, more };
}

function createRecommendationCardHTML(art, context) {
    const isWatched = context.completedSet.has(art.id);
    const savedSec = context.timestamps[art.id] || 0;
    const durInfo = getEffectiveDurationInfo(art);
    const epSecs = durInfo.secs || parseDurationSeconds(art.durationText, 1260);
    const progPct = savedSec > 0 ? Math.min(100, Math.round((savedSec / epSecs) * 100)) : 0;
    const recDurLabel = durInfo.isClip ? `${durInfo.timeText} (CLIP)` : (durInfo.timeText || '21:45');

    return `
        <button type="button" class="yt-rec-card" data-rec-ep-id="${escapeHTML(art.id)}">
            <div class="yt-rec-thumb-wrap">
                <img src="${escapeHTML(art.image)}" alt="${escapeHTML(art.title)}" loading="lazy" class="yt-rec-thumb">
                <span class="yt-rec-dur">${escapeHTML(recDurLabel)}</span>
                ${isWatched ? '<span class="yt-rec-watched-tag">✓ Watched</span>' : ''}
                ${progPct > 0 ? `<div class="yt-rec-prog-bar"><div class="yt-rec-prog-fill" style="width: ${progPct}%;"></div></div>` : ''}
            </div>
            <div class="yt-rec-info">
                <h4 class="yt-rec-card-title">${escapeHTML(art.title)}</h4>
                <span class="yt-rec-card-meta">EP ${art.epNumber} • ${escapeHTML(art.airDate || art.category || '')}</span>
            </div>
        </button>
    `;
}

function renderWatchRecommendations(article) {
    const listEl = document.getElementById('watch-recommendations-list');
    if (!listEl) return;
    attachImageFallbackHandler(listEl);

    const { upNext, more } = getWatchRecommendationGroups(article);
    const context = {
        completedSet: new Set(getCompletedWatchedList()),
        timestamps: getTimestamps()
    };

    let html = '';
    if (upNext.length > 0) {
        html += '<div class="yt-rec-section-label">Next Episodes</div>';
        html += upNext.map((art) => createRecommendationCardHTML(art, context)).join('');
    }
    if (more.length > 0) {
        html += '<div class="yt-rec-section-label">Recommended For You</div>';
        html += more.map((art) => createRecommendationCardHTML(art, context)).join('');
    }

    listEl.innerHTML = html || '<div class="tmkoc-comments-empty">More episodes coming soon!</div>';
}

function updateWatchSaveButton(articleId) {
    const saveBtn = document.getElementById('ep-save-btn');
    const saveLabel = document.getElementById('ep-save-label');
    if (!saveBtn) return;
    const saved = Boolean(articleId && isEpisodeSaved(articleId));
    saveBtn.classList.toggle('is-active', saved);
    saveBtn.setAttribute('aria-pressed', saved ? 'true' : 'false');
    saveBtn.title = saved ? 'Remove from Saved' : 'Save episode for later';
    if (saveLabel) saveLabel.textContent = saved ? 'Saved' : 'Save';
}

function updateWatchMomentButton(articleId) {
    const btn = document.getElementById('ep-moment-btn');
    const labelEl = document.getElementById('ep-moment-label');
    if (!btn) return;
    const count = articleId ? getMomentsForEpisode(articleId).length : 0;
    btn.classList.toggle('is-active', count > 0);
    if (labelEl) {
        labelEl.textContent = count > 0 ? `Moments (${count})` : 'Moment';
    }
}

function closeMomentModal() {
    const modal = document.getElementById('moment-modal');
    if (!modal) return;
    modal.classList.remove('is-active');
    modal.setAttribute('aria-hidden', 'true');
    pendingMomentCapture = null;
    setTimeout(() => {
        if (!modal.classList.contains('is-active')) {
            modal.style.display = 'none';
        }
    }, 180);
}

function openMomentModal() {
    if (!currentModalArticle) return;
    const modal = document.getElementById('moment-modal');
    const subEl = document.getElementById('moment-modal-sub');
    const noteInput = document.getElementById('moment-note-input');
    const charsEl = document.getElementById('moment-note-chars');
    if (!modal) return;

    const secs = getCurrentPlayerSeconds();
    pendingMomentCapture = {
        articleId: currentModalArticle.id,
        epNumber: currentModalArticle.epNumber,
        seconds: secs
    };

    if (subEl) {
        subEl.textContent = `EP ${currentModalArticle.epNumber} • ${formatTimestampShort(secs)}`;
    }
    if (noteInput) noteInput.value = '';
    if (charsEl) charsEl.textContent = '0 / 120';

    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.classList.add('is-active');
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => noteInput?.focus(), 40);
}

function bindMomentModal() {
    const modal = document.getElementById('moment-modal');
    if (!modal || modal.dataset.bound) return;
    modal.dataset.bound = 'true';

    const noteInput = document.getElementById('moment-note-input');
    const charsEl = document.getElementById('moment-note-chars');
    const form = document.getElementById('moment-form');

    document.getElementById('moment-modal-close-btn')?.addEventListener('click', closeMomentModal);
    document.getElementById('moment-cancel-btn')?.addEventListener('click', closeMomentModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeMomentModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('is-active')) {
            closeMomentModal();
        }
    });

    noteInput?.addEventListener('input', () => {
        if (charsEl) charsEl.textContent = `${noteInput.value.length} / 120`;
    });

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!pendingMomentCapture) return;
        const { articleId, seconds } = pendingMomentCapture;
        const created = saveMoment(articleId, seconds, noteInput?.value || '');
        closeMomentModal();
        if (created) {
            if (currentModalArticle) {
                updateWatchMomentButton(currentModalArticle.id);
            }
            showCustomToast(`Bookmarked moment at ${created.timeLabel}!`, 'success');
        }
    });
}

function setSleepMenuOpen(open) {
    const menu = document.getElementById('sleep-timer-menu');
    const btn = document.getElementById('ep-sleep-btn');
    if (menu) menu.style.display = open ? 'flex' : 'none';
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function updateSleepTimerUI() {
    const btn = document.getElementById('ep-sleep-btn');
    const labelEl = document.getElementById('ep-sleep-label');
    if (btn) {
        btn.classList.toggle('is-active', sleepTimerMode !== 'off');
    }
    if (labelEl) {
        if (sleepTimerMode === 'off') {
            labelEl.textContent = 'Sleep Timer';
        } else if (sleepTimerMode === 'episode') {
            labelEl.textContent = 'End of Ep';
        } else {
            const secsLeft = Math.max(0, Math.ceil((sleepTimerDeadline - Date.now()) / 1000));
            labelEl.textContent = formatTimestampShort(secsLeft);
        }
    }
    document.querySelectorAll('#sleep-timer-menu [data-sleep-mode]').forEach((opt) => {
        const isCurrent = opt.dataset.sleepMode === sleepTimerMode;
        opt.classList.toggle('active', isCurrent);
        opt.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
    });
}

function resetSleepTimer() {
    if (sleepTimerInterval) {
        clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
    }
    sleepTimerMode = 'off';
    sleepTimerDeadline = 0;
    updateSleepTimerUI();
}

function setSleepTimer(mode) {
    if (sleepTimerInterval) {
        clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
    }
    sleepTimerMode = mode || 'off';
    sleepTimerDeadline = 0;
    setSleepMenuOpen(false);

    if (sleepTimerMode === 'off') {
        updateSleepTimerUI();
        showCustomToast('Sleep timer turned off.', 'success');
        return;
    }

    if (sleepTimerMode === 'episode') {
        updateSleepTimerUI();
        showCustomToast('Sleep timer set: pause after this episode.', 'success');
        return;
    }

    const mins = parseInt(sleepTimerMode, 10) || 30;
    sleepTimerDeadline = Date.now() + mins * 60 * 1000;
    updateSleepTimerUI();
    showCustomToast(`Sleep timer set for ${mins} minutes.`, 'success');

    sleepTimerInterval = setInterval(() => {
        if (sleepTimerMode !== '30' && sleepTimerMode !== '60') {
            resetSleepTimer();
            return;
        }
        const remaining = sleepTimerDeadline - Date.now();
        if (remaining <= 0) {
            resetSleepTimer();
            clearAutoplayCountdown();
            try { ytPlayer?.pauseVideo?.(); } catch (e) {}
            showCustomToast('Sleep timer finished — playback paused.', 'success');
            return;
        }
        updateSleepTimerUI();
    }, 1000);
}

function applyTheatreModeState(enabled) {
    const watchView = document.getElementById('watch-view');
    const btn = document.getElementById('ep-theatre-btn');
    const isOn = Boolean(enabled);
    if (watchView) watchView.classList.toggle('is-theatre', isOn);
    if (btn) {
        btn.classList.toggle('is-active', isOn);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    }
}

function toggleTheatreMode() {
    const watchView = document.getElementById('watch-view');
    const next = !(watchView && watchView.classList.contains('is-theatre'));
    try {
        localStorage.setItem(STORAGE_THEATRE_MODE, next ? 'true' : 'false');
    } catch (e) {}
    applyTheatreModeState(next);
}

function toggleWatchFullscreen() {
    try {
        if (document.fullscreenElement) {
            document.exitFullscreen?.().catch?.(() => {});
            return;
        }
        const viewport = document.querySelector('.tmkoc-video-viewport');
        viewport?.requestFullscreen?.().catch?.(() => {});
    } catch (e) {}
}

function bindWatchKeyboardShortcuts() {
    if (shortcutsBound) return;
    shortcutsBound = true;
    document.addEventListener('keydown', (e) => {
        if (!isWatchViewOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || document.activeElement?.isContentEditable) {
            return;
        }
        if (document.querySelector('.is-active[role="dialog"], .name-prompt-backdrop.is-active, .yt-share-backdrop.is-active, .confirm-modal-backdrop.is-active')) {
            return;
        }

        const key = String(e.key || '').toLowerCase();
        if (key === 'n') {
            e.preventDefault();
            window.navCleanEp?.(1);
        } else if (key === 'p') {
            e.preventDefault();
            window.navCleanEp?.(-1);
        } else if (key === 's') {
            e.preventDefault();
            document.getElementById('ep-save-btn')?.click();
        } else if (key === 't') {
            e.preventDefault();
            toggleTheatreMode();
        } else if (key === 'f') {
            e.preventDefault();
            toggleWatchFullscreen();
        }
    });
}

function bindWatchViewControls() {
    const watchView = document.getElementById('watch-view');
    if (!watchView || watchView.dataset.watchBound) return;
    watchView.dataset.watchBound = 'true';

    bindMomentModal();
    bindWatchKeyboardShortcuts();

    document.getElementById('watch-back-btn')?.addEventListener('click', () => {
        window.closeCleanPlayer();
    });

    document.getElementById('ep-save-btn')?.addEventListener('click', () => {
        if (!currentModalArticle) return;
        toggleSaveEpisode(currentModalArticle.id);
        updateWatchSaveButton(currentModalArticle.id);
        refreshAllSavedButtons();
        const saveBtn = document.getElementById('ep-save-btn');
        if (saveBtn) {
            saveBtn.classList.remove('is-popping');
            void saveBtn.offsetWidth;
            saveBtn.classList.add('is-popping');
            setTimeout(() => saveBtn.classList.remove('is-popping'), 280);
        }
    });

    document.getElementById('ep-playlist-btn')?.addEventListener('click', () => {
        if (!currentModalArticle) return;
        openSaveToPlaylistModal(currentModalArticle.id);
    });

    document.getElementById('ep-moment-btn')?.addEventListener('click', () => {
        openMomentModal();
    });

    document.getElementById('ep-sleep-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = document.getElementById('sleep-timer-menu');
        const isOpen = menu && menu.style.display !== 'none';
        setSleepMenuOpen(!isOpen);
    });

    document.getElementById('sleep-timer-menu')?.addEventListener('click', (e) => {
        const opt = e.target.closest('[data-sleep-mode]');
        if (!opt) return;
        setSleepTimer(opt.dataset.sleepMode);
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.yt-sleep-wrap')) {
            setSleepMenuOpen(false);
        }
    });

    document.getElementById('ep-theatre-btn')?.addEventListener('click', () => {
        toggleTheatreMode();
    });

    document.getElementById('watch-queue-panel')?.addEventListener('click', (e) => {
        if (e.target.closest('#watch-queue-exit-btn')) {
            activeQueue = null;
            renderWatchQueuePanel(currentModalArticle);
            if (currentModalArticle) {
                updateAdjacentNavButtons(currentModalArticle);
                renderWatchRecommendations(currentModalArticle);
            }
            return;
        }
        const itemBtn = e.target.closest('.yt-queue-item[data-queue-idx]');
        if (itemBtn && activeQueue) {
            const idx = parseInt(itemBtn.dataset.queueIdx, 10);
            const targetId = activeQueue.episodeIds[idx];
            const targetArt = targetId ? getArticleById(targetId) : null;
            if (targetArt) {
                openCleanPlayer(targetArt, { keepQueue: true, queueIndex: idx });
            }
        }
    });

    if (!playlistsListenerBound) {
        playlistsListenerBound = true;
        window.addEventListener('tmkoc:playlists-updated', syncActiveQueueFromStorage);
        window.addEventListener('tmkoc:library-updated', () => {
            if (currentModalArticle && isWatchViewOpen()) {
                updateWatchSaveButton(currentModalArticle.id);
                updateWatchMomentButton(currentModalArticle.id);
            }
        });
    }

    initReactions({ getCurrentArticle: () => currentModalArticle });
    initShare({
        getCurrentArticle: () => currentModalArticle,
        getCurrentSeconds: getCurrentPlayerSeconds
    });
    initComments({
        getCurrentArticle: () => currentModalArticle,
        getCurrentSeconds: getCurrentPlayerSeconds,
        seekToSeconds: seekPlayerToSeconds,
        onAvatarSelected: selectAndPersistAvatar
    });

    document.getElementById('watch-desc-toggle')?.addEventListener('click', () => {
        const descEl = document.getElementById('clean-description');
        const toggleBtn = document.getElementById('watch-desc-toggle');
        if (!descEl || !toggleBtn) return;
        const shouldCollapse = !descEl.classList.contains('is-collapsed');
        descEl.classList.toggle('is-collapsed', shouldCollapse);
        toggleBtn.textContent = shouldCollapse ? '...more' : 'Show less';
        toggleBtn.setAttribute('aria-expanded', shouldCollapse ? 'false' : 'true');
    });

    document.getElementById('watch-recommendations-list')?.addEventListener('click', (e) => {
        const recCard = e.target.closest('.yt-rec-card');
        if (recCard && recCard.dataset.recEpId) {
            window.playEpisode(recCard.dataset.recEpId);
        }
    });
}

export function openCleanPlayer(article, options = {}) {
    clearAutoplayCountdown();
    stopActiveWatchTracker();
    initialProbeUnlockTime = Math.max(initialProbeUnlockTime, Date.now() + 5000);
    stopAllProbeWorkers();
    playbackSessionId += 1;
    const activeSessionId = playbackSessionId;

    if (options.queue) {
        activeQueue = normalizeQueueSpec(options.queue);
    } else if (options.keepQueue && activeQueue) {
        const nextIdx = Number.isFinite(Number(options.queueIndex))
            ? Number(options.queueIndex)
            : activeQueue.episodeIds.indexOf(article.id);
        activeQueue.index = nextIdx >= 0 ? nextIdx : 0;
    } else {
        activeQueue = null;
    }

    const wasWatchOpen = isWatchViewOpen();
    if (!wasWatchOpen) {
        savedFeedScrollY = window.scrollY || 0;
        returnViewAfterClose = options.returnView || activeQueue?.returnView || 'episodes-view';
    } else if (options.returnView) {
        returnViewAfterClose = options.returnView;
    }

    currentModalArticle = article;
    currentModalEpNum = article.epNumber;
    localStorage.setItem(STORAGE_LAST_OPENED, article.id);

    const initialTimestamps = getTimestamps();
    const initialSec = initialTimestamps[article.id] || 0;
    logActivity('watch', `Episode ${article.epNumber}`, initialSec);
    recordWatchHistory(article.id, { durationSecs: initialSec, touchTimestamp: true });
    try { window.dispatchEvent(new CustomEvent('tmkoc:watch-opened', { detail: { id: article.id } })); } catch (e) {}

    ensureBackgroundAudioKeepAlive();
    bindWatchViewControls();

    let savedTheatre = false;
    try {
        savedTheatre = localStorage.getItem(STORAGE_THEATRE_MODE) === 'true';
    } catch (e) {}
    applyTheatreModeState(savedTheatre);
    setSleepMenuOpen(false);
    updateSleepTimerUI();

    const episodesView = document.getElementById('episodes-view');
    const dashboardView = document.getElementById('fan-dashboard-view');
    const profileView = document.getElementById('profile-view');
    const historyView = document.getElementById('history-view');
    const playlistsView = document.getElementById('playlists-view');
    const savedView = document.getElementById('saved-view');
    const likedView = document.getElementById('liked-view');
    const momentsView = document.getElementById('moments-view');
    const watchView = document.getElementById('watch-view');
    [episodesView, dashboardView, profileView, historyView, playlistsView, savedView, likedView, momentsView].forEach((el) => {
        if (el) el.style.display = 'none';
    });
    if (watchView) watchView.style.display = 'block';
    document.body.classList.add('is-watch-open');
    document.body.classList.remove('watch-sidebar-open');
    const sb = document.getElementById('yt-sidebar');
    const sbBackdrop = document.getElementById('yt-sidebar-backdrop');
    if (sb) sb.classList.remove('is-drawer-open');
    if (sbBackdrop) sbBackdrop.classList.remove('is-active');
    if (window.syncSidebarToggleAria) window.syncSidebarToggleAria();
    document.body.style.overflow = 'auto';

    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));

    document.title = `EP ${article.epNumber}: ${article.title} - Daily Dose of TMKOC`;
    const cleanWatchTitle = String(article.title || '').trim();
    document.getElementById('clean-title').textContent = /^EP\s*\d+/i.test(cleanWatchTitle)
        ? cleanWatchTitle
        : `EP ${article.epNumber} - ${cleanWatchTitle}`;
    document.getElementById('clean-badge').textContent = `EP ${article.epNumber}`;

    const channelSubEl = document.getElementById('watch-channel-sub');
    if (channelSubEl) {
        channelSubEl.textContent = `${article.source || 'SONY SAB'} • ${article.airDate || 'Gokuldham Archive'}`;
    }

    resetShareModalState();
    updateWatchSaveButton(article.id);
    updateWatchPlaylistButton(article.id);
    updateWatchMomentButton(article.id);
    collapseCommentComposer(true);
    clearCommentError();
    updateComposerIdentity();
    updateCommentSubmitButtonState();

    const descMetaEl = document.getElementById('watch-description-meta');
    if (descMetaEl) {
        descMetaEl.textContent = `Episode ${article.epNumber}  •  ${article.category}  •  ${article.durationText || '21:45'}${article.airDate ? `  •  Aired ${article.airDate}` : ''}`;
    }

    const descEl = document.getElementById('clean-description');
    const descToggleBtn = document.getElementById('watch-desc-toggle');
    if (descEl) {
        descEl.textContent = article.description || '';
        descEl.style.display = article.description ? '' : 'none';
        descEl.classList.add('is-collapsed');
    }
    if (descToggleBtn) {
        descToggleBtn.textContent = '...more';
        descToggleBtn.setAttribute('aria-expanded', 'false');
        if (!article.description || !article.description.trim()) {
            descToggleBtn.style.display = 'none';
        } else {
            const updateDescToggleVisibility = () => {
                if (!descEl || !currentModalArticle || currentModalArticle.id !== article.id) return;
                const overflows = descEl.scrollHeight > descEl.clientHeight + 2;
                descToggleBtn.style.display = overflows ? 'inline-block' : 'none';
            };
            updateDescToggleVisibility();
            requestAnimationFrame(updateDescToggleVisibility);
        }
    }

    const autoplayToggle = document.getElementById('autoplay-toggle');
    if (autoplayToggle) {
        autoplayToggle.checked = localStorage.getItem('autoplayNext') !== 'false';
    }

    const timestamps = getTimestamps();
    const hasStartOverride = options?.startSecondsOverride !== undefined && options?.startSecondsOverride !== null;
    const overrideSecs = hasStartOverride ? Math.max(0, Math.floor(Number(options.startSecondsOverride) || 0)) : 0;
    let resumeSeconds = hasStartOverride ? overrideSecs : (timestamps[article.id] || 0);

    const candidates = getEpisodeCandidates(article);
    const chosenCandidate = getBestStartCandidate(candidates, article);
    syncWatchMetadataForCandidate(article, chosenCandidate);

    const completedShorts = getCompletedShortsList();
    const completedFull = getCompletedWatchedList();
    const bounds = getSegmentBounds(article);
    const startBase = bounds ? bounds.start : 0;
    const isChoosingFull = !chosenCandidate || !isShortPlayback(chosenCandidate, article);
    const effectiveDurInfo = getEffectiveDurationInfo(article);
    const effectiveClipSecs = !isChoosingFull ? (effectiveDurInfo.secs || 600) : 0;
    const epDurSecs = bounds
        ? bounds.duration
        : (effectiveClipSecs > 0
            ? effectiveClipSecs
            : (chosenCandidate?.durationSeconds > 0 ? chosenCandidate.durationSeconds : parseDurationSeconds(article.durationText, 1260)));
    const endLimit = bounds ? bounds.end : epDurSecs;

    if (!hasStartOverride && completedShorts.includes(article.id) && !completedFull.includes(article.id) && isChoosingFull && epDurSecs >= 300 && resumeSeconds <= 720) {
        resumeSeconds = startBase;
    }

    // Avoid starting an episode with <=20s remaining (or completed episodes on autoplay) so it won't end & auto-skip in 1s
    const nearEndWindow = Math.min(20, Math.max(2, Math.floor(epDurSecs * 0.15)));
    const remainingFromResume = endLimit - resumeSeconds;
    const isNearEnd = epDurSecs > 0 && remainingFromResume <= nearEndWindow;
    const isCompletedAutoplayRestart = Boolean(options.fromAutoplay) && (isChoosingFull ? completedFull.includes(article.id) : completedShorts.includes(article.id));
    if (!hasStartOverride && (isNearEnd || isCompletedAutoplayRestart)) {
        resumeSeconds = startBase;
    }

    if (bounds) {
        if (resumeSeconds < bounds.start) resumeSeconds = bounds.start;
        if (resumeSeconds > bounds.end) resumeSeconds = bounds.start;
    }

    currentActiveEpId = article.id;
    pendingManualSeek = { sec: 0, until: 0 };
    currentResumeSeconds = resumeSeconds;
    currentCandidates = candidates;
    currentActiveCandidate = chosenCandidate;
    currentPlayingVideoId = chosenCandidate ? chosenCandidate.videoId : '';
    sessionTriedVideoIds = new Set(chosenCandidate ? [chosenCandidate.videoId] : []);
    pendingAttachIframeSessionId = null;
    hasPlaybackStartedThisSession = false;
    isMainPlayerLoading = Boolean(chosenCandidate);
    showPlayerLoading('initial', article, activeSessionId, chosenCandidate);

    const shouldPushHistory = !wasWatchOpen && !options.fromPopState && !window.location.search.includes('ep=');
    syncUrlWithEpisode(article.epNumber, shouldPushHistory);
    updateShareTimestampLabel();
    updateCommentInsertTimestampLabel();
    updateAdjacentNavButtons(article);
    loadEpisodeReactions(article.id);
    loadEpisodeComments(article.id, true);
    renderWatchQueuePanel(article);
    renderWatchRecommendations(article);

    window.scrollTo({ top: 0, behavior: 'auto' });

    if (mainLoadingTimeout) clearTimeout(mainLoadingTimeout);
    mainLoadingTimeout = setTimeout(() => {
        if (playbackSessionId === activeSessionId) {
            isMainPlayerLoading = false;
        }
    }, 5500);

    if (jsapiWatchdogTimer) {
        clearTimeout(jsapiWatchdogTimer);
        jsapiWatchdogTimer = null;
    }
    if (adjPrecheckTimer) {
        clearTimeout(adjPrecheckTimer);
        adjPrecheckTimer = null;
    }

    setModalWarningBanner(getWarningBannerForCandidate(chosenCandidate, article));

    if (watchView && watchView.style.display === 'none') {
        watchView.style.display = 'block';
    }
    document.body.style.overflow = 'auto';

    const stageEl = getPlayerStageElement();

    if (window.YT && window.YT.Player) {
        const iframeEl = getCleanIframeElement();
        const hasLiveIframe = Boolean(
            !lastPlayerHadEndTime &&
            !article.endTime &&
            ytPlayer &&
            iframeEl &&
            iframeEl.tagName === 'IFRAME' &&
            (iframeEl.isConnected || (document.body && document.body.contains(iframeEl)))
        );

        if (hasLiveIframe && chosenCandidate) {
            const loadOpts = buildLoadOptions(chosenCandidate, resumeSeconds, article);
            if (isMainPlayerReady && typeof ytPlayer.loadVideoById === 'function') {
                if (mutedForWarmReuse) {
                    mutedForWarmReuse = false;
                    try { ytPlayer.unMute(); } catch (e) {}
                }
                try {
                    ytPlayer.loadVideoById(loadOpts);
                } catch (err) {
                    ytPlayer.loadVideoById(loadOpts.videoId, loadOpts.startSeconds);
                }
                try { ytPlayer.playVideo(); } catch (e) {}
                scheduleUnstartedLoaderCheck(ytPlayerInstanceToken, activeSessionId);
            } else {
                pendingMainPlayerLoad = loadOpts;
            }

            currentActiveEpId = article.id;
            updateMediaSession(article);
            startActiveWatchTracker(article.id);
            return;
        }

        destroyMainPlayer();
        stageEl.innerHTML = '<div id="clean-iframe-container" style="position:relative; z-index:1; width:100%; height:100%;"></div>';

        if (chosenCandidate) {
            const initialOpts = buildLoadOptions(chosenCandidate, resumeSeconds, article);
            lastPlayerHadEndTime = Boolean(initialOpts.endSeconds);
            const pVars = {
                autoplay: 1,
                rel: 0,
                controls: 1,
                start: initialOpts.startSeconds,
                modestbranding: 1,
                iv_load_policy: 3,
                color: 'white',
                playsinline: 1
            };
            if (window.location.protocol.startsWith('http')) {
                pVars.origin = window.location.origin;
            }
            if (initialOpts.endSeconds) pVars.end = initialOpts.endSeconds;

            jsapiWatchdogTimer = setTimeout(() => {
                jsapiWatchdogTimer = null;
                if (playbackSessionId !== activeSessionId || !currentModalArticle || isMainPlayerReady) return;
                const existingIframe = stageEl ? stageEl.querySelector('iframe') : null;
                if (!existingIframe) {
                    renderDirectIframeFallback(stageEl, chosenCandidate, resumeSeconds, article, activeSessionId);
                }
            }, 1800);

            const playerToken = ytPlayerInstanceToken;
            ytPlayer = new window.YT.Player('clean-iframe-container', {
                host: 'https://www.youtube-nocookie.com',
                videoId: initialOpts.videoId,
                playerVars: pVars,
                events: createMainPlayerEvents(playerToken)
            });
            updateMediaSession(article);
        } else {
            isMainPlayerLoading = false;
            stageEl.innerHTML = `<iframe id="clean-iframe" src="https://www.youtube-nocookie.com/embed?listType=search&list=Taarak+Mehta+Ka+Ooltah+Chashmah+Episode+${article.epNumber}&modestbranding=1&rel=0&iv_load_policy=3&color=white&playsinline=1" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
            const searchIframe = document.getElementById('clean-iframe');
            if (searchIframe) {
                searchIframe.addEventListener('load', () => {
                    setTimeout(() => hidePlayerLoading(activeSessionId), 350);
                }, { once: true });
            }
        }
    } else {
        renderDirectIframeFallback(stageEl, chosenCandidate, resumeSeconds, article, activeSessionId);
    }

    startActiveWatchTracker(article.id);
}

export function playEpisodeByParam(epParam, startSeconds = 0) {
    const article = resolveArticleByParam(epParam);
    if (!article) return false;
    const cleanSecs = Math.max(0, Math.floor(Number(startSeconds) || 0));
    openCleanPlayer(article, cleanSecs > 0 ? { startSecondsOverride: cleanSecs } : {});
    return true;
}

window.openCleanPlayer = openCleanPlayer;

window.playEpisode = function(id, options = {}) {
    const article = getArticleById(id);
    if (article) {
        openCleanPlayer(article, options);
    }
};

window.closeCleanPlayer = function(closeOptions = {}) {
    clearAutoplayCountdown();
    const wasOpen = isWatchViewOpen();
    if (!wasOpen && !currentModalArticle) {
        return;
    }

    playbackSessionId += 1;
    hasPlaybackStartedThisSession = false;
    isMainPlayerLoading = false;
    pendingMainPlayerLoad = null;
    pendingAttachIframeSessionId = null;
    hidePlayerLoading();
    if (mainLoadingTimeout) {
        clearTimeout(mainLoadingTimeout);
        mainLoadingTimeout = null;
    }
    if (jsapiWatchdogTimer) {
        clearTimeout(jsapiWatchdogTimer);
        jsapiWatchdogTimer = null;
    }
    if (adjPrecheckTimer) {
        clearTimeout(adjPrecheckTimer);
        adjPrecheckTimer = null;
    }

    resetShareModalState();
    closeMomentModal();
    setSleepMenuOpen(false);
    resetSleepTimer();
    const watchView = document.getElementById('watch-view');
    if (watchView) watchView.style.display = 'none';
    document.body.classList.remove('is-watch-open', 'watch-sidebar-open');
    if (window.syncSidebarToggleAria) window.syncSidebarToggleAria();

    const targetReturnView = returnViewAfterClose;
    returnViewAfterClose = 'episodes-view';

    if (!closeOptions.skipScrollRestore) {
        const subViews = [
            'history-view',
            'playlists-view',
            'saved-view',
            'liked-view',
            'moments-view',
            'fan-dashboard-view',
            'profile-view'
        ];
        const isReturningSubView = subViews.includes(targetReturnView) && Boolean(document.getElementById(targetReturnView));
        const activeViewId = isReturningSubView ? targetReturnView : 'episodes-view';

        ['episodes-view', ...subViews].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.style.display = id === activeViewId ? 'block' : 'none';
        });

        document.querySelectorAll('.chip, .yt-side-item').forEach((c) => c.classList.remove('active'));
        if (isReturningSubView) {
            const navBtn = document.querySelector(`[data-nav-view="${activeViewId}"]`);
            if (navBtn) navBtn.classList.add('active');
            if (activeViewId === 'profile-view' || activeViewId === 'fan-dashboard-view' || activeViewId === 'playlists-view' || activeViewId === 'saved-view' || activeViewId === 'liked-view' || activeViewId === 'moments-view') {
                updateFanDashboard();
            }
        } else {
            const savedCategory = sessionStorage.getItem('currentCategory') || 'all';
            document.querySelectorAll('.filters .chip').forEach((c) => {
                c.classList.toggle('active', c.getAttribute('data-category') === savedCategory);
            });
        }
        window.scrollTo({ top: savedFeedScrollY || 0, behavior: 'auto' });
    }

    stopActiveWatchTracker();
    const iframeEl = getCleanIframeElement();
    if (ytPlayer && iframeEl && iframeEl.tagName === 'IFRAME' && isMainPlayerReady && !lastPlayerHadEndTime) {
        try {
            if (typeof ytPlayer.isMuted === 'function' && !ytPlayer.isMuted()) {
                mutedForWarmReuse = true;
                ytPlayer.mute();
            } else if (typeof ytPlayer.isMuted !== 'function') {
                mutedForWarmReuse = true;
                ytPlayer.mute();
            }
        } catch (e) {}
        try { ytPlayer.pauseVideo(); } catch (e) {}
        try { ytPlayer.stopVideo(); } catch (e) {}
    } else {
        destroyMainPlayer();
        const iframe = document.getElementById('clean-iframe');
        if (iframe) iframe.src = '';
    }

    document.title = DEFAULT_PAGE_TITLE;
    document.body.style.overflow = 'auto';
    stopBackgroundAudioKeepAlive();
    syncUrlWithEpisode(null, false);
    resetPendingCommentsOnClose();
    try { window.dispatchEvent(new CustomEvent('tmkoc:history-updated')); } catch (e) {}
    currentModalArticle = null;
    currentModalEpNum = null;
    currentActiveEpId = null;
    activeQueue = null;
    renderWatchQueuePanel(null);
    pendingManualSeek = { sec: 0, until: 0 };
    currentCandidates = [];
    currentActiveCandidate = null;
    currentPlayingVideoId = '';
    sessionTriedVideoIds = new Set();

    if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
    }
    updateFanDashboard();
    initialProbeUnlockTime = Math.max(initialProbeUnlockTime, Date.now() + 800);
    drainProbeQueues();
};

window.toggleAutoplay = function(checked) {
    localStorage.setItem('autoplayNext', checked);
    if (!checked) {
        clearAutoplayCountdown();
    }
};

window.playQueue = function(spec) {
    const normalized = normalizeQueueSpec(spec);
    if (!normalized) return false;
    const firstArt = getArticleById(normalized.episodeIds[normalized.index]);
    if (!firstArt) return false;
    openCleanPlayer(firstArt, {
        queue: normalized,
        returnView: normalized.returnView
    });
    return true;
};

window.navCleanEp = function(dir) {
    if (!currentModalArticle) return;
    const neighbors = getQueueNeighbors(currentModalArticle);
    const targetArticle = dir < 0 ? neighbors.prevArticle : neighbors.nextArticle;
    const nextQueueIdx = dir < 0 ? neighbors.prevIdx : neighbors.nextIdx;
    if (targetArticle) {
        openCleanPlayer(
            targetArticle,
            activeQueue ? { keepQueue: true, queueIndex: nextQueueIdx } : {}
        );
    }
};

export function initPlayer() {
    registerProfileWatchChecker(isWatchViewOpen);
    initIntersectionObserver();

    registerFeedHooks({
        onCardObserve(cardElem) {
            if (checkObserver) checkObserver.observe(cardElem);
        },
        onCardPointerDown() {
            initialProbeUnlockTime = Math.max(initialProbeUnlockTime, Date.now() + 2500);
            stopAllProbeWorkers();
        },
        onCardHover() {
            // Avoid spawning hidden background probe iframes right as user aims to click
        },
        onClearPendingQueue: clearLowPriorityQueue
    });

    window.addEventListener('tmkoc:region-updated', () => {
        verifiedVideos.clear();
        if (!currentModalArticle || !isWatchViewOpen()) return;
        const art = currentModalArticle;
        const refreshedCandidates = getEpisodeCandidates(art);
        currentCandidates = refreshedCandidates;
        renderWatchQueuePanel(art);
        renderWatchRecommendations(art);

        const bestNow = getBestStartCandidate(refreshedCandidates, art);
        if (!bestNow || !bestNow.videoId || bestNow.videoId === currentPlayingVideoId) {
            syncWatchMetadataForCandidate(art, currentActiveCandidate);
            return;
        }

        const wasClip = Boolean(currentActiveCandidate && isShortPlayback(currentActiveCandidate, art));
        const wasBlocked = Boolean(
            currentActiveCandidate &&
            isVideoBlockedInCountry(art, currentActiveCandidate.videoId, currentActiveCandidate.tier)
        );
        if ((wasClip && !bestNow.isClip) || wasBlocked) {
            const resumeSecs = getCurrentPlayerSeconds();
            currentActiveCandidate = bestNow;
            currentPlayingVideoId = bestNow.videoId;
            sessionTriedVideoIds = new Set([bestNow.videoId]);
            syncWatchMetadataForCandidate(art, bestNow);
            showPlayerLoading(
                hasPlaybackStartedThisSession ? 'buffering' : 'initial',
                art,
                playbackSessionId,
                bestNow
            );

            const nextOpts = buildLoadOptions(bestNow, resumeSecs, art);
            if (ytPlayer && isMainPlayerReady && typeof ytPlayer.loadVideoById === 'function') {
                try {
                    ytPlayer.loadVideoById(nextOpts);
                } catch (err) {
                    ytPlayer.loadVideoById(nextOpts.videoId, nextOpts.startSeconds);
                }
                try { ytPlayer.playVideo(); } catch (e) {}
            } else if (ytPlayer && pendingMainPlayerLoad) {
                pendingMainPlayerLoad = nextOpts;
            } else {
                const stageEl = getPlayerStageElement();
                if (stageEl) {
                    renderDirectIframeFallback(stageEl, bestNow, resumeSecs, art, playbackSessionId);
                }
            }
        }
    });

    window.addEventListener('beforeunload', flushWatchTracker);
    window.addEventListener('pagehide', flushWatchTracker);

    window.addEventListener('popstate', () => {
        const params = new URLSearchParams(window.location.search);
        const ep = params.get('ep');
        if (ep) {
            const t = parseInt(params.get('t') || '0', 10) || 0;
            const article = resolveArticleByParam(ep);
            if (article) {
                openCleanPlayer(article, { startSecondsOverride: t, fromPopState: true });
            }
        } else if (isWatchViewOpen()) {
            window.closeCleanPlayer();
        }
    });

    const prevYtReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = function() {
        if (typeof prevYtReady === 'function') {
            try { prevYtReady(); } catch (e) {}
        }
        handleYouTubeApiAvailable();
    };

    if (window.YT && window.YT.Player) {
        setTimeout(handleYouTubeApiAvailable, 0);
    }
}
