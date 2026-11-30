/**
 * Dedicated Watch History view allowing quick filtering and direct episode playback/resume.
 */
import {
    clearWatchHistory,
    getEffectiveDurationInfo,
    getWatchHistory,
    removeWatchHistoryItem
} from './storage.js?v=57';
import {
    attachImageFallbackHandler,
    escapeHTML,
    formatTimestampShort,
    getRelativeTime,
    parseDurationSeconds,
    showCustomToast
} from './utils.js?v=57';

let activeHistoryFilter = 'all';
let activeHistoryQuery = '';

function createHistoryCardHTML(entry) {
    const { id, article, durationSecs, completed, isShortCompleted, watchedAt } = entry;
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
                : '<span class="history-status">Opened</span>';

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
        <article class="history-card" data-history-id="${safeId}">
            <a href="${epHref}" class="history-card__thumb-wrap" data-history-play="${safeId}">
                <img src="${escapeHTML(article.image)}" alt="${escapeHTML(article.title)}" loading="lazy" class="history-card__thumb">
                <span class="history-card__play-overlay" aria-hidden="true">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </span>
                <span class="card-duration-badge">${badgeLabel}</span>
                ${progressPct > 0 ? `<div class="card-progress-container"><div class="card-progress-bar" style="width: ${progressPct}%;"></div></div>` : ''}
            </a>
            <div class="history-card__body">
                <div class="history-card__top">
                    <span class="history-card__ep">EP ${article.epNumber} • ${escapeHTML(getRelativeTime(watchedAt))}</span>
                    <button type="button" class="history-remove-btn" data-history-remove="${safeId}" title="Remove from watch history" aria-label="Remove Episode ${article.epNumber} from watch history">✕</button>
                </div>
                <h3 class="history-card__title">
                    <a href="${epHref}" data-history-play="${safeId}">${escapeHTML(article.title)}</a>
                </h3>
                <div class="history-card__meta">
                    ${statusBadge}
                </div>
                <div class="history-card__actions">
                    <button type="button" class="history-play-btn" data-history-play="${safeId}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        ${escapeHTML(playLabel)}
                    </button>
                    ${durationSecs > 10 ? `<button type="button" class="history-restart-btn" data-history-restart="${safeId}" title="Watch from beginning">From Start</button>` : ''}
                </div>
            </div>
        </article>
    `;
}

export function renderWatchHistoryView() {
    const listEl = document.getElementById('history-list');
    const countEl = document.getElementById('history-count');
    const clearBtn = document.getElementById('clear-history-btn');
    if (!listEl) return;

    attachImageFallbackHandler(listEl);

    const fullHistory = getWatchHistory();
    if (clearBtn) {
        clearBtn.style.display = fullHistory.length > 0 ? 'inline-flex' : 'none';
    }

    const totalAll = fullHistory.length;
    const totalCompleted = fullHistory.filter((entry) => Boolean(entry.completed)).length;
    const totalInProgress = totalAll - totalCompleted;

    const filterCounts = {
        all: `All (${totalAll})`,
        in_progress: `In Progress (${totalInProgress})`,
        completed: `Completed (${totalCompleted})`
    };
    document.querySelectorAll('#history-view .history-filter-btn').forEach((btn) => {
        const key = btn.dataset.historyFilter;
        if (filterCounts[key]) btn.textContent = filterCounts[key];
    });

    const filtered = fullHistory.filter((entry) => {
        if (activeHistoryFilter === 'completed' && !entry.completed) return false;
        if (activeHistoryFilter === 'in_progress' && entry.completed) return false;
        if (activeHistoryQuery) {
            const q = activeHistoryQuery.toLowerCase();
            const matchEp = String(entry.epNumber).includes(q);
            const matchTitle = String(entry.article.title || '').toLowerCase().includes(q);
            if (!matchEp && !matchTitle) return false;
        }
        return true;
    });

    if (countEl) {
        const countWord = totalAll === 1 ? '1 episode' : `${totalAll} episodes`;
        countEl.textContent = totalAll > 0
            ? `Resume right where you left off · ${countWord}`
            : 'No watched episodes yet';
    }

    if (fullHistory.length === 0) {
        listEl.innerHTML = `
            <div class="history-empty">
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <h4>Your watch history is empty</h4>
                <p>Open any TMKOC episode to track progress and resume directly from here anytime.</p>
                <button type="button" id="history-browse-btn" class="fan-card-primary-btn">Browse Episodes</button>
            </div>
        `;
        return;
    }

    if (filtered.length === 0) {
        listEl.innerHTML = '<div class="history-empty"><p>No episodes match this history filter.</p></div>';
        return;
    }

    listEl.innerHTML = `<div class="history-grid">${filtered.map(createHistoryCardHTML).join('')}</div>`;
}

export function initHistoryView({ onBrowseEpisodes } = {}) {
    const viewEl = document.getElementById('history-view');
    if (!viewEl || viewEl.dataset.historyBound) return;
    viewEl.dataset.historyBound = 'true';

    const listEl = document.getElementById('history-list');
    const searchInput = document.getElementById('history-search-input');
    const clearBtn = document.getElementById('clear-history-btn');

    viewEl.querySelectorAll('.history-filter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            activeHistoryFilter = btn.dataset.historyFilter || 'all';
            viewEl.querySelectorAll('.history-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
            renderWatchHistoryView();
        });
    });

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            activeHistoryQuery = searchInput.value.trim();
            renderWatchHistoryView();
        });
    }

    const clearModal = document.getElementById('clear-history-modal');
    const clearModalDesc = document.getElementById('clear-history-modal-desc');
    const clearCancelBtn = document.getElementById('clear-history-cancel-btn');
    const clearConfirmBtn = document.getElementById('clear-history-confirm-btn');

    function closeClearHistoryModal() {
        if (!clearModal) return;
        clearModal.classList.remove('is-active');
        clearModal.setAttribute('aria-hidden', 'true');
        setTimeout(() => {
            if (!clearModal.classList.contains('is-active')) {
                clearModal.style.display = 'none';
            }
        }, 180);
    }

    function openClearHistoryModal() {
        if (!clearModal) return;
        const count = getWatchHistory().length;
        if (clearModalDesc) {
            const epText = count === 1 ? '1 episode' : `${count} episodes`;
            clearModalDesc.textContent = `Are you sure you want to remove all ${epText} from your Watch History? Your leaderboard rank and total watch stats will stay safe.`;
        }
        clearModal.style.display = 'flex';
        void clearModal.offsetWidth;
        clearModal.classList.add('is-active');
        clearModal.setAttribute('aria-hidden', 'false');
        setTimeout(() => clearCancelBtn?.focus(), 40);
    }

    if (clearBtn) {
        clearBtn.addEventListener('click', openClearHistoryModal);
    }
    clearCancelBtn?.addEventListener('click', closeClearHistoryModal);
    clearModal?.addEventListener('click', (e) => {
        if (e.target === clearModal) closeClearHistoryModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && clearModal?.classList.contains('is-active')) {
            closeClearHistoryModal();
        }
    });
    clearConfirmBtn?.addEventListener('click', () => {
        clearWatchHistory();
        closeClearHistoryModal();
        renderWatchHistoryView();
        showCustomToast('Watch history cleared.', 'success');
    });

    if (listEl) {
        listEl.addEventListener('click', (e) => {
            if (e.target.closest('#history-browse-btn')) {
                if (typeof onBrowseEpisodes === 'function') onBrowseEpisodes();
                return;
            }

            const removeBtn = e.target.closest('[data-history-remove]');
            if (removeBtn) {
                e.preventDefault();
                e.stopPropagation();
                removeWatchHistoryItem(removeBtn.dataset.historyRemove);
                renderWatchHistoryView();
                showCustomToast('Removed from watch history.', 'success');
                return;
            }

            const restartBtn = e.target.closest('[data-history-restart]');
            if (restartBtn) {
                e.preventDefault();
                window.playEpisode?.(restartBtn.dataset.historyRestart, {
                    startSecondsOverride: 0,
                    returnView: 'history-view'
                });
                return;
            }

            const playTrigger = e.target.closest('[data-history-play]');
            if (playTrigger) {
                if (playTrigger.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
                    return;
                }
                e.preventDefault();
                window.playEpisode?.(playTrigger.dataset.historyPlay, {
                    returnView: 'history-view'
                });
            }
        });
    }

    window.addEventListener('tmkoc:history-updated', () => {
        if (viewEl.style.display !== 'none') {
            renderWatchHistoryView();
        }
    });
}
