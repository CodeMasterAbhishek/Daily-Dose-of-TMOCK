/**
 * Episode Comments section, timestamp insertion, upvotes, deletion, and inline character avatar selector.
 */
import {
    deleteEpisodeComment,
    fetchEpisodeComments,
    postEpisodeComment,
    toggleCommentLike
} from './supabase.js?v=52';
import {
    getSelectedAvatarId,
    normalizeAvatarId,
    renderAvatarBadgeHTML,
    renderAvatarPickerHTML
} from './avatars.js?v=52';
import { getCurrentCommentHandle } from './storage.js?v=52';
import {
    escapeHTML,
    formatCompactCount,
    formatRelativeTime,
    formatTimestampShort,
    showCustomToast
} from './utils.js?v=52';

let getCurrentArticleFn = () => null;
let getCurrentSecondsFn = () => 0;
let seekToSecondsFn = () => {};
let onSelectAvatarFn = () => {};

let commentRequestSeq = 0;
let commentsState = {
    episodeId: null,
    sort: 'top',
    totalCount: 0,
    comments: [],
    loading: false
};
let commentCooldownUntil = 0;
let commentCooldownInterval = null;
let pendingDeleteCommentId = null;
let pendingDeleteTimer = null;

export function updateComposerIdentity() {
    const handle = getCurrentCommentHandle();
    const avatarId = getSelectedAvatarId();
    const handleEl = document.getElementById('comment-composer-handle');
    const avatarBtn = document.getElementById('comment-composer-avatar-btn');
    if (handleEl) handleEl.textContent = handle;
    if (avatarBtn) {
        avatarBtn.innerHTML = renderAvatarBadgeHTML(avatarId, handle, 'sm', 'tmkoc-comment-avatar--self', 'comment-composer-avatar');
    }
    const tray = document.getElementById('comment-avatar-tray');
    if (tray && tray.style.display !== 'none') {
        tray.innerHTML = renderAvatarPickerHTML(avatarId, true);
    }
}

export function refreshOwnCommentAvatars(avatarId) {
    if (commentsState.comments.length === 0) return;
    let changed = false;
    commentsState.comments.forEach((c) => {
        if (c.is_own) {
            c.avatar_id = avatarId;
            changed = true;
        }
    });
    if (changed) renderCommentsUI();
}

export function updateCommentInsertTimestampLabel() {
    const labelEl = document.getElementById('comment-insert-ts-label');
    if (!labelEl) return;
    labelEl.textContent = formatTimestampShort(getCurrentSecondsFn());
}

function formatCommentContentHTML(rawText) {
    const str = String(rawText || '');
    const tsRegex = /\b(?:([0-2]):)?([0-5]?\d):([0-5]\d)\b/g;
    let out = '';
    let lastIndex = 0;
    let match;
    while ((match = tsRegex.exec(str)) !== null) {
        if (match.index > lastIndex) {
            out += escapeHTML(str.slice(lastIndex, match.index));
        }
        const hrs = match[1] ? parseInt(match[1], 10) : 0;
        const mins = parseInt(match[2], 10);
        const secs = parseInt(match[3], 10);
        const totalSecs = hrs * 3600 + mins * 60 + secs;
        const label = escapeHTML(match[0]);
        out += `<button type="button" class="tmkoc-comment-ts" data-seek-sec="${totalSecs}" title="Jump video to ${label}">${label}</button>`;
        lastIndex = tsRegex.lastIndex;
    }
    if (lastIndex < str.length) {
        out += escapeHTML(str.slice(lastIndex));
    }
    return out.replace(/\n/g, '<br>');
}

function showCommentError(msg) {
    const errEl = document.getElementById('ep-comment-error');
    const inputEl = document.getElementById('ep-comment-input');
    if (errEl) {
        errEl.textContent = msg;
        errEl.style.display = 'block';
    }
    if (inputEl) {
        inputEl.classList.remove('input-shake');
        void inputEl.offsetWidth;
        inputEl.classList.add('input-shake');
        setTimeout(() => inputEl.classList.remove('input-shake'), 420);
    }
}

export function clearCommentError() {
    const errEl = document.getElementById('ep-comment-error');
    if (errEl) {
        errEl.style.display = 'none';
        errEl.textContent = '';
    }
}

export function updateCommentSubmitButtonState() {
    const submitBtn = document.getElementById('ep-comment-submit');
    if (!submitBtn) return;
    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    if (remSecs > 0) {
        submitBtn.disabled = true;
        submitBtn.textContent = `Wait ${remSecs}s`;
    } else {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Post Comment';
        if (commentCooldownInterval) {
            clearInterval(commentCooldownInterval);
            commentCooldownInterval = null;
        }
    }
}

function startCommentCooldown(seconds) {
    const cleanSecs = Math.max(1, Math.min(60, Math.ceil(Number(seconds) || 30)));
    commentCooldownUntil = Date.now() + cleanSecs * 1000;
    if (commentCooldownInterval) {
        clearInterval(commentCooldownInterval);
        commentCooldownInterval = null;
    }
    updateCommentSubmitButtonState();
    commentCooldownInterval = setInterval(updateCommentSubmitButtonState, 1000);
}

function insertCurrentTimestampIntoComment() {
    const textarea = document.getElementById('ep-comment-input');
    const charCountEl = document.getElementById('ep-comment-char-count');
    if (!textarea) return;

    clearCommentError();
    const tsText = formatTimestampShort(getCurrentSecondsFn());
    const val = textarea.value || '';
    const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : val.length;
    const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : val.length;

    const before = val.slice(0, start);
    const after = val.slice(end);
    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const insertToken = `${needsLeadingSpace ? ' ' : ''}${tsText} `;
    const nextVal = (before + insertToken + after).slice(0, 500);

    textarea.value = nextVal;
    const newCursorPos = Math.min(nextVal.length, before.length + insertToken.length);
    textarea.focus();
    try { textarea.setSelectionRange(newCursorPos, newCursorPos); } catch (e) {}

    if (charCountEl) {
        charCountEl.textContent = `${nextVal.length} / 500`;
    }
}

export function renderCommentsUI() {
    const countEl = document.getElementById('ep-comments-count');
    const listEl = document.getElementById('ep-comments-list');
    const moreWrap = document.getElementById('ep-comments-more-wrap');
    const topBtn = document.getElementById('comments-sort-top');
    const newestBtn = document.getElementById('comments-sort-newest');

    if (topBtn) topBtn.classList.toggle('is-active', commentsState.sort === 'top');
    if (newestBtn) newestBtn.classList.toggle('is-active', commentsState.sort === 'newest');
    if (countEl) countEl.textContent = formatCompactCount(commentsState.totalCount);
    if (!listEl) return;

    if (commentsState.loading && commentsState.comments.length === 0) {
        listEl.innerHTML = `
            <div class="tmkoc-comment-skeleton">
                <div class="skeleton" style="width:34px;height:34px;border-radius:50%;flex-shrink:0;"></div>
                <div style="flex:1;"><div class="skeleton skeleton-text short"></div><div class="skeleton skeleton-text"></div></div>
            </div>
            <div class="tmkoc-comment-skeleton">
                <div class="skeleton" style="width:34px;height:34px;border-radius:50%;flex-shrink:0;"></div>
                <div style="flex:1;"><div class="skeleton skeleton-text short"></div><div class="skeleton skeleton-text"></div></div>
            </div>
        `;
        if (moreWrap) moreWrap.style.display = 'none';
        return;
    }

    if (commentsState.comments.length === 0) {
        const current = getCurrentArticleFn();
        const epLabel = current ? `Episode ${current.epNumber}` : 'this episode';
        listEl.innerHTML = `
            <div class="tmkoc-comments-empty">
                No comments yet for ${escapeHTML(epLabel)}. Be the first Gokuldham fan to share a thought or funny timestamp!
            </div>
        `;
        if (moreWrap) moreWrap.style.display = 'none';
        return;
    }

    listEl.innerHTML = commentsState.comments.map((c) => {
        const author = c.user_handle || 'Gokuldham Resident';
        const effectiveAvatar = c.is_own ? getSelectedAvatarId() : normalizeAvatarId(c.avatar_id || 'default');
        const avatarHtml = renderAvatarBadgeHTML(effectiveAvatar, author, 'md', 'tmkoc-comment-avatar');
        const relTime = formatRelativeTime(c.created_at);
        const likeCount = Math.max(0, Number(c.likes_count) || 0);
        const isConfirmingDelete = pendingDeleteCommentId === String(c.id);
        const cid = escapeHTML(String(c.id));

        return `
            <article class="tmkoc-comment-item" data-comment-id="${cid}">
                ${avatarHtml}
                <div class="tmkoc-comment-body">
                    <div class="tmkoc-comment-meta">
                        <span class="tmkoc-comment-author">${escapeHTML(author)}</span>
                        ${c.is_own ? '<span class="tmkoc-comment-you">YOU</span>' : ''}
                        <span class="tmkoc-comment-time">${escapeHTML(relTime)}</span>
                    </div>
                    <p class="tmkoc-comment-text">${formatCommentContentHTML(c.content)}</p>
                    <div class="tmkoc-comment-item-actions">
                        <button type="button" class="tmkoc-comment-like-btn ${c.user_liked ? 'is-active' : ''}" data-comment-id="${cid}" aria-pressed="${c.user_liked ? 'true' : 'false'}" title="Upvote comment">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                            <span class="tmkoc-comment-like-num">${formatCompactCount(likeCount)}</span>
                        </button>
                        ${c.is_own ? `
                            <button type="button" class="tmkoc-comment-delete-btn ${isConfirmingDelete ? 'is-confirming' : ''}" data-comment-id="${cid}" title="Delete your comment">
                                ${isConfirmingDelete ? 'Confirm delete?' : 'Delete'}
                            </button>
                        ` : ''}
                    </div>
                </div>
            </article>
        `;
    }).join('');

    if (moreWrap) {
        const hasMore = commentsState.comments.length < commentsState.totalCount;
        moreWrap.style.display = hasMore ? 'flex' : 'none';
    }
}

export async function loadEpisodeComments(episodeId, reset = true) {
    if (!episodeId) return;
    commentRequestSeq += 1;
    const reqId = commentRequestSeq;

    if (reset) {
        pendingDeleteCommentId = null;
        if (pendingDeleteTimer) {
            clearTimeout(pendingDeleteTimer);
            pendingDeleteTimer = null;
        }
        commentsState = {
            episodeId,
            sort: commentsState.sort || 'top',
            totalCount: 0,
            comments: [],
            loading: true
        };
        renderCommentsUI();
    } else {
        commentsState.loading = true;
    }

    const offset = reset ? 0 : commentsState.comments.length;
    const res = await fetchEpisodeComments(episodeId, {
        sort: commentsState.sort,
        limit: 20,
        offset
    });

    const current = getCurrentArticleFn();
    if (reqId !== commentRequestSeq || !current || current.id !== episodeId) {
        return;
    }

    commentsState.loading = false;
    if (res && res.success) {
        commentsState.totalCount = res.total_count;
        if (reset) {
            commentsState.comments = res.comments;
        } else {
            const seen = new Set(commentsState.comments.map((c) => c.id));
            const appended = res.comments.filter((c) => !seen.has(c.id));
            commentsState.comments = [...commentsState.comments, ...appended];
        }
    }
    renderCommentsUI();
}

export function resetPendingCommentsOnClose() {
    commentRequestSeq += 1;
    pendingDeleteCommentId = null;
    if (pendingDeleteTimer) {
        clearTimeout(pendingDeleteTimer);
        pendingDeleteTimer = null;
    }
}

function expandCommentComposer() {
    const inputEl = document.getElementById('ep-comment-input');
    const toolbarEl = document.getElementById('ep-comment-toolbar');
    if (inputEl && Number(inputEl.rows) < 2) inputEl.rows = 2;
    if (toolbarEl) toolbarEl.style.display = 'flex';
}

export function collapseCommentComposer(clearText = false) {
    const inputEl = document.getElementById('ep-comment-input');
    const toolbarEl = document.getElementById('ep-comment-toolbar');
    const charCountEl = document.getElementById('ep-comment-char-count');
    const trayEl = document.getElementById('comment-avatar-tray');
    if (clearText && inputEl) {
        inputEl.value = '';
        if (charCountEl) charCountEl.textContent = '0 / 500';
        clearCommentError();
    }
    if (inputEl) inputEl.rows = 1;
    if (toolbarEl) toolbarEl.style.display = 'none';
    if (trayEl) trayEl.style.display = 'none';
    if (clearText) updateCommentSubmitButtonState();
}

async function handleCommentFormSubmit() {
    const current = getCurrentArticleFn();
    if (!current) return;
    const epId = current.id;
    const inputEl = document.getElementById('ep-comment-input');
    const submitBtn = document.getElementById('ep-comment-submit');
    if (!inputEl || !submitBtn) return;

    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    if (remSecs > 0) {
        showCommentError(`Please wait ${remSecs}s before posting another comment.`);
        updateCommentSubmitButtonState();
        return;
    }

    const rawText = inputEl.value.trim();
    if (rawText.length < 2) {
        showCommentError('Please write at least 2 characters before posting.');
        return;
    }

    clearCommentError();
    submitBtn.disabled = true;
    submitBtn.textContent = 'Posting...';

    const handle = getCurrentCommentHandle();
    const res = await postEpisodeComment(epId, handle, rawText);

    const active = getCurrentArticleFn();
    if (!active || active.id !== epId) return;

    if (!res || !res.success) {
        if (res && res.code === 'rate_limited' && res.retry_after) {
            startCommentCooldown(res.retry_after);
        } else {
            updateCommentSubmitButtonState();
        }
        showCommentError((res && res.error) || 'Could not post comment. Please try again.');
        return;
    }

    collapseCommentComposer(true);
    if (res.comment) {
        commentsState.comments = [res.comment, ...commentsState.comments];
        commentsState.totalCount += 1;
    }
    renderCommentsUI();
    startCommentCooldown(30);
    showCustomToast('Comment posted!', 'success');
}

async function handleCommentLikeClick(commentId) {
    if (!commentId) return;
    const target = commentsState.comments.find((c) => String(c.id) === String(commentId));
    if (!target) return;

    const prevLiked = Boolean(target.user_liked);
    const prevCount = Math.max(0, Number(target.likes_count) || 0);
    target.user_liked = !prevLiked;
    target.likes_count = Math.max(0, prevCount + (target.user_liked ? 1 : -1));
    renderCommentsUI();

    const res = await toggleCommentLike(commentId);
    if (res && res.success) {
        const current = commentsState.comments.find((c) => String(c.id) === String(commentId));
        if (current) {
            current.user_liked = Boolean(res.user_liked);
            current.likes_count = Math.max(0, Number(res.likes_count) || 0);
            renderCommentsUI();
        }
    } else {
        target.user_liked = prevLiked;
        target.likes_count = prevCount;
        renderCommentsUI();
    }
}

async function handleCommentDeleteClick(commentId) {
    if (!commentId) return;
    const cidStr = String(commentId);

    if (pendingDeleteCommentId !== cidStr) {
        pendingDeleteCommentId = cidStr;
        if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
        pendingDeleteTimer = setTimeout(() => {
            if (pendingDeleteCommentId === cidStr) {
                pendingDeleteCommentId = null;
                renderCommentsUI();
            }
        }, 4000);
        renderCommentsUI();
        return;
    }

    pendingDeleteCommentId = null;
    if (pendingDeleteTimer) {
        clearTimeout(pendingDeleteTimer);
        pendingDeleteTimer = null;
    }

    const prevComments = [...commentsState.comments];
    const prevTotal = commentsState.totalCount;
    commentsState.comments = commentsState.comments.filter((c) => String(c.id) !== cidStr);
    commentsState.totalCount = Math.max(0, commentsState.totalCount - 1);
    renderCommentsUI();

    const res = await deleteEpisodeComment(cidStr);
    if (!res || !res.success) {
        commentsState.comments = prevComments;
        commentsState.totalCount = prevTotal;
        renderCommentsUI();
        showCustomToast((res && res.error) || 'Failed to delete comment.', 'error');
        return;
    }
    showCustomToast('Comment deleted.', 'success');
}

export function initComments({ getCurrentArticle, getCurrentSeconds, seekToSeconds, onAvatarSelected }) {
    getCurrentArticleFn = getCurrentArticle;
    getCurrentSecondsFn = getCurrentSeconds;
    seekToSecondsFn = seekToSeconds;
    onSelectAvatarFn = onAvatarSelected;

    document.getElementById('comment-insert-ts-btn')?.addEventListener('click', insertCurrentTimestampIntoComment);

    const composerAvatarBtn = document.getElementById('comment-composer-avatar-btn');
    const avatarTrayEl = document.getElementById('comment-avatar-tray');
    composerAvatarBtn?.addEventListener('click', () => {
        if (!avatarTrayEl) return;
        const willOpen = avatarTrayEl.style.display === 'none';
        if (willOpen) {
            avatarTrayEl.innerHTML = renderAvatarPickerHTML(getSelectedAvatarId(), true);
            avatarTrayEl.style.display = 'grid';
        } else {
            avatarTrayEl.style.display = 'none';
        }
    });
    avatarTrayEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('.avatar-picker-option');
        if (!btn || !btn.dataset.avatarChoice) return;
        onSelectAvatarFn(btn.dataset.avatarChoice);
    });

    const commentForm = document.getElementById('ep-comment-form');
    const commentInput = document.getElementById('ep-comment-input');
    const charCountEl = document.getElementById('ep-comment-char-count');

    commentForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleCommentFormSubmit();
    });
    commentInput?.addEventListener('input', () => {
        clearCommentError();
        if (charCountEl) {
            charCountEl.textContent = `${commentInput.value.length} / 500`;
        }
    });
    commentInput?.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            handleCommentFormSubmit();
        }
    });
    commentInput?.addEventListener('focus', expandCommentComposer);
    document.getElementById('ep-comment-cancel')?.addEventListener('click', () => collapseCommentComposer(true));

    document.getElementById('comments-sort-top')?.addEventListener('click', () => {
        if (commentsState.sort === 'top') return;
        commentsState.sort = 'top';
        const current = getCurrentArticleFn();
        if (current) loadEpisodeComments(current.id, true);
    });
    document.getElementById('comments-sort-newest')?.addEventListener('click', () => {
        if (commentsState.sort === 'newest') return;
        commentsState.sort = 'newest';
        const current = getCurrentArticleFn();
        if (current) loadEpisodeComments(current.id, true);
    });
    document.getElementById('ep-comments-load-more')?.addEventListener('click', () => {
        const current = getCurrentArticleFn();
        if (current && !commentsState.loading) {
            loadEpisodeComments(current.id, false);
        }
    });

    document.getElementById('ep-comments-list')?.addEventListener('click', (e) => {
        const tsBtn = e.target.closest('.tmkoc-comment-ts');
        if (tsBtn) {
            seekToSecondsFn(Number(tsBtn.dataset.seekSec));
            return;
        }
        const likeBtn = e.target.closest('.tmkoc-comment-like-btn');
        if (likeBtn) {
            handleCommentLikeClick(likeBtn.dataset.commentId);
            return;
        }
        const deleteBtn = e.target.closest('.tmkoc-comment-delete-btn');
        if (deleteBtn) {
            handleCommentDeleteClick(deleteBtn.dataset.commentId);
        }
    });
}
