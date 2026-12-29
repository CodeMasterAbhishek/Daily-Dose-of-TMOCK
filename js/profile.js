/**
 * Fan Profile, Global Leaderboard, Avatar Pickers, Name Prompt Modal, and Superfan Card Preview/Export.
 */
import {
    fetchGlobalLeaderboard,
    fetchUserGlobalRank,
    getExistingUserId,
    getOrCreateUserId,
    hasTrustedUserGesture,
    isAutomatedClient,
    isHandleTaken,
    isPrivateBrowsingSession,
    isSupabaseConfigured,
    saveUserAvatarToCloud,
    setEpisodeReaction,
    syncUserToCloud
} from './supabase.js?v=73';
import {
    getAvatarInfo,
    getSelectedAvatarId,
    normalizeAvatarId,
    renderAvatarBadgeHTML,
    renderAvatarPickerHTML,
    setSelectedAvatarId
} from './avatars.js?v=68';
import { downloadFanCardPNG, generateFanCardCanvas } from './fan-card.js?v=68';
import { refreshOwnCommentAvatars, updateComposerIdentity } from './comments.js?v=73';
import {
    openDeletePlaylistModal,
    openPlaylistFormModal,
    openSaveToPlaylistModal
} from './playlists-ui.js?v=73';
import { parseSearchQuery, scoreEpisodeSearch } from './search.js?v=68';
import {
    deleteMoment,
    getArticleById,
    getCompletedShortsList,
    getCompletedWatchedList,
    getCurrentCommentHandle,
    getEffectiveDurationInfo,
    getExactWatchSeconds,
    getFanLevel,
    getLikedEpisodes,
    getMasterArticlesList,
    getPlaylistById,
    getPlaylists,
    getSavedEpisodes,
    getSavedMoments,
    getStreakData,
    getTimestamps,
    getUserBio,
    getUserFavoriteTag,
    moveEpisodeInPlaylist,
    setUserBio,
    setUserFavoriteTag,
    STORAGE_CUSTOM_NAME_SET,
    STORAGE_HANDLE,
    toggleEpisodeInPlaylist,
    toggleSaveEpisode
} from './storage.js?v=73';
import {
    attachImageFallbackHandler,
    escapeHTML,
    formatTimestampShort,
    formatWatchTime,
    getRelativeTime,
    parseDurationSeconds,
    showCustomToast
} from './utils.js?v=68';

let isWatchViewOpenFn = () => false;
let profileHooks = {};

export function registerProfileWatchChecker(fn) {
    isWatchViewOpenFn = fn;
}

export function registerProfileHooks(hooks = {}) {
    profileHooks = { ...profileHooks, ...hooks };
}

const MIN_FIRST_SYNC_WATCH_SECS = 120;

export async function syncCurrentUserStats() {
    try {
        if (isAutomatedClient()) {
            return { success: false, reason: 'bot_skipped' };
        }
        if (await isPrivateBrowsingSession()) {
            return { success: false, reason: 'incognito_skipped' };
        }

        const completed = getCompletedWatchedList();
        const count = completed.length;
        const totalSecs = getExactWatchSeconds();
        const hours = totalSecs / 3600;
        const savedHandle = (localStorage.getItem(STORAGE_HANDLE) || '').trim();
        const hasCustomName = hasUserSelectedCustomName();
        const hasExistingIdentity = Boolean(getExistingUserId() || savedHandle);

        if (!hasCustomName && !hasExistingIdentity) {
            const hasRealEngagement = count >= 1 || totalSecs >= MIN_FIRST_SYNC_WATCH_SECS;
            const hasHumanProof = hasTrustedUserGesture() || count >= 1 || totalSecs >= 180;
            if (!hasRealEngagement || !hasHumanProof) {
                return { success: false, reason: 'insufficient_activity' };
            }
        } else if (count === 0 && totalSecs === 0 && !hasCustomName) {
            return { success: false, reason: 'no_activity' };
        }

        let handle = savedHandle;
        if (!handle) {
            let nextUserNumber = 1;
            try {
                const lbData = await fetchGlobalLeaderboard(1);
                if (lbData && lbData.totalCount !== undefined) {
                    nextUserNumber = lbData.totalCount + 1;
                }
            } catch (e) {
                console.warn('Could not fetch count for default username');
            }
            handle = `Gokuldham resident ${nextUserNumber}`;
            localStorage.setItem(STORAGE_HANDLE, handle);
        }

        const level = getFanLevel(count);

        return await syncUserToCloud({
            handle,
            watchedCount: count,
            watchHours: hours,
            fanTier: level.title
        });
    } catch (e) {
        return { success: false, error: e.message };
    }
}

export function refreshAvatarPickersUI() {
    const activeId = getSelectedAvatarId();
    const info = getAvatarInfo(activeId);
    const labelName = info ? info.name : 'Initial';
    const currentHandle = getCurrentCommentHandle();

    const sidebarGrid = document.getElementById('sidebar-avatar-grid');
    const sidebarLabel = document.getElementById('selected-avatar-name');
    if (sidebarGrid) {
        sidebarGrid.innerHTML = renderAvatarPickerHTML(activeId, false);
    }
    if (sidebarLabel) sidebarLabel.textContent = labelName;

    const editGrid = document.getElementById('edit-profile-avatar-grid');
    const editLabel = document.getElementById('edit-selected-avatar-name');
    const editBadge = document.getElementById('edit-profile-badge');
    if (editGrid) {
        editGrid.innerHTML = renderAvatarPickerHTML(activeId, false);
    }
    if (editLabel) editLabel.textContent = labelName;
    if (editBadge) {
        editBadge.innerHTML = renderAvatarBadgeHTML(activeId, currentHandle, 'lg', 'edit-profile-avatar-preview');
    }

    const heroAvatarSlot = document.getElementById('profile-hero-avatar');
    if (heroAvatarSlot) {
        heroAvatarSlot.innerHTML = renderAvatarBadgeHTML(activeId, currentHandle, 'lg', 'profile-hero__avatar');
    }

    updateComposerIdentity();
    refreshOwnCommentAvatars(activeId);
}

export async function selectAndPersistAvatar(avatarId) {
    const clean = setSelectedAvatarId(avatarId);
    refreshAvatarPickersUI();

    const tray = document.getElementById('comment-avatar-tray');
    if (tray) tray.style.display = 'none';

    await saveUserAvatarToCloud(clean);

    const lbContainer = document.getElementById('leaderboard-list');
    if (lbContainer && document.getElementById('fan-dashboard-view')?.style.display !== 'none') {
        const savedHandle = getCurrentCommentHandle();
        const completedCount = getCompletedWatchedList().length;
        const decimalHours = getExactWatchSeconds() / 3600;
        const level = getFanLevel(completedCount);
        renderLeaderboardList(savedHandle, completedCount, decimalHours, level.title);
    }
}

function bindSidebarAvatarPicker() {
    const grid = document.getElementById('sidebar-avatar-grid');
    if (!grid) return;
    const activeId = getSelectedAvatarId();
    const info = getAvatarInfo(activeId);
    const label = document.getElementById('selected-avatar-name');
    grid.innerHTML = renderAvatarPickerHTML(activeId, false);
    if (label) label.textContent = info ? info.name : 'Initial';

    if (!grid.dataset.avatarBound) {
        grid.dataset.avatarBound = 'true';
        grid.addEventListener('click', (e) => {
            const btn = e.target.closest('.avatar-picker-option');
            if (!btn || !btn.dataset.avatarChoice) return;
            selectAndPersistAvatar(btn.dataset.avatarChoice);
        });
    }
}

function createPodiumCardHTML(item) {
    const colorClass = item.rank === '1' ? 'gold' : item.rank === '2' ? 'silver' : 'bronze';
    const fillColors = {
        gold: '#fbbf24',
        silver: '#cbd5e1',
        bronze: '#d97706'
    };
    const fillHex = fillColors[colorClass];
    const effectiveAvatar = item.isUser ? getSelectedAvatarId() : normalizeAvatarId(item.avatarId || 'default');
    const avatarHtml = renderAvatarBadgeHTML(effectiveAvatar, item.handle, 'lg', 'lb-podium__avatar');

    return `
        <div class="lb-podium-card lb-podium-card--${colorClass}${item.isUser ? ' lb-podium-card--you' : ''}">
            <div class="lb-podium__top">
                <div class="lb-podium__rank lb-podium__rank--${colorClass}" style="display: flex; flex-direction: column; align-items: center; gap: 4px;">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="${fillHex}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path><path d="M4 22h16"></path><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"></path><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"></path><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"></path></svg>
                </div>
                ${avatarHtml}
            </div>
            <div class="lb-podium__identity">
                <div class="lb-podium__handle">
                    ${escapeHTML(item.handle)}
                    ${item.isUser ? '<span class="lb-you-badge">YOU</span>' : ''}
                </div>
                <div class="lb-podium__level">${escapeHTML(item.level)}</div>
            </div>
            <div class="lb-podium__numbers">
                <div class="lb-podium__stats">${item.count} Eps</div>
                <div class="lb-podium__hours">${formatWatchTime(item.hours)}</div>
            </div>
        </div>
    `;
}

function createLeaderboardRowHTML(item, isHidden = false) {
    const hiddenStyle = isHidden ? ' style="display:none;"' : '';
    const extraClass = isHidden ? ' lb-row-hidden' : '';
    const effectiveAvatar = item.isUser ? getSelectedAvatarId() : normalizeAvatarId(item.avatarId || 'default');
    const avatarHtml = renderAvatarBadgeHTML(effectiveAvatar, item.handle, 'sm', 'lb-row__avatar');
    return `
        <div class="lb-row${item.isUser ? ' lb-row--you' : ''}${extraClass}"${hiddenStyle}>
            <div class="lb-row__left">
                <span class="lb-row__rank">#${item.rank}</span>
                ${avatarHtml}
                <div class="lb-row__info">
                    <div class="lb-row__handle">
                        ${escapeHTML(item.handle)}
                        ${item.isUser ? '<span class="lb-you-badge">YOU</span>' : ''}
                    </div>
                    <div class="lb-row__level">${escapeHTML(item.level)}</div>
                </div>
            </div>
            <div class="lb-row__right">
                <div class="lb-row__count">${item.count} Eps</div>
                <div class="lb-row__hours">${formatWatchTime(item.hours)}</div>
            </div>
        </div>
    `;
}

async function renderLeaderboardList(userHandle, userCount, userHours, userLevel) {
    const leaderboardEl = document.getElementById('leaderboard-list');
    if (!leaderboardEl) return;

    const isConfigured = isSupabaseConfigured();
    const statusEl = document.getElementById('leaderboard-status');
    if (statusEl) {
        statusEl.innerHTML = '';
        statusEl.style.display = 'none';
    }

    if (isConfigured) {
        leaderboardEl.innerHTML = '<div class="lb-loading">Loading rankings...</div>';

        const leaderboardData = await fetchGlobalLeaderboard(50);
        if (leaderboardData && leaderboardData.fans && leaderboardData.fans.length > 0) {
            const globalFans = leaderboardData.fans;

            if (statusEl) {
                statusEl.innerHTML = '';
                statusEl.style.display = 'none';
            }
            let rowsHtml = '';

            const podiumFans = globalFans.slice(0, 3);
            const restFans = globalFans.slice(3);
            const VISIBLE_REST_COUNT = 12;
            let userVisibleInitially = false;
            let hiddenUserItem = null;

            if (podiumFans.length > 0) {
                rowsHtml += '<div class="lb-podium">';
                podiumFans.forEach((item) => {
                    if (item.isUser) userVisibleInitially = true;
                    rowsHtml += createPodiumCardHTML(item);
                });
                rowsHtml += '</div>';
            }

            if (restFans.length > 0) {
                rowsHtml += '<div class="lb-rows">';
                restFans.forEach((item, index) => {
                    const isHidden = index >= VISIBLE_REST_COUNT;
                    if (item.isUser) {
                        if (isHidden) {
                            hiddenUserItem = item;
                        } else {
                            userVisibleInitially = true;
                        }
                    }
                    rowsHtml += createLeaderboardRowHTML(item, isHidden);
                });
                rowsHtml += '</div>';

                if (restFans.length > VISIBLE_REST_COUNT) {
                    const remaining = restFans.length - VISIBLE_REST_COUNT;
                    rowsHtml += `<button type="button" id="lb-load-more" class="lb-load-more-btn">Load More (Show Top ${globalFans.length} · ${remaining} more)</button>`;
                }
            }

            if (hiddenUserItem) {
                rowsHtml += `
                    <div class="lb-your-standing lb-your-standing--in-top">
                        <div class="lb-your-standing__label">Your Global Standing</div>
                        ${createLeaderboardRowHTML(hiddenUserItem)}
                    </div>
                `;
            } else if (!userVisibleInitially && (userCount > 0 || userHours > 0)) {
                let userRank = '-';
                try {
                    if (!isAutomatedClient() && !(await isPrivateBrowsingSession())) {
                        const fetchedRank = await fetchUserGlobalRank(userCount, userHours);
                        if (fetchedRank) userRank = fetchedRank.toLocaleString();
                    }
                } catch (e) {}

                rowsHtml += `
                    <div class="lb-your-standing">
                        <div class="lb-your-standing__label">Your Global Standing</div>
                        ${createLeaderboardRowHTML({
                            rank: userRank,
                            handle: userHandle || '@TMKOCSuperfan',
                            count: userCount,
                            hours: userHours,
                            level: userLevel,
                            isUser: true
                        })}
                    </div>
                `;
            }

            leaderboardEl.innerHTML = rowsHtml;

            const loadMoreBtn = document.getElementById('lb-load-more');
            if (loadMoreBtn) {
                loadMoreBtn.addEventListener('click', () => {
                    document.querySelectorAll('.lb-row-hidden').forEach((el) => {
                        el.style.display = 'flex';
                        el.classList.remove('lb-row-hidden');
                    });
                    const pinnedInTop = leaderboardEl.querySelector('.lb-your-standing--in-top');
                    if (pinnedInTop) pinnedInTop.style.display = 'none';
                    loadMoreBtn.style.display = 'none';
                });
            }
            return;
        }
        if (leaderboardData && leaderboardData.fans && leaderboardData.fans.length === 0) {
            leaderboardEl.innerHTML = `
                <div class="lb-empty">
                    No fans on the Global Leaderboard yet.<br>Save your handle or watch an episode to claim Rank #1!
                </div>
            `;
            return;
        }
    }

    const realEntries = [];
    if (userCount > 0 || userHours > 0 || userHandle) {
        realEntries.push({
            rank: '1',
            handle: userHandle || '@TMKOCSuperfan',
            count: userCount,
            hours: userHours,
            level: userLevel,
            isUser: true
        });
    }

    if (realEntries.length === 0) {
        leaderboardEl.innerHTML = `
            <div class="lb-empty">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 12px; opacity: 0.5;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg><br>
                No watched episodes logged yet.<br>Start watching episodes to claim your spot on the Leaderboard!
            </div>
        `;
    } else {
        leaderboardEl.innerHTML = '<div class="lb-podium" style="grid-template-columns: 1fr;">' + realEntries.map((item) => createPodiumCardHTML(item)).join('') + '</div>';
    }
}

async function collectCurrentFanCardStats() {
    const completed = getCompletedWatchedList();
    const completedShorts = getCompletedShortsList();
    const watchedCount = completed.length;
    const shortsCount = completedShorts.length;
    const totalSecs = getExactWatchSeconds();
    const decimalHours = totalSecs / 3600;
    const streakData = getStreakData();
    const level = getFanLevel(watchedCount);
    const uniqueStarted = Object.keys(getTimestamps()).length;

    let rank = null;
    if ((watchedCount > 0 || totalSecs > 0) && !isAutomatedClient() && !(await isPrivateBrowsingSession())) {
        try {
            rank = await Promise.race([
                fetchUserGlobalRank(watchedCount, decimalHours),
                new Promise((resolve) => setTimeout(() => resolve(null), 2500))
            ]);
        } catch (e) {
            rank = null;
        }
    }

    return {
        handle: getCurrentCommentHandle(),
        avatarId: getSelectedAvatarId(),
        rank: rank ? rank.toLocaleString() : null,
        watchedCount,
        shortsCount,
        uniqueStarted,
        watchTimeText: formatWatchTime(decimalHours),
        streakDays: Number(streakData.currentStreak) || 0,
        fanTier: level.title,
        dateStr: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    };
}

async function triggerFanCardDownload(btnEl = null) {
    const originalText = btnEl ? btnEl.textContent.trim() : '';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = 'Generating PNG...';
    }
    try {
        const stats = await collectCurrentFanCardStats();
        const filename = await downloadFanCardPNG(stats);
        showCustomToast(`Downloaded ${filename}!`, 'success');
    } catch (err) {
        console.error('Fan card download error:', err);
        showCustomToast('Could not generate status card. Please try again.', 'error');
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = originalText || 'Download Status Card';
        }
    }
}

async function openFanCardPreviewModal() {
    const modal = document.getElementById('fan-card-preview-modal');
    const canvas = document.getElementById('fan-card-preview-canvas');
    if (!modal || !canvas) return;

    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.classList.add('is-active');
    modal.setAttribute('aria-hidden', 'false');

    try {
        const stats = await collectCurrentFanCardStats();
        await generateFanCardCanvas(stats, canvas);
    } catch (e) {
        console.error('Preview canvas error:', e);
        showCustomToast('Could not render preview card.', 'error');
    }
}

function closeFanCardPreviewModal() {
    const modal = document.getElementById('fan-card-preview-modal');
    if (!modal) return;
    modal.classList.remove('is-active');
    modal.setAttribute('aria-hidden', 'true');
    setTimeout(() => {
        modal.style.display = 'none';
    }, 260);
}

function bindFanCardControls() {
    const dlBtn = document.getElementById('download-fan-card-btn');
    if (dlBtn && !dlBtn.dataset.bound) {
        dlBtn.dataset.bound = 'true';
        dlBtn.addEventListener('click', () => triggerFanCardDownload(dlBtn));
    }

    const previewBtn = document.getElementById('preview-fan-card-btn');
    if (previewBtn && !previewBtn.dataset.bound) {
        previewBtn.dataset.bound = 'true';
        previewBtn.addEventListener('click', openFanCardPreviewModal);
    }

    const previewModal = document.getElementById('fan-card-preview-modal');
    if (previewModal && !previewModal.dataset.bound) {
        previewModal.dataset.bound = 'true';
        document.getElementById('fan-preview-close-btn')?.addEventListener('click', closeFanCardPreviewModal);
        document.getElementById('fan-preview-download-btn')?.addEventListener('click', (e) => triggerFanCardDownload(e.currentTarget));
        previewModal.addEventListener('click', (e) => {
            if (e.target === previewModal) closeFanCardPreviewModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && previewModal.classList.contains('is-active')) {
                closeFanCardPreviewModal();
            }
        });
    }
}

let activeProfileTab = 'saved';
const profileLibraryQuery = { saved: '', liked: '' };
let libraryListenerBound = false;

const LIBRARY_TAB_CONFIG = {
    saved: {
        getEntries: getSavedEpisodes,
        listId: 'saved-list',
        controlsId: 'saved-controls',
        playAllBtnId: 'saved-play-all-btn',
        countId: 'saved-count',
        searchId: 'saved-search-input',
        noun: 'saved episode',
        iconSvg: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>',
        emptyTitle: 'No saved episodes yet',
        emptyDesc: 'Tap the bookmark icon on any episode card or watch page to save episodes for later.',
        emptyStatus: 'Watch Later',
        removeLabel: 'Remove',
        removeTitle: 'Remove from Saved',
        metaText: (entry) => `EP ${entry.article.epNumber} • Saved ${getRelativeTime(entry.savedAt)}`
    },
    liked: {
        getEntries: getLikedEpisodes,
        listId: 'liked-list',
        controlsId: 'liked-controls',
        playAllBtnId: 'liked-play-all-btn',
        countId: 'liked-count',
        searchId: 'liked-search-input',
        noun: 'liked episode',
        iconSvg: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>',
        emptyTitle: 'No liked episodes yet',
        emptyDesc: 'Hit the thumbs up button while watching an episode and your favorites will collect here.',
        emptyStatus: 'Liked Episode',
        removeLabel: 'Unlike',
        removeTitle: 'Remove like',
        metaText: (entry) => `EP ${entry.article.epNumber} • Liked`
    }
};

function formatCompactWatchHours(totalWatchSecs) {
    const secs = Math.max(0, Number(totalWatchSecs) || 0);
    if (secs === 0) return '0h';
    if (secs < 3600) return `${Math.max(1, Math.floor(secs / 60))}m`;
    return `${(secs / 3600).toFixed(1).replace(/\.0$/, '')}h`;
}

let activePlaylistDetailId = null;
let playlistEpSearchQuery = '';

function createLibraryCardHTML(entry, kind) {
    const cfg = LIBRARY_TAB_CONFIG[kind];
    const { id, article, durationSecs, completed, isShortCompleted } = entry;
    const durInfo = getEffectiveDurationInfo(article);
    const epSecs = durInfo.secs || parseDurationSeconds(article.durationText, 1260);
    const progressPct = completed
        ? 100
        : (durationSecs > 0 ? Math.min(100, Math.round((durationSecs / Math.max(1, epSecs)) * 100)) : 0);

    let statusText = cfg.emptyStatus;
    let statusClass = '';
    if (completed) {
        statusText = '✓ Watched';
        statusClass = 'media-row__status--done';
    } else if (isShortCompleted) {
        statusText = '✓ Clip Watched';
        statusClass = 'media-row__status--clip';
    } else if (durationSecs >= 1) {
        statusText = `Paused at ${formatTimestampShort(durationSecs)}`;
        statusClass = 'media-row__status--progress';
    }

    const playLabel = durationSecs >= 1 && !completed
        ? `Resume ${formatTimestampShort(durationSecs)}`
        : completed
            ? 'Watch Again'
            : 'Watch';

    const safeId = escapeHTML(id);
    const epHref = `?ep=${encodeURIComponent(article.epNumber)}`;
    const badgeLabel = durInfo.isClip ? `${escapeHTML(durInfo.timeText)} (CLIP)` : escapeHTML(durInfo.timeText || '21:45');

    return `
        <article class="media-row" data-lib-id="${safeId}" data-lib-kind="${kind}">
            <a href="${epHref}" class="media-row__thumb-wrap" data-lib-play="${safeId}">
                <img src="${escapeHTML(article.image)}" alt="${escapeHTML(article.title)}" loading="lazy" class="media-row__thumb">
                <span class="media-row__play-overlay" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </span>
                <span class="card-duration-badge">${badgeLabel}</span>
                ${progressPct > 0 ? `<div class="card-progress-container"><div class="card-progress-bar" style="width: ${progressPct}%;"></div></div>` : ''}
            </a>
            <div class="media-row__body">
                <h3 class="media-row__title">
                    <a href="${epHref}" data-lib-play="${safeId}">${escapeHTML(article.title)}</a>
                </h3>
                <div class="media-row__meta">
                    <span>${escapeHTML(cfg.metaText(entry))}</span>
                    <span aria-hidden="true">·</span>
                    <span class="media-row__status ${statusClass}">${escapeHTML(statusText)}</span>
                </div>
                ${article.description ? `<p class="media-row__desc">${escapeHTML(article.description)}</p>` : ''}
            </div>
            <div class="media-row__actions">
                <button type="button" class="media-row__btn media-row__btn--play" data-lib-play="${safeId}">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                    ${escapeHTML(playLabel)}
                </button>
                <button type="button" class="media-row__btn media-row__btn--ghost" data-lib-playlist="${safeId}" title="Add EP ${article.epNumber} to a playlist" aria-label="Add Episode ${article.epNumber} to playlist">+ Playlist</button>
                <button type="button" class="media-row__btn media-row__btn--ghost profile-lib-remove-btn" data-lib-remove="${safeId}" data-lib-kind="${kind}" title="${escapeHTML(cfg.removeTitle)}">${escapeHTML(cfg.removeLabel)}</button>
            </div>
        </article>
    `;
}

function renderLibraryTab(kind) {
    const cfg = LIBRARY_TAB_CONFIG[kind];
    if (!cfg) return 0;

    const listEl = document.getElementById(cfg.listId);
    const controlsEl = document.getElementById(cfg.controlsId);
    const countEl = document.getElementById(cfg.countId);
    const entries = cfg.getEntries();

    if (!listEl) return entries.length;
    attachImageFallbackHandler(listEl);

    if (controlsEl) {
        controlsEl.style.display = entries.length > 0 ? 'flex' : 'none';
    }
    const playAllBtn = cfg.playAllBtnId ? document.getElementById(cfg.playAllBtnId) : null;
    if (playAllBtn) {
        playAllBtn.disabled = entries.length === 0;
        playAllBtn.style.display = entries.length > 0 ? 'inline-flex' : 'none';
    }

    const query = (profileLibraryQuery[kind] || '').trim().toLowerCase();
    const parsedLibSearch = query ? parseSearchQuery(query) : null;
    const filtered = parsedLibSearch
        ? entries.filter((entry) => {
            const art = entry.article || { epNumber: entry.epNumber, title: '', description: '' };
            return scoreEpisodeSearch(art, parsedLibSearch) > 0;
        })
        : entries;

    if (countEl) {
        if (query) {
            countEl.textContent = `${filtered.length} of ${entries.length} ${cfg.noun}${entries.length === 1 ? '' : 's'}`;
        } else {
            countEl.textContent = `${entries.length} ${cfg.noun}${entries.length === 1 ? '' : 's'}`;
        }
    }

    if (entries.length === 0) {
        listEl.innerHTML = `
            <div class="history-empty dash-animate">
                <div class="history-empty__icon" aria-hidden="true">${cfg.iconSvg}</div>
                <h3 class="history-empty__title">${escapeHTML(cfg.emptyTitle)}</h3>
                <p class="history-empty__desc">${escapeHTML(cfg.emptyDesc)}</p>
                <button type="button" class="history-empty__cta" data-profile-browse="true">Browse Episodes</button>
            </div>
        `;
        return 0;
    }

    if (filtered.length === 0) {
        listEl.innerHTML = `
            <div class="history-empty">
                <h3 class="history-empty__title">No matching episodes</h3>
                <p class="history-empty__desc">No episodes matched "${escapeHTML(profileLibraryQuery[kind])}". Clear your search box to see everything.</p>
            </div>
        `;
        return entries.length;
    }

    listEl.innerHTML = `<div class="media-list">${filtered.map((entry) => createLibraryCardHTML(entry, kind)).join('')}</div>`;
    return entries.length;
}

function buildPlaylistSearchResultsHTML(queryStr, existingIdsSet) {
    const cleanQ = String(queryStr || '').trim().toLowerCase();
    if (!cleanQ) return '';
    const articles = getMasterArticlesList();
    if (!articles || articles.length === 0) return '';

    const parsed = parseSearchQuery(cleanQ);
    const matches = articles
        .map((art) => ({ art, score: scoreEpisodeSearch(art, parsed) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => (b.score - a.score) || (b.art.epNumber - a.art.epNumber))
        .slice(0, 6)
        .map((item) => item.art);

    if (matches.length === 0) {
        return '<div class="pl-quick-search-empty">No episodes matched that EP # or title.</div>';
    }

    return matches.map((art) => {
        const added = existingIdsSet.has(art.id);
        const safeId = escapeHTML(art.id);
        return `
            <div class="pl-quick-result-row">
                <span class="pl-quick-result-ep">EP ${art.epNumber}</span>
                <span class="pl-quick-result-title">${escapeHTML(art.title)}</span>
                <button type="button" class="ig-action-btn ${added ? 'ig-action-btn--secondary is-added' : 'ig-action-btn--primary'}" data-pl-quick-add="${safeId}">
                    ${added ? '✓ Added' : '+ Add'}
                </button>
            </div>
        `;
    }).join('');
}

function renderPlaylistDetailHTML(pl) {
    const safeId = escapeHTML(pl.id);
    const countLabel = pl.episodeCount === 1 ? '1 episode' : `${pl.episodeCount} episodes`;
    const epIdSet = new Set(pl.episodeIds);

    let tracksHTML = '';
    if (pl.episodes.length === 0) {
        tracksHTML = `
            <div class="history-empty dash-animate" style="margin-top: 14px;">
                <h3 class="history-empty__title">This playlist has no episodes yet</h3>
                <p class="history-empty__desc">Search by episode number or title above to add episodes, or click Playlist while watching any episode.</p>
            </div>
        `;
    } else {
        tracksHTML = `<div class="playlist-tracks">${pl.episodes.map((art, idx) => {
            const safeEpId = escapeHTML(art.id);
            const durInfo = getEffectiveDurationInfo(art);
            const durLabel = durInfo.isClip ? `${durInfo.timeText} (CLIP)` : (durInfo.timeText || '21:45');
            const isFirst = idx === 0;
            const isLast = idx === pl.episodes.length - 1;
            return `
                <div class="playlist-track-row" data-pl-ep-id="${safeEpId}">
                    <span class="playlist-track-row__num">${idx + 1}</span>
                    <button type="button" class="playlist-track-row__thumb-btn" data-pl-play-idx="${idx}" title="Play from #${idx + 1}">
                        <img src="${escapeHTML(art.image)}" alt="${escapeHTML(art.title)}" loading="lazy" class="playlist-track-row__thumb">
                        <span class="yt-rec-dur">${escapeHTML(durLabel)}</span>
                    </button>
                    <div class="playlist-track-row__info">
                        <div class="playlist-track-row__meta">EP ${art.epNumber}${art.airDate ? ` • ${escapeHTML(art.airDate)}` : ''}</div>
                        <button type="button" class="playlist-track-row__title" data-pl-play-idx="${idx}">${escapeHTML(art.title)}</button>
                    </div>
                    <div class="playlist-track-row__controls">
                        <button type="button" class="pl-icon-btn" data-pl-move="-1" data-pl-ep-id="${safeEpId}" ${isFirst ? 'disabled' : ''} title="Move up" aria-label="Move Episode ${art.epNumber} up">↑</button>
                        <button type="button" class="pl-icon-btn" data-pl-move="1" data-pl-ep-id="${safeEpId}" ${isLast ? 'disabled' : ''} title="Move down" aria-label="Move Episode ${art.epNumber} down">↓</button>
                        <button type="button" class="pl-icon-btn pl-icon-btn--play" data-pl-play-idx="${idx}" title="Play from here" aria-label="Play Episode ${art.epNumber}">▶</button>
                        <button type="button" class="pl-icon-btn pl-icon-btn--danger" data-pl-remove-ep="${safeEpId}" title="Remove from playlist" aria-label="Remove Episode ${art.epNumber}">✕</button>
                    </div>
                </div>
            `;
        }).join('')}</div>`;
    }

    const quickResultsHTML = buildPlaylistSearchResultsHTML(playlistEpSearchQuery, epIdSet);

    return `
        <div class="playlist-detail-view dash-animate" data-active-playlist-id="${safeId}">
            <div class="playlist-detail-top">
                <button type="button" class="ig-action-btn ig-action-btn--secondary" data-pl-back="true">← All Playlists</button>
                <div class="playlist-detail-actions">
                    <button type="button" class="ig-action-btn ig-action-btn--primary" data-pl-play="${safeId}" ${pl.episodeCount === 0 ? 'disabled' : ''}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        Play All
                    </button>
                    <button type="button" class="ig-action-btn ig-action-btn--secondary" data-pl-edit="${safeId}">Rename</button>
                    <button type="button" class="ig-action-btn ig-action-btn--secondary pl-delete-btn" data-pl-delete="${safeId}">Delete</button>
                </div>
            </div>
            <div class="playlist-detail-banner">
                <div class="playlist-detail-banner__kicker">Custom Playlist • ${escapeHTML(countLabel)}</div>
                <h3 class="playlist-detail-banner__title">${escapeHTML(pl.name)}</h3>
                ${pl.description ? `<p class="playlist-detail-banner__desc">${escapeHTML(pl.description)}</p>` : ''}
            </div>
            <div class="playlist-quick-add">
                <div class="search-input-wrapper playlist-ep-search-wrap">
                    <svg class="search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                    <input type="text" id="playlist-ep-search" value="${escapeHTML(playlistEpSearchQuery)}" placeholder="Add episode by EP # or title (e.g. 4880 or Bhootni)..." aria-label="Search episodes to add to playlist">
                </div>
                <div id="playlist-ep-results" class="pl-quick-results" style="display: ${quickResultsHTML ? 'flex' : 'none'};">${quickResultsHTML}</div>
            </div>
            ${tracksHTML}
        </div>
    `;
}

function createPlaylistCardHTML(pl) {
    const safeId = escapeHTML(pl.id);
    const countLabel = pl.episodeCount === 1 ? '1 episode' : `${pl.episodeCount} episodes`;

    let coverHTML = '';
    if (pl.coverImages.length >= 4) {
        coverHTML = `<div class="playlist-cover-collage">${pl.coverImages.slice(0, 4).map((src) => `<img src="${escapeHTML(src)}" alt="" loading="lazy">`).join('')}</div>`;
    } else if (pl.coverImages.length > 0) {
        coverHTML = `<img src="${escapeHTML(pl.coverImages[0])}" alt="${escapeHTML(pl.name)}" loading="lazy" class="playlist-cover-single">`;
    } else {
        coverHTML = `
            <div class="playlist-cover-empty" aria-hidden="true">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="15" y2="18"></line><polygon points="19 14 23 17 19 20 19 14"></polygon></svg>
            </div>
        `;
    }

    return `
        <article class="playlist-tile" data-playlist-card-id="${safeId}">
            <button type="button" class="playlist-tile__thumb-wrap playlist-card__cover-btn" data-pl-open="${safeId}" aria-label="Open playlist ${escapeHTML(pl.name)}">
                ${coverHTML}
                <span class="card-duration-badge">${escapeHTML(countLabel)}</span>
            </button>
            <div class="playlist-tile__body">
                <div class="playlist-tile__head">
                    <h3 class="playlist-tile__title">
                        <button type="button" class="playlist-card__title-btn" data-pl-open="${safeId}">${escapeHTML(pl.name)}</button>
                    </h3>
                    <div class="playlist-card__mini-actions">
                        <button type="button" class="pl-mini-icon-btn" data-pl-edit="${safeId}" title="Rename playlist" aria-label="Rename ${escapeHTML(pl.name)}">✎</button>
                        <button type="button" class="pl-mini-icon-btn pl-mini-icon-btn--danger" data-pl-delete="${safeId}" title="Delete playlist" aria-label="Delete ${escapeHTML(pl.name)}">✕</button>
                    </div>
                </div>
                <div class="playlist-tile__meta">Updated ${escapeHTML(getRelativeTime(pl.updatedAt || pl.createdAt))}</div>
                ${pl.description ? `<p class="playlist-card__desc">${escapeHTML(pl.description)}</p>` : ''}
                <div class="playlist-tile__actions">
                    <button type="button" class="media-row__btn media-row__btn--play" data-pl-play="${safeId}" ${pl.episodeCount === 0 ? 'disabled' : ''}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        Play all
                    </button>
                    <button type="button" class="media-row__btn media-row__btn--ghost" data-pl-open="${safeId}">Manage</button>
                </div>
            </div>
        </article>
    `;
}

function renderPlaylistsTab() {
    const contentEl = document.getElementById('playlists-content');
    const subbarEl = document.getElementById('playlists-subbar');
    const countEl = document.getElementById('playlists-count');
    if (!contentEl) return;

    attachImageFallbackHandler(contentEl);

    if (activePlaylistDetailId) {
        const pl = getPlaylistById(activePlaylistDetailId);
        if (pl) {
            if (subbarEl) subbarEl.style.display = 'none';
            const focusedId = document.activeElement?.id === 'playlist-ep-search' ? 'playlist-ep-search' : null;
            const selStart = focusedId ? document.activeElement.selectionStart : null;
            contentEl.innerHTML = renderPlaylistDetailHTML(pl);
            if (focusedId) {
                const inp = document.getElementById(focusedId);
                if (inp) {
                    inp.focus();
                    if (selStart !== null && typeof inp.setSelectionRange === 'function') {
                        inp.setSelectionRange(selStart, selStart);
                    }
                }
            }
            return;
        }
        activePlaylistDetailId = null;
        playlistEpSearchQuery = '';
    }

    const playlists = getPlaylists();
    if (subbarEl) subbarEl.style.display = 'flex';
    if (countEl) {
        countEl.textContent = `${playlists.length} custom playlist${playlists.length === 1 ? '' : 's'}`;
    }

    if (playlists.length === 0) {
        contentEl.innerHTML = `
            <div class="history-empty dash-animate">
                <div class="history-empty__icon" aria-hidden="true">
                    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="15" y2="18"></line><polygon points="19 14 23 17 19 20 19 14"></polygon></svg>
                </div>
                <h3 class="history-empty__title">No custom playlists yet</h3>
                <p class="history-empty__desc">Curate your favorite Gokuldham arcs, festive specials, or comedy marathons and binge them end-to-end with Play All.</p>
                <button type="button" class="history-empty__cta" data-pl-create="true">+ Create First Playlist</button>
            </div>
        `;
        return;
    }

    contentEl.innerHTML = `<div class="playlist-grid">${playlists.map(createPlaylistCardHTML).join('')}</div>`;
}

let activeMomentsQuery = '';

function createMomentCardHTML(moment) {
    const safeId = escapeHTML(moment.id);
    const safeEpId = escapeHTML(moment.episodeId);
    const { article, seconds, timeLabel, note, createdAt } = moment;
    const epHref = `?ep=${encodeURIComponent(article.epNumber)}&t=${seconds}`;

    return `
        <article class="media-row moment-row" data-moment-id="${safeId}">
            <a href="${epHref}" class="media-row__thumb-wrap" data-moment-play="${safeEpId}" data-moment-secs="${seconds}">
                <img src="${escapeHTML(article.image)}" alt="${escapeHTML(article.title)}" loading="lazy" class="media-row__thumb">
                <span class="media-row__play-overlay" aria-hidden="true">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </span>
                <span class="card-duration-badge moment-ts-badge">${escapeHTML(timeLabel)}</span>
            </a>
            <div class="media-row__body">
                <h3 class="media-row__title">
                    <a href="${epHref}" data-moment-play="${safeEpId}" data-moment-secs="${seconds}">${escapeHTML(article.title)}</a>
                </h3>
                <div class="media-row__meta">
                    <span class="media-row__ep">EP ${article.epNumber}</span>
                    <span aria-hidden="true">·</span>
                    <span class="media-row__status media-row__status--progress">Bookmarked at ${escapeHTML(timeLabel)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHTML(getRelativeTime(createdAt))}</span>
                </div>
                ${note ? `<p class="moment-card__note">"${escapeHTML(note)}"</p>` : ''}
            </div>
            <div class="media-row__actions">
                <button type="button" class="media-row__btn media-row__btn--play" data-moment-play="${safeEpId}" data-moment-secs="${seconds}">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                    Jump to ${escapeHTML(timeLabel)}
                </button>
                <button type="button" class="media-row__icon-btn" data-moment-delete="${safeId}" title="Delete moment" aria-label="Delete moment at ${escapeHTML(timeLabel)}">✕</button>
            </div>
        </article>
    `;
}

function renderMomentsTab() {
    const listEl = document.getElementById('moments-list');
    const controlsEl = document.getElementById('moments-controls');
    const countEl = document.getElementById('moments-count');
    if (!listEl) return 0;

    attachImageFallbackHandler(listEl);
    const moments = getSavedMoments();

    if (controlsEl) {
        controlsEl.style.display = moments.length > 0 ? 'flex' : 'none';
    }

    const q = (activeMomentsQuery || '').trim().toLowerCase();
    const filtered = q
        ? moments.filter((m) => {
            const title = (m.article?.title || '').toLowerCase();
            const note = (m.note || '').toLowerCase();
            const epStr = String(m.epNumber || '');
            return title.includes(q) || note.includes(q) || epStr.includes(q) || (m.timeLabel || '').includes(q);
        })
        : moments;

    if (countEl) {
        if (q) {
            countEl.textContent = `${filtered.length} of ${moments.length} saved moment${moments.length === 1 ? '' : 's'}`;
        } else {
            countEl.textContent = `${moments.length} saved moment${moments.length === 1 ? '' : 's'}`;
        }
    }

    if (moments.length === 0) {
        listEl.innerHTML = `
            <div class="history-empty dash-animate">
                <div class="history-empty__icon" aria-hidden="true">
                    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                </div>
                <h3 class="history-empty__title">No saved moments yet</h3>
                <p class="history-empty__desc">Tap <strong>Moment</strong> while watching any episode to save a favorite scene at its exact timestamp with a note.</p>
                <button type="button" class="history-empty__cta" data-profile-browse="true">Browse Episodes</button>
            </div>
        `;
        return 0;
    }

    if (filtered.length === 0) {
        listEl.innerHTML = `
            <div class="history-empty">
                <h3 class="history-empty__title">No matching moments</h3>
                <p class="history-empty__desc">No saved moments matched "${escapeHTML(activeMomentsQuery)}".</p>
            </div>
        `;
        return moments.length;
    }

    listEl.innerHTML = `<div class="media-list">${filtered.map(createMomentCardHTML).join('')}</div>`;
    return moments.length;
}

function refreshProfileLibraryUI() {
    const savedCount = getSavedEpisodes().length;
    const playlistsCount = getPlaylists().length;
    const momentsCount = getSavedMoments().length;

    const savedStatEl = document.getElementById('ig-stat-saved');
    const playlistsStatEl = document.getElementById('ig-stat-playlists');
    const momentsStatEl = document.getElementById('ig-stat-moments');

    if (savedStatEl) savedStatEl.textContent = String(savedCount);
    if (playlistsStatEl) playlistsStatEl.textContent = String(playlistsCount);
    if (momentsStatEl) momentsStatEl.textContent = String(momentsCount);

    renderLibraryTab('saved');
    renderLibraryTab('liked');
    renderPlaylistsTab();
    renderMomentsTab();
}

export function renderStandaloneLibraryView(viewId, { keepDetail = false } = {}) {
    bindProfileInteractions();
    if (viewId === 'playlists-view') {
        if (!keepDetail) {
            activePlaylistDetailId = null;
            playlistEpSearchQuery = '';
        }
        renderPlaylistsTab();
    } else if (viewId === 'saved-view') {
        renderLibraryTab('saved');
    } else if (viewId === 'liked-view') {
        renderLibraryTab('liked');
    } else if (viewId === 'moments-view') {
        renderMomentsTab();
    }
}

function updateInstagramProfileUI({ savedHandle, watchedCount, shortsCount, totalWatchSecs, streakCount, levelTitle }) {
    const nameEl = document.getElementById('profile-hero-name');
    const levelEl = document.getElementById('profile-hero-level');
    const favTagEl = document.getElementById('profile-hero-fav-tag');
    const bioEl = document.getElementById('profile-hero-bio');
    const epStatEl = document.getElementById('ig-stat-episodes');
    const clipStatEl = document.getElementById('ig-stat-clips');
    const hourStatEl = document.getElementById('ig-stat-hours');
    const streakStatEl = document.getElementById('ig-stat-streak');

    if (nameEl) nameEl.textContent = savedHandle;
    if (levelEl) levelEl.textContent = levelTitle;
    if (epStatEl) epStatEl.textContent = String(watchedCount);
    if (clipStatEl) clipStatEl.textContent = String(shortsCount);
    if (hourStatEl) hourStatEl.textContent = formatCompactWatchHours(totalWatchSecs);
    if (streakStatEl) streakStatEl.textContent = `${streakCount}d`;

    const favTag = getUserFavoriteTag();
    if (favTagEl) {
        if (favTag) {
            favTagEl.textContent = `♥ ${favTag}`;
            favTagEl.style.display = 'inline-flex';
        } else {
            favTagEl.textContent = '';
            favTagEl.style.display = 'none';
        }
    }

    const bio = getUserBio();
    if (bioEl) {
        if (bio) {
            bioEl.textContent = bio;
            bioEl.classList.remove('ig-bio--placeholder');
        } else {
            bioEl.textContent = 'Add a bio about your favorite TMKOC arcs & characters...';
            bioEl.classList.add('ig-bio--placeholder');
        }
    }
}

async function commitProfileHandleUpdate(rawHandle, { allowUnchanged = false } = {}) {
    const newHandle = String(rawHandle || '').trim();
    const currentSaved = (localStorage.getItem(STORAGE_HANDLE) || '').trim();

    if (!newHandle || newHandle.length < 2 || newHandle.length > 30) {
        return { ok: false, message: 'Handle must be between 2 and 30 characters.' };
    }

    if (allowUnchanged && currentSaved && newHandle.toLowerCase() === currentSaved.toLowerCase()) {
        if (newHandle !== currentSaved) {
            localStorage.setItem(STORAGE_HANDLE, newHandle);
            updateComposerIdentity();
        }
        return { ok: true, skipped: true, handle: newHandle };
    }

    const isTaken = await isHandleTaken(newHandle);
    if (isTaken) {
        return { ok: false, message: 'That handle is already taken on the leaderboard!' };
    }

    localStorage.setItem(STORAGE_HANDLE, newHandle);
    localStorage.setItem(STORAGE_CUSTOM_NAME_SET, 'true');

    const completedCount = getCompletedWatchedList().length;
    const totalWatchSecs = getExactWatchSeconds();
    const decimalHours = totalWatchSecs / 3600;
    const level = getFanLevel(completedCount);

    await syncUserToCloud({
        handle: newHandle,
        watchedCount: completedCount,
        watchHours: decimalHours,
        fanTier: level.title
    });

    updateComposerIdentity();
    return { ok: true, skipped: false, handle: newHandle };
}

function setEditAvatarExpanded(expanded) {
    const wrap = document.getElementById('edit-avatar-picker-wrap');
    const toggleBtn = document.getElementById('toggle-edit-avatars-btn');
    if (wrap) wrap.style.display = expanded ? 'block' : 'none';
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggleBtn.textContent = expanded ? 'Hide Avatars' : 'Change Avatar';
    }
}

function openEditProfileModal({ expandAvatars = false } = {}) {
    const modal = document.getElementById('edit-profile-modal');
    const handleInput = document.getElementById('edit-handle-input');
    const bioInput = document.getElementById('edit-bio-input');
    const bioChars = document.getElementById('edit-bio-chars');
    const favSelect = document.getElementById('edit-fav-tag-select');
    const feedback = document.getElementById('edit-handle-feedback');
    if (!modal) return;

    const currentHandle = getCurrentCommentHandle();
    const currentBio = getUserBio();
    const currentFavTag = getUserFavoriteTag();

    if (handleInput) handleInput.value = currentHandle;
    if (bioInput) {
        bioInput.value = currentBio;
        if (bioChars) bioChars.textContent = `${currentBio.length} / 140`;
    }
    if (favSelect) {
        const hasOpt = Array.from(favSelect.options).some((opt) => opt.value === currentFavTag);
        favSelect.value = hasOpt ? currentFavTag : '';
    }
    if (feedback) {
        feedback.style.display = 'none';
        feedback.textContent = '';
    }

    refreshAvatarPickersUI();
    setEditAvatarExpanded(expandAvatars);

    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.classList.add('is-active');
    modal.setAttribute('aria-hidden', 'false');

    setTimeout(() => {
        if (expandAvatars) {
            document.getElementById('toggle-edit-avatars-btn')?.focus();
        } else {
            handleInput?.focus();
        }
    }, 40);
}

function closeEditProfileModal() {
    const modal = document.getElementById('edit-profile-modal');
    if (!modal) return;
    modal.classList.remove('is-active');
    modal.setAttribute('aria-hidden', 'true');
    setTimeout(() => {
        if (!modal.classList.contains('is-active')) {
            modal.style.display = 'none';
        }
    }, 180);
}

function isAnyLibraryViewVisible() {
    return ['profile-view', 'playlists-view', 'saved-view', 'liked-view', 'moments-view'].some((id) => {
        const el = document.getElementById(id);
        return Boolean(el && el.style.display !== 'none');
    });
}

async function handleLibrarySurfaceClick(e, defaultReturnView) {
    const jumpBtn = e.target.closest('[data-profile-tab-jump]');
    if (jumpBtn) {
        const jumpTarget = jumpBtn.dataset.profileTabJump;
        const viewMap = {
            saved: 'saved-view',
            playlists: 'playlists-view',
            moments: 'moments-view',
            liked: 'liked-view'
        };
        const targetView = viewMap[jumpTarget];
        if (targetView && typeof profileHooks.onOpenView === 'function') {
            profileHooks.onOpenView(targetView);
        }
        return;
    }

    if (e.target.closest('#open-edit-profile-btn')) {
        openEditProfileModal({ expandAvatars: false });
        return;
    }

    if (e.target.closest('#profile-avatar-edit-btn') || e.target.closest('#profile-hero-avatar')) {
        openEditProfileModal({ expandAvatars: true });
        return;
    }

    if (e.target.closest('#hero-status-card-btn')) {
        openFanCardPreviewModal();
        return;
    }

    if (e.target.closest('#saved-play-all-btn')) {
        const savedEntries = getSavedEpisodes();
        if (savedEntries.length === 0) return;
        window.playQueue?.({
            id: 'saved',
            sourceType: 'saved',
            title: 'Watch Later',
            episodeIds: savedEntries.map((entry) => entry.id),
            startIndex: 0,
            returnView: defaultReturnView
        });
        return;
    }

    if (e.target.closest('#liked-play-all-btn')) {
        const likedEntries = getLikedEpisodes();
        if (likedEntries.length === 0) return;
        window.playQueue?.({
            id: 'liked',
            sourceType: 'liked',
            title: 'Liked Episodes',
            episodeIds: likedEntries.map((entry) => entry.id),
            startIndex: 0,
            returnView: defaultReturnView
        });
        return;
    }

    if (e.target.closest('#create-playlist-btn') || e.target.closest('[data-pl-create]')) {
        openPlaylistFormModal({
            mode: 'create',
            onSaved: (pl) => {
                if (pl && pl.id) {
                    activePlaylistDetailId = pl.id;
                    playlistEpSearchQuery = '';
                    if (typeof profileHooks.onOpenView === 'function') {
                        profileHooks.onOpenView('playlists-view', { keepDetail: true });
                    } else {
                        renderPlaylistsTab();
                    }
                }
            }
        });
        return;
    }

    const plOpenBtn = e.target.closest('[data-pl-open]');
    if (plOpenBtn) {
        activePlaylistDetailId = plOpenBtn.dataset.plOpen;
        playlistEpSearchQuery = '';
        renderPlaylistsTab();
        return;
    }

    if (e.target.closest('[data-pl-back]')) {
        activePlaylistDetailId = null;
        playlistEpSearchQuery = '';
        renderPlaylistsTab();
        return;
    }

    const plPlayBtn = e.target.closest('[data-pl-play]');
    if (plPlayBtn) {
        const pl = getPlaylistById(plPlayBtn.dataset.plPlay);
        if (!pl || pl.episodeIds.length === 0) return;
        window.playQueue?.({
            id: pl.id,
            sourceType: 'playlist',
            title: pl.name,
            episodeIds: pl.episodeIds,
            startIndex: 0,
            returnView: defaultReturnView
        });
        return;
    }

    const plPlayIdxBtn = e.target.closest('[data-pl-play-idx]');
    if (plPlayIdxBtn && activePlaylistDetailId) {
        const pl = getPlaylistById(activePlaylistDetailId);
        const idx = parseInt(plPlayIdxBtn.dataset.plPlayIdx, 10) || 0;
        if (!pl || pl.episodeIds.length === 0) return;
        window.playQueue?.({
            id: pl.id,
            sourceType: 'playlist',
            title: pl.name,
            episodeIds: pl.episodeIds,
            startIndex: idx,
            returnView: defaultReturnView
        });
        return;
    }

    const plEditBtn = e.target.closest('[data-pl-edit]');
    if (plEditBtn) {
        e.stopPropagation();
        openPlaylistFormModal({ mode: 'edit', playlistId: plEditBtn.dataset.plEdit });
        return;
    }

    const plDeleteBtn = e.target.closest('[data-pl-delete]');
    if (plDeleteBtn) {
        e.stopPropagation();
        openDeletePlaylistModal(plDeleteBtn.dataset.plDelete, (deletedId) => {
            if (activePlaylistDetailId === deletedId) {
                activePlaylistDetailId = null;
                playlistEpSearchQuery = '';
            }
            renderPlaylistsTab();
        });
        return;
    }

    const plMoveBtn = e.target.closest('[data-pl-move]');
    if (plMoveBtn && activePlaylistDetailId) {
        const dir = parseInt(plMoveBtn.dataset.plMove, 10);
        moveEpisodeInPlaylist(activePlaylistDetailId, plMoveBtn.dataset.plEpId, dir);
        return;
    }

    const plRemoveEpBtn = e.target.closest('[data-pl-remove-ep]');
    if (plRemoveEpBtn && activePlaylistDetailId) {
        toggleEpisodeInPlaylist(activePlaylistDetailId, plRemoveEpBtn.dataset.plRemoveEp, false);
        showCustomToast('Removed from playlist', 'success');
        return;
    }

    const plQuickAddBtn = e.target.closest('[data-pl-quick-add]');
    if (plQuickAddBtn && activePlaylistDetailId) {
        const res = toggleEpisodeInPlaylist(activePlaylistDetailId, plQuickAddBtn.dataset.plQuickAdd);
        if (res.limitReached) {
            showCustomToast('Playlist limit of 250 episodes reached.', 'error');
        } else {
            showCustomToast(res.inPlaylist ? 'Added to playlist' : 'Removed from playlist', 'success');
        }
        return;
    }

    if (e.target.closest('[data-profile-browse]')) {
        if (typeof profileHooks.onBrowseEpisodes === 'function') {
            profileHooks.onBrowseEpisodes();
        }
        return;
    }

    const libPlaylistBtn = e.target.closest('[data-lib-playlist]');
    if (libPlaylistBtn) {
        e.preventDefault();
        e.stopPropagation();
        openSaveToPlaylistModal(libPlaylistBtn.dataset.libPlaylist);
        return;
    }

    const momentDeleteBtn = e.target.closest('[data-moment-delete]');
    if (momentDeleteBtn) {
        e.preventDefault();
        e.stopPropagation();
        deleteMoment(momentDeleteBtn.dataset.momentDelete);
        showCustomToast('Moment removed', 'success');
        return;
    }

    const momentPlayTrigger = e.target.closest('[data-moment-play]');
    if (momentPlayTrigger) {
        if (momentPlayTrigger.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
            return;
        }
        e.preventDefault();
        const secs = Math.max(0, parseInt(momentPlayTrigger.dataset.momentSecs || '0', 10) || 0);
        window.playEpisode?.(momentPlayTrigger.dataset.momentPlay, {
            startSecondsOverride: secs,
            returnView: defaultReturnView
        });
        return;
    }

    const removeBtn = e.target.closest('[data-lib-remove]');
    if (removeBtn) {
        e.preventDefault();
        e.stopPropagation();
        const epId = removeBtn.dataset.libRemove;
        const kind = removeBtn.dataset.libKind;
        if (kind === 'saved') {
            toggleSaveEpisode(epId);
            showCustomToast('Removed from Watch later', 'success');
        } else if (kind === 'liked') {
            await setEpisodeReaction(epId, 0);
            showCustomToast('Removed from Liked', 'success');
        }
        refreshProfileLibraryUI();
        return;
    }

    const playTrigger = e.target.closest('[data-lib-play]');
    if (playTrigger) {
        if (playTrigger.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
            return;
        }
        e.preventDefault();
        window.playEpisode?.(playTrigger.dataset.libPlay, {
            returnView: defaultReturnView
        });
    }
}

function bindProfileInteractions() {
    if (!libraryListenerBound) {
        libraryListenerBound = true;
        window.addEventListener('tmkoc:library-updated', refreshProfileLibraryUI);
        window.addEventListener('tmkoc:region-updated', () => {
            if (isAnyLibraryViewVisible()) {
                refreshProfileLibraryUI();
            }
        });
    }

    ['profile-view', 'playlists-view', 'saved-view', 'liked-view', 'moments-view'].forEach((viewId) => {
        const el = document.getElementById(viewId);
        if (el && !el.dataset.profileBound) {
            el.dataset.profileBound = 'true';
            el.addEventListener('click', (e) => {
                handleLibrarySurfaceClick(e, viewId);
            });
        }
    });

    const savedControls = document.getElementById('saved-view');
    if (savedControls && !savedControls.dataset.inputsBound) {
        savedControls.dataset.inputsBound = 'true';
    }
    ['saved', 'liked'].forEach((kind) => {
        const input = document.getElementById(LIBRARY_TAB_CONFIG[kind].searchId);
        if (input && !input.dataset.libInputBound) {
            input.dataset.libInputBound = 'true';
            input.addEventListener('input', () => {
                profileLibraryQuery[kind] = input.value;
                renderLibraryTab(kind);
            });
        }
    });

    const momentsSearchInput = document.getElementById('moments-search-input');
    if (momentsSearchInput && !momentsSearchInput.dataset.momentsInputBound) {
        momentsSearchInput.dataset.momentsInputBound = 'true';
        momentsSearchInput.addEventListener('input', (e) => {
            activeMomentsQuery = e.target.value;
            renderMomentsTab();
        });
    }

    const playlistsContentEl = document.getElementById('playlists-content');
    if (playlistsContentEl && !playlistsContentEl.dataset.plInputBound) {
        playlistsContentEl.dataset.plInputBound = 'true';
        playlistsContentEl.addEventListener('input', (e) => {
            if (e.target && e.target.id === 'playlist-ep-search') {
                playlistEpSearchQuery = e.target.value;
                const resultsEl = document.getElementById('playlist-ep-results');
                const pl = activePlaylistDetailId ? getPlaylistById(activePlaylistDetailId) : null;
                if (resultsEl && pl) {
                    const html = buildPlaylistSearchResultsHTML(playlistEpSearchQuery, new Set(pl.episodeIds));
                    resultsEl.innerHTML = html;
                    resultsEl.style.display = html ? 'flex' : 'none';
                }
            }
        });
    }

    const modal = document.getElementById('edit-profile-modal');
    if (modal && !modal.dataset.bound) {
        modal.dataset.bound = 'true';
        const toggleAvatarBtn = document.getElementById('toggle-edit-avatars-btn');
        const avatarGrid = document.getElementById('edit-profile-avatar-grid');
        const bioInput = document.getElementById('edit-bio-input');
        const bioChars = document.getElementById('edit-bio-chars');
        const handleInput = document.getElementById('edit-handle-input');
        const feedbackEl = document.getElementById('edit-handle-feedback');
        const form = document.getElementById('edit-profile-form');
        const saveBtn = document.getElementById('edit-profile-save-btn');

        document.getElementById('edit-profile-close-btn')?.addEventListener('click', closeEditProfileModal);
        document.getElementById('edit-profile-cancel-btn')?.addEventListener('click', closeEditProfileModal);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeEditProfileModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && modal.classList.contains('is-active')) {
                closeEditProfileModal();
            }
        });

        toggleAvatarBtn?.addEventListener('click', () => {
            const wrap = document.getElementById('edit-avatar-picker-wrap');
            const isHidden = !wrap || wrap.style.display === 'none';
            setEditAvatarExpanded(isHidden);
        });

        avatarGrid?.addEventListener('click', async (e) => {
            const choice = e.target.closest('[data-avatar-choice]');
            if (!choice) return;
            await selectAndPersistAvatar(choice.dataset.avatarChoice);
        });

        bioInput?.addEventListener('input', () => {
            if (bioChars) bioChars.textContent = `${bioInput.value.length} / 140`;
        });

        handleInput?.addEventListener('input', () => {
            if (feedbackEl) feedbackEl.style.display = 'none';
        });

        form?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!saveBtn || saveBtn.disabled) return;
            const origText = saveBtn.textContent;
            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving...';

            try {
                const res = await commitProfileHandleUpdate(handleInput?.value, { allowUnchanged: true });
                if (!res.ok) {
                    if (feedbackEl) {
                        feedbackEl.textContent = res.message;
                        feedbackEl.className = 'handle-feedback handle-feedback--error';
                        feedbackEl.style.display = 'block';
                    }
                    return;
                }

                setUserBio(bioInput ? bioInput.value : '');
                setUserFavoriteTag(document.getElementById('edit-fav-tag-select')?.value || '');

                await updateFanDashboard();
                closeEditProfileModal();
                showCustomToast('Profile updated!', 'success');
            } finally {
                saveBtn.disabled = false;
                saveBtn.textContent = origText;
            }
        });
    }
}

export async function updateFanDashboard() {
    const completedList = getCompletedWatchedList();
    const completedShorts = getCompletedShortsList();
    const watchedCount = completedList.length;
    const shortsCount = completedShorts.length;

    const totalWatchSecs = getExactWatchSeconds();
    const level = getFanLevel(watchedCount);

    const storedHandle = (localStorage.getItem(STORAGE_HANDLE) || '').trim();
    const displayHandle = storedHandle || 'Gokuldham Resident';

    const handleInput = document.getElementById('user-handle-input');
    if (handleInput && (!handleInput.value || document.activeElement !== handleInput)) {
        handleInput.value = storedHandle;
    }

    bindSidebarAvatarPicker();
    bindFanCardControls();
    bindProfileInteractions();

    const streakStats = getStreakData();
    updateInstagramProfileUI({
        savedHandle: displayHandle,
        watchedCount,
        shortsCount,
        totalWatchSecs,
        streakCount: streakStats.currentStreak || 0,
        levelTitle: level.title
    });
    refreshProfileLibraryUI();

    if (storedHandle && !storedHandle.startsWith('Gokuldham resident') && storedHandle !== '@TMKOCSuperfan') {
        isHandleTaken(storedHandle, getOrCreateUserId(), watchedCount).then((taken) => {
            const feedback = document.getElementById('handle-feedback');
            if (feedback) {
                if (taken) {
                    feedback.className = 'handle-feedback handle-feedback--error';
                    feedback.innerHTML = `⚠️ <span><strong>"${escapeHTML(storedHandle)}"</strong> is already claimed by another fan on the Leaderboard. Please choose a unique name!</span>`;
                    feedback.style.display = 'flex';
                } else if (feedback.classList.contains('handle-feedback--error')) {
                    feedback.style.display = 'none';
                    feedback.innerHTML = '';
                }
            }
        }).catch(() => {});
    }

    const streakData = getStreakData();
    const currentStreak = streakData.currentStreak || 0;
    const decimalHours = totalWatchSecs / 3600;

    const heroAvatarSlot = document.getElementById('profile-hero-avatar');
    const heroNameEl = document.getElementById('profile-hero-name');
    const heroLevelEl = document.getElementById('profile-hero-level');
    const heroSummaryEl = document.getElementById('profile-hero-summary');
    if (heroAvatarSlot) {
        heroAvatarSlot.innerHTML = renderAvatarBadgeHTML(getSelectedAvatarId(), displayHandle, 'lg', 'profile-hero__avatar');
    }
    if (heroNameEl) heroNameEl.textContent = displayHandle;
    if (heroLevelEl) heroLevelEl.textContent = level.title;
    if (heroSummaryEl) {
        const epLabel = watchedCount === 1 ? 'Full Episode' : 'Full Episodes';
        const clipLabel = shortsCount === 1 ? 'Clip' : 'Clips';
        const streakLabel = currentStreak === 1 ? 'day' : 'days';
        const epText = shortsCount > 0 ? `${watchedCount} ${epLabel} • ${shortsCount} ${clipLabel}` : `${watchedCount} ${epLabel}`;
        heroSummaryEl.textContent = `${epText} • ${formatWatchTime(decimalHours)} • ${currentStreak} ${streakLabel} streak`;
    }

    const qsEpisodes = document.getElementById('qs-episodes');
    const qsShorts = document.getElementById('qs-shorts');
    const qsUnique = document.getElementById('qs-unique');
    const qsWatchTime = document.getElementById('qs-watch-time');
    const qsStreak = document.getElementById('qs-streak');
    const qsLevel = document.getElementById('qs-level');

    const uniqueStartedCount = Object.keys(getTimestamps()).length;

    if (qsEpisodes) qsEpisodes.textContent = watchedCount;
    if (qsShorts) qsShorts.textContent = shortsCount;
    if (qsUnique) qsUnique.textContent = uniqueStartedCount;
    if (qsWatchTime) qsWatchTime.textContent = formatWatchTime(decimalHours);
    if (qsStreak) qsStreak.textContent = `${currentStreak} days`;
    if (qsLevel) qsLevel.textContent = level.title;

    const nextLabelEl = document.getElementById('qs-next-label');
    const nextCountEl = document.getElementById('qs-next-count');
    const nextBarEl = document.getElementById('qs-next-bar');
    if (nextLabelEl && nextCountEl && nextBarEl) {
        const tiers = [
            { target: 51, name: 'Soda Shop Regular' },
            { target: 301, name: "Bapuji's Favorite" },
            { target: 1000, name: 'Gokuldham Legend' }
        ];
        const nextTier = tiers.find((t) => watchedCount < t.target);
        if (nextTier) {
            const remaining = nextTier.target - watchedCount;
            const pct = Math.min(100, Math.max(2, Math.round((watchedCount / nextTier.target) * 100)));
            nextLabelEl.textContent = `${remaining} more to ${nextTier.name}`;
            nextCountEl.textContent = `${watchedCount} / ${nextTier.target}`;
            nextBarEl.style.width = `${pct}%`;
        } else {
            nextLabelEl.textContent = 'Highest rank unlocked: Gokuldham Legend';
            nextCountEl.textContent = `${watchedCount} eps`;
            nextBarEl.style.width = '100%';
        }
    }

    await syncCurrentUserStats();
    await renderLeaderboardList(displayHandle, watchedCount, decimalHours, level.title);
}

window.toggleFullScreen = function() {
    const docEl = document.documentElement;
    const isFullscreen = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;

    if (!isFullscreen) {
        const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
        if (typeof req === 'function') {
            const p = req.call(docEl);
            if (p && typeof p.catch === 'function') {
                p.catch((err) => console.warn(`Fullscreen error: ${err.message}`));
            }
        }
    } else {
        const exit = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
        if (typeof exit === 'function') {
            const p = exit.call(document);
            if (p && typeof p.catch === 'function') {
                p.catch((err) => console.warn(`Exit fullscreen error: ${err.message}`));
            }
        }
    }
};

window.saveUserHandle = async function() {
    const input = document.getElementById('user-handle-input');
    const btn = document.getElementById('save-handle-btn');
    const feedback = document.getElementById('handle-feedback');

    function setFeedback(msg, type = 'error') {
        if (feedback) {
            feedback.className = `handle-feedback handle-feedback--${type}`;
            feedback.innerHTML = `${type === 'error' ? '⚠️' : '✓'} <span>${escapeHTML(msg)}</span>`;
            feedback.style.display = 'flex';
        } else {
            showCustomToast(msg, type);
        }
        if (type === 'error' && input) {
            input.classList.remove('input-shake');
            void input.offsetWidth;
            input.classList.add('input-shake');
            setTimeout(() => input.classList.remove('input-shake'), 450);
        }
    }

    if (!input || !input.value.trim()) {
        setFeedback('Please enter a username.', 'error');
        return;
    }

    const newHandle = input.value.trim();
    if (newHandle.length < 2) {
        setFeedback('Name must be at least 2 characters.', 'error');
        input.focus();
        return;
    }
    if (newHandle.length > 30) {
        setFeedback('Name must be 30 characters or less.', 'error');
        input.focus();
        return;
    }
    if (newHandle.toLowerCase().startsWith('gokuldham resident') || newHandle === '@TMKOCSuperfan') {
        setFeedback('Please choose a personalized name or nickname.', 'error');
        input.focus();
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Checking...';
        btn.style.opacity = '0.7';
    }
    if (feedback) feedback.style.display = 'none';

    try {
        const myEps = getCompletedWatchedList().length;
        const currentSaved = (localStorage.getItem(STORAGE_HANDLE) || '').trim();
        const isKeepingSameHandle = hasUserSelectedCustomName() && currentSaved.toLowerCase() === newHandle.toLowerCase();
        const taken = isKeepingSameHandle ? false : await isHandleTaken(newHandle, getOrCreateUserId(), myEps);
        if (taken) {
            setFeedback(`"${newHandle}" is already taken by another fan. Please choose a unique name!`, 'error');
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Save';
                btn.style.opacity = '1';
            }
            input.focus();
            return;
        }
    } catch (e) {
        console.warn('Error checking handle uniqueness:', e);
    }

    localStorage.setItem(STORAGE_HANDLE, newHandle);
    localStorage.setItem(STORAGE_CUSTOM_NAME_SET, 'true');
    updateComposerIdentity();
    setFeedback(`Saved! Your leaderboard handle is now "${newHandle}".`, 'success');

    if (btn) {
        btn.textContent = 'Saved!';
        setTimeout(() => {
            btn.textContent = 'Save';
            btn.disabled = false;
            btn.style.opacity = '1';
        }, 1200);
    }

    syncCurrentUserStats().then(() => updateFanDashboard()).catch((e) => {
        console.warn('Sync error after saving handle:', e);
    });
};

export function hasUserSelectedCustomName() {
    if (localStorage.getItem(STORAGE_CUSTOM_NAME_SET) === 'true') {
        return true;
    }
    const current = (localStorage.getItem(STORAGE_HANDLE) || '').trim();
    if (current && !current.startsWith('Gokuldham resident') && current !== '@TMKOCSuperfan') {
        localStorage.setItem(STORAGE_CUSTOM_NAME_SET, 'true');
        return true;
    }
    return false;
}

export async function initNamePromptModal() {
    if (hasUserSelectedCustomName() || isAutomatedClient()) return;
    const startedAt = Date.now();
    if (await isPrivateBrowsingSession()) return;
    if (hasUserSelectedCustomName() || isAutomatedClient()) return;

    const modal = document.getElementById('name-prompt-modal');
    if (!modal) return;

    const input = document.getElementById('name-prompt-input');
    const submitBtn = document.getElementById('name-prompt-submit-btn');
    const skipBtn = document.getElementById('name-prompt-skip-btn');
    const closeBtn = document.getElementById('name-prompt-close-btn');
    const errorEl = document.getElementById('name-prompt-error');
    const form = document.getElementById('name-prompt-form');
    const modalBadge = document.getElementById('name-prompt-badge');
    const modalAvatarGrid = document.getElementById('name-prompt-avatar-grid');
    const modalAvatarLabel = document.getElementById('modal-selected-avatar-name');
    let modalSelectedAvatar = getSelectedAvatarId();

    function updateModalAvatarPreview() {
        const info = getAvatarInfo(modalSelectedAvatar);
        if (modalAvatarLabel) {
            modalAvatarLabel.textContent = info ? info.name : 'Initial';
        }
        if (modalBadge) {
            if (info && info.photo) {
                modalBadge.innerHTML = `<img src="${escapeHTML(info.photo)}" alt="${escapeHTML(info.name)}" class="gokuldham-avatar-img">`;
                modalBadge.style.background = info.bg;
                modalBadge.style.borderColor = info.color;
            } else {
                modalBadge.innerHTML = '<span style="font-size: 28px;">🏆</span>';
                modalBadge.style.background = '';
                modalBadge.style.borderColor = '';
            }
        }
        if (modalAvatarGrid) {
            modalAvatarGrid.innerHTML = renderAvatarPickerHTML(modalSelectedAvatar, true);
        }
    }

    if (modalAvatarGrid) {
        updateModalAvatarPreview();
        modalAvatarGrid.addEventListener('click', (e) => {
            const btn = e.target.closest('.avatar-picker-option');
            if (!btn || !btn.dataset.avatarChoice) return;
            modalSelectedAvatar = normalizeAvatarId(btn.dataset.avatarChoice);
            updateModalAvatarPreview();
        });
    }

    function closeModal() {
        modal.classList.remove('is-active');
        modal.setAttribute('aria-hidden', 'true');
        setTimeout(() => {
            modal.style.display = 'none';
        }, 300);
    }

    function openModal() {
        modal.style.display = 'flex';
        void modal.offsetWidth;
        modal.classList.add('is-active');
        modal.setAttribute('aria-hidden', 'false');
        setTimeout(() => {
            if (input) input.focus();
        }, 150);
    }

    async function handleSave() {
        if (!input) return;
        const val = input.value.trim();
        if (!val || val.length < 2) {
            if (errorEl) {
                errorEl.textContent = 'Please enter at least 2 characters.';
                errorEl.style.display = 'block';
            }
            input.focus();
            return;
        }
        if (val.length > 30) {
            if (errorEl) {
                errorEl.textContent = 'Name must be 30 characters or less.';
                errorEl.style.display = 'block';
            }
            input.focus();
            return;
        }
        if (val.toLowerCase().startsWith('gokuldham resident') || val === '@TMKOCSuperfan') {
            if (errorEl) {
                errorEl.textContent = 'Please choose a personalized name or nickname.';
                errorEl.style.display = 'block';
            }
            input.focus();
            return;
        }

        if (errorEl) errorEl.style.display = 'none';
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Checking availability...';
        }

        try {
            const myEps = getCompletedWatchedList().length;
            const taken = await isHandleTaken(val, getOrCreateUserId(), myEps);
            if (taken) {
                if (errorEl) {
                    errorEl.textContent = `"${val}" is already taken. Please choose a unique name!`;
                    errorEl.style.display = 'block';
                }
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Join Leaderboard';
                }
                input.focus();
                return;
            }
        } catch (e) {
            console.warn('Error checking handle uniqueness:', e);
        }

        localStorage.setItem(STORAGE_HANDLE, val);
        localStorage.setItem(STORAGE_CUSTOM_NAME_SET, 'true');
        setSelectedAvatarId(modalSelectedAvatar);
        refreshAvatarPickersUI();

        const sidebarInput = document.getElementById('user-handle-input');
        if (sidebarInput) sidebarInput.value = val;

        closeModal();

        syncCurrentUserStats().then(() => updateFanDashboard()).catch((e) => {
            console.warn('Sync after name prompt error:', e);
        });
    }

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSave();
    });
    submitBtn?.addEventListener('click', (e) => {
        e.preventDefault();
        handleSave();
    });
    input?.addEventListener('input', () => {
        if (errorEl) errorEl.style.display = 'none';
    });
    input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleSave();
        } else if (e.key === 'Escape') {
            closeModal();
        }
    });
    skipBtn?.addEventListener('click', closeModal);
    closeBtn?.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    const remainingDelay = Math.max(0, 600 - (Date.now() - startedAt));
    setTimeout(() => {
        if (isWatchViewOpenFn()) return;
        openModal();
    }, remainingDelay);
}

window.copyShareCardText = function() {
    const handle = localStorage.getItem(STORAGE_HANDLE) || '@TMKOCSuperfan';
    const completedList = getCompletedWatchedList();
    const completedShorts = getCompletedShortsList();
    const count = completedList.length;
    const shortsCount = completedShorts.length;
    const totalSecs = getExactWatchSeconds();
    const hours = totalSecs / 3600;
    const level = getFanLevel(count);

    const countText = shortsCount > 0 ? `${count} full episodes + ${shortsCount} clips` : `${count} episodes`;
    const shareText = `I've watched ${countText} (${formatWatchTime(hours)}) of TMKOC on Daily Dose! My Fan Level: ${level.title} (${handle}). Check your level at CodeMasterAbhishek.github.io/Daily-Dose-of-TMOCK/`;

    navigator.clipboard.writeText(shareText).then(() => {
        showCustomToast('Copied Social Share Card text to clipboard!', 'success');
    });
};
