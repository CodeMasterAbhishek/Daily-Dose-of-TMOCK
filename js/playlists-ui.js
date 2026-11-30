/**
 * Shared YouTube-style Playlist Picker ("Save to Playlist"), Create/Rename Playlist Modal,
 * and Delete Playlist Confirmation Modal.
 */
import {
    createPlaylist,
    deletePlaylist,
    getArticleById,
    getPlaylistById,
    getPlaylists,
    getPlaylistsContainingEpisode,
    isEpisodeSaved,
    resolveArticleByParam,
    toggleEpisodeInPlaylist,
    toggleSaveEpisode,
    updatePlaylist
} from './storage.js?v=63';
import { escapeHTML, showCustomToast } from './utils.js?v=63';

let activePickerEpisodeId = null;
let playlistFormState = { mode: 'create', playlistId: null, onSaved: null };
let pendingDeleteState = { playlistId: null, onDeleted: null };

function showBackdropModal(modal, focusSelector) {
    if (!modal) return;
    modal.style.display = 'flex';
    void modal.offsetWidth;
    modal.classList.add('is-active');
    modal.setAttribute('aria-hidden', 'false');
    if (focusSelector) {
        setTimeout(() => modal.querySelector(focusSelector)?.focus(), 40);
    }
}

function hideBackdropModal(modal) {
    if (!modal) return;
    modal.classList.remove('is-active');
    modal.setAttribute('aria-hidden', 'true');
    setTimeout(() => {
        if (!modal.classList.contains('is-active')) {
            modal.style.display = 'none';
        }
    }, 180);
}

function renderChecklistRows() {
    const listEl = document.getElementById('stp-playlists-list');
    const watchLaterCb = document.getElementById('stp-watch-later-checkbox');
    if (watchLaterCb && activePickerEpisodeId) {
        watchLaterCb.checked = isEpisodeSaved(activePickerEpisodeId);
    }
    if (!listEl || !activePickerEpisodeId) return;

    const playlists = getPlaylists();
    const memberSet = getPlaylistsContainingEpisode(activePickerEpisodeId);

    if (playlists.length === 0) {
        listEl.innerHTML = '<div class="stp-empty">No playlists yet. Click <strong>+ Create New Playlist</strong> below to make one!</div>';
        return;
    }

    listEl.innerHTML = playlists.map((pl) => {
        const checked = memberSet.has(pl.id);
        const countText = pl.episodeCount === 1 ? '1 ep' : `${pl.episodeCount} eps`;
        return `
            <label class="stp-row">
                <input type="checkbox" class="stp-checkbox" data-stp-playlist-id="${escapeHTML(pl.id)}" ${checked ? 'checked' : ''}>
                <span class="stp-row-name">${escapeHTML(pl.name)}</span>
                <span class="stp-row-count">${escapeHTML(countText)}</span>
            </label>
        `;
    }).join('');
}

function setInlineCreateExpanded(expanded) {
    const toggleBtn = document.getElementById('stp-new-toggle-btn');
    const formEl = document.getElementById('stp-create-form');
    const nameInput = document.getElementById('stp-new-name');
    const descInput = document.getElementById('stp-new-desc');
    const errEl = document.getElementById('stp-create-error');

    if (formEl) formEl.style.display = expanded ? 'flex' : 'none';
    if (toggleBtn) toggleBtn.style.display = expanded ? 'none' : 'inline-flex';
    if (errEl) {
        errEl.style.display = 'none';
        errEl.textContent = '';
    }
    if (expanded) {
        setTimeout(() => nameInput?.focus(), 20);
    } else {
        if (nameInput) nameInput.value = '';
        if (descInput) descInput.value = '';
    }
}

function bindSaveToPlaylistModal() {
    const modal = document.getElementById('save-to-playlist-modal');
    if (!modal || modal.dataset.bound) return;
    modal.dataset.bound = 'true';

    const closeBtn = document.getElementById('stp-close-btn');
    const watchLaterCb = document.getElementById('stp-watch-later-checkbox');
    const listEl = document.getElementById('stp-playlists-list');
    const newToggleBtn = document.getElementById('stp-new-toggle-btn');
    const createForm = document.getElementById('stp-create-form');
    const newNameInput = document.getElementById('stp-new-name');
    const newDescInput = document.getElementById('stp-new-desc');
    const createCancelBtn = document.getElementById('stp-create-cancel-btn');
    const errEl = document.getElementById('stp-create-error');

    closeBtn?.addEventListener('click', () => hideBackdropModal(modal));
    modal.addEventListener('click', (e) => {
        if (e.target === modal) hideBackdropModal(modal);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('is-active')) {
            hideBackdropModal(modal);
        }
    });

    watchLaterCb?.addEventListener('change', () => {
        if (!activePickerEpisodeId) return;
        const saved = toggleSaveEpisode(activePickerEpisodeId);
        showCustomToast(saved ? 'Saved to Watch Later' : 'Removed from Watch Later', 'success');
    });

    listEl?.addEventListener('change', (e) => {
        const cb = e.target.closest('input[data-stp-playlist-id]');
        if (!cb || !activePickerEpisodeId) return;
        const playlistId = cb.dataset.stpPlaylistId;
        const result = toggleEpisodeInPlaylist(playlistId, activePickerEpisodeId, cb.checked);
        renderChecklistRows();
        if (result.limitReached) {
            showCustomToast('Playlist limit of 250 episodes reached.', 'error');
            return;
        }
        if (result.playlist) {
            showCustomToast(
                result.inPlaylist
                    ? `Added to "${result.playlist.name}"`
                    : `Removed from "${result.playlist.name}"`,
                'success'
            );
        }
    });

    newToggleBtn?.addEventListener('click', () => setInlineCreateExpanded(true));
    createCancelBtn?.addEventListener('click', () => setInlineCreateExpanded(false));

    createForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!activePickerEpisodeId) return;
        const name = (newNameInput?.value || '').trim();
        const desc = (newDescInput?.value || '').trim();
        if (!name) {
            if (errEl) {
                errEl.textContent = 'Enter a playlist name.';
                errEl.style.display = 'block';
            }
            newNameInput?.focus();
            return;
        }
        const created = createPlaylist(name, desc, [activePickerEpisodeId]);
        if (!created) {
            if (errEl) {
                errEl.textContent = 'Could not create playlist (maximum 50 playlists).';
                errEl.style.display = 'block';
            }
            return;
        }
        setInlineCreateExpanded(false);
        renderChecklistRows();
        showCustomToast(`Created "${created.name}" & added episode`, 'success');
    });

    window.addEventListener('tmkoc:playlists-updated', () => {
        if (modal.classList.contains('is-active')) {
            renderChecklistRows();
        }
    });
}

function bindPlaylistFormModal() {
    const modal = document.getElementById('playlist-form-modal');
    if (!modal || modal.dataset.bound) return;
    modal.dataset.bound = 'true';

    const closeBtn = document.getElementById('playlist-form-close-btn');
    const cancelBtn = document.getElementById('playlist-form-cancel-btn');
    const form = document.getElementById('playlist-form');
    const nameInput = document.getElementById('playlist-form-name');
    const descInput = document.getElementById('playlist-form-desc');
    const errEl = document.getElementById('playlist-form-error');

    const close = () => hideBackdropModal(modal);
    closeBtn?.addEventListener('click', close);
    cancelBtn?.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('is-active')) {
            close();
        }
    });

    nameInput?.addEventListener('input', () => {
        if (errEl) errEl.style.display = 'none';
    });

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        const cleanName = (nameInput?.value || '').trim();
        const cleanDesc = (descInput?.value || '').trim();
        if (!cleanName) {
            if (errEl) {
                errEl.textContent = 'Please enter a playlist name.';
                errEl.style.display = 'block';
            }
            nameInput?.focus();
            return;
        }

        let result = null;
        if (playlistFormState.mode === 'edit' && playlistFormState.playlistId) {
            result = updatePlaylist(playlistFormState.playlistId, { name: cleanName, description: cleanDesc });
        } else {
            result = createPlaylist(cleanName, cleanDesc);
        }

        if (!result) {
            if (errEl) {
                errEl.textContent = playlistFormState.mode === 'edit'
                    ? 'Could not update playlist.'
                    : 'Playlist limit reached (maximum 50 playlists).';
                errEl.style.display = 'block';
            }
            return;
        }

        close();
        showCustomToast(
            playlistFormState.mode === 'edit' ? `Updated "${result.name}"` : `Created "${result.name}"`,
            'success'
        );
        if (typeof playlistFormState.onSaved === 'function') {
            playlistFormState.onSaved(result);
        }
    });
}

function bindDeletePlaylistModal() {
    const modal = document.getElementById('delete-playlist-modal');
    if (!modal || modal.dataset.bound) return;
    modal.dataset.bound = 'true';

    const cancelBtn = document.getElementById('delete-playlist-cancel-btn');
    const confirmBtn = document.getElementById('delete-playlist-confirm-btn');
    const close = () => hideBackdropModal(modal);

    cancelBtn?.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('is-active')) {
            close();
        }
    });

    confirmBtn?.addEventListener('click', () => {
        const targetId = pendingDeleteState.playlistId;
        const onDeleted = pendingDeleteState.onDeleted;
        if (targetId) {
            deletePlaylist(targetId);
            showCustomToast('Playlist deleted.', 'success');
        }
        close();
        if (typeof onDeleted === 'function') {
            onDeleted(targetId);
        }
    });
}

/**
 * Open the YouTube-style "Save to Playlist" checklist modal for a given episode ID.
 */
export function openSaveToPlaylistModal(episodeId) {
    bindSaveToPlaylistModal();
    const article = getArticleById(episodeId) || resolveArticleByParam(episodeId);
    if (!article) return;

    activePickerEpisodeId = article.id;
    const modal = document.getElementById('save-to-playlist-modal');
    const subtitleEl = document.getElementById('stp-episode-subtitle');
    if (subtitleEl) {
        subtitleEl.textContent = `EP ${article.epNumber} • ${article.title}`;
    }

    setInlineCreateExpanded(false);
    renderChecklistRows();
    showBackdropModal(modal, '#stp-close-btn');
}

/**
 * Open the Create or Rename Playlist dialog.
 */
export function openPlaylistFormModal({ mode = 'create', playlistId = null, onSaved = null } = {}) {
    bindPlaylistFormModal();
    const modal = document.getElementById('playlist-form-modal');
    const titleEl = document.getElementById('playlist-form-title');
    const nameInput = document.getElementById('playlist-form-name');
    const descInput = document.getElementById('playlist-form-desc');
    const submitBtn = document.getElementById('playlist-form-submit-btn');
    const errEl = document.getElementById('playlist-form-error');

    const existing = mode === 'edit' && playlistId ? getPlaylistById(playlistId) : null;
    const resolvedMode = existing ? 'edit' : 'create';
    playlistFormState = {
        mode: resolvedMode,
        playlistId: existing ? existing.id : null,
        onSaved
    };

    if (titleEl) titleEl.textContent = resolvedMode === 'edit' ? 'Edit Playlist' : 'New Playlist';
    if (submitBtn) submitBtn.textContent = resolvedMode === 'edit' ? 'Save Changes' : 'Create Playlist';
    if (nameInput) nameInput.value = existing ? existing.name : '';
    if (descInput) descInput.value = existing ? (existing.description || '') : '';
    if (errEl) {
        errEl.style.display = 'none';
        errEl.textContent = '';
    }

    showBackdropModal(modal, '#playlist-form-name');
}

/**
 * Open the centered confirmation modal before deleting a custom playlist.
 */
export function openDeletePlaylistModal(playlistId, onDeleted = null) {
    bindDeletePlaylistModal();
    const playlist = getPlaylistById(playlistId);
    if (!playlist) return;

    pendingDeleteState = { playlistId: playlist.id, onDeleted };
    const modal = document.getElementById('delete-playlist-modal');
    const descEl = document.getElementById('delete-playlist-modal-desc');
    if (descEl) {
        const epText = playlist.episodeCount === 1 ? '1 episode' : `${playlist.episodeCount} episodes`;
        descEl.textContent = `Are you sure you want to delete "${playlist.name}" (${epText})? Episodes will remain in the catalog.`;
    }
    showBackdropModal(modal, '#delete-playlist-cancel-btn');
}
