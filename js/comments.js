/**
 * Reddit-style threaded Episode Comments: upvotes/downvotes with net score,
 * arbitrary nested replies, collapsible thread spines, depth capping, and timestamps.
 */
import {
    deleteEpisodeComment,
    fetchEpisodeComments,
    postEpisodeComment,
    toggleCommentVote
} from './supabase.js?v=66';
import {
    getSelectedAvatarId,
    normalizeAvatarId,
    renderAvatarBadgeHTML,
    renderAvatarPickerHTML
} from './avatars.js?v=66';
import { getCurrentCommentHandle } from './storage.js?v=66';
import {
    escapeHTML,
    formatCompactCount,
    formatRelativeTime,
    formatTimestampShort,
    showCustomToast
} from './utils.js?v=66';

let getCurrentArticleFn = () => null;
let getCurrentSecondsFn = () => 0;
let seekToSecondsFn = () => {};
let onSelectAvatarFn = () => {};

let commentRequestSeq = 0;
let commentsState = {
    episodeId: null,
    sort: 'best',
    totalCount: 0,
    rootCount: 0,
    comments: [],
    loading: false
};
let commentCooldownUntil = 0;
let commentCooldownInterval = null;
let pendingDeleteCommentId = null;
let pendingDeleteTimer = null;
let activeReplyParentId = null;
const collapsedThreadIds = new Set();
const expandedDeepBranchIds = new Set();

function formatSignedScore(scoreVal) {
    const n = Math.trunc(Number(scoreVal) || 0);
    if (n < 0) return `-${formatCompactCount(Math.abs(n))}`;
    return formatCompactCount(n);
}

function getMaxVisualDepth() {
    return window.innerWidth <= 600 ? 3 : 4;
}

function computeBestRank(c) {
    const up = Math.max(0, Number(c.likes_count) || 0);
    const down = Math.max(0, Number(c.downvotes_count) || 0);
    const total = up + down;
    const ratio = total > 0 ? up / total : 0;
    return (Number(c.score) || 0) + ratio;
}

function compareCommentsForTree(a, b, sort, isReplyList = false) {
    if (sort === 'newest') {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    }
    if (sort === 'best') {
        const diff = computeBestRank(b) - computeBestRank(a);
        if (Math.abs(diff) > 0.0001) return diff;
    } else if (sort === 'top') {
        const diff = (Number(b.score) || 0) - (Number(a.score) || 0);
        if (diff !== 0) return diff;
        const upDiff = (Number(b.likes_count) || 0) - (Number(a.likes_count) || 0);
        if (upDiff !== 0) return upDiff;
    }
    const tsA = new Date(a.created_at).getTime();
    const tsB = new Date(b.created_at).getTime();
    return isReplyList ? (tsA - tsB) : (tsB - tsA);
}

function buildCommentTree(flatList, sort) {
    const nodeMap = new Map();
    const list = Array.isArray(flatList) ? flatList : [];

    list.forEach((c) => {
        if (!c || !c.id) return;
        nodeMap.set(String(c.id), { comment: c, children: [] });
    });

    const roots = [];
    list.forEach((c) => {
        if (!c || !c.id) return;
        const node = nodeMap.get(String(c.id));
        const pid = c.parent_id ? String(c.parent_id) : null;
        if (pid && pid !== String(c.id) && nodeMap.has(pid)) {
            nodeMap.get(pid).children.push(node);
        } else {
            roots.push(node);
        }
    });

    const sortRecursive = (nodes, isReplyList) => {
        nodes.sort((na, nb) => compareCommentsForTree(na.comment, nb.comment, sort, isReplyList));
        nodes.forEach((n) => {
            if (n.children.length > 0) sortRecursive(n.children, true);
        });
    };

    sortRecursive(roots, false);
    return roots;
}

function countSubtreeNodes(node) {
    if (!node || !Array.isArray(node.children) || node.children.length === 0) return 0;
    return node.children.reduce((acc, child) => acc + 1 + countSubtreeNodes(child), 0);
}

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
    const formatted = formatTimestampShort(getCurrentSecondsFn());
    const labelEl = document.getElementById('comment-insert-ts-label');
    if (labelEl) labelEl.textContent = formatted;
    const replyLabelEl = document.querySelector('#ep-comments-list .tmkoc-reply-ts-label');
    if (replyLabelEl) replyLabelEl.textContent = formatted;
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

function showComposerError(errorEl, inputEl, msg) {
    if (errorEl) {
        errorEl.textContent = msg;
        errorEl.style.display = 'block';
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
    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    const submitBtn = document.getElementById('ep-comment-submit');
    if (submitBtn) {
        submitBtn.disabled = remSecs > 0;
        submitBtn.textContent = remSecs > 0 ? `Wait ${remSecs}s` : 'Post Comment';
    }
    const replySubmitBtn = document.querySelector('#ep-comments-list .tmkoc-reply-submit');
    if (replySubmitBtn) {
        replySubmitBtn.disabled = remSecs > 0;
        replySubmitBtn.textContent = remSecs > 0 ? `Wait ${remSecs}s` : 'Post Reply';
    }
    if (remSecs <= 0 && commentCooldownInterval) {
        clearInterval(commentCooldownInterval);
        commentCooldownInterval = null;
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

function insertTimestampAtCursor(textarea, charCountEl) {
    if (!textarea) return;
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

function renderReplyComposerHTML(parentComment) {
    const cid = escapeHTML(String(parentComment.id));
    const targetAuthor = escapeHTML(parentComment.user_handle || 'Gokuldham Resident');
    const curTs = formatTimestampShort(getCurrentSecondsFn());
    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    const btnLabel = remSecs > 0 ? `Wait ${remSecs}s` : 'Post Reply';

    return `
        <form class="tmkoc-reply-form" data-parent-id="${cid}">
            <div class="tmkoc-reply-form__as">Replying to <strong>@${targetAuthor}</strong></div>
            <textarea class="tmkoc-reply-input" rows="2" maxlength="500" placeholder="Write a reply..."></textarea>
            <div class="tmkoc-comment-error tmkoc-reply-error" style="display: none;"></div>
            <div class="tmkoc-reply-toolbar">
                <div class="yt-comment-toolbar-left">
                    <button type="button" class="tmkoc-insert-ts-btn tmkoc-reply-insert-ts" title="Insert current video timestamp">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                        <span class="tmkoc-reply-ts-label">${escapeHTML(curTs)}</span>
                    </button>
                    <span class="tmkoc-comment-chars tmkoc-reply-char-count">0 / 500</span>
                </div>
                <div class="yt-comment-toolbar-right">
                    <button type="button" class="yt-comment-cancel-btn tmkoc-reply-cancel">Cancel</button>
                    <button type="submit" class="yt-comment-post-btn tmkoc-reply-submit" ${remSecs > 0 ? 'disabled' : ''}>${btnLabel}</button>
                </div>
            </div>
        </form>
    `;
}

function renderCommentNodeHTML(node, depth = 0, maxVisualDepth = 4) {
    const c = node.comment;
    const cid = String(c.id);
    const cidEsc = escapeHTML(cid);
    const author = c.user_handle || 'Gokuldham Resident';
    const effectiveAvatar = c.is_own ? getSelectedAvatarId() : normalizeAvatarId(c.avatar_id || 'default');
    const avatarSize = depth === 0 ? 'md' : 'sm';
    const avatarHtml = renderAvatarBadgeHTML(effectiveAvatar, author, avatarSize, 'tmkoc-comment-avatar');
    const relTime = formatRelativeTime(c.created_at);
    const score = Number.isFinite(Number(c.score))
        ? Number(c.score)
        : ((Number(c.likes_count) || 0) - (Number(c.downvotes_count) || 0));
    const userVote = Number(c.user_vote) === 1 ? 1 : Number(c.user_vote) === -1 ? -1 : 0;
    const descendantCount = countSubtreeNodes(node);
    const isCollapsed = collapsedThreadIds.has(cid);
    const isConfirmingDelete = pendingDeleteCommentId === cid;
    const isReplyingHere = activeReplyParentId === cid;

    if (isCollapsed) {
        const totalInBranch = 1 + descendantCount;
        return `
            <div class="tmkoc-thread-node tmkoc-thread-node--collapsed" data-comment-id="${cidEsc}" data-depth="${depth}">
                <button type="button" class="tmkoc-thread-collapsed-pill" data-collapse-id="${cidEsc}" aria-expanded="false" title="Expand comment branch">
                    <span class="tmkoc-thread-plus">[+]</span>
                    ${avatarHtml}
                    <span class="tmkoc-comment-author">${escapeHTML(author)}</span>
                    ${c.is_own ? '<span class="tmkoc-comment-you">YOU</span>' : ''}
                    <span class="tmkoc-comment-time">· ${escapeHTML(relTime)}</span>
                    <span class="tmkoc-thread-collapsed-count">(${totalInBranch} ${totalInBranch === 1 ? 'comment' : 'comments'} collapsed)</span>
                </button>
            </div>
        `;
    }

    const scoreClass = userVote === 1 ? 'is-up' : userVote === -1 ? 'is-down' : '';
    let childrenSectionHTML = '';
    if (node.children.length > 0) {
        if (depth >= maxVisualDepth && !expandedDeepBranchIds.has(cid)) {
            childrenSectionHTML = `
                <div class="tmkoc-thread-continue-wrap">
                    <button type="button" class="tmkoc-continue-thread-btn" data-continue-thread-id="${cidEsc}">
                        Continue this thread (${descendantCount} more ${descendantCount === 1 ? 'reply' : 'replies'}) →
                    </button>
                </div>
            `;
        } else {
            const childrenMarkup = node.children
                .map((childNode) => renderCommentNodeHTML(childNode, depth + 1, maxVisualDepth))
                .join('');
            childrenSectionHTML = `
                <div class="tmkoc-thread-branch" data-branch-id="${cidEsc}">
                    <button type="button" class="tmkoc-thread-spine" data-collapse-id="${cidEsc}" aria-label="Collapse thread branch" title="Collapse thread"></button>
                    <div class="tmkoc-thread-children">${childrenMarkup}</div>
                </div>
            `;
        }
    }

    return `
        <div class="tmkoc-thread-node" data-comment-id="${cidEsc}" data-depth="${depth}">
            <article class="tmkoc-comment-item ${depth > 0 ? 'tmkoc-comment-item--reply' : ''}" data-comment-id="${cidEsc}">
                ${avatarHtml}
                <div class="tmkoc-comment-body">
                    <div class="tmkoc-comment-meta">
                        <button type="button" class="tmkoc-thread-collapse-btn" data-collapse-id="${cidEsc}" aria-expanded="true" title="Collapse comment thread" aria-label="Collapse comment thread">−</button>
                        <span class="tmkoc-comment-author">${escapeHTML(author)}</span>
                        ${c.is_own ? '<span class="tmkoc-comment-you">YOU</span>' : ''}
                        <span class="tmkoc-comment-time">${escapeHTML(relTime)}</span>
                    </div>
                    <p class="tmkoc-comment-text">${formatCommentContentHTML(c.content)}</p>
                    <div class="tmkoc-comment-item-actions">
                        <div class="tmkoc-vote-group" role="group" aria-label="Comment votes">
                            <button type="button" class="tmkoc-vote-btn tmkoc-vote-btn--up ${userVote === 1 ? 'is-active' : ''}" data-comment-id="${cidEsc}" data-vote="1" aria-pressed="${userVote === 1 ? 'true' : 'false'}" title="Upvote" aria-label="Upvote comment">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
                            </button>
                            <span class="tmkoc-vote-score ${scoreClass}" data-comment-id="${cidEsc}">${formatSignedScore(score)}</span>
                            <button type="button" class="tmkoc-vote-btn tmkoc-vote-btn--down ${userVote === -1 ? 'is-active' : ''}" data-comment-id="${cidEsc}" data-vote="-1" aria-pressed="${userVote === -1 ? 'true' : 'false'}" title="Downvote" aria-label="Downvote comment">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
                            </button>
                        </div>
                        <button type="button" class="tmkoc-comment-reply-btn ${isReplyingHere ? 'is-active' : ''}" data-reply-id="${cidEsc}" title="Reply to ${escapeHTML(author)}">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                            <span>Reply</span>
                        </button>
                        ${c.is_own ? `
                            <button type="button" class="tmkoc-comment-delete-btn ${isConfirmingDelete ? 'is-confirming' : ''}" data-comment-id="${cidEsc}" title="Delete comment${descendantCount > 0 ? ' and replies' : ''}">
                                ${isConfirmingDelete ? 'Confirm delete?' : 'Delete'}
                            </button>
                        ` : ''}
                    </div>
                    ${isReplyingHere ? renderReplyComposerHTML(c) : ''}
                </div>
            </article>
            ${childrenSectionHTML}
        </div>
    `;
}

export function renderCommentsUI() {
    const countEl = document.getElementById('ep-comments-count');
    const listEl = document.getElementById('ep-comments-list');
    const moreWrap = document.getElementById('ep-comments-more-wrap');
    const bestBtn = document.getElementById('comments-sort-best');
    const topBtn = document.getElementById('comments-sort-top');
    const newestBtn = document.getElementById('comments-sort-newest');

    if (bestBtn) bestBtn.classList.toggle('is-active', commentsState.sort === 'best');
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

    const roots = buildCommentTree(commentsState.comments, commentsState.sort);
    const maxDepth = getMaxVisualDepth();
    listEl.innerHTML = roots.map((rootNode) => renderCommentNodeHTML(rootNode, 0, maxDepth)).join('');

    if (moreWrap) {
        const hasMore = commentsState.rootCount > 0
            ? roots.length < commentsState.rootCount
            : commentsState.comments.length < commentsState.totalCount;
        moreWrap.style.display = hasMore ? 'flex' : 'none';
    }
}

export async function loadEpisodeComments(episodeId, reset = true) {
    if (!episodeId) return;
    commentRequestSeq += 1;
    const reqId = commentRequestSeq;

    if (reset) {
        pendingDeleteCommentId = null;
        activeReplyParentId = null;
        collapsedThreadIds.clear();
        expandedDeepBranchIds.clear();
        if (pendingDeleteTimer) {
            clearTimeout(pendingDeleteTimer);
            pendingDeleteTimer = null;
        }
        commentsState = {
            episodeId,
            sort: commentsState.sort || 'best',
            totalCount: 0,
            rootCount: 0,
            comments: [],
            loading: true
        };
        renderCommentsUI();
    } else {
        commentsState.loading = true;
    }

    const currentRoots = buildCommentTree(commentsState.comments, commentsState.sort).length;
    const offset = reset ? 0 : currentRoots;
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
        commentsState.rootCount = Number(res.root_count ?? res.total_count) || 0;
        if (reset) {
            commentsState.comments = res.comments;
        } else {
            const seen = new Set(commentsState.comments.map((c) => String(c.id)));
            const appended = res.comments.filter((c) => !seen.has(String(c.id)));
            commentsState.comments = [...commentsState.comments, ...appended];
        }
    }
    renderCommentsUI();
}

export function resetPendingCommentsOnClose() {
    commentRequestSeq += 1;
    pendingDeleteCommentId = null;
    activeReplyParentId = null;
    collapsedThreadIds.clear();
    expandedDeepBranchIds.clear();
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
    const errEl = document.getElementById('ep-comment-error');
    const submitBtn = document.getElementById('ep-comment-submit');
    if (!inputEl || !submitBtn) return;

    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    if (remSecs > 0) {
        showComposerError(errEl, inputEl, `Please wait ${remSecs}s before posting another comment.`);
        updateCommentSubmitButtonState();
        return;
    }

    const rawText = inputEl.value.trim();
    if (rawText.length < 2) {
        showComposerError(errEl, inputEl, 'Please write at least 2 characters before posting.');
        return;
    }

    clearCommentError();
    submitBtn.disabled = true;
    submitBtn.textContent = 'Posting...';

    const handle = getCurrentCommentHandle();
    const res = await postEpisodeComment(epId, handle, rawText, null, null);

    const active = getCurrentArticleFn();
    if (!active || active.id !== epId) return;

    if (!res || !res.success) {
        if (res && res.code === 'rate_limited' && res.retry_after) {
            startCommentCooldown(res.retry_after);
        } else {
            updateCommentSubmitButtonState();
        }
        showComposerError(errEl, inputEl, (res && res.error) || 'Could not post comment. Please try again.');
        return;
    }

    collapseCommentComposer(true);
    if (res.comment) {
        commentsState.comments = [res.comment, ...commentsState.comments];
        commentsState.totalCount += 1;
        commentsState.rootCount += 1;
    }
    renderCommentsUI();
    startCommentCooldown(30);
    showCustomToast('Comment posted!', 'success');
}

async function handleInlineReplySubmit(formEl) {
    const current = getCurrentArticleFn();
    if (!current || !formEl) return;
    const epId = current.id;
    const parentId = formEl.dataset.parentId;
    const inputEl = formEl.querySelector('.tmkoc-reply-input');
    const errEl = formEl.querySelector('.tmkoc-reply-error');
    const submitBtn = formEl.querySelector('.tmkoc-reply-submit');
    if (!parentId || !inputEl || !submitBtn) return;

    const remSecs = Math.ceil((commentCooldownUntil - Date.now()) / 1000);
    if (remSecs > 0) {
        showComposerError(errEl, inputEl, `Please wait ${remSecs}s before posting another comment.`);
        updateCommentSubmitButtonState();
        return;
    }

    const rawText = inputEl.value.trim();
    if (rawText.length < 2) {
        showComposerError(errEl, inputEl, 'Please write at least 2 characters before posting.');
        return;
    }

    if (errEl) {
        errEl.style.display = 'none';
        errEl.textContent = '';
    }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Replying...';

    const handle = getCurrentCommentHandle();
    const res = await postEpisodeComment(epId, handle, rawText, null, parentId);

    const active = getCurrentArticleFn();
    if (!active || active.id !== epId) return;

    if (!res || !res.success) {
        if (res && res.code === 'rate_limited' && res.retry_after) {
            startCommentCooldown(res.retry_after);
        } else {
            updateCommentSubmitButtonState();
        }
        showComposerError(errEl, inputEl, (res && res.error) || 'Could not post reply. Please try again.');
        return;
    }

    activeReplyParentId = null;
    collapsedThreadIds.delete(String(parentId));
    if (res.comment) {
        commentsState.comments = [...commentsState.comments, res.comment];
        commentsState.totalCount += 1;
    }
    renderCommentsUI();
    startCommentCooldown(30);
    showCustomToast('Reply posted!', 'success');
}

async function handleCommentVoteClick(commentId, voteValue) {
    if (!commentId) return;
    const target = commentsState.comments.find((c) => String(c.id) === String(commentId));
    if (!target) return;

    const prevState = {
        user_vote: Number(target.user_vote) === 1 ? 1 : Number(target.user_vote) === -1 ? -1 : 0,
        user_liked: Boolean(target.user_liked),
        likes_count: Math.max(0, Number(target.likes_count) || 0),
        downvotes_count: Math.max(0, Number(target.downvotes_count) || 0),
        score: Number.isFinite(Number(target.score)) ? Number(target.score) : 0
    };

    const nextVote = prevState.user_vote === voteValue ? 0 : voteValue;
    let likes = prevState.likes_count;
    let downvotes = prevState.downvotes_count;
    if (prevState.user_vote === 1) likes = Math.max(0, likes - 1);
    if (prevState.user_vote === -1) downvotes = Math.max(0, downvotes - 1);
    if (nextVote === 1) likes += 1;
    if (nextVote === -1) downvotes += 1;

    target.user_vote = nextVote;
    target.user_liked = nextVote === 1;
    target.likes_count = likes;
    target.downvotes_count = downvotes;
    target.score = likes - downvotes;
    renderCommentsUI();

    const res = await toggleCommentVote(commentId, voteValue);
    const current = commentsState.comments.find((c) => String(c.id) === String(commentId));
    if (!current) return;

    if (res && res.success) {
        if (!res.local_override) {
            current.user_vote = Number(res.user_vote) === 1 ? 1 : Number(res.user_vote) === -1 ? -1 : 0;
            current.user_liked = current.user_vote === 1;
            if (res.likes_count !== undefined) current.likes_count = Math.max(0, Number(res.likes_count) || 0);
            if (res.downvotes_count !== undefined) current.downvotes_count = Math.max(0, Number(res.downvotes_count) || 0);
            if (res.score !== undefined) {
                current.score = Number(res.score) || 0;
            } else {
                current.score = current.likes_count - current.downvotes_count;
            }
        }
        renderCommentsUI();
    } else {
        Object.assign(current, prevState);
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

    const toRemove = new Set([cidStr]);
    let foundChild = true;
    while (foundChild) {
        foundChild = false;
        commentsState.comments.forEach((c) => {
            if (c.parent_id && toRemove.has(String(c.parent_id)) && !toRemove.has(String(c.id))) {
                toRemove.add(String(c.id));
                foundChild = true;
            }
        });
    }

    const targetComment = commentsState.comments.find((c) => String(c.id) === cidStr);
    const removedRoot = targetComment && !targetComment.parent_id ? 1 : 0;
    const prevComments = [...commentsState.comments];
    const prevTotal = commentsState.totalCount;
    const prevRootCount = commentsState.rootCount;

    commentsState.comments = commentsState.comments.filter((c) => !toRemove.has(String(c.id)));
    commentsState.totalCount = Math.max(0, commentsState.totalCount - toRemove.size);
    commentsState.rootCount = Math.max(0, commentsState.rootCount - removedRoot);
    if (activeReplyParentId && toRemove.has(activeReplyParentId)) {
        activeReplyParentId = null;
    }
    renderCommentsUI();

    const res = await deleteEpisodeComment(cidStr);
    if (!res || !res.success) {
        commentsState.comments = prevComments;
        commentsState.totalCount = prevTotal;
        commentsState.rootCount = prevRootCount;
        renderCommentsUI();
        showCustomToast((res && res.error) || 'Failed to delete comment.', 'error');
        return;
    }
    showCustomToast('Comment deleted.', 'success');
}

function setCommentSort(nextSort) {
    if (commentsState.sort === nextSort) return;
    commentsState.sort = nextSort;
    const current = getCurrentArticleFn();
    if (current) loadEpisodeComments(current.id, true);
}

export function initComments({ getCurrentArticle, getCurrentSeconds, seekToSeconds, onAvatarSelected }) {
    getCurrentArticleFn = getCurrentArticle;
    getCurrentSecondsFn = getCurrentSeconds;
    seekToSecondsFn = seekToSeconds;
    onSelectAvatarFn = onAvatarSelected;

    document.getElementById('comment-insert-ts-btn')?.addEventListener('click', () => {
        clearCommentError();
        insertTimestampAtCursor(
            document.getElementById('ep-comment-input'),
            document.getElementById('ep-comment-char-count')
        );
    });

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

    document.getElementById('comments-sort-best')?.addEventListener('click', () => setCommentSort('best'));
    document.getElementById('comments-sort-top')?.addEventListener('click', () => setCommentSort('top'));
    document.getElementById('comments-sort-newest')?.addEventListener('click', () => setCommentSort('newest'));

    document.getElementById('ep-comments-load-more')?.addEventListener('click', () => {
        const current = getCurrentArticleFn();
        if (current && !commentsState.loading) {
            loadEpisodeComments(current.id, false);
        }
    });

    const listEl = document.getElementById('ep-comments-list');
    listEl?.addEventListener('click', (e) => {
        const tsBtn = e.target.closest('.tmkoc-comment-ts');
        if (tsBtn) {
            seekToSecondsFn(Number(tsBtn.dataset.seekSec));
            return;
        }
        const voteBtn = e.target.closest('.tmkoc-vote-btn');
        if (voteBtn) {
            handleCommentVoteClick(voteBtn.dataset.commentId, Number(voteBtn.dataset.vote));
            return;
        }
        const replyBtn = e.target.closest('.tmkoc-comment-reply-btn');
        if (replyBtn) {
            const targetId = String(replyBtn.dataset.replyId || '');
            activeReplyParentId = activeReplyParentId === targetId ? null : targetId;
            renderCommentsUI();
            if (activeReplyParentId) {
                const replyInput = listEl.querySelector(`.tmkoc-reply-form[data-parent-id="${CSS.escape(activeReplyParentId)}"] .tmkoc-reply-input`);
                replyInput?.focus();
            }
            return;
        }
        const replyCancelBtn = e.target.closest('.tmkoc-reply-cancel');
        if (replyCancelBtn) {
            activeReplyParentId = null;
            renderCommentsUI();
            return;
        }
        const replyTsBtn = e.target.closest('.tmkoc-reply-insert-ts');
        if (replyTsBtn) {
            const form = replyTsBtn.closest('.tmkoc-reply-form');
            const replyErr = form?.querySelector('.tmkoc-reply-error');
            if (replyErr) {
                replyErr.style.display = 'none';
                replyErr.textContent = '';
            }
            insertTimestampAtCursor(
                form?.querySelector('.tmkoc-reply-input'),
                form?.querySelector('.tmkoc-reply-char-count')
            );
            return;
        }
        const collapseBtn = e.target.closest('[data-collapse-id]');
        if (collapseBtn) {
            const targetId = String(collapseBtn.dataset.collapseId || '');
            if (targetId) {
                if (collapsedThreadIds.has(targetId)) {
                    collapsedThreadIds.delete(targetId);
                } else {
                    collapsedThreadIds.add(targetId);
                    if (activeReplyParentId === targetId) activeReplyParentId = null;
                }
                renderCommentsUI();
            }
            return;
        }
        const continueBtn = e.target.closest('[data-continue-thread-id]');
        if (continueBtn) {
            const targetId = String(continueBtn.dataset.continueThreadId || '');
            if (targetId) {
                expandedDeepBranchIds.add(targetId);
                renderCommentsUI();
            }
            return;
        }
        const deleteBtn = e.target.closest('.tmkoc-comment-delete-btn');
        if (deleteBtn) {
            handleCommentDeleteClick(deleteBtn.dataset.commentId);
        }
    });

    listEl?.addEventListener('submit', (e) => {
        const formEl = e.target.closest('.tmkoc-reply-form');
        if (!formEl) return;
        e.preventDefault();
        handleInlineReplySubmit(formEl);
    });

    listEl?.addEventListener('input', (e) => {
        const inputEl = e.target.closest('.tmkoc-reply-input');
        if (!inputEl) return;
        const form = inputEl.closest('.tmkoc-reply-form');
        const replyErr = form?.querySelector('.tmkoc-reply-error');
        const counterEl = form?.querySelector('.tmkoc-reply-char-count');
        if (replyErr) {
            replyErr.style.display = 'none';
            replyErr.textContent = '';
        }
        if (counterEl) {
            counterEl.textContent = `${inputEl.value.length} / 500`;
        }
    });

    listEl?.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && activeReplyParentId) {
            const form = e.target.closest('.tmkoc-reply-form');
            if (form) {
                e.stopPropagation();
                activeReplyParentId = null;
                renderCommentsUI();
            }
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            const formEl = e.target.closest('.tmkoc-reply-form');
            if (formEl) {
                e.preventDefault();
                handleInlineReplySubmit(formEl);
            }
        }
    });
}
