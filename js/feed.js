/**
 * Episodes and Storylines grid rendering and card availability badge updates.
 */
import { attachImageFallbackHandler, EPISODE_FALLBACK_THUMB, escapeHTML, parseDurationSeconds } from './utils.js?v=52';
import {
    getArticleByEpNumber,
    getArticleById,
    getCheckerCache,
    getCompletedShortsList,
    getCompletedWatchedList,
    getEffectiveDurationInfo,
    getTimestamps,
    isEpisodeSaved,
    toggleSaveEpisode
} from './storage.js?v=52';

let feedHooks = {
    onCardObserve: null,
    onCardPointerDown: null,
    onCardHover: null,
    onClearPendingQueue: null
};

export function registerFeedHooks(hooks) {
    feedHooks = { ...feedHooks, ...hooks };
}

const ULTRA_SHORT_THRESHOLD_SECS = 300;

export function getDurationBadgeHTML(article, cache = getCheckerCache()) {
    const info = getEffectiveDurationInfo(article, cache);
    if (info.isClip) {
        return `${info.timeText} <span style="font-size: 8px; opacity: 0.85; margin-left: 2px;">(CLIP)</span>`;
    }
    return info.timeText;
}

export function updateCardElementStatus(article) {
    if (!article) return;
    try {
        const card = document.querySelector(`.card[data-id="${article.id}"]`);
        if (!card) return;
        const info = getEffectiveDurationInfo(article);
        card.classList.toggle('ep-unavailable', info.allUnavailable);
        const durationBadge = card.querySelector('.card-duration-badge');
        if (durationBadge) {
            durationBadge.innerHTML = getDurationBadgeHTML(article) || '21:45';
        }
    } catch (e) {}
}

export function refreshAllSavedButtons() {
    try {
        document.querySelectorAll('.card-save-btn[data-save-ep-id]').forEach((btn) => {
            const id = btn.dataset.saveEpId;
            const saved = isEpisodeSaved(id);
            btn.classList.toggle('is-saved', saved);
            btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
            btn.title = saved ? 'Remove from Saved' : 'Save to Watch Later';
        });
    } catch (e) {}
}

export function refreshAllRenderedCards() {
    try {
        const cache = getCheckerCache();
        document.querySelectorAll('.card[data-id]').forEach((card) => {
            const id = card.getAttribute('data-id');
            const article = getArticleById(id);
            if (!article) return;
            const info = getEffectiveDurationInfo(article, cache);
            card.classList.toggle('ep-unavailable', info.allUnavailable);
            const durationBadge = card.querySelector('.card-duration-badge');
            if (durationBadge) {
                durationBadge.innerHTML = getDurationBadgeHTML(article, cache) || '21:45';
            }
        });
    } catch (e) {}
}

function createCardHTML(article, context = null) {
    const imageUrl = article.image;
    const cache = context ? context.cache : getCheckerCache();
    const durInfo = getEffectiveDurationInfo(article, cache);
    const epSecs = durInfo.secs || parseDurationSeconds(article.durationText, 1260);
    const isCurrentEpShort = epSecs > 0 && epSecs < ULTRA_SHORT_THRESHOLD_SECS;

    let readClass = '';
    const completedSet = context ? context.completedSet : new Set(getCompletedWatchedList());
    const completedShortsSet = context && context.completedShortsSet ? context.completedShortsSet : new Set(getCompletedShortsList());

    if (completedSet.has(article.id)) {
        readClass = 'read-article watched-article';
    } else if (completedShortsSet.has(article.id)) {
        readClass = isCurrentEpShort ? 'watched-clip-article' : 'clip-watched-upgrade-article';
    }

    const unavailableClass = durInfo.allUnavailable ? 'ep-unavailable' : '';
    const displayDuration = getDurationBadgeHTML(article, cache);

    const timestamps = context ? context.timestamps : getTimestamps();
    let savedTimeSec = timestamps[article.id] || 0;

    if (completedShortsSet.has(article.id) && !completedSet.has(article.id) && !isCurrentEpShort && savedTimeSec <= 720) {
        savedTimeSec = 0;
    }

    const progressPercent = savedTimeSec ? Math.min(100, Math.round((savedTimeSec / epSecs) * 100)) : 0;
    const epHref = `?ep=${encodeURIComponent(article.epNumber)}`;
    const safeId = escapeHTML(article.id);
    const saved = context && context.savedSet ? context.savedSet.has(article.id) : isEpisodeSaved(article.id);

    return `
        <article class="card ${readClass} ${unavailableClass}" data-id="${safeId}" data-category="${escapeHTML(article.category).toLowerCase()}">
            <a href="${epHref}" class="card-img-wrap" data-play-ep-id="${safeId}">
                <img src="${escapeHTML(imageUrl)}" alt="${escapeHTML(article.title)}" loading="lazy" class="card-img">
                <button type="button" class="card-save-btn${saved ? ' is-saved' : ''}" data-save-ep-id="${safeId}" aria-pressed="${saved ? 'true' : 'false'}" title="${saved ? 'Remove from Saved' : 'Save to Watch Later'}" aria-label="Save Episode ${article.epNumber}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>
                </button>
                <span class="card-duration-badge">${displayDuration || '21:45'}</span>
                ${progressPercent > 0 ? `<div class="card-progress-container"><div class="card-progress-bar" style="width: ${progressPercent}%;"></div></div>` : ''}
            </a>
            <div class="card-content">
                <div class="card-meta">
                    <span class="card-source" style="font-weight: 800; color: var(--text-primary); text-transform: uppercase; letter-spacing: 0.5px;">EP ${article.epNumber}</span>
                    <span>•</span>
                    <span class="card-date">${escapeHTML(article.airDate) || ''}</span>
                </div>
                <h2 class="card-title">
                    <a href="${epHref}" data-play-ep-id="${safeId}">${escapeHTML(article.title)}</a>
                </h2>
            </div>
        </article>
    `;
}

function ensureContainerListeners(container) {
    attachImageFallbackHandler(container);
    if (!container || container.dataset.hoverPrecheckAttached) return;
    container.dataset.hoverPrecheckAttached = 'true';
    let lastHoveredCardId = null;
    let hoverPrecheckTimer = null;

    container.addEventListener('click', (e) => {
        const saveTrigger = e.target.closest('[data-save-ep-id]');
        if (saveTrigger) {
            e.preventDefault();
            e.stopPropagation();
            toggleSaveEpisode(saveTrigger.dataset.saveEpId);
            refreshAllSavedButtons();
            return;
        }

        const epTrigger = e.target.closest('a[data-play-ep-id]');
        if (epTrigger) {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                return;
            }
            e.preventDefault();
            window.playEpisode?.(epTrigger.dataset.playEpId);
            return;
        }

        const arcPlayTrigger = e.target.closest('[data-arc-play-id]');
        if (arcPlayTrigger) {
            e.preventDefault();
            e.stopPropagation();
            window.playStorylineArc?.(arcPlayTrigger.dataset.arcPlayId);
            return;
        }

        const arcTrigger = e.target.closest('[data-arc-id]');
        if (arcTrigger) {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                return;
            }
            e.preventDefault();
            window.viewStorylineDetail?.(arcTrigger.dataset.arcId);
        }
    });

    container.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.card[data-id]')) return;
        if (hoverPrecheckTimer) {
            clearTimeout(hoverPrecheckTimer);
            hoverPrecheckTimer = null;
        }
        if (feedHooks.onCardPointerDown) feedHooks.onCardPointerDown();
    });

    container.addEventListener('mouseover', (e) => {
        const card = e.target.closest('.card[data-id]');
        if (!card) return;
        const id = card.getAttribute('data-id');
        if (!id || id === lastHoveredCardId) return;
        lastHoveredCardId = id;
        if (hoverPrecheckTimer) clearTimeout(hoverPrecheckTimer);
        hoverPrecheckTimer = setTimeout(() => {
            hoverPrecheckTimer = null;
            if (feedHooks.onCardHover) feedHooks.onCardHover(id);
        }, 220);
    });

    container.addEventListener('mouseleave', () => {
        lastHoveredCardId = null;
        if (hoverPrecheckTimer) {
            clearTimeout(hoverPrecheckTimer);
            hoverPrecheckTimer = null;
        }
    });
}

export function renderArticles(articles, containerId, append = false) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!append) {
        container.innerHTML = '';
        if (feedHooks.onClearPendingQueue) feedHooks.onClearPendingQueue();
    }

    ensureContainerListeners(container);

    if (articles.length === 0 && !append) {
        container.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 4rem 1rem; opacity: 0.6;">No episodes found matching your search.</div>';
        return;
    }

    const fragment = document.createDocumentFragment();
    const tempDiv = document.createElement('div');

    const completedSet = new Set(getCompletedWatchedList());
    const completedShortsSet = new Set(getCompletedShortsList());
    const cache = getCheckerCache();
    const timestamps = getTimestamps();
    let savedSet = new Set();
    try {
        const rawSaved = JSON.parse(localStorage.getItem('tmkoc_saved_episodes') || '[]');
        if (Array.isArray(rawSaved)) {
            savedSet = new Set(rawSaved.map(item => String(item && typeof item === 'object' ? item.id : item)));
        }
    } catch { }
    const context = { completedSet, completedShortsSet, cache, timestamps, savedSet };

    articles.forEach((article) => {
        tempDiv.innerHTML = createCardHTML(article, context);
        const cardElem = tempDiv.firstElementChild;
        fragment.appendChild(cardElem);
        if (feedHooks.onCardObserve) feedHooks.onCardObserve(cardElem);
    });

    container.appendChild(fragment);
}

window.allStorylinesMap = {};

window.viewStorylineDetail = function(arcId) {
    const storyline = window.allStorylinesMap[arcId];
    if (!storyline) return;
    window.dispatchEvent(new CustomEvent('selectStorylineArc', { detail: storyline }));
};

export function renderStorylinesGrid(storylines, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    ensureContainerListeners(container);
    container.innerHTML = '';
    window.allStorylinesMap = {};

    if (!storylines || storylines.length === 0) {
        container.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 4rem 1rem; opacity: 0.6;">No storylines found.</div>';
        return;
    }

    const fragment = document.createDocumentFragment();

    storylines.forEach((arc) => {
        window.allStorylinesMap[arc.id] = arc;
        const coverEpObj = getArticleByEpNumber(arc.coverEp) || getArticleByEpNumber(arc.startEp);
        const coverImg = coverEpObj ? coverEpObj.image : EPISODE_FALLBACK_THUMB;

        const card = document.createElement('article');
        card.className = 'card storyline-card';
        card.dataset.arcId = arc.id;
        card.style.cursor = 'pointer';

        card.innerHTML = `
            <div class="card-img-wrap">
                <img src="${escapeHTML(coverImg)}" alt="${escapeHTML(arc.title)}" loading="lazy" class="card-img">
                <span class="card-duration-badge" style="background: rgba(15,23,42,0.85); font-weight: 800;">${arc.totalEpisodes} EPISODES</span>
            </div>
            <div class="card-content">
                <div class="card-meta" style="display: flex; align-items: center; justify-content: space-between;">
                    <span class="card-source" style="font-weight: 800; color: var(--text-primary); text-transform: uppercase;">EP ${arc.startEp} TO EP ${arc.endEp}</span>
                    ${arc.rating ? `<span class="card-source" style="font-weight: 800; color: #f59e0b; background: rgba(245,158,11,0.12); padding: 2px 6px; border-radius: 4px; font-size: 11px;">⭐ ${arc.rating}/10</span>` : ''}
                </div>
                <h2 class="card-title" style="margin-top: 4px;">
                    <a href="#storyline-${encodeURIComponent(arc.id)}" data-arc-id="${escapeHTML(arc.id)}">${escapeHTML(arc.title)}</a>
                </h2>
                ${arc.description ? `<p style="font-size: 12px; opacity: 0.75; margin-top: 6px; line-height: 1.4; color: var(--text-primary);">${escapeHTML(arc.description)}</p>` : ''}
                <div class="storyline-card__actions">
                    <button type="button" class="storyline-play-all-btn" data-arc-play-id="${escapeHTML(arc.id)}" title="Play all episodes in sequence">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        Play All
                    </button>
                    <span class="storyline-view-hint">View Episodes →</span>
                </div>
            </div>
        `;

        fragment.appendChild(card);
    });

    container.appendChild(fragment);
}

window.addEventListener('tmkoc:library-updated', refreshAllSavedButtons);
