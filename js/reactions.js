/**
 * Episode Likes & Dislikes reactions UI and optimistic sync.
 */
import {
    fetchEpisodeReactions,
    getCachedEpisodeReactionSummary,
    setCachedEpisodeReactionSummary,
    setEpisodeReaction
} from './supabase.js?v=55';
import { notifyLibraryUpdated } from './storage.js?v=55';
import { formatCompactCount } from './utils.js?v=55';

const reactionRequestSeq = {};
let getCurrentArticleFn = () => null;

export function initReactions({ getCurrentArticle }) {
    getCurrentArticleFn = getCurrentArticle;
    document.getElementById('ep-like-btn')?.addEventListener('click', () => handleEpisodeReactionClick(1));
    document.getElementById('ep-dislike-btn')?.addEventListener('click', () => handleEpisodeReactionClick(-1));
}

function renderReactionBar(summary) {
    const likeBtn = document.getElementById('ep-like-btn');
    const dislikeBtn = document.getElementById('ep-dislike-btn');
    const likeCountEl = document.getElementById('ep-like-count');
    const dislikeCountEl = document.getElementById('ep-dislike-count');
    if (!likeBtn || !dislikeBtn || !likeCountEl || !dislikeCountEl) return;

    const likes = Math.max(0, Number(summary?.likes) || 0);
    const dislikes = Math.max(0, Number(summary?.dislikes) || 0);
    const userReaction = Number(summary?.userReaction) || 0;

    likeCountEl.textContent = formatCompactCount(likes);
    dislikeCountEl.textContent = formatCompactCount(dislikes);

    likeBtn.classList.toggle('is-active', userReaction === 1);
    likeBtn.setAttribute('aria-pressed', userReaction === 1 ? 'true' : 'false');
    likeBtn.title = `${likes} ${likes === 1 ? 'like' : 'likes'}`;

    dislikeBtn.classList.toggle('is-active', userReaction === -1);
    dislikeBtn.setAttribute('aria-pressed', userReaction === -1 ? 'true' : 'false');
    dislikeBtn.title = `${dislikes} ${dislikes === 1 ? 'dislike' : 'dislikes'}`;
}

function pulseActionButton(btn) {
    if (!btn) return;
    btn.classList.remove('is-popping');
    void btn.offsetWidth;
    btn.classList.add('is-popping');
    setTimeout(() => btn.classList.remove('is-popping'), 280);
}

export async function loadEpisodeReactions(episodeId) {
    if (!episodeId) return;
    renderReactionBar(getCachedEpisodeReactionSummary(episodeId));
    const seq = (reactionRequestSeq[episodeId] || 0) + 1;
    reactionRequestSeq[episodeId] = seq;

    const summary = await fetchEpisodeReactions(episodeId);
    const current = getCurrentArticleFn();
    if (reactionRequestSeq[episodeId] === seq && current && current.id === episodeId) {
        renderReactionBar(summary);
    }
}

async function handleEpisodeReactionClick(vote) {
    const article = getCurrentArticleFn();
    if (!article) return;
    const epId = article.id;
    const current = getCachedEpisodeReactionSummary(epId);
    const nextVote = current.userReaction === vote ? 0 : vote;

    let nextLikes = current.likes;
    let nextDislikes = current.dislikes;
    if (current.userReaction === 1) nextLikes = Math.max(0, nextLikes - 1);
    if (current.userReaction === -1) nextDislikes = Math.max(0, nextDislikes - 1);
    if (nextVote === 1) nextLikes += 1;
    if (nextVote === -1) nextDislikes += 1;

    const optimistic = {
        likes: nextLikes,
        dislikes: nextDislikes,
        userReaction: nextVote,
        synced: current.synced
    };
    setCachedEpisodeReactionSummary(epId, optimistic);
    renderReactionBar(optimistic);
    pulseActionButton(document.getElementById(vote === 1 ? 'ep-like-btn' : 'ep-dislike-btn'));

    const seq = (reactionRequestSeq[epId] || 0) + 1;
    reactionRequestSeq[epId] = seq;

    const result = await setEpisodeReaction(epId, nextVote);
    notifyLibraryUpdated();
    const latest = getCurrentArticleFn();
    if (reactionRequestSeq[epId] === seq && latest && latest.id === epId) {
        renderReactionBar(result);
    }
}
