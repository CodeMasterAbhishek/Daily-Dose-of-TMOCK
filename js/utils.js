/**
 * Shared formatting, escaping, duration parsing, image fallback, and toast notification helpers.
 */

export const EPISODE_FALLBACK_THUMB = 'assets/ep-fallback.svg';

export function attachImageFallbackHandler(container) {
    if (!container || container.dataset.imgFallbackBound) return;
    container.dataset.imgFallbackBound = 'true';
    container.addEventListener('error', (e) => {
        const target = e.target;
        if (target && target.tagName === 'IMG' && !target.dataset.fb) {
            target.dataset.fb = '1';
            target.src = EPISODE_FALLBACK_THUMB;
        }
    }, true);
}

export function escapeHTML(str) {
    if (str == null) return '';
    if (typeof str !== 'string') return str;
    return str.replace(/[&<>"']/g, (match) => {
        switch (match) {
            case '&': return '&amp;';
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '"': return '&quot;';
            case "'": return '&#39;';
            default: return match;
        }
    });
}

export function parseDurationSeconds(durationText, fallbackSeconds = 1260) {
    if (!durationText) return fallbackSeconds;
    const parts = String(durationText).split(':');
    if (parts.length === 3) {
        return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseInt(parts[2], 10);
    }
    if (parts.length === 2) {
        return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
    }
    return fallbackSeconds;
}

export function formatWatchTime(decimalHours) {
    const totalSeconds = Math.round(decimalHours * 3600);
    if (totalSeconds === 0) return '0s';
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;

    const parts = [];
    if (h > 0) {
        parts.push(`${h}h`, `${m}m`, `${s}s`);
    } else if (m > 0) {
        parts.push(`${m}m`, `${s}s`);
    } else {
        parts.push(`${s}s`);
    }
    return parts.join(' ');
}

export function formatTimestampShort(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) {
        return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m}:${s.toString().padStart(2, '0')}`;
}

export function formatCompactCount(num) {
    const n = Math.max(0, Math.floor(Number(num) || 0));
    if (n < 1000) return String(n);
    if (n < 1000000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '')}K`;
    return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function formatRelativeTime(isoDate) {
    if (!isoDate) return 'just now';
    const ts = new Date(isoDate).getTime();
    if (Number.isNaN(ts)) return 'just now';
    const diffSecs = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSecs < 60) return 'just now';
    if (diffSecs < 3600) return `${Math.floor(diffSecs / 60)}m ago`;
    if (diffSecs < 86400) return `${Math.floor(diffSecs / 3600)}h ago`;
    if (diffSecs < 604800) return `${Math.floor(diffSecs / 86400)}d ago`;
    return new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function getRelativeTime(dateStr) {
    const now = new Date();
    const date = new Date(dateStr);
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} min${diffMins > 1 ? 's' : ''} ago`;
    if (diffHours < 24) return `${diffHours} hour${diffHours > 1 ? 's' : ''} ago`;
    if (diffDays < 7) return `${diffDays} day${diffDays > 1 ? 's' : ''} ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)} week${Math.floor(diffDays / 7) > 1 ? 's' : ''} ago`;
    return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

let toastTimeout = null;

export function showCustomToast(message, type = 'error') {
    const toast = document.getElementById('custom-toast');
    const msgEl = document.getElementById('custom-toast-msg');
    const iconEl = document.getElementById('custom-toast-icon');
    if (!toast || !msgEl) return;

    if (toastTimeout) clearTimeout(toastTimeout);

    msgEl.textContent = message;
    toast.className = `custom-toast custom-toast--${type}`;
    if (iconEl) {
        iconEl.innerHTML = type === 'error' ? '⚠️' : '✓';
    }

    toast.style.display = 'flex';
    void toast.offsetWidth;
    toast.classList.add('is-visible');

    toastTimeout = setTimeout(() => {
        toast.classList.remove('is-visible');
        setTimeout(() => {
            toast.style.display = 'none';
        }, 300);
    }, 3500);
}
