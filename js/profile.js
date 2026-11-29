/**
 * Fan Profile, Global Leaderboard, Avatar Pickers, Name Prompt Modal, and Superfan Card Preview/Export.
 */
import {
    fetchGlobalLeaderboard,
    fetchUserGlobalRank,
    getOrCreateUserId,
    isHandleTaken,
    isSupabaseConfigured,
    saveUserAvatarToCloud,
    setEpisodeReaction,
    syncUserToCloud
} from './supabase.js?v=50';
import {
    getAvatarInfo,
    getSelectedAvatarId,
    normalizeAvatarId,
    renderAvatarBadgeHTML,
    renderAvatarPickerHTML,
    setSelectedAvatarId
} from './avatars.js?v=50';
import { downloadFanCardPNG, generateFanCardCanvas } from './fan-card.js?v=50';
import { refreshOwnCommentAvatars, updateComposerIdentity } from './comments.js?v=50';
import {
    getCompletedShortsList,
    getCompletedWatchedList,
    getCurrentCommentHandle,
    getEffectiveDurationInfo,
    getExactWatchSeconds,
    getFanLevel,
    getLikedEpisodes,
    getSavedEpisodes,
    getStreakData,
    getTimestamps,
    getUserBio,
    getUserFavoriteTag,
    setUserBio,
    setUserFavoriteTag,
    STORAGE_CUSTOM_NAME_SET,
    STORAGE_HANDLE,
    toggleSaveEpisode
} from './storage.js?v=50';
import {
    attachImageFallbackHandler,
    escapeHTML,
    formatTimestampShort,
    formatWatchTime,
    getRelativeTime,
    parseDurationSeconds,
    showCustomToast
} from './utils.js?v=50';

let isWatchViewOpenFn = () => false;
let profileHooks = {};

export function registerProfileWatchChecker(fn) {
    isWatchViewOpenFn = fn;
}

export function registerProfileHooks(hooks = {}) {
    profileHooks = { ...profileHooks, ...hooks };
}

export async function syncCurrentUserStats() {
    try {
        const completed = getCompletedWatchedList();
        const count = completed.length;
        const totalSecs = getExactWatchSeconds();
        const hours = totalSecs / 3600;
        const savedHandle = localStorage.getItem(STORAGE_HANDLE);

        if (count === 0 && totalSecs === 0 && !savedHandle) {
            return { success: false, reason: 'no_activity' };
        }

        let handle = savedHandle;
        if (!handle || !handle.trim()) {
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
        } else {
            handle = handle.trim();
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
                    const fetchedRank = await fetchUserGlobalRank(userCount, userHours);
                    if (fetchedRank) userRank = fetchedRank.toLocaleString();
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
    if (watchedCount > 0 || totalSecs > 0) {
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
        toolbarId: 'saved-toolbar',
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
        toolbarId: 'liked-toolbar',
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

function createLibraryCardHTML(entry, kind) {
    const cfg = LIBRARY_TAB_CONFIG[kind];
    const { id, article, durationSecs, completed, isShortCompleted } = entry;
    const epSecs = parseDurationSeconds(article.durationText, 1260);
    const progressPct = completed
        ? 100
        : (durationSecs > 0 ? Math.min(100, Math.round((durationSecs / Math.max(1, epSecs)) * 100)) : 0);

    const statusBadge = completed
        ? '<span class="history-status history-status--done">✓ Watched</span>'
        : isShortCompleted
            ? '<span class="history-status history-status--clip">Clip Watched</span>'
            : durationSecs > 10
                ? `<span class="history-status history-status--progress">Paused at ${formatTimestampShort(durationSecs)}</span>`
                : `<span class="history-status">${escapeHTML(cfg.emptyStatus)}</span>`;

    const playLabel = durationSecs > 10 && !completed
        ? `Resume (${formatTimestampShort(durationSecs)})`
        : completed
            ? 'Watch Again'
            : 'Watch Now';

    const safeId = escapeHTML(id);
    const epHref = `?ep=${encodeURIComponent(article.epNumber)}`;
    const durInfo = getEffectiveDurationInfo(article);
    const badgeLabel = durInfo.isClip ? `${escapeHTML(durInfo.timeText)} (CLIP)` : escapeHTML(durInfo.timeText || '21:45');

    return `
        <article class="history-card" data-lib-id="${safeId}" data-lib-kind="${kind}">
            <a href="${epHref}" class="history-card__thumb-wrap" data-lib-play="${safeId}">
                <img src="${escapeHTML(article.image)}" alt="${escapeHTML(article.title)}" loading="lazy" class="history-card__thumb">
                <span class="history-card__play-overlay" aria-hidden="true">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </span>
                <span class="card-duration-badge">${badgeLabel}</span>
                ${progressPct > 0 ? `<div class="card-progress-container"><div class="card-progress-bar" style="width: ${progressPct}%;"></div></div>` : ''}
            </a>
            <div class="history-card__body">
                <div class="history-card__top">
                    <span class="history-card__ep">${escapeHTML(cfg.metaText(entry))}</span>
                </div>
                <h3 class="history-card__title">
                    <a href="${epHref}" data-lib-play="${safeId}">${escapeHTML(article.title)}</a>
                </h3>
                <div class="history-card__meta">
                    ${statusBadge}
                </div>
                <div class="history-card__actions">
                    <button type="button" class="history-play-btn" data-lib-play="${safeId}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        ${escapeHTML(playLabel)}
                    </button>
                    <button type="button" class="history-restart-btn profile-lib-remove-btn" data-lib-remove="${safeId}" data-lib-kind="${kind}" title="${escapeHTML(cfg.removeTitle)}">${escapeHTML(cfg.removeLabel)}</button>
                </div>
            </div>
        </article>
    `;
}

function renderLibraryTab(kind) {
    const cfg = LIBRARY_TAB_CONFIG[kind];
    if (!cfg) return 0;

    const listEl = document.getElementById(cfg.listId);
    const toolbarEl = document.getElementById(cfg.toolbarId);
    const countEl = document.getElementById(cfg.countId);
    const entries = cfg.getEntries();

    if (!listEl) return entries.length;
    attachImageFallbackHandler(listEl);

    if (toolbarEl) {
        toolbarEl.style.display = entries.length > 0 ? 'flex' : 'none';
    }

    const query = (profileLibraryQuery[kind] || '').trim().toLowerCase();
    const filtered = query
        ? entries.filter((entry) => {
            const title = (entry.article?.title || '').toLowerCase();
            const desc = (entry.article?.description || '').toLowerCase();
            const epStr = String(entry.epNumber || '');
            return title.includes(query) || desc.includes(query) || epStr.includes(query);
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

    listEl.innerHTML = `<div class="history-grid">${filtered.map((entry) => createLibraryCardHTML(entry, kind)).join('')}</div>`;
    return entries.length;
}

function refreshProfileLibraryUI() {
    const savedCount = getSavedEpisodes().length;
    const likedCount = getLikedEpisodes().length;

    const savedStatEl = document.getElementById('ig-stat-saved');
    const savedTabCountEl = document.getElementById('profile-tab-count-saved');
    const likedTabCountEl = document.getElementById('profile-tab-count-liked');

    if (savedStatEl) savedStatEl.textContent = String(savedCount);
    if (savedTabCountEl) savedTabCountEl.textContent = String(savedCount);
    if (likedTabCountEl) likedTabCountEl.textContent = String(likedCount);

    renderLibraryTab('saved');
    renderLibraryTab('liked');
}

function switchProfileTab(tabName) {
    const validTabs = ['saved', 'liked', 'stats'];
    activeProfileTab = validTabs.includes(tabName) ? tabName : 'saved';

    document.querySelectorAll('[data-profile-tab]').forEach((btn) => {
        const isActive = btn.dataset.profileTab === activeProfileTab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    validTabs.forEach((key) => {
        const panel = document.getElementById(`profile-tab-${key}`);
        if (panel) {
            panel.style.display = key === activeProfileTab ? 'block' : 'none';
        }
    });

    if (activeProfileTab === 'saved' || activeProfileTab === 'liked') {
        renderLibraryTab(activeProfileTab);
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

function bindProfileInteractions() {
    if (!libraryListenerBound) {
        libraryListenerBound = true;
        window.addEventListener('tmkoc:library-updated', refreshProfileLibraryUI);
    }

    const profileView = document.getElementById('profile-view');
    if (profileView && !profileView.dataset.profileBound) {
        profileView.dataset.profileBound = 'true';

        profileView.addEventListener('click', async (e) => {
            const tabBtn = e.target.closest('[data-profile-tab]');
            if (tabBtn) {
                switchProfileTab(tabBtn.dataset.profileTab);
                return;
            }

            const jumpBtn = e.target.closest('[data-profile-tab-jump]');
            if (jumpBtn) {
                switchProfileTab(jumpBtn.dataset.profileTabJump);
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

            if (e.target.closest('[data-profile-browse]')) {
                if (typeof profileHooks.onBrowseEpisodes === 'function') {
                    profileHooks.onBrowseEpisodes();
                }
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
                    showCustomToast('Removed from Saved', 'success');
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
                    returnView: 'profile-view'
                });
            }
        });

        ['saved', 'liked'].forEach((kind) => {
            const input = document.getElementById(LIBRARY_TAB_CONFIG[kind].searchId);
            if (input) {
                input.addEventListener('input', () => {
                    profileLibraryQuery[kind] = input.value;
                    renderLibraryTab(kind);
                });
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

    let savedHandle = localStorage.getItem(STORAGE_HANDLE);
    if (!savedHandle) {
        let nextUserNumber = 1;
        try {
            const lbData = await fetchGlobalLeaderboard(1);
            if (lbData && lbData.totalCount !== undefined) {
                nextUserNumber = lbData.totalCount + 1;
            }
        } catch (e) {}
        savedHandle = `Gokuldham resident ${nextUserNumber}`;
        localStorage.setItem(STORAGE_HANDLE, savedHandle);
    }

    const handleInput = document.getElementById('user-handle-input');
    if (handleInput && (!handleInput.value || document.activeElement !== handleInput)) {
        handleInput.value = savedHandle;
    }

    bindSidebarAvatarPicker();
    bindFanCardControls();
    bindProfileInteractions();

    const streakStats = getStreakData();
    updateInstagramProfileUI({
        savedHandle,
        watchedCount,
        shortsCount,
        totalWatchSecs,
        streakCount: streakStats.current || 0,
        levelTitle: level.title
    });
    refreshProfileLibraryUI();

    if (savedHandle && !savedHandle.startsWith('Gokuldham resident') && savedHandle !== '@TMKOCSuperfan') {
        isHandleTaken(savedHandle, getOrCreateUserId(), watchedCount).then((taken) => {
            const feedback = document.getElementById('handle-feedback');
            if (feedback) {
                if (taken) {
                    feedback.className = 'handle-feedback handle-feedback--error';
                    feedback.innerHTML = `⚠️ <span><strong>"${escapeHTML(savedHandle)}"</strong> is already claimed by another fan on the Leaderboard. Please choose a unique name!</span>`;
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
        heroAvatarSlot.innerHTML = renderAvatarBadgeHTML(getSelectedAvatarId(), savedHandle, 'lg', 'profile-hero__avatar');
    }
    if (heroNameEl) heroNameEl.textContent = savedHandle;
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
    await renderLeaderboardList(savedHandle, watchedCount, decimalHours, level.title);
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

export function initNamePromptModal() {
    if (hasUserSelectedCustomName()) return;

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

    setTimeout(() => {
        if (isWatchViewOpenFn()) return;
        openModal();
    }, 600);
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
