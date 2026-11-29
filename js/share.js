/**
 * Watch page Share modal, timestamp deep links, clipboard copy, and social routing.
 */
import { formatTimestampShort, showCustomToast } from './utils.js?v=50';

let getCurrentArticleFn = () => null;
let getCurrentSecondsFn = () => 0;
let shareCopiedTimeout = null;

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
    const article = getCurrentArticleFn();
    if (!article) return;
    const previewInput = document.getElementById('share-url-preview-input');
    if (!previewInput) return;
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
    const shareBtn = document.getElementById('ep-share-btn');
    if (backdrop) {
        backdrop.style.display = 'none';
        backdrop.setAttribute('aria-hidden', 'true');
    }
    if (shareBtn) shareBtn.setAttribute('aria-expanded', 'false');
}

function openSharePopover() {
    const backdrop = document.getElementById('ep-share-backdrop');
    const shareBtn = document.getElementById('ep-share-btn');
    const track = document.getElementById('share-targets-track');
    if (!backdrop) return;
    updateShareTimestampLabel();
    updateSharePopoverUrl();
    backdrop.style.display = 'flex';
    backdrop.setAttribute('aria-hidden', 'false');
    if (shareBtn) shareBtn.setAttribute('aria-expanded', 'true');
    if (track) track.scrollLeft = 0;
    requestAnimationFrame(updateShareScrollButtonState);
}

function handleEpisodeShareClick() {
    if (!getCurrentArticleFn()) return;
    const backdrop = document.getElementById('ep-share-backdrop');
    if (backdrop && backdrop.style.display !== 'none') {
        closeSharePopover();
    } else {
        openSharePopover();
    }
}

async function handleShareCopyButtonClick() {
    const article = getCurrentArticleFn();
    if (!article) return;
    const includeTs = Boolean(document.getElementById('share-at-timestamp')?.checked);
    const secs = includeTs ? getCurrentSecondsFn() : 0;
    const shareUrl = buildEpisodeShareUrl(article, includeTs);
    const epNum = article.epNumber;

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
        const msg = secs > 0
            ? `Copied link for Episode ${epNum} (at ${formatTimestampShort(secs)})!`
            : `Copied link for Episode ${epNum}!`;
        showCustomToast(msg, 'success');
    } else {
        showCustomToast('Could not copy link automatically. Copy from link box.', 'error');
    }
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
    const article = getCurrentArticleFn();
    if (!article || !platform) return;
    const includeTs = Boolean(document.getElementById('share-at-timestamp')?.checked);
    const shareUrl = buildEpisodeShareUrl(article, includeTs);
    const targetUrl = buildSocialShareDestination(platform, shareUrl, article);
    if (!targetUrl) return;
    if (platform === 'email') {
        window.location.href = targetUrl;
    } else {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
    closeSharePopover();
}

export function resetShareModalState() {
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
