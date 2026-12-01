/**
 * Watch page Share modal, timestamp deep links, clipboard copy, and social routing.
 * Supports sharing both individual episodes and storyline playlist arcs.
 */
import { formatTimestampShort, showCustomToast } from './utils.js?v=67';

let getCurrentArticleFn = () => null;
let getCurrentSecondsFn = () => 0;
let shareCopiedTimeout = null;
let activeShareContext = { type: 'episode' };

function buildEpisodeShareUrl(article, includeTimestamp) {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('ep', String(article.epNumber));
    if (includeTimestamp) {
        const secs = getCurrentSecondsFn();
        if (secs > 0) {
            url.searchParams.set('t', String(secs));
        }
    }
    return url.toString();
}

function buildStorylineShareUrl(arc) {
    const url = new URL(window.location.origin + window.location.pathname);
    url.search = '';
    url.hash = '';
    url.searchParams.set('arc', arc.id);
    return url.toString();
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (e) {}
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
    } catch (e) {
        return false;
    }
}

export function updateSharePopoverUrl() {
    const previewInput = document.getElementById('share-url-preview-input');
    if (!previewInput) return;

    if (activeShareContext && activeShareContext.type === 'storyline') {
        previewInput.value = buildStorylineShareUrl(activeShareContext.arc);
        return;
    }

    const article = getCurrentArticleFn();
    if (!article) return;
    const includeTs = Boolean(document.getElementById('share-at-timestamp')?.checked);
    previewInput.value = buildEpisodeShareUrl(article, includeTs);
}

export function updateShareTimestampLabel() {
    const labelEl = document.getElementById('share-timestamp-label');
    if (labelEl) {
        labelEl.textContent = `Start at ${formatTimestampShort(getCurrentSecondsFn())}`;
    }
    updateSharePopoverUrl();
}

export function updateShareScrollButtonState() {
    const track = document.getElementById('share-targets-track');
    const prevBtn = document.getElementById('share-targets-prev');
    const nextBtn = document.getElementById('share-targets-next');
    if (!track) return;
    const hasOverflow = track.scrollWidth > track.clientWidth + 4;
    track.classList.toggle('is-scrollable', hasOverflow);
    const atStart = track.scrollLeft <= 4;
    const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
    if (prevBtn) prevBtn.style.display = hasOverflow && !atStart ? 'inline-flex' : 'none';
    if (nextBtn) nextBtn.style.display = hasOverflow && !atEnd ? 'inline-flex' : 'none';
}

export function closeSharePopover() {
    const backdrop = document.getElementById('ep-share-backdrop');
    const epShareBtn = document.getElementById('ep-share-btn');
    const plShareBtn = document.getElementById('yt-pl-share-btn');
    if (backdrop) {
        backdrop.style.display = 'none';
        backdrop.setAttribute('aria-hidden', 'true');
    }
    if (epShareBtn) epShareBtn.setAttribute('aria-expanded', 'false');
    if (plShareBtn) plShareBtn.setAttribute('aria-expanded', 'false');
}

function openSharePopover() {
    const backdrop = document.getElementById('ep-share-backdrop');
    const track = document.getElementById('share-targets-track');
    if (!backdrop) return;

    const modalTitle = document.getElementById('yt-share-modal-title');
    const tsFoot = document.querySelector('.yt-share-pop-foot');

    if (activeShareContext && activeShareContext.type === 'storyline') {
        if (modalTitle) modalTitle.textContent = 'Share Storyline Arc';
        if (tsFoot) tsFoot.style.display = 'none';
    } else {
        if (modalTitle) modalTitle.textContent = 'Share';
        if (tsFoot) tsFoot.style.display = 'block';
        updateShareTimestampLabel();
    }

    updateSharePopoverUrl();

    const copyBtn = document.getElementById('share-copy-btn');
    if (copyBtn) {
        copyBtn.classList.remove('is-copied');
        copyBtn.textContent = 'Copy';
    }

    backdrop.style.display = 'flex';
    backdrop.setAttribute('aria-hidden', 'false');
    if (track) track.scrollLeft = 0;
    requestAnimationFrame(updateShareScrollButtonState);
}

export function openStorylineShare(arc) {
    if (!arc) return;
    activeShareContext = { type: 'storyline', arc };
    const plShareBtn = document.getElementById('yt-pl-share-btn');
    if (plShareBtn) plShareBtn.setAttribute('aria-expanded', 'true');
    openSharePopover();
}
window.openStorylineShare = openStorylineShare;

function handleEpisodeShareClick() {
    if (!getCurrentArticleFn()) return;
    activeShareContext = { type: 'episode' };
    const epShareBtn = document.getElementById('ep-share-btn');
    if (epShareBtn) epShareBtn.setAttribute('aria-expanded', 'true');

    const backdrop = document.getElementById('ep-share-backdrop');
    if (backdrop && backdrop.style.display !== 'none') {
        closeSharePopover();
    } else {
        openSharePopover();
    }
}

async function handleShareCopyButtonClick() {
    let shareUrl = '';
    let successMessage = 'Link copied to clipboard!';

    if (activeShareContext && activeShareContext.type === 'storyline') {
        const arc = activeShareContext.arc;
        shareUrl = buildStorylineShareUrl(arc);
        successMessage = `Copied link for "${arc.title}"!`;
    } else {
        const article = getCurrentArticleFn();
        if (!article) return;
        const includeTs = Boolean(document.getElementById('share-at-timestamp')?.checked);
        const secs = includeTs ? getCurrentSecondsFn() : 0;
        shareUrl = buildEpisodeShareUrl(article, includeTs);
        const epNum = article.epNumber;
        successMessage = secs > 0
            ? `Copied link for Episode ${epNum} (at ${formatTimestampShort(secs)})!`
            : `Copied link for Episode ${epNum}!`;
    }

    const copied = await copyTextToClipboard(shareUrl);
    if (copied) {
        const copyBtn = document.getElementById('share-copy-btn');
        if (copyBtn) {
            copyBtn.classList.add('is-copied');
            copyBtn.textContent = 'Copied!';
            if (shareCopiedTimeout) clearTimeout(shareCopiedTimeout);
            shareCopiedTimeout = setTimeout(() => {
                copyBtn.classList.remove('is-copied');
                copyBtn.textContent = 'Copy';
            }, 1800);
        }
        showCustomToast(successMessage, 'success');
    } else {
        showCustomToast('Could not copy link automatically. Copy from link box.', 'error');
    }
}

function buildSocialShareDestinationForStoryline(platform, shareUrl, arc) {
    const title = `${arc.title} - TMKOC Storyline`;
    const text = `Watch ${arc.title} (${arc.totalEpisodes} episodes) on Daily Dose of TMKOC!`;
    const encodedUrl = encodeURIComponent(shareUrl);
    const encodedText = encodeURIComponent(text);
    const routes = {
        whatsapp: `https://wa.me/?text=${encodeURIComponent(`${text}\n${shareUrl}`)}`,
        x: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
        telegram: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
        reddit: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodeURIComponent(title)}`,
        email: `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`${text}\n\n${shareUrl}`)}`
    };
    return routes[platform] || '';
}

function buildSocialShareDestination(platform, shareUrl, article) {
    const epNum = article.epNumber;
    const title = `EP ${epNum}: ${article.title}`;
    const text = `Watch TMKOC Episode ${epNum}: ${article.title}`;
    const encodedUrl = encodeURIComponent(shareUrl);
    const encodedText = encodeURIComponent(text);
    const routes = {
        whatsapp: `https://wa.me/?text=${encodeURIComponent(`${text} ${shareUrl}`)}`,
        x: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
        telegram: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
        reddit: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodeURIComponent(title)}`,
        email: `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`${text}\n\n${shareUrl}`)}`
    };
    return routes[platform] || '';
}

function handleSocialShareClick(platform) {
    if (!platform) return;
    let targetUrl = '';

    if (activeShareContext && activeShareContext.type === 'storyline') {
        const arc = activeShareContext.arc;
        const shareUrl = buildStorylineShareUrl(arc);
        targetUrl = buildSocialShareDestinationForStoryline(platform, shareUrl, arc);
    } else {
        const article = getCurrentArticleFn();
        if (!article) return;
        const includeTs = Boolean(document.getElementById('share-at-timestamp')?.checked);
        const shareUrl = buildEpisodeShareUrl(article, includeTs);
        targetUrl = buildSocialShareDestination(platform, shareUrl, article);
    }

    if (!targetUrl) return;
    if (platform === 'email') {
        window.location.href = targetUrl;
    } else {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
    closeSharePopover();
}

export function resetShareModalState() {
    activeShareContext = { type: 'episode' };
    const shareTsToggle = document.getElementById('share-at-timestamp');
    if (shareTsToggle) shareTsToggle.checked = false;
    const copyBtnEl = document.getElementById('share-copy-btn');
    if (copyBtnEl) {
        copyBtnEl.classList.remove('is-copied');
        copyBtnEl.textContent = 'Copy';
    }
    closeSharePopover();
}

export function initShare({ getCurrentArticle, getCurrentSeconds }) {
    getCurrentArticleFn = getCurrentArticle;
    getCurrentSecondsFn = getCurrentSeconds;

    document.getElementById('ep-share-btn')?.addEventListener('click', handleEpisodeShareClick);
    document.getElementById('ep-share-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'ep-share-backdrop') {
            closeSharePopover();
            return;
        }
        const targetBtn = e.target.closest('[data-share-platform]');
        if (targetBtn) {
            handleSocialShareClick(targetBtn.dataset.sharePlatform);
        }
    });
    document.getElementById('share-targets-track')?.addEventListener('scroll', updateShareScrollButtonState, { passive: true });
    document.getElementById('share-targets-prev')?.addEventListener('click', () => {
        const track = document.getElementById('share-targets-track');
        if (track) track.scrollBy({ left: -220, behavior: 'smooth' });
    });
    document.getElementById('share-targets-next')?.addEventListener('click', () => {
        const track = document.getElementById('share-targets-track');
        if (track) track.scrollBy({ left: 220, behavior: 'smooth' });
    });
    window.addEventListener('resize', () => {
        const backdrop = document.getElementById('ep-share-backdrop');
        if (backdrop && backdrop.style.display !== 'none') {
            updateShareScrollButtonState();
        }
    });
    document.getElementById('share-pop-close')?.addEventListener('click', closeSharePopover);
    document.getElementById('share-copy-btn')?.addEventListener('click', handleShareCopyButtonClick);
    document.getElementById('share-at-timestamp')?.addEventListener('change', updateSharePopoverUrl);
    document.getElementById('share-url-preview-input')?.addEventListener('click', (e) => e.target.select());
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const backdrop = document.getElementById('ep-share-backdrop');
            if (backdrop && backdrop.style.display !== 'none') {
                closeSharePopover();
            }
        }
    });
}
