import { didLastEpisodesFetchFail, fetchNewsData, fetchStorylines } from './api.js?v=68';
import { refreshAllRenderedCards, renderArticles, renderStorylinesGrid } from './feed.js?v=73';
import { initHistoryView, renderWatchHistoryView } from './history.js?v=73';
import { initPlayer, playEpisodeByParam } from './player.js?v=73';
import {
    initNamePromptModal,
    registerProfileHooks,
    renderStandaloneLibraryView,
    updateFanDashboard
} from './profile.js?v=73';
import {
    attachStorylineSearchContext,
    parseSearchQuery,
    scoreEpisodeSearch,
    scoreStorylineSearch,
    warmSearchIndexes
} from './search.js?v=68';
import { openStorylineShare } from './share.js?v=68';
import {
    getArticleByEpNumber,
    getCheckerCache,
    getCompletedWatchedList,
    getContinueWatchingEpisodes,
    getEffectiveDurationInfo,
    getUserCountryCode,
    initializeIpCache,
    isEpisodeSaved,
    registerMasterArticles,
    registerMasterStorylines,
    toggleSaveEpisode
} from './storage.js?v=73';
import {
    attachImageFallbackHandler,
    EPISODE_FALLBACK_THUMB,
    escapeHTML,
    formatTimestampShort,
    getRelativeTime,
    parseDurationSeconds,
    showCustomToast
} from './utils.js?v=68';

// Setup current year in footer
const yearEl = document.getElementById('year');
if (yearEl) yearEl.textContent = new Date().getFullYear();

// Theme Management (Light / Dark Mode matching DailyBrief)
const themeToggle = document.getElementById('theme-toggle');
const htmlEl = document.documentElement;

const ICONS = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>'
};

function setTheme(isDark) {
    if (isDark) {
        htmlEl.setAttribute('data-theme', 'dark');
        if (themeToggle) themeToggle.innerHTML = ICONS.sun;
        localStorage.setItem('theme', 'dark');
    } else {
        htmlEl.setAttribute('data-theme', 'light');
        if (themeToggle) themeToggle.innerHTML = ICONS.moon;
        localStorage.setItem('theme', 'light');
    }
}

const savedTheme = localStorage.getItem('theme');
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;

if (savedTheme === 'dark' || (!savedTheme && prefersDark)) {
    setTheme(true);
} else {
    setTheme(false);
}

if (themeToggle) {
    themeToggle.addEventListener('click', () => {
        const isDark = htmlEl.getAttribute('data-theme') === 'dark';
        setTheme(!isDark);
    });
}

// State
let allArticles = [];
let allStorylines = [];
let activeStorylineArc = null;
let activeEpRange = null;
let epRangeControlsBound = false;
let searchQuery = '';
const rawSavedCategory = sessionStorage.getItem('currentCategory') || 'all';
let currentCategory = ['all', 'storylines'].includes(rawSavedCategory) ? rawSavedCategory : 'all';
if (rawSavedCategory !== currentCategory) {
    try { sessionStorage.setItem('currentCategory', currentCategory); } catch (e) {}
}
let currentSort = 'newest';
const ITEMS_PER_PAGE = 30;
let currentPage = 1;
let stateVersion = 0;
let cachedFilteredArticles = null;
let cachedStateVersion = -1;

function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

const paginationSection = document.getElementById('pagination');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const historyBtn = document.getElementById('history-btn');
const fanStatsBtn = document.getElementById('fan-stats-btn');
const profileBtn = document.getElementById('profile-btn');

// Main Initialization
async function init() {
    initSidebarNavigation();
    initPlayer();
    const navigateHomeEpisodes = () => {
        activeStorylineArc = null;
        activeEpRange = null;
        currentCategory = 'all';
        sessionStorage.setItem('currentCategory', 'all');
        switchTopView('episodes-view');
        const filterChips = document.querySelectorAll('.filters .chip');
        filterChips.forEach(c => c.classList.remove('active'));
        const allChip = document.querySelector('.chip[data-category="all"]');
        if (allChip) allChip.classList.add('active');
        currentPage = 1;
        stateVersion++;
        renderPage(false);
    };
    initHistoryView({ onBrowseEpisodes: navigateHomeEpisodes });
    registerProfileHooks({
        onBrowseEpisodes: navigateHomeEpisodes,
        onOpenView: (viewId, opts = {}) => {
            closeSidebarDrawer();
            switchTopView(viewId);
            if (viewId === 'history-view') {
                renderWatchHistoryView();
            } else if (['playlists-view', 'saved-view', 'liked-view', 'moments-view'].includes(viewId)) {
                renderStandaloneLibraryView(viewId, opts);
            } else {
                updateFanDashboard();
            }
        }
    });
    const filterChips = document.querySelectorAll('.chip');
    filterChips.forEach(c => c.classList.remove('active'));
    const activeChip = document.querySelector(`.chip[data-category="${currentCategory}"]`);
    if (activeChip) activeChip.classList.add('active');

    try {
        await loadCatalogData();
    } catch (error) {
        console.error("Initialization failed:", error);
        renderCatalogLoadError();
    }
}

function renderCatalogLoadError() {
    const container = document.getElementById('news-container');
    if (!container) return;
    container.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; padding: 3.5rem 1.25rem; display: flex; flex-direction: column; align-items: center; gap: 12px;">
            <p style="font-size: 1rem; font-weight: 700; color: var(--text-primary); margin: 0;">Could not load episodes right now</p>
            <p style="font-size: 0.9rem; color: var(--text-secondary); margin: 0; max-width: 420px;">Your connection or VPN timed out while fetching the episode catalog. Check your network and try again.</p>
            <button type="button" id="catalog-retry-btn" style="margin-top: 4px; padding: 9px 18px; border-radius: 999px; border: none; background: var(--text-primary); color: var(--bg-primary); font-weight: 700; font-size: 0.88rem; cursor: pointer;">Retry Loading</button>
        </div>
    `;
    document.getElementById('catalog-retry-btn')?.addEventListener('click', () => {
        if (typeof window.renderSkeletons === 'function') {
            container.innerHTML = '';
            window.renderSkeletons();
        }
        loadCatalogData().catch(() => renderCatalogLoadError());
    });
}

async function loadCatalogData() {
    const urlParams = new URLSearchParams(window.location.search);
    const deepArc = urlParams.get('arc') || (window.location.hash.startsWith('#storyline-') ? decodeURIComponent(window.location.hash.replace('#storyline-', '')) : null);
    const deepEp = urlParams.get('ep');
    const deepTs = parseInt(urlParams.get('t') || '0', 10) || 0;

    const ipCachePromise = initializeIpCache();
    const episodesPromise = fetchNewsData();
    const storylinesPromise = fetchStorylines();

    const newsData = await episodesPromise;
    if ((!newsData || newsData.length === 0) && didLastEpisodesFetchFail()) {
        renderCatalogLoadError();
        return;
    }

    allArticles = newsData;
    stateVersion++;
    registerMasterArticles(allArticles);

    const needsStorylinesNow = currentCategory === 'storylines' || Boolean(deepArc);
    const hasCachedCountry = Boolean(getUserCountryCode());
    const waitList = [];
    if (!hasCachedCountry) {
        waitList.push(
            Promise.race([
                ipCachePromise,
                new Promise((resolve) => setTimeout(resolve, 400))
            ]).catch(() => {})
        );
    }
    if (needsStorylinesNow) {
        const storylinesData = await storylinesPromise;
        allStorylines = storylinesData;
        stateVersion++;
        registerMasterStorylines(allStorylines);
        attachStorylineSearchContext(allArticles, allStorylines);
    }
    await Promise.all(waitList);

    const countryBeforeRender = getUserCountryCode();
    renderPage();

    ipCachePromise.then(() => {
        if (getUserCountryCode() !== countryBeforeRender) {
            stateVersion++;
            renderPage(false);
        } else {
            refreshAllRenderedCards();
        }
        renderContinueWatchingStrip();
    }).catch(() => {});

    updateFanDashboard();
    initStorylinePlaylistControls();

    if (deepArc && allStorylines) {
        const foundArc = allStorylines.find((a) => a.id === deepArc);
        if (foundArc) {
            activeStorylineArc = foundArc;
            currentCategory = 'storylines';
            sessionStorage.setItem('currentCategory', 'storylines');
            document.querySelectorAll('.filters .chip').forEach((c) => {
                c.classList.toggle('active', c.getAttribute('data-category') === 'storylines');
            });
            renderPage(false);
        }
    }

    const openedFromDeepLink = deepEp ? playEpisodeByParam(deepEp, deepTs) : false;

    if (!openedFromDeepLink) {
        initNamePromptModal();
    }

    if (!needsStorylinesNow) {
        storylinesPromise.then((storylinesData) => {
            allStorylines = Array.isArray(storylinesData) ? storylinesData : [];
            registerMasterStorylines(allStorylines);
            attachStorylineSearchContext(allArticles, allStorylines);
            stateVersion++;
            if (currentCategory === 'storylines' || searchQuery) {
                renderPage(false);
            }
            warmSearchIndexes(allArticles, allStorylines);
        }).catch(() => {
            warmSearchIndexes(allArticles, allStorylines);
        });
    } else {
        warmSearchIndexes(allArticles, allStorylines);
    }
}

function parseDurationText(text) {
    return parseDurationSeconds(text, 0);
}

function getFilteredAndRankedArticles() {
    if (cachedStateVersion === stateVersion && cachedFilteredArticles) {
        return cachedFilteredArticles;
    }

    const parsedSearch = searchQuery ? parseSearchQuery(searchQuery) : null;
    const searchScores = parsedSearch ? new Map() : null;
    const availCache = getCheckerCache();

    const filtered = allArticles.filter(article => {
        if (getEffectiveDurationInfo(article, availCache).allUnavailable) {
            return false;
        }

        if (activeStorylineArc) {
            if (article.epNumber < activeStorylineArc.startEp || article.epNumber > activeStorylineArc.endEp) {
                return false;
            }
        } else if (activeEpRange && currentCategory === 'all') {
            if (article.epNumber < activeEpRange.start || article.epNumber > activeEpRange.end) {
                return false;
            }
        }

        let categoryMatch = true;
        if (!activeStorylineArc && currentCategory !== 'all') {
            categoryMatch = article.category.toLowerCase() === currentCategory.toLowerCase();
        }

        if (!categoryMatch) {
            return false;
        }

        if (parsedSearch) {
            const score = scoreEpisodeSearch(article, parsedSearch);
            if (score <= 0) {
                return false;
            }
            searchScores.set(article, score);
        }

        return true;
    });

    let result;
    if (activeStorylineArc) {
        result = filtered.sort((a, b) => a.epNumber - b.epNumber);
    } else if (currentSort === 'random') {
        result = shuffleArray(filtered);
    } else {
        const completedSet = currentSort === 'unwatched' ? new Set(getCompletedWatchedList()) : null;
        result = filtered.sort((a, b) => {
            if (searchScores) {
                const scoreA = searchScores.get(a) || 0;
                const scoreB = searchScores.get(b) || 0;
                if (scoreA !== scoreB) {
                    return scoreB - scoreA;
                }
            }

            if (currentSort === 'oldest') {
                return a.epNumber - b.epNumber;
            } else if (currentSort === 'unwatched') {
                const watchedA = completedSet.has(a.id);
                const watchedB = completedSet.has(b.id);
                if (watchedA && !watchedB) return 1;
                if (!watchedA && watchedB) return -1;
                return b.epNumber - a.epNumber;
            } else if (currentSort === 'longest') {
                return (getEffectiveDurationInfo(b).secs || parseDurationText(b.durationText)) - (getEffectiveDurationInfo(a).secs || parseDurationText(a.durationText));
            } else {
                return b.epNumber - a.epNumber; // newest
            }
        });
    }

    cachedStateVersion = stateVersion;
    cachedFilteredArticles = result;
    return result;
}



function getArcArticlesChronological(arc) {
    if (!arc) return [];
    return allArticles
        .filter((a) => a.epNumber >= arc.startEp && a.epNumber <= arc.endEp)
        .sort((a, b) => a.epNumber - b.epNumber);
}

function renderStorylinePlaylistView(arc) {
    const playlistView = document.getElementById('storyline-playlist-view');
    const newsContainer = document.getElementById('news-container');
    const paginationSection = document.getElementById('pagination-section');
    const continueStrip = document.getElementById('continue-watching-strip');
    if (!playlistView) return;

    if (!arc) {
        playlistView.style.display = 'none';
        if (newsContainer) newsContainer.style.display = 'grid';
        return;
    }

    if (continueStrip) continueStrip.style.display = 'none';
    if (newsContainer) newsContainer.style.display = 'none';
    if (paginationSection) paginationSection.style.display = 'none';
    playlistView.style.display = 'grid';

    const arcEps = getArcArticlesChronological(arc);
    const coverEpObj = getArticleByEpNumber(arc.coverEp) || getArticleByEpNumber(arc.startEp);
    const coverImg = coverEpObj ? coverEpObj.image : EPISODE_FALLBACK_THUMB;

    // Cover Image & Episode Badge
    const coverEl = document.getElementById('yt-pl-cover-img');
    if (coverEl) coverEl.src = coverImg;
    const badgeEl = document.getElementById('yt-pl-episodes-badge');
    if (badgeEl) badgeEl.textContent = `${arcEps.length} EPISODES`;

    // Title & Stats
    const titleEl = document.getElementById('yt-pl-title');
    if (titleEl) titleEl.textContent = arc.title || 'Storyline Arc';
    const countEl = document.getElementById('yt-pl-count');
    if (countEl) countEl.textContent = `${arcEps.length} ${arcEps.length === 1 ? 'episode' : 'episodes'}`;
    const rangeEl = document.getElementById('yt-pl-range');
    if (rangeEl) rangeEl.textContent = `EP ${arc.startEp} – EP ${arc.endEp}`;
    const catEl = document.getElementById('yt-pl-category');
    if (catEl) catEl.textContent = arc.category || 'Classic Era';

    // Rating Badge
    const ratingBadge = document.getElementById('yt-pl-rating-badge');
    const ratingVal = document.getElementById('yt-pl-rating-val');
    if (ratingBadge && ratingVal) {
        if (arc.rating) {
            ratingVal.textContent = arc.rating;
            ratingBadge.style.display = 'inline-flex';
        } else {
            ratingBadge.style.display = 'none';
        }
    }

    // Description (Synopsis)
    const descContainer = document.getElementById('yt-pl-desc-container');
    const descText = document.getElementById('yt-pl-description');
    const descToggle = document.getElementById('yt-pl-desc-toggle');
    if (descContainer && descText) {
        descContainer.style.display = 'block';
        const rawDesc = (arc.description && arc.description.trim()) || '';
        const fullDesc = rawDesc || `Follow the complete storyline arc of "${arc.title}" from Episode ${arc.startEp} to Episode ${arc.endEp} of Taarak Mehta Ka Ooltah Chashmah.`;
        const isLong = fullDesc.length > 180;
        if (isLong) {
            descText.textContent = fullDesc.slice(0, 160) + '...';
            if (descToggle) {
                descToggle.style.display = 'inline-block';
                descToggle.textContent = 'Show more';
                descToggle.dataset.expanded = 'false';
                descToggle.onclick = () => {
                    const expanded = descToggle.dataset.expanded === 'true';
                    if (expanded) {
                        descText.textContent = fullDesc.slice(0, 160) + '...';
                        descToggle.textContent = 'Show more';
                        descToggle.dataset.expanded = 'false';
                    } else {
                        descText.textContent = fullDesc;
                        descToggle.textContent = 'Show less';
                        descToggle.dataset.expanded = 'true';
                    }
                };
            }
        } else {
            descText.textContent = fullDesc;
            if (descToggle) descToggle.style.display = 'none';
        }
    }

    // Community Highlights
    const hlBox = document.getElementById('yt-pl-highlights-box');
    const hlList = document.getElementById('yt-pl-highlights-list');
    if (hlBox && hlList) {
        if (arc.csvHighlight && arc.csvHighlight.trim()) {
            hlBox.style.display = 'block';
            hlList.textContent = arc.csvHighlight.trim();
        } else {
            hlBox.style.display = 'none';
        }
    }

    // Episodes List Header
    const listCount = document.getElementById('yt-pl-list-count');
    if (listCount) {
        listCount.textContent = `${arcEps.length} ${arcEps.length === 1 ? 'EPISODE' : 'EPISODES'} IN THIS STORYLINE`;
    }

    // Render Episodes Rows
    const itemsContainer = document.getElementById('yt-playlist-items');
    if (itemsContainer) {
        itemsContainer.innerHTML = '';
        if (arcEps.length === 0) {
            itemsContainer.innerHTML = '<div style="padding: 2rem; text-align: center; color: var(--text-secondary);">No episodes found for this storyline.</div>';
            return;
        }

        const fragment = document.createDocumentFragment();
        arcEps.forEach((ep, idx) => {
            const row = document.createElement('div');
            row.className = 'yt-pl-item';
            row.dataset.epId = ep.id;
            row.dataset.index = idx;

            const thumb = ep.image || EPISODE_FALLBACK_THUMB;
            const durInfo = getEffectiveDurationInfo(ep);
            const dur = durInfo.isClip ? `${durInfo.timeText} (CLIP)` : (durInfo.timeText || '21:45');
            const isSaved = isEpisodeSaved(ep.id);
            const dateStr = ep.date || '';

            row.innerHTML = `
                <span class="yt-pl-item__index">${idx + 1}</span>
                <div class="yt-pl-item__thumb-wrap">
                    <img src="${escapeHTML(thumb)}" alt="${escapeHTML(ep.title)}" loading="lazy" class="yt-pl-item__thumb">
                    <span class="yt-pl-item__duration">${escapeHTML(dur)}</span>
                </div>
                <div class="yt-pl-item__info">
                    <h3 class="yt-pl-item__title">${escapeHTML(ep.title)}</h3>
                    <span class="yt-pl-item__meta">Episode ${ep.epNumber}${dateStr ? ` • ${escapeHTML(dateStr)}` : ''}</span>
                </div>
                <div class="yt-pl-item__actions">
                    <button type="button" class="yt-pl-action-icon-btn yt-pl-save-btn" data-save-ep-id="${escapeHTML(ep.id)}" title="${isSaved ? 'Remove from Saved' : 'Save to Watch Later'}" aria-label="Save to Watch Later">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="${isSaved ? '#f59e0b' : 'none'}" stroke="${isSaved ? '#f59e0b' : 'currentColor'}" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
                    </button>
                </div>
            `;

            row.addEventListener('click', (ev) => {
                if (ev.target.closest('.yt-pl-save-btn')) return;
                window.playStorylineArc(arc.id, idx);
            });

            const saveBtn = row.querySelector('.yt-pl-save-btn');
            if (saveBtn) {
                saveBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    toggleSaveEpisode(ep.id);
                    const nowSaved = isEpisodeSaved(ep.id);
                    saveBtn.title = nowSaved ? 'Remove from Saved' : 'Save to Watch Later';
                    const svg = saveBtn.querySelector('svg');
                    if (svg) {
                        svg.setAttribute('fill', nowSaved ? '#f59e0b' : 'none');
                        svg.setAttribute('stroke', nowSaved ? '#f59e0b' : 'currentColor');
                    }
                });
            }

            fragment.appendChild(row);
        });

        itemsContainer.appendChild(fragment);
    }
}

window.playStorylineArc = function(arcId, startIndex = 0, shuffle = false) {
    const arc = (window.allStorylinesMap && window.allStorylinesMap[arcId]) || allStorylines.find((a) => a.id === arcId);
    if (!arc) return;
    let arcEps = getArcArticlesChronological(arc);
    if (arcEps.length === 0) return;
    if (shuffle) {
        arcEps = shuffleArray([...arcEps]);
        startIndex = 0;
    }
    window.playQueue?.({
        id: arc.id,
        sourceType: 'storyline',
        title: arc.title || 'Storyline Arc',
        episodeIds: arcEps.map((e) => e.id),
        startIndex: startIndex,
        returnView: 'episodes-view'
    });
};

let continueStripBound = false;
let continueStripDismissed = false;

function renderContinueWatchingStrip() {
    const strip = document.getElementById('continue-watching-strip');
    if (!strip) return;

    const shouldShow = currentCategory === 'all' && !searchQuery && !activeStorylineArc && !continueStripDismissed;
    const items = shouldShow ? getContinueWatchingEpisodes(1) : [];
    if (!shouldShow || items.length === 0) {
        strip.style.display = 'none';
        strip.innerHTML = '';
        return;
    }

    const isSingle = items.length === 1;
    const trackModifier = isSingle
        ? 'continue-strip__track--single'
        : items.length === 2
            ? 'continue-strip__track--pair'
            : 'continue-strip__track--multi';

    strip.style.display = 'block';
    strip.innerHTML = `
        <div class="continue-strip__head">
            <div class="continue-strip__head-group">
                <h2 class="continue-strip__title">Continue Watching</h2>
                <span class="continue-strip__sub">Pick up right where you left off</span>
            </div>
        </div>
        <div class="continue-strip__track ${trackModifier}">
            ${items.map((entry) => {
                const art = entry.article;
                const thumb = art.image || EPISODE_FALLBACK_THUMB;
                const durationInfo = getEffectiveDurationInfo(art);
                const totalSecs = (durationInfo && durationInfo.secs) || parseDurationSeconds(art.durationText, 1260);
                const progressPct = totalSecs > 0
                    ? Math.min(98, Math.max(1, Math.round((entry.durationSecs / totalSecs) * 100)))
                    : 0;
                const resumeText = formatTimestampShort(entry.durationSecs);
                const totalText = durationInfo?.timeText || art.durationText || '';
                const totalLabel = totalText && durationInfo?.isClip ? `${totalText} (CLIP)` : totalText;
                const durationPill = totalLabel ? `${resumeText} / ${totalLabel}` : resumeText;
                const epHref = `?ep=${encodeURIComponent(art.epNumber)}`;
                const safeId = escapeHTML(art.id);
                const watchedAgo = entry.watchedAt ? getRelativeTime(entry.watchedAt) : '';
                return `
                    <article class="continue-card${isSingle ? ' continue-card--single' : ''}" data-continue-play="${safeId}">
                        <a href="${epHref}" class="continue-card__thumb-wrap" data-continue-play="${safeId}">
                            <img src="${escapeHTML(thumb)}" alt="${escapeHTML(art.title || `Episode ${art.epNumber}`)}" loading="lazy" class="continue-card__thumb">
                            <span class="continue-card__play-overlay" aria-hidden="true">
                                <span class="continue-card__play-circle">
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                                </span>
                            </span>
                            <span class="continue-card__resume-pill">${escapeHTML(durationPill)}</span>
                            ${progressPct > 0 ? `<div class="card-progress-container"><div class="card-progress-bar" style="width: ${progressPct}%;"></div></div>` : ''}
                        </a>
                        <div class="continue-card__body">
                            <div class="continue-card__top">
                                <div class="continue-card__meta-row">
                                    <span class="continue-card__ep">EP ${art.epNumber}</span>
                                    ${art.airDate ? `<span class="continue-card__dot" aria-hidden="true">•</span><span class="continue-card__date">${escapeHTML(art.airDate)}</span>` : ''}
                                    ${isSingle && watchedAgo ? `<span class="continue-card__dot" aria-hidden="true">•</span><span class="continue-card__ago">${escapeHTML(watchedAgo)}</span>` : ''}
                                </div>
                                <button type="button" class="continue-card__remove" data-continue-remove="${safeId}" title="Hide Continue Watching until refresh" aria-label="Close Continue Watching">✕</button>
                            </div>
                            <a href="${epHref}" class="continue-card__title" data-continue-play="${safeId}">${escapeHTML(art.title || `Episode ${art.epNumber}`)}</a>
                            ${isSingle && art.description ? `<p class="continue-card__desc">${escapeHTML(art.description)}</p>` : ''}
                            <div class="continue-card__footer">
                                <span class="continue-card__progress-text">${progressPct}% watched</span>
                                <button type="button" class="continue-card__resume-btn" data-continue-play="${safeId}">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                                    Resume ${escapeHTML(resumeText)}
                                </button>
                            </div>
                        </div>
                    </article>
                `;
            }).join('')}
        </div>
    `;

    attachImageFallbackHandler(strip);

    if (!continueStripBound) {
        continueStripBound = true;
        strip.addEventListener('click', (e) => {
            const removeBtn = e.target.closest('[data-continue-remove]');
            if (removeBtn) {
                e.preventDefault();
                e.stopPropagation();
                continueStripDismissed = true;
                renderContinueWatchingStrip();
                return;
            }
            const playEl = e.target.closest('[data-continue-play]');
            if (playEl) {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                window.playEpisode?.(playEl.dataset.continuePlay);
            }
        });
    }
}

function computeEpisodeRangeBuckets(ascending) {
    const bucketSet = new Set();
    allArticles.forEach((art) => {
        const ep = Number(art.epNumber);
        if (Number.isFinite(ep) && ep > 0) {
            bucketSet.add(Math.ceil(ep / 100));
        }
    });
    const buckets = Array.from(bucketSet).sort((a, b) => ascending ? a - b : b - a);
    return buckets.map((b) => ({
        start: (b - 1) * 100 + 1,
        end: b * 100
    }));
}

function updateEpRangeScrollButtons() {
    const strip = document.getElementById('ep-range-strip');
    const track = document.getElementById('ep-range-track');
    if (!strip || !track || strip.style.display === 'none') return;

    const hasOverflow = track.scrollWidth > track.clientWidth + 4;
    const atStart = track.scrollLeft <= 4;
    const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
    strip.classList.toggle('is-scrollable-left', hasOverflow && !atStart);
    strip.classList.toggle('is-scrollable-right', hasOverflow && !atEnd);
}

function bindEpRangeControls(track, prevBtn, nextBtn) {
    if (epRangeControlsBound) return;
    epRangeControlsBound = true;

    track.addEventListener('click', (e) => {
        const pill = e.target.closest('.ep-range-pill');
        if (!pill) return;

        const startStr = pill.dataset.start;
        const endStr = pill.dataset.end;
        if (!startStr || !endStr) {
            if (!activeEpRange) return;
            activeEpRange = null;
        } else {
            const start = parseInt(startStr, 10);
            const end = parseInt(endStr, 10);
            const isSame = activeEpRange && activeEpRange.start === start && activeEpRange.end === end;
            activeEpRange = isSame ? null : { start, end };
        }

        currentPage = 1;
        stateVersion++;
        renderPage(false);
    });

    const scrollByStep = (dir) => {
        const step = Math.max(220, Math.round(track.clientWidth * 0.68));
        track.scrollBy({ left: dir * step, behavior: 'smooth' });
    };

    if (prevBtn) prevBtn.addEventListener('click', () => scrollByStep(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => scrollByStep(1));
    track.addEventListener('scroll', updateEpRangeScrollButtons, { passive: true });
    window.addEventListener('resize', updateEpRangeScrollButtons, { passive: true });
}

const CATEGORY_HEADING_META = {
    storylines: { label: 'Storylines', sub: 'Curated full-arc playlists' },
    recent: { label: 'Recent (3001+)', sub: 'Latest Gokuldham adventures' },
    modern: { label: 'Modern (1501–3000)', sub: 'HD era classics & arcs' },
    golden: { label: 'Golden (501–1500)', sub: 'Fan-favorite golden era' },
    classic: { label: 'Classic (1–500)', sub: 'Original 2008–2010 episodes' }
};

function updateFeedViewHeading() {
    const headingEl = document.getElementById('feed-view-heading');
    const badgeEl = document.getElementById('feed-view-heading-badge');
    const subEl = document.getElementById('feed-view-heading-sub');
    if (!headingEl || !badgeEl || !subEl) return;

    if (activeStorylineArc || currentCategory === 'all') {
        headingEl.style.display = 'none';
        return;
    }

    const meta = CATEGORY_HEADING_META[currentCategory];
    if (!meta) {
        headingEl.style.display = 'none';
        return;
    }

    badgeEl.textContent = meta.label;
    subEl.textContent = currentCategory === 'storylines' && allStorylines.length > 0
        ? `${allStorylines.length} storyline arcs`
        : meta.sub;
    headingEl.style.display = 'flex';
}

function renderEpRangeStrip() {
    const strip = document.getElementById('ep-range-strip');
    const track = document.getElementById('ep-range-track');
    if (!strip || !track) return;

    const shouldShow = !activeStorylineArc && currentCategory === 'all' && allArticles.length > 0;
    if (!shouldShow) {
        strip.style.display = 'none';
        updateFeedViewHeading();
        return;
    }

    const headingEl = document.getElementById('feed-view-heading');
    if (headingEl) headingEl.style.display = 'none';

    const prevBtn = document.getElementById('ep-range-prev');
    const nextBtn = document.getElementById('ep-range-next');
    bindEpRangeControls(track, prevBtn, nextBtn);

    const ascending = currentSort === 'oldest';
    const signature = `${allArticles.length}:${ascending ? 'asc' : 'desc'}`;
    const orderChanged = track.dataset.signature !== signature;

    if (orderChanged) {
        const ranges = computeEpisodeRangeBuckets(ascending);
        const pills = [`<button type="button" class="ep-range-pill" role="tab">All</button>`];
        ranges.forEach(({ start, end }) => {
            pills.push(
                `<button type="button" class="ep-range-pill" role="tab" data-start="${start}" data-end="${end}">${start}-${end}</button>`
            );
        });
        track.innerHTML = pills.join('');
        track.dataset.signature = signature;
    }

    let activeEl = null;
    track.querySelectorAll('.ep-range-pill').forEach((pill) => {
        const start = pill.dataset.start ? parseInt(pill.dataset.start, 10) : null;
        const end = pill.dataset.end ? parseInt(pill.dataset.end, 10) : null;
        const isActive = start === null
            ? !activeEpRange
            : Boolean(activeEpRange && activeEpRange.start === start && activeEpRange.end === end);
        pill.classList.toggle('is-active', isActive);
        pill.setAttribute('aria-selected', isActive ? 'true' : 'false');
        if (isActive) activeEl = pill;
    });

    strip.style.display = 'flex';

    if (orderChanged && activeEl) {
        activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    requestAnimationFrame(updateEpRangeScrollButtons);
}

function renderPage(append = false) {
    if (!append) {
        window.scrollTo(0, 0);
    }

    const feedFilterBar = document.getElementById('feed-filter-bar');
    if (feedFilterBar) {
        feedFilterBar.style.display = activeStorylineArc ? 'none' : 'flex';
    }

    const sortDropdownContainer = document.getElementById('sort-dropdown-container');
    if (sortDropdownContainer) {
        if (activeStorylineArc) {
            sortDropdownContainer.style.display = 'none';
        } else {
            sortDropdownContainer.style.display = 'block';
        }
    }

    // Dedicated YouTube Playlist View when an arc is active
    if (activeStorylineArc) {
        renderContinueWatchingStrip();
        renderEpRangeStrip();
        renderStorylinePlaylistView(activeStorylineArc);
        return;
    } else {
        renderStorylinePlaylistView(null);
    }

    if (!append) {
        renderContinueWatchingStrip();
        renderEpRangeStrip();
    }

    if (currentCategory === 'storylines') {
        const parsedSearch = searchQuery ? parseSearchQuery(searchQuery) : null;
        const arcScores = parsedSearch ? new Map() : null;
        let sortedStorylines = parsedSearch
            ? allStorylines.filter((arc) => {
                const score = scoreStorylineSearch(arc, parsedSearch);
                if (score > 0) {
                    arcScores.set(arc, score);
                    return true;
                }
                return false;
            })
            : [...allStorylines];

        if (currentSort === 'random') {
            sortedStorylines = shuffleArray(sortedStorylines);
        } else {
            const completedSet = currentSort === 'unwatched' ? new Set(getCompletedWatchedList()) : null;
            sortedStorylines.sort((a, b) => {
                if (arcScores) {
                    const scoreA = arcScores.get(a) || 0;
                    const scoreB = arcScores.get(b) || 0;
                    if (scoreA !== scoreB) {
                        return scoreB - scoreA;
                    }
                }

                if (currentSort === 'oldest') {
                    return a.startEp - b.startEp;
                } else if (currentSort === 'longest') {
                    const lenA = a.endEp - a.startEp;
                    const lenB = b.endEp - b.startEp;
                    return lenB - lenA;
                } else if (currentSort === 'unwatched') {
                    const unwatchedA = allArticles.some(art => art.epNumber >= a.startEp && art.epNumber <= a.endEp && !completedSet.has(art.id));
                    const unwatchedB = allArticles.some(art => art.epNumber >= b.startEp && art.epNumber <= b.endEp && !completedSet.has(art.id));
                    
                    if (unwatchedA && !unwatchedB) return -1;
                    if (!unwatchedA && unwatchedB) return 1;
                    return b.startEp - a.startEp;
                } else {
                    return b.startEp - a.startEp; // newest
                }
            });
        }

        renderStorylinesGrid(sortedStorylines, 'news-container');
        if (paginationSection) paginationSection.style.display = 'none';
        return;
    }

    const filteredArticles = getFilteredAndRankedArticles();

    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const articlesToShow = filteredArticles.slice(startIndex, endIndex);

    renderArticles(articlesToShow, 'news-container', append);

    if (endIndex < filteredArticles.length) {
        if (paginationSection) paginationSection.style.display = 'block';
    } else {
        if (paginationSection) paginationSection.style.display = 'none';
    }
}

// Storyline Selection Listener & Playlist Controls
window.addEventListener('selectStorylineArc', (e) => {
    activeStorylineArc = e.detail;
    currentPage = 1;
    stateVersion++;
    renderPage(false);
});

window.addEventListener('tmkoc:watch-opened', () => {
    continueStripDismissed = false;
});

window.addEventListener('tmkoc:history-updated', () => {
    renderContinueWatchingStrip();
});

window.addEventListener('tmkoc:region-updated', () => {
    refreshAllRenderedCards();
    renderContinueWatchingStrip();
    if (activeStorylineArc) {
        renderStorylinePlaylistView(activeStorylineArc);
    }
});

window.addEventListener('hashchange', () => {
    if (window.location.hash.startsWith('#storyline-')) {
        const arcId = decodeURIComponent(window.location.hash.replace('#storyline-', ''));
        const found = allStorylines.find((a) => a.id === arcId);
        if (found) {
            activeStorylineArc = found;
            currentCategory = 'storylines';
            renderPage(false);
        }
    }
});

function initStorylinePlaylistControls() {
    document.getElementById('yt-pl-play-all-btn')?.addEventListener('click', () => {
        if (activeStorylineArc) {
            window.playStorylineArc?.(activeStorylineArc.id, 0);
        }
    });

    document.getElementById('yt-pl-cover-play-btn')?.addEventListener('click', () => {
        if (activeStorylineArc) {
            window.playStorylineArc?.(activeStorylineArc.id, 0);
        }
    });

    document.getElementById('yt-pl-shuffle-btn')?.addEventListener('click', () => {
        if (activeStorylineArc) {
            window.playStorylineArc?.(activeStorylineArc.id, 0, true);
        }
    });

    document.getElementById('yt-pl-share-btn')?.addEventListener('click', () => {
        if (!activeStorylineArc) return;
        openStorylineShare(activeStorylineArc);
    });

    document.getElementById('yt-pl-back-btn')?.addEventListener('click', () => {
        activeStorylineArc = null;
        currentCategory = 'storylines';
        sessionStorage.setItem('currentCategory', 'storylines');
        const url = new URL(window.location.href);
        url.searchParams.delete('arc');
        window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
        document.querySelectorAll('.filters .chip').forEach((c) => {
            c.classList.toggle('active', c.getAttribute('data-category') === 'storylines');
        });
        currentPage = 1;
        stateVersion++;
        renderPage(false);
    });
}

const TOP_LEVEL_VIEW_IDS = [
    'episodes-view',
    'fan-dashboard-view',
    'profile-view',
    'history-view',
    'playlists-view',
    'saved-view',
    'liked-view',
    'moments-view'
];

function switchTopView(targetId, activeNavBtn = null) {
    if (window.closeCleanPlayer) window.closeCleanPlayer({ skipScrollRestore: true });
    TOP_LEVEL_VIEW_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = id === targetId ? 'block' : 'none';
    });
    if (targetId !== 'episodes-view') {
        document.querySelectorAll('.chip, .yt-side-item').forEach(c => c.classList.remove('active'));
        const btnToActivate = activeNavBtn || document.querySelector(`[data-nav-view="${targetId}"]`);
        if (btnToActivate) btnToActivate.classList.add('active');
        window.scrollTo({ top: 0, behavior: 'auto' });
    } else {
        requestAnimationFrame(updateEpRangeScrollButtons);
    }
}

function syncSidebarToggleAria() {
    const toggleBtn = document.getElementById('sidebar-toggle-btn');
    const sidebar = document.getElementById('yt-sidebar');
    if (!toggleBtn) return;
    let expanded = false;
    if (window.innerWidth <= 768) {
        expanded = Boolean(sidebar && sidebar.classList.contains('is-drawer-open'));
    } else if (document.body.classList.contains('is-watch-open')) {
        expanded = document.body.classList.contains('watch-sidebar-open');
    } else {
        expanded = !document.body.classList.contains('sidebar-collapsed');
    }
    toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}
window.syncSidebarToggleAria = syncSidebarToggleAria;

function closeSidebarDrawer() {
    const sidebar = document.getElementById('yt-sidebar');
    const backdrop = document.getElementById('yt-sidebar-backdrop');
    if (sidebar) sidebar.classList.remove('is-drawer-open');
    if (backdrop) backdrop.classList.remove('is-active');
    syncSidebarToggleAria();
}

function initSidebarNavigation() {
    const sidebar = document.getElementById('yt-sidebar');
    const toggleBtn = document.getElementById('sidebar-toggle-btn');
    const backdrop = document.getElementById('yt-sidebar-backdrop');
    if (!sidebar || !toggleBtn) return;

    try {
        if (localStorage.getItem('tmkoc_sidebar_collapsed') === 'true') {
            document.body.classList.add('sidebar-collapsed');
        }
    } catch (e) {}
    syncSidebarToggleAria();

    toggleBtn.addEventListener('click', () => {
        if (window.innerWidth <= 768) {
            const willOpen = !sidebar.classList.contains('is-drawer-open');
            sidebar.classList.toggle('is-drawer-open', willOpen);
            if (backdrop) backdrop.classList.toggle('is-active', willOpen);
        } else if (document.body.classList.contains('is-watch-open')) {
            sidebar.classList.remove('is-drawer-open');
            if (backdrop) backdrop.classList.remove('is-active');
            document.body.classList.toggle('watch-sidebar-open');
        } else {
            const collapsed = document.body.classList.toggle('sidebar-collapsed');
            try { localStorage.setItem('tmkoc_sidebar_collapsed', collapsed ? 'true' : 'false'); } catch (e) {}
            setTimeout(updateEpRangeScrollButtons, 230);
        }
        syncSidebarToggleAria();
    });

    backdrop?.addEventListener('click', closeSidebarDrawer);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sidebar.classList.contains('is-drawer-open')) {
            closeSidebarDrawer();
        }
    });

    const headerEl = document.querySelector('header');
    const searchBtn = document.getElementById('search-submit-btn');
    const mobileSearchBackBtn = document.getElementById('mobile-search-back-btn');
    if (headerEl && searchBtn && searchInput) {
        searchBtn.addEventListener('click', (e) => {
            if (window.innerWidth <= 640 && !headerEl.classList.contains('is-mobile-search-open')) {
                e.preventDefault();
                headerEl.classList.add('is-mobile-search-open');
                setTimeout(() => searchInput.focus(), 20);
            }
        });
        mobileSearchBackBtn?.addEventListener('click', () => {
            headerEl.classList.remove('is-mobile-search-open');
            searchInput.blur();
        });
    }

    window.addEventListener('resize', () => {
        if (headerEl && window.innerWidth > 640) {
            headerEl.classList.remove('is-mobile-search-open');
        }
        if (window.innerWidth > 768 && sidebar.classList.contains('is-drawer-open')) {
            closeSidebarDrawer();
        } else {
            syncSidebarToggleAria();
        }
    });
}

// Sidebar View Navigation (History, Playlists, Watch Later, Liked, Moments, Leaderboard, Profile)
document.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const viewId = btn.getAttribute('data-nav-view');
        if (!viewId) return;
        closeSidebarDrawer();
        switchTopView(viewId, btn);
        if (viewId === 'history-view') {
            renderWatchHistoryView();
        } else if (['playlists-view', 'saved-view', 'liked-view', 'moments-view'].includes(viewId)) {
            renderStandaloneLibraryView(viewId);
        } else {
            updateFanDashboard();
        }
    });
});

// Logo Click Handler (Return to Home)
const logoEl = document.querySelector('.logo');
if (logoEl) {
    logoEl.addEventListener('click', (e) => {
        e.preventDefault();
        switchTopView('episodes-view');

        // Reset State
        searchQuery = '';
        if (searchInput) searchInput.value = '';

        currentCategory = 'all';
        sessionStorage.setItem('currentCategory', 'all');

        currentSort = 'newest';
        const sortSelectedText = document.getElementById('sort-selected-text');
        if (sortSelectedText) sortSelectedText.textContent = 'Newest First';
        document.querySelectorAll('.dropdown-item').forEach(item => {
            item.classList.remove('active');
            item.setAttribute('aria-selected', 'false');
            if (item.dataset.value === 'newest') {
                item.classList.add('active');
                item.setAttribute('aria-selected', 'true');
            }
        });

        const filterChips = document.querySelectorAll('.chip');
        filterChips.forEach(c => c.classList.remove('active'));
        const allChip = document.querySelector('.chip[data-category="all"]');
        if (allChip) allChip.classList.add('active');

        activeStorylineArc = null;
        activeEpRange = null;
        currentPage = 1;
        stateVersion++;

        window.scrollTo({ top: 0, behavior: 'smooth' });
        renderPage();
    });
}

// Search Bar Handlers (Always Visible)
function ensureEpisodesViewActive() {
    if (window.closeCleanPlayer) window.closeCleanPlayer({ skipScrollRestore: true });
    if (activeStorylineArc) {
        activeStorylineArc = null;
        if (currentCategory === 'storylines') {
            currentCategory = 'all';
            sessionStorage.setItem('currentCategory', 'all');
            document.querySelectorAll('.filters .chip').forEach((c) => {
                c.classList.toggle('active', c.getAttribute('data-category') === 'all');
            });
        }
    }
    const episodesView = document.getElementById('episodes-view');
    const leavingSubView = TOP_LEVEL_VIEW_IDS.some((id) => {
        if (id === 'episodes-view') return false;
        const el = document.getElementById(id);
        return Boolean(el && el.style.display !== 'none');
    });
    if (leavingSubView) {
        switchTopView('episodes-view');
        document.querySelectorAll('.filters .chip').forEach((c) => {
            c.classList.toggle('active', c.getAttribute('data-category') === currentCategory);
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (episodesView && episodesView.style.display === 'none') {
        episodesView.style.display = 'block';
    }
}

if (searchForm) {
    searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        searchQuery = searchInput.value.trim().toLowerCase();
        if (searchQuery) {
            ensureEpisodesViewActive();
        }
        currentPage = 1;
        stateVersion++;
        renderPage(false);
    });
}

if (searchInput) {
    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value.trim().toLowerCase();
        if (searchQuery) {
            ensureEpisodesViewActive();
        }
        currentPage = 1;
        stateVersion++;
        renderPage(false);
    });

    document.addEventListener('keydown', (e) => {
        const activeEl = document.activeElement;
        const isTypingField = activeEl && (
            activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable
        );
        if (e.key === '/' && !isTypingField && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            searchInput.focus();
        } else if (e.key === 'Escape' && activeEl === searchInput) {
            searchInput.blur();
        }
    });
}

// Custom Sorting Dropdown Handlers
const sortDropdownContainer = document.getElementById('sort-dropdown-container');
const sortTrigger = document.getElementById('sort-trigger');
const sortMenu = document.getElementById('sort-menu');
const sortSelectedText = document.getElementById('sort-selected-text');

if (sortDropdownContainer && sortTrigger && sortMenu) {
    sortTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isExpanded = sortTrigger.getAttribute('aria-expanded') === 'true';
        sortTrigger.setAttribute('aria-expanded', !isExpanded);
        sortMenu.classList.toggle('show');
    });

    sortMenu.addEventListener('click', (e) => {
        const item = e.target.closest('.dropdown-item');
        if (item) {
            e.stopPropagation();
            
            // Get selected value and display text
            const selectedVal = item.getAttribute('data-value');
            const selectedText = item.textContent.trim();
            
            // Update active states
            const dropdownItems = sortMenu.querySelectorAll('.dropdown-item');
            dropdownItems.forEach(el => {
                el.classList.remove('active');
                el.setAttribute('aria-selected', 'false');
            });
            item.classList.add('active');
            item.setAttribute('aria-selected', 'true');
            
            // Update state and trigger re-render
            currentSort = selectedVal;
            if (sortSelectedText) sortSelectedText.textContent = selectedText;
            
            // Close menu
            sortTrigger.setAttribute('aria-expanded', 'false');
            sortMenu.classList.remove('show');
            
            currentPage = 1;
            stateVersion++;
            renderPage(false);
        }
    });

    // Close dropdown on click outside
    window.addEventListener('click', () => {
        sortTrigger.setAttribute('aria-expanded', 'false');
        sortMenu.classList.remove('show');
    });
}

// Category Chips Handler
const filterChips = document.querySelectorAll('.filters .chip');
filterChips.forEach(chip => {
    chip.addEventListener('click', (e) => {
        const targetCategory = chip.getAttribute('data-category');
        if (!targetCategory || chip.id === 'fan-stats-btn') return;
        closeSidebarDrawer();
        switchTopView('episodes-view');

        document.querySelectorAll('.chip, .yt-side-item').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');

        activeStorylineArc = null;
        currentCategory = targetCategory;
        if (currentCategory === 'all') {
            activeEpRange = null;
        }
        sessionStorage.setItem('currentCategory', currentCategory);

        currentPage = 1;
        stateVersion++;
        renderPage(false);
    });
});

// Throttle utility for scroll performance
function throttle(func, limit) {
    let inThrottle;
    let lastArgs;
    return function(...args) {
        if (!inThrottle) {
            func.apply(this, args);
            inThrottle = true;
            setTimeout(() => {
                inThrottle = false;
                if (lastArgs) {
                    func.apply(this, lastArgs);
                    lastArgs = null;
                }
            }, limit);
        } else {
            lastArgs = args;
        }
    };
}

// Infinite Scroll Listener (only when episodes feed view is visible)
window.addEventListener('scroll', throttle(() => {
    const episodesView = document.getElementById('episodes-view');
    if (!episodesView || episodesView.style.display === 'none') return;

    if (window.innerHeight + window.scrollY >= document.body.offsetHeight - 500) {
        const filteredArticles = getFilteredAndRankedArticles();

        if (currentPage * ITEMS_PER_PAGE < filteredArticles.length) {
            currentPage++;
            renderPage(true);
        }
    }
}, 200));

// Run Init
init();
