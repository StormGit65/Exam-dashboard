class UnifiedStudyApp {
  constructor() {
    // Video & PDF properties
    this.currentVideoUrl = '';
    this.currentVideoTime = 0;
    this.loadedDocuments = [];
    this.timeUpdateInterval = null;
    this.youtubePlayer = null;
    this.isResizing = false;
    this.theme = localStorage.getItem('examprep-theme') || localStorage.getItem('theme') || 'dark';

    // Workspaces & Notes properties (preserving STUDY-APP workspace/notes format)
    this.workspaces = [];
    this.currentWorkspace = null;
    this.currentVideoId = null;
    this.currentVideoTitle = '';
    this.notes = [];
    this.folders = [];
    this.editingNoteIndex = -1;
    this.selectedHighlight = 'none';
    this.activeFilter = 'all';
    this.searchQuery = '';
    this.videoSearchQuery = '';
    this.expandedFolders = new Set();

    // Persistence state
    this.dbAvailable = false;
    this._saveTimer = null;
    this._isSaving = false;
    this._saveQueued = false;
    this._confirmResolve = null;

    // Music player properties
    this.playlist = [];
    this.currentTrackIndex = -1;
    this.isPlaying = false;
    this.audioPlayer = null;
    this.loopMode = 'off'; // 'off', 'song', 'playlist'

    this.init();
  }

  async init() {
    this.bindEvents();
    this.updateDocCount();
    this.initResize();
    this.initTheme();
    this.initTabs();
    await this.loadInitialWorkspaces();
    this.renderNotes();
    this.renderFolderCheckboxes();
    this.startAutoSave();

    const fsDocsBtn = document.getElementById('fullscreenDocsBtn');
    const fsAllBtn = document.getElementById('fullscreenAllBtn');
    if (fsDocsBtn) fsDocsBtn.disabled = false;
    if (fsAllBtn) fsAllBtn.disabled = false;

    const videoFrame = document.getElementById('videoFrame');
    if (videoFrame && videoFrame.src) {
      document.getElementById('fullscreenVideoBtn').disabled = false;
    }
  }

  // ─── Toast & Custom Confirm Dialog ──────────────────────────────────────────

  showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.className = `toast ${type} show`;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
  }

  confirmDialog(title, message, okLabel = 'Confirm', okClass = 'btn-primary') {
    return new Promise((resolve) => {
      const modal = document.getElementById('confirmModal');
      const titleEl = document.getElementById('confirmModalTitle');
      const msgEl = document.getElementById('confirmModalMessage');
      const okBtn = document.getElementById('confirmOkBtn');
      const cancelBtn = document.getElementById('confirmCancelBtn');
      const closeBtn = document.getElementById('closeConfirmModal');

      if (!modal || !titleEl || !msgEl || !okBtn) {
        resolve(window.confirm(message));
        return;
      }

      titleEl.textContent = title;
      msgEl.textContent = message;
      okBtn.textContent = okLabel;
      okBtn.className = `btn ${okClass}`;

      const cleanup = (result) => {
        modal.classList.remove('active');
        okBtn.onclick = null;
        cancelBtn.onclick = null;
        closeBtn.onclick = null;
        this._confirmResolve = null;
        resolve(result);
      };

      this._confirmResolve = cleanup;
      okBtn.onclick = () => cleanup(true);
      cancelBtn.onclick = () => cleanup(false);
      closeBtn.onclick = () => cleanup(false);
      modal.classList.add('active');
    });
  }

  setSyncStatus(state, text) {
    const dot = document.getElementById('studySyncDot');
    const label = document.getElementById('studySyncText');
    if (dot) {
      dot.className = 'sync-dot';
      if (state === 'saving') dot.classList.add('saving');
      else if (state === 'offline') dot.classList.add('offline');
      else if (state === 'error') dot.classList.add('error');
    }
    if (label && text) label.textContent = text;
  }

  // ─── Event Binding ──────────────────────────────────────────────────────────

  bindEvents() {
    document.getElementById('loadVideoBtn').addEventListener('click', () => this.loadVideo());
    document.getElementById('openExternalBtn').addEventListener('click', () => this.openExternal());
    document.getElementById('videoUrl').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.loadVideo();
    });

    // Document controls
    document.getElementById('addFileBtn').addEventListener('click', () => {
      document.getElementById('fileInput').click();
    });

    document.getElementById('fileInput').addEventListener('change', (e) => {
      if (e.target.files[0]) {
        this.addDocument(e.target.files[0]);
        e.target.value = '';
      }
    });

    document.getElementById('addUrlBtn').addEventListener('click', () => {
      const url = document.getElementById('docUrl').value.trim();
      if (url) {
        this.addDocument(url);
        document.getElementById('docUrl').value = '';
      }
    });

    document.getElementById('docUrl').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        const url = e.target.value.trim();
        if (url) {
          this.addDocument(url);
          e.target.value = '';
        }
      }
    });

    // Header & fullscreen controls
    document.getElementById('fullscreenVideoBtn').addEventListener('click', () => this.fullscreenVideo());
    document.getElementById('fullscreenDocsBtn').addEventListener('click', () => this.fullscreenDocs());
    document.getElementById('fullscreenAllBtn').addEventListener('click', () => this.fullscreenAll());
    document.getElementById('instructionsBtn').addEventListener('click', () => this.showInstructionsModal());
    document.getElementById('themeToggle').addEventListener('click', () => this.toggleTheme());

    // Workspace controls
    document.getElementById('workspaceSelect').addEventListener('change', (e) => {
      const id = e.target.value;
      if (id) this.switchWorkspaceById(id);
    });
    document.getElementById('defaultSaveBtn')?.addEventListener('click', () => this.defaultSaveWorkspace());
    document.getElementById('defaultLoadBtn')?.addEventListener('click', () => this.showDefaultLoadModal());
    document.getElementById('renameWorkspaceBtn').addEventListener('click', () => this.showRenameWorkspaceModal());
    document.getElementById('deleteWorkspaceBtn').addEventListener('click', () => this.deleteCurrentWorkspace());
    document.getElementById('createWorkspaceBtn').addEventListener('click', () => this.showWorkspaceModal());
    document.getElementById('openWorkspaceBtn').addEventListener('click', () => this.openWorkspace());
    document.getElementById('saveWorkspaceBtn').addEventListener('click', () => this.showSaveOptionsModal());
    document.getElementById('createFolderBtn').addEventListener('click', () => this.showFolderModal());

    // Modals
    this.bindModalEvents();
    document.getElementById('closeInstructionsModal').addEventListener('click', () => this.hideInstructionsModal());
    const clearCacheBtn = document.getElementById('clearCacheBtn');
    if (clearCacheBtn) {
      clearCacheBtn.addEventListener('click', () => this.clearLocalStorageCache());
    }

    // Tabs, Filters, Search, Music
    this.bindTabEvents();
    this.bindFilterEvents();
    this.bindSearchEvents();
    this.bindVideoSearchEvents();
    this.bindMusicEvents();

    // Workspace file input (bound once cleanly)
    document.getElementById('workspaceFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        this.handleWorkspaceFile(file, null);
      }
      e.target.value = '';
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey) {
        if (!e.target.matches('input, textarea, select')) {
          e.preventDefault();
          this.showNoteModal();
        }
      }
      if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.showSaveOptionsModal();
      }
      if (e.key === 'Escape') {
        this.closeAllModals();
      }
    });
  }

  bindModalEvents() {
    // Note modal
    document.getElementById('closeModal').addEventListener('click', () => this.hideNoteModal());
    document.getElementById('cancelNote').addEventListener('click', () => this.hideNoteModal());
    document.getElementById('saveNote').addEventListener('click', () => this.saveNote());

    // Workspace modal
    document.getElementById('closeWorkspaceModal').addEventListener('click', () => this.hideWorkspaceModal());
    document.getElementById('cancelWorkspace').addEventListener('click', () => this.hideWorkspaceModal());
    document.getElementById('createWorkspace').addEventListener('click', () => this.createWorkspace());
    document.getElementById('workspaceName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.createWorkspace();
    });

    // Rename workspace modal
    document.getElementById('closeRenameWorkspaceModal').addEventListener('click', () => this.hideRenameWorkspaceModal());
    document.getElementById('cancelRenameWorkspace').addEventListener('click', () => this.hideRenameWorkspaceModal());
    document.getElementById('confirmRenameWorkspace').addEventListener('click', () => this.confirmRenameWorkspace());
    document.getElementById('renameWorkspaceInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.confirmRenameWorkspace();
    });

    // Folder modal
    document.getElementById('closeFolderModal').addEventListener('click', () => this.hideFolderModal());
    document.getElementById('cancelFolder').addEventListener('click', () => this.hideFolderModal());
    document.getElementById('createFolder').addEventListener('click', () => this.createFolder());
    document.getElementById('folderName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.createFolder();
    });

    // Highlight color selection
    document.querySelectorAll('.color-option').forEach(option => {
      option.addEventListener('click', () => {
        document.querySelectorAll('.color-option').forEach(o => o.classList.remove('selected'));
        option.classList.add('selected');
        this.selectedHighlight = option.dataset.color;
      });
    });

    // Custom tag toggle
    document.getElementById('noteTag').addEventListener('change', (e) => {
      const customTagInput = document.getElementById('customTag');
      if (e.target.value === 'custom') {
        customTagInput.style.display = 'block';
        customTagInput.focus();
      } else {
        customTagInput.style.display = 'none';
      }
    });
  }

  bindTabEvents() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tabName = btn.dataset.tab;
        if (tabName) this.switchTab(tabName);
      });
    });
  }

  bindFilterEvents() {
    document.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.activeFilter = btn.dataset.filter;
        this.renderNotes();
      });
    });
  }

  bindSearchEvents() {
    const searchInput = document.getElementById('notesSearch');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value.toLowerCase();
        this.renderNotes();
      });
    }
  }

  bindVideoSearchEvents() {
    const videoSearchInput = document.getElementById('videoSearch');
    if (videoSearchInput) {
      videoSearchInput.addEventListener('input', (e) => {
        this.videoSearchQuery = e.target.value.toLowerCase();
        this.renderVideoLibrary();
      });
    }
  }

  switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    document.querySelectorAll('.tab-content').forEach(content => {
      content.classList.remove('active');
    });

    const targetTab = document.getElementById(tabName + 'Tab');
    if (targetTab) targetTab.classList.add('active');

    const docCount = document.querySelector('.doc-count');
    if (docCount) {
      docCount.style.display = tabName === 'documents' ? 'inline-block' : 'none';
    }

    if (tabName === 'documents') this.renderDocuments();
    else if (tabName === 'notes') this.renderNotes();
    else if (tabName === 'workspace') {
      this.renderWorkspaceSelector();
      this.renderVideoLibrary();
    } else if (tabName === 'music') this.renderPlaylist();
  }

  // ─── Split Pane Resize ──────────────────────────────────────────────────────

  initResize() {
    const handle = document.getElementById('resizeHandle');
    if (!handle) return;

    this._boundHandleResize = (e) => this.handleResize(e);
    this._boundStopResize = () => {
      this.isResizing = false;
      handle.classList.remove('dragging');
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', this._boundHandleResize);
      document.removeEventListener('mouseup', this._boundStopResize);
    };

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.isResizing = true;
      handle.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.addEventListener('mousemove', this._boundHandleResize);
      document.addEventListener('mouseup', this._boundStopResize);
    });

    this.resetResizeStyles();
  }

  resetResizeStyles() {
    const mainContent = document.getElementById('mainContent');
    if (mainContent) {
      mainContent.style.removeProperty('--video-col');
      mainContent.style.removeProperty('--docs-col');
    }
  }

  handleResize(e) {
    if (!this.isResizing) return;

    const mainContent = document.getElementById('mainContent');
    if (!mainContent) return;
    const rect = mainContent.getBoundingClientRect();
    const percentage = ((e.clientX - rect.left) / rect.width) * 100;

    if (percentage > 20 && percentage < 80) {
      mainContent.style.setProperty('--video-col', `minmax(240px, ${percentage}fr)`);
      mainContent.style.setProperty('--docs-col', `minmax(240px, ${100 - percentage}fr)`);
    }
  }

  // ─── Workspace Persistence (MongoDB + Sync + LocalStorage Fallback) ──────────

  async loadInitialWorkspaces() {
    let legacyAutosave = null;
    try {
      const saved = localStorage.getItem('unifiedStudyApp_autosave');
      if (saved) legacyAutosave = JSON.parse(saved);
    } catch {}

    try {
      const res = await fetch('/api/study/workspaces');
      if (!res.ok) throw new Error('DB unavailable');

      this.dbAvailable = true;
      let list = await res.json();
      if (!Array.isArray(list)) list = [];
      this.workspaces = list;

      // Migrate standalone STUDY-APP localStorage workspace once if it wasn't backed by DB yet
      if (
        legacyAutosave &&
        legacyAutosave.currentWorkspace &&
        !legacyAutosave.currentWorkspace._id &&
        !localStorage.getItem('studyApp_legacyMigrated')
      ) {
        const ws = legacyAutosave.currentWorkspace;
        const hasContent =
          (ws.folders && ws.folders.length > 0) ||
          (ws.videos && Object.keys(ws.videos).length > 0) ||
          (legacyAutosave.notes && legacyAutosave.notes.length > 0);

        if (hasContent) {
          const imported = await this.createWorkspaceOnServer({
            name: ws.name || 'Imported Study Workspace',
            folders: ws.folders || legacyAutosave.folders || [],
            videos: ws.videos || {},
            lastVideoId: legacyAutosave.currentVideoId || null,
            createdAt: ws.createdAt || new Date().toISOString()
          });
          if (imported) {
            this.workspaces.unshift(imported);
            localStorage.setItem('studyApp_activeWorkspaceId', imported._id);
          }
        }
        localStorage.setItem('studyApp_legacyMigrated', '1');
      }

      // Ensure at least one workspace exists so users can start studying right away
      if (this.workspaces.length === 0) {
        const defaultWs = await this.createWorkspaceOnServer({
          name: 'My Study Workspace',
          folders: [],
          videos: {}
        });
        if (defaultWs) this.workspaces.push(defaultWs);
      }

      const preferredId = localStorage.getItem('studyApp_activeWorkspaceId');
      const targetWs = this.workspaces.find(w => w._id === preferredId) || this.workspaces[0] || null;
      if (targetWs) {
        this.activateWorkspace(targetWs, {
          restoreVideoId: legacyAutosave?.currentWorkspace?._id === targetWs._id
            ? legacyAutosave.currentVideoId
            : (targetWs.lastVideoId || null)
        });
      }

      this.setSyncStatus('synced', 'Synced');
    } catch {
      this.dbAvailable = false;
      this.setSyncStatus('offline', 'Local Cache');
      this.loadFromLocalStorage(legacyAutosave);
    }

    this.renderWorkspaceSelector();
  }

  async createWorkspaceOnServer(payload) {
    try {
      const res = await fetch('/api/study/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  activateWorkspace(ws, options = {}) {
    this.clearVideoPlayer();
    this.currentVideoId = null;
    this.currentVideoTitle = '';
    this.currentVideoUrl = '';
    this.notes = [];

    this.currentWorkspace = {
      _id: ws._id || null,
      name: ws.name || ws.metadata?.name || 'Study Workspace',
      fileName: ws.fileName || null,
      folders: Array.isArray(ws.folders) ? [...ws.folders] : [...(ws.metadata?.folders || [])],
      videos: ws.videos ? JSON.parse(JSON.stringify(ws.videos)) : {},
      createdAt: ws.createdAt || ws.metadata?.createdAt || new Date().toISOString(),
      lastVideoId: ws.lastVideoId || null,
      fileHandle: ws.fileHandle || null,
      filePath: ws.filePath || null
    };
    this.folders = this.currentWorkspace.folders;

    if (this.currentWorkspace._id) {
      localStorage.setItem('studyApp_activeWorkspaceId', this.currentWorkspace._id);
    }

    document.getElementById('currentWorkspace').textContent = this.currentWorkspace.name;
    this.renderWorkspaceSelector();
    this.renderFolderCheckboxes();
    this.renderVideoLibrary();
    this.renderNotes();

    const targetVideoId = options.restoreVideoId || this.currentWorkspace.lastVideoId;
    if (targetVideoId && this.currentWorkspace.videos[targetVideoId]) {
      this.restoreSavedVideo(this.currentWorkspace.videos[targetVideoId]);
    }
  }

  restoreSavedVideo(video) {
    if (!video || !video.videoId) return;
    this.currentVideoId = video.videoId;
    this.currentVideoUrl = video.videoUrl || '';
    this.currentVideoTitle = video.videoTitle || 'Untitled Video';
    this.notes = Array.isArray(video.notes) ? video.notes : [];
    if (this.currentWorkspace) this.currentWorkspace.lastVideoId = video.videoId;

    document.getElementById('videoUrl').value = this.currentVideoUrl;
    document.getElementById('videoTitle').textContent = this.currentVideoTitle;
    document.getElementById('videoInfo').style.display = 'block';

    const videoContainer = document.getElementById('videoPlayer');
    const openExternalBtn = document.getElementById('openExternalBtn');
    const fullscreenVideoBtn = document.getElementById('fullscreenVideoBtn');

    this.destroyYouTubePlayer();

    if (this.isYouTubeUrl(this.currentVideoUrl)) {
      const ytId = this.extractYouTubeId(this.currentVideoUrl) || this.currentVideoId;
      videoContainer.innerHTML = `
        <iframe id="videoFrame" src="https://www.youtube.com/embed/${ytId}?enablejsapi=1"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowfullscreen></iframe>
      `;
      this.initYouTubeTracking();
      openExternalBtn.disabled = false;
      fullscreenVideoBtn.disabled = false;
    } else if (this.currentVideoUrl) {
      videoContainer.innerHTML = `
        <video id="videoFrame" controls>
          <source src="${this.escapeHtml(this.currentVideoUrl)}" type="video/mp4">
          Your browser does not support the video tag.
        </video>
      `;
      const videoEl = document.getElementById('videoFrame');
      videoEl.addEventListener('timeupdate', () => {
        this.currentVideoTime = videoEl.currentTime;
      });
      openExternalBtn.disabled = true;
      fullscreenVideoBtn.disabled = false;
    }

    this.renderFolderCheckboxes();
    this.renderVideoLibrary();
    this.renderNotes();
  }

  renderWorkspaceSelector() {
    const select = document.getElementById('workspaceSelect');
    if (!select) return;

    if (!this.workspaces.length) {
      if (this.currentWorkspace) {
        select.innerHTML = `<option value="local">${this.escapeHtml(this.currentWorkspace.name)}</option>`;
      } else {
        select.innerHTML = '<option value="">No saved workspaces</option>';
      }
      return;
    }

    select.innerHTML = this.workspaces.map(ws => {
      const videoCount = ws.videos ? Object.keys(ws.videos).length : 0;
      const selected = this.currentWorkspace && this.currentWorkspace._id === ws._id ? 'selected' : '';
      return `<option value="${ws._id}" ${selected}>${this.escapeHtml(ws.name)} (${videoCount} video${videoCount !== 1 ? 's' : ''})</option>`;
    }).join('');
  }

  async switchWorkspaceById(id) {
    if (this.currentWorkspace && this.currentWorkspace._id === id) return;
    await this.flushWorkspaceSave();
    const target = this.workspaces.find(w => w._id === id);
    if (target) {
      this.activateWorkspace(target);
      this.showToast(`Switched to "${target.name}"`, 'info');
    }
  }

  persistWorkspace(immediate = false) {
    this.saveToLocalStorage();

    if (!this.currentWorkspace) return;

    // Keep in-memory workspaces list updated
    if (this.currentWorkspace._id) {
      const idx = this.workspaces.findIndex(w => w._id === this.currentWorkspace._id);
      const snapshot = {
        _id: this.currentWorkspace._id,
        name: this.currentWorkspace.name,
        folders: [...this.folders],
        videos: JSON.parse(JSON.stringify(this.currentWorkspace.videos || {})),
        lastVideoId: this.currentVideoId || null,
        createdAt: this.currentWorkspace.createdAt
      };
      if (idx >= 0) this.workspaces[idx] = snapshot;
      else this.workspaces.unshift(snapshot);
    }
    this.renderWorkspaceSelector();

    if (!this.dbAvailable) return;

    if (this._saveTimer) clearTimeout(this._saveTimer);
    if (immediate) {
      this.flushWorkspaceSave();
    } else {
      this.setSyncStatus('saving', 'Saving...');
      this._saveTimer = setTimeout(() => this.flushWorkspaceSave(), 250);
    }
  }

  async flushWorkspaceSave() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this.dbAvailable || !this.currentWorkspace) return;

    if (this._isSaving) {
      this._saveQueued = true;
      return;
    }

    this._isSaving = true;
    this.setSyncStatus('saving', 'Saving...');

    try {
      const payload = {
        name: this.currentWorkspace.name,
        folders: this.folders,
        videos: this.currentWorkspace.videos || {},
        lastVideoId: this.currentVideoId || null,
        createdAt: this.currentWorkspace.createdAt || new Date().toISOString()
      };

      let res;
      if (this.currentWorkspace._id) {
        res = await fetch(`/api/study/workspaces/${this.currentWorkspace._id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } else {
        res = await fetch('/api/study/workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      if (res.ok) {
        const saved = await res.json();
        this.currentWorkspace._id = saved._id;
        this.currentWorkspace.fileName = saved.fileName || this.currentWorkspace.fileName;
        localStorage.setItem('studyApp_activeWorkspaceId', saved._id);
        const idx = this.workspaces.findIndex(w => w._id === saved._id);
        if (idx >= 0) this.workspaces[idx] = saved;
        else this.workspaces.unshift(saved);
        this.renderWorkspaceSelector();
        this.setSyncStatus('synced', 'Synced');
      } else {
        this.setSyncStatus('offline', 'Local Cache');
      }
    } catch {
      this.setSyncStatus('offline', 'Local Cache');
    } finally {
      this._isSaving = false;
      if (this._saveQueued) {
        this._saveQueued = false;
        this.flushWorkspaceSave();
      }
    }
  }

  // ─── Video Loading & YouTube Tracking ───────────────────────────────────────

  destroyYouTubePlayer() {
    if (this.timeUpdateInterval) {
      clearInterval(this.timeUpdateInterval);
      this.timeUpdateInterval = null;
    }
    if (this.youtubePlayer && typeof this.youtubePlayer.destroy === 'function') {
      try {
        this.youtubePlayer.destroy();
      } catch {}
    }
    this.youtubePlayer = null;
  }

  async loadVideo() {
    const url = document.getElementById('videoUrl').value.trim();
    if (!url) return;

    // Auto-create a default workspace if somehow none is loaded
    if (!this.currentWorkspace) {
      const created = this.dbAvailable
        ? await this.createWorkspaceOnServer({ name: 'My Study Workspace', folders: [], videos: {} })
        : null;
      this.currentWorkspace = created || {
        name: 'My Study Workspace',
        folders: [],
        videos: {},
        createdAt: new Date().toISOString()
      };
      this.folders = this.currentWorkspace.folders;
      if (created) this.workspaces.unshift(created);
      document.getElementById('currentWorkspace').textContent = this.currentWorkspace.name;
      this.renderWorkspaceSelector();
    }

    const videoContainer = document.getElementById('videoPlayer');
    const openExternalBtn = document.getElementById('openExternalBtn');
    const fullscreenVideoBtn = document.getElementById('fullscreenVideoBtn');
    const fullscreenAllBtn = document.getElementById('fullscreenAllBtn');
    const videoInfo = document.getElementById('videoInfo');

    if (!this.isYouTubeUrl(url) && !this.isVideoFile(url)) {
      this.showToast('Enter a valid YouTube link or direct video file URL (.mp4, .webm, .ogg, .mkv)', 'error');
      return;
    }

    this.destroyYouTubePlayer();

    videoContainer.innerHTML = `
      <div class="video-loading">
        <div class="progress-bar"><div class="progress-fill"></div></div>
        <p>Loading video...</p>
      </div>
    `;

    if (this.isYouTubeUrl(url)) {
      const videoId = this.extractYouTubeId(url);
      if (!videoId) {
        this.clearVideoPlayer();
        this.showToast('Could not extract YouTube video ID from URL', 'error');
        return;
      }

      this.currentVideoUrl = url;
      this.currentVideoId = videoId;
      this.currentVideoTime = 0;

      setTimeout(() => {
        videoContainer.innerHTML = `
          <iframe id="videoFrame" src="https://www.youtube.com/embed/${videoId}?enablejsapi=1"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowfullscreen></iframe>
        `;
        this.initYouTubeTracking();
      }, 450);

      this.fetchVideoTitle(videoId).then(() => {
        this.autoSaveVideoToWorkspace();
      });

      openExternalBtn.disabled = false;
      fullscreenVideoBtn.disabled = false;
      fullscreenAllBtn.disabled = false;
      videoInfo.style.display = 'block';

      this.loadVideoNotes();
      this.renderFolderCheckboxes();
      this.renderVideoLibrary();
    } else if (this.isVideoFile(url)) {
      this.currentVideoUrl = url;
      this.currentVideoId = this.generateVideoId(url);
      this.currentVideoTitle = this.getFileNameFromUrl(url);
      this.currentVideoTime = 0;
      document.getElementById('videoTitle').textContent = this.currentVideoTitle;

      setTimeout(() => {
        videoContainer.innerHTML = `
          <video id="videoFrame" controls>
            <source src="${this.escapeHtml(url)}" type="video/mp4">
            Your browser does not support the video tag.
          </video>
        `;
        const video = document.getElementById('videoFrame');
        video.addEventListener('timeupdate', () => {
          this.currentVideoTime = video.currentTime;
        });
      }, 450);

      openExternalBtn.disabled = true;
      fullscreenVideoBtn.disabled = false;
      fullscreenAllBtn.disabled = false;
      videoInfo.style.display = 'block';

      this.loadVideoNotes();
      this.renderFolderCheckboxes();
      this.renderVideoLibrary();
      this.autoSaveVideoToWorkspace();
    }
  }

  async fetchVideoTitle(videoId) {
    try {
      const response = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
      if (response.ok) {
        const data = await response.json();
        this.currentVideoTitle = data.title || `YouTube Video (${videoId})`;
      } else {
        this.currentVideoTitle = `YouTube Video (${videoId})`;
      }
    } catch {
      this.currentVideoTitle = `YouTube Video (${videoId})`;
    }
    const titleEl = document.getElementById('videoTitle');
    if (titleEl) titleEl.textContent = this.currentVideoTitle;
  }

  generateVideoId(url) {
    return btoa(url).replace(/[^a-zA-Z0-9]/g, '').substring(0, 11);
  }

  initYouTubeTracking() {
    if (!window.YT || !window.YT.Player) {
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(script);
      }
      window.onYouTubeIframeAPIReady = () => {
        setTimeout(() => this.createYouTubePlayer(), 300);
      };
    } else {
      setTimeout(() => this.createYouTubePlayer(), 300);
    }
  }

  createYouTubePlayer() {
    const iframe = document.getElementById('videoFrame');
    if (iframe && iframe.tagName === 'IFRAME' && window.YT && window.YT.Player) {
      this.youtubePlayer = new YT.Player('videoFrame', {
        events: {
          onReady: () => this.startTimeTracking(),
          onStateChange: () => this.startTimeTracking()
        }
      });
    }
  }

  startTimeTracking() {
    if (this.timeUpdateInterval) clearInterval(this.timeUpdateInterval);
    this.timeUpdateInterval = setInterval(() => {
      if (this.youtubePlayer && this.youtubePlayer.getCurrentTime) {
        try {
          this.currentVideoTime = this.youtubePlayer.getCurrentTime();
        } catch {}
      }
    }, 1000);
  }

  getCurrentVideoTime() {
    const videoElement = document.getElementById('videoFrame');
    if (videoElement && videoElement.tagName === 'IFRAME') {
      if (this.youtubePlayer && this.youtubePlayer.getCurrentTime) {
        try {
          return this.youtubePlayer.getCurrentTime();
        } catch {}
      }
      return this.currentVideoTime || 0;
    }
    if (videoElement && videoElement.tagName === 'VIDEO') {
      return videoElement.currentTime;
    }
    return this.currentVideoTime || 0;
  }

  openExternal() {
    if (!this.currentVideoUrl) return;
    if (this.isYouTubeUrl(this.currentVideoUrl)) {
      const videoId = this.extractYouTubeId(this.currentVideoUrl);
      const timestamp = Math.floor(this.getCurrentVideoTime());
      const externalUrl = this.currentVideoUrl.includes('/live/')
        ? `https://www.youtube.com/live/${videoId}?t=${timestamp}`
        : `https://www.youtube.com/watch?v=${videoId}&t=${timestamp}s`;
      window.open(externalUrl, '_blank');
    } else {
      window.open(this.currentVideoUrl, '_blank');
    }
  }

  // ─── Document Viewer ────────────────────────────────────────────────────────

  addDocument(source) {
    if (this.loadedDocuments.length >= 3) {
      this.showToast('Maximum 3 documents allowed at once', 'error');
      return;
    }

    const docId = Date.now();
    let docUrl;
    let fileName;

    if (typeof source === 'string') {
      docUrl = source;
      fileName = this.getFileNameFromUrl(source);
    } else {
      docUrl = URL.createObjectURL(source);
      fileName = source.name;
    }

    this.loadedDocuments.push({ id: docId, url: docUrl, name: fileName });
    this.renderDocuments();
    this.updateDocCount();

    document.getElementById('fullscreenAllBtn').disabled = false;
    document.getElementById('fullscreenDocsBtn').disabled = false;
  }

  renderDocuments() {
    const grid = document.getElementById('documentsGrid');
    if (!grid) return;
    grid.innerHTML = '';

    const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
    if (this.loadedDocuments.length > 0 && activeTab === 'documents') {
      const pdfControl = document.createElement('div');
      pdfControl.className = 'pdf-height-control';
      pdfControl.innerHTML = `
        <label>PDF Height:</label>
        <input type="range" class="pdf-height-slider" min="200" max="600" value="300">
      `;
      pdfControl.querySelector('input').addEventListener('input', (e) => {
        this.adjustDocumentHeight(e.target.value);
      });
      grid.appendChild(pdfControl);
    }

    this.loadedDocuments.forEach((doc) => {
      const slot = document.createElement('div');
      slot.className = 'document-slot';
      slot.innerHTML = `
        <div class="document-header">
          <button class="close-doc-btn" title="Close document">
            <i class="fas fa-times"></i>
          </button>
        </div>
        <iframe class="document-frame" src="${this.escapeHtml(this.getEmbedUrl(doc.url, doc.name))}" title="${this.escapeHtml(doc.name)}"></iframe>
      `;
      slot.querySelector('.close-doc-btn').addEventListener('click', () => this.removeDocument(doc.id));
      grid.appendChild(slot);
    });
  }

  getEmbedUrl(url, fileName) {
    if (fileName.toLowerCase().includes('.pdf')) {
      if (url.startsWith('blob:') || url.startsWith('/')) {
        return url;
      }
      return `https://mozilla.github.io/pdf.js/web/viewer.html?file=${encodeURIComponent(url)}`;
    }
    return url;
  }

  removeDocument(docId) {
    const doc = this.loadedDocuments.find(d => d.id === docId);
    if (doc && doc.url.startsWith('blob:')) {
      URL.revokeObjectURL(doc.url);
    }
    this.loadedDocuments = this.loadedDocuments.filter(d => d.id !== docId);
    this.renderDocuments();
    this.updateDocCount();

    const hasVideo = !!document.getElementById('videoFrame');
    const hasDocuments = this.loadedDocuments.length > 0;
    document.getElementById('fullscreenAllBtn').disabled = !hasVideo && !hasDocuments;
    document.getElementById('fullscreenDocsBtn').disabled = false;
  }

  updateDocCount() {
    const el = document.querySelector('.doc-count');
    if (el) el.textContent = `${this.loadedDocuments.length}/3`;
  }

  adjustDocumentHeight(height) {
    document.documentElement.style.setProperty('--pdf-height', `${height}px`);
  }

  // ─── Notes Management ───────────────────────────────────────────────────────

  showNoteModal(noteIndex = -1) {
    if (!this.currentVideoId) {
      this.showToast('Please load a video first', 'error');
      return;
    }

    this.noteTimestamp = this.getCurrentVideoTime();
    this.wasVideoPlaying = this.isVideoPlaying();
    if (this.wasVideoPlaying) {
      this.pauseVideo();
    }

    this.editingNoteIndex = noteIndex;
    const modal = document.getElementById('noteModal');
    const title = document.getElementById('modalTitle');
    const timestamp = document.getElementById('noteTimestamp');
    const content = document.getElementById('noteContent');
    const tag = document.getElementById('noteTag');
    const customTag = document.getElementById('customTag');
    const priority = document.getElementById('notePriority');

    if (noteIndex >= 0 && this.notes[noteIndex]) {
      const note = this.notes[noteIndex];
      title.textContent = 'Edit Note';
      timestamp.value = this.formatTime(note.timestamp);
      content.value = note.content;
      tag.value = note.tag || 'general';
      customTag.value = note.customTag || '';
      customTag.style.display = note.tag === 'custom' ? 'block' : 'none';
      priority.value = note.priority || 'medium';
      this.selectedHighlight = note.highlight || 'none';
    } else {
      title.textContent = 'Add Note';
      timestamp.value = this.formatTime(this.noteTimestamp);
      content.value = '';
      tag.value = 'general';
      customTag.value = '';
      customTag.style.display = 'none';
      priority.value = 'medium';
      this.selectedHighlight = 'none';
    }

    document.querySelectorAll('.color-option').forEach(option => {
      option.classList.toggle('selected', option.dataset.color === this.selectedHighlight);
    });

    modal.classList.add('active');
    content.focus();
  }

  hideNoteModal() {
    document.getElementById('noteModal').classList.remove('active');
    if (this.wasVideoPlaying) {
      this.playVideo();
    }
    this.editingNoteIndex = -1;
    this.wasVideoPlaying = false;
    this.noteTimestamp = 0;
  }

  saveNote() {
    const content = document.getElementById('noteContent').value.trim();
    if (!content) {
      this.showToast('Please enter note content', 'error');
      return;
    }

    const tag = document.getElementById('noteTag').value;
    const customTag = document.getElementById('customTag').value.trim();
    const priority = document.getElementById('notePriority').value;
    const timestamp = this.editingNoteIndex >= 0 ? this.notes[this.editingNoteIndex].timestamp : this.noteTimestamp;

    const note = {
      timestamp,
      content,
      tag,
      customTag: tag === 'custom' ? customTag : '',
      priority,
      highlight: this.selectedHighlight,
      createdAt: this.editingNoteIndex >= 0 && this.notes[this.editingNoteIndex].createdAt
        ? this.notes[this.editingNoteIndex].createdAt
        : new Date().toISOString()
    };

    if (this.editingNoteIndex >= 0) {
      note.updatedAt = new Date().toISOString();
      this.notes[this.editingNoteIndex] = { ...this.notes[this.editingNoteIndex], ...note };
    } else {
      this.notes.push(note);
    }

    this.notes.sort((a, b) => a.timestamp - b.timestamp);

    if (this.currentVideoId && this.currentWorkspace) {
      if (!this.currentWorkspace.videos) this.currentWorkspace.videos = {};
      if (!this.currentWorkspace.videos[this.currentVideoId]) {
        this.currentWorkspace.videos[this.currentVideoId] = {
          videoId: this.currentVideoId,
          videoTitle: this.currentVideoTitle,
          videoUrl: this.currentVideoUrl,
          notes: [],
          folders: this.getSelectedFolders(),
          lastModified: new Date().toISOString()
        };
      }
      this.currentWorkspace.videos[this.currentVideoId].notes = this.notes;
      this.currentWorkspace.videos[this.currentVideoId].lastModified = new Date().toISOString();
    }

    this.persistWorkspace();
    this.renderNotes();
    this.renderVideoLibrary();
    this.hideNoteModal();
    this.switchTab('notes');
    this.showToast('Note saved');
  }

  renderNotes() {
    const notesList = document.getElementById('notesList');
    const emptyState = document.getElementById('emptyState');
    if (!notesList || !emptyState) return;

    let filteredNotes = this.notes || [];

    if (this.activeFilter !== 'all') {
      filteredNotes = filteredNotes.filter(note => {
        if (this.activeFilter === 'high') return note.priority === 'high';
        return note.tag === this.activeFilter;
      });
    }

    if (this.searchQuery) {
      filteredNotes = filteredNotes.filter(note =>
        note.content.toLowerCase().includes(this.searchQuery) ||
        (note.tag && note.tag.toLowerCase().includes(this.searchQuery)) ||
        (note.customTag && note.customTag.toLowerCase().includes(this.searchQuery))
      );
    }

    if (filteredNotes.length === 0) {
      notesList.style.display = 'none';
      emptyState.style.display = 'block';
      return;
    }

    notesList.style.display = 'flex';
    emptyState.style.display = 'none';

    notesList.innerHTML = filteredNotes.map(note => {
      const originalIndex = this.notes.indexOf(note);
      const tagLabel = note.tag === 'custom' ? (note.customTag || 'custom') : (note.tag || 'general');
      const highlightClass = note.highlight && note.highlight !== 'none' ? `highlight-${note.highlight}` : '';
      return `
        <div class="note-item ${highlightClass}" data-timestamp="${note.timestamp}">
          <div class="note-header">
            <div class="note-timestamp" onclick="app.seekToTime(${Number(note.timestamp)})" title="Jump to timestamp">
              ${this.formatTime(note.timestamp)}
            </div>
            <div class="note-actions">
              <button class="note-action-btn edit" onclick="app.showNoteModal(${originalIndex})" title="Edit note">
                <i class="fas fa-edit"></i>
              </button>
              <button class="note-action-btn delete" onclick="app.deleteNote(${originalIndex})" title="Delete note">
                <i class="fas fa-trash"></i>
              </button>
            </div>
          </div>
          <div class="note-meta">
            <span class="note-tag tag-${this.escapeHtml(note.tag || 'general')}">${this.escapeHtml(tagLabel)}</span>
            <span class="note-priority priority-${this.escapeHtml(note.priority || 'medium')}" title="Priority: ${this.escapeHtml(note.priority || 'medium')}"></span>
          </div>
          <div class="note-content">${this.escapeHtml(note.content)}</div>
        </div>
      `;
    }).join('');
  }

  seekToTime(timestamp) {
    if (this.youtubePlayer && this.youtubePlayer.seekTo) {
      try {
        this.youtubePlayer.seekTo(timestamp, true);
      } catch {}
    } else {
      const videoElement = document.getElementById('videoFrame');
      if (videoElement && videoElement.tagName === 'VIDEO') {
        videoElement.currentTime = timestamp;
      }
    }
  }

  isVideoPlaying() {
    if (this.youtubePlayer && this.youtubePlayer.getPlayerState) {
      try {
        return this.youtubePlayer.getPlayerState() === 1;
      } catch {}
    }
    const videoElement = document.getElementById('videoFrame');
    if (videoElement && videoElement.tagName === 'VIDEO') {
      return !videoElement.paused;
    }
    return false;
  }

  pauseVideo() {
    if (this.youtubePlayer && this.youtubePlayer.pauseVideo) {
      try { this.youtubePlayer.pauseVideo(); } catch {}
    }
    const videoElement = document.getElementById('videoFrame');
    if (videoElement && videoElement.tagName === 'VIDEO') {
      videoElement.pause();
    }
  }

  playVideo() {
    if (this.youtubePlayer && this.youtubePlayer.playVideo) {
      try { this.youtubePlayer.playVideo(); } catch {}
    }
    const videoElement = document.getElementById('videoFrame');
    if (videoElement && videoElement.tagName === 'VIDEO') {
      videoElement.play();
    }
  }

  async deleteNote(index) {
    const ok = await this.confirmDialog('Delete Note', 'Are you sure you want to delete this note?', 'Delete', 'btn-danger');
    if (!ok) return;

    this.notes.splice(index, 1);
    if (this.currentVideoId && this.currentWorkspace?.videos?.[this.currentVideoId]) {
      this.currentWorkspace.videos[this.currentVideoId].notes = this.notes;
      this.currentWorkspace.videos[this.currentVideoId].lastModified = new Date().toISOString();
    }
    this.persistWorkspace();
    this.renderNotes();
    this.renderVideoLibrary();
    this.showToast('Note deleted');
  }

  async clearNotes() {
    if (this.notes.length === 0) return;
    const ok = await this.confirmDialog('Clear All Notes', 'Clear all timestamped notes for this video?', 'Clear All', 'btn-danger');
    if (!ok) return;

    this.notes = [];
    if (this.currentVideoId && this.currentWorkspace?.videos?.[this.currentVideoId]) {
      this.currentWorkspace.videos[this.currentVideoId].notes = [];
      this.currentWorkspace.videos[this.currentVideoId].lastModified = new Date().toISOString();
    }
    this.persistWorkspace();
    this.renderNotes();
    this.renderVideoLibrary();
    this.showToast('Notes cleared');
  }

  scrollToNearestNote() {
    if (!this.currentVideoId || this.notes.length === 0) return;
    const currentTime = this.getCurrentVideoTime();

    let nearestNote = null;
    let minDifference = Infinity;

    this.notes.forEach((note, index) => {
      const difference = Math.abs(note.timestamp - currentTime);
      if (difference < minDifference) {
        minDifference = difference;
        nearestNote = { note, index };
      }
    });

    if (!nearestNote) return;

    const noteElement = document.querySelector(`[data-timestamp="${nearestNote.note.timestamp}"]`);
    if (noteElement) {
      noteElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
      noteElement.style.transform = 'scale(1.02)';
      noteElement.style.boxShadow = '0 0 18px rgba(167, 139, 250, 0.45)';
      setTimeout(() => {
        noteElement.style.transform = '';
        noteElement.style.boxShadow = '';
      }, 1800);
    }
  }

  // ─── Workspace & Folder Management ──────────────────────────────────────────

  showWorkspaceModal() {
    document.getElementById('workspaceModal').classList.add('active');
    document.getElementById('workspaceName').focus();
  }

  hideWorkspaceModal() {
    document.getElementById('workspaceModal').classList.remove('active');
  }

  async createWorkspace() {
    const name = document.getElementById('workspaceName').value.trim();
    const foldersInput = document.getElementById('initialFolders').value.trim();

    if (!name) {
      this.showToast('Please enter a workspace name', 'error');
      return;
    }

    await this.flushWorkspaceSave();

    const folders = foldersInput ? foldersInput.split(',').map(f => f.trim()).filter(Boolean) : [];
    const payload = {
      name,
      folders,
      videos: {},
      createdAt: new Date().toISOString()
    };

    let created = null;
    if (this.dbAvailable) {
      created = await this.createWorkspaceOnServer(payload);
    }

    const ws = created || payload;
    if (created) this.workspaces.unshift(created);

    this.activateWorkspace(ws);
    this.saveToLocalStorage();
    this.hideWorkspaceModal();

    document.getElementById('workspaceName').value = '';
    document.getElementById('initialFolders').value = '';
    this.showToast(`Workspace "${name}" created`);
  }

  showRenameWorkspaceModal() {
    if (!this.currentWorkspace) return;
    const input = document.getElementById('renameWorkspaceInput');
    input.value = this.currentWorkspace.name;
    document.getElementById('renameWorkspaceModal').classList.add('active');
    input.focus();
  }

  hideRenameWorkspaceModal() {
    document.getElementById('renameWorkspaceModal').classList.remove('active');
  }

  confirmRenameWorkspace() {
    if (!this.currentWorkspace) return;
    const newName = document.getElementById('renameWorkspaceInput').value.trim();
    if (!newName) {
      this.showToast('Workspace name cannot be empty', 'error');
      return;
    }
    this.currentWorkspace.name = newName;
    document.getElementById('currentWorkspace').textContent = newName;
    this.hideRenameWorkspaceModal();
    this.persistWorkspace(true);
    this.showToast('Workspace renamed');
  }

  async deleteCurrentWorkspace() {
    if (!this.currentWorkspace) return;
    const wsName = this.currentWorkspace.name;
    const ok = await this.confirmDialog(
      'Delete Workspace',
      `Delete "${wsName}" and all its saved videos and notes?`,
      'Delete Workspace',
      'btn-danger'
    );
    if (!ok) return;

    const deletedId = this.currentWorkspace._id;
    if (this.dbAvailable && deletedId) {
      try {
        await fetch(`/api/study/workspaces/${deletedId}`, { method: 'DELETE' });
      } catch {}
    }

    this.workspaces = this.workspaces.filter(w => w._id !== deletedId);
    if (this.workspaces.length > 0) {
      this.activateWorkspace(this.workspaces[0]);
    } else if (this.dbAvailable) {
      const fresh = await this.createWorkspaceOnServer({ name: 'My Study Workspace', folders: [], videos: {} });
      if (fresh) {
        this.workspaces.push(fresh);
        this.activateWorkspace(fresh);
      }
    } else {
      this.activateWorkspace({ name: 'My Study Workspace', folders: [], videos: {} });
    }

    this.saveToLocalStorage();
    this.showToast(`Deleted "${wsName}"`);
  }

  showFolderModal() {
    if (!this.currentWorkspace) {
      this.showToast('Create or open a workspace first', 'error');
      return;
    }
    document.getElementById('folderModal').classList.add('active');
    document.getElementById('folderName').focus();
  }

  hideFolderModal() {
    document.getElementById('folderModal').classList.remove('active');
  }

  createFolder() {
    const name = document.getElementById('folderName').value.trim();
    if (!name) {
      this.showToast('Please enter a folder name', 'error');
      return;
    }
    if (!this.currentWorkspace) return;
    if (this.folders.includes(name)) {
      this.showToast('Folder already exists', 'error');
      return;
    }

    this.folders.push(name);
    this.currentWorkspace.folders = this.folders;
    this.expandedFolders.add(name);
    this.renderFolderCheckboxes();
    this.renderVideoLibrary();
    this.hideFolderModal();
    this.persistWorkspace();

    document.getElementById('folderName').value = '';
    this.showToast(`Folder "${name}" added`);
  }

  renderFolderCheckboxes() {
    const container = document.getElementById('folderCheckboxes');
    if (!container) return;

    if (this.folders.length === 0) {
      container.innerHTML = '<div class="empty-folders">No folders yet. Create folders in the Workspace tab.</div>';
      return;
    }

    const currentFolders = this.currentVideoId && this.currentWorkspace?.videos?.[this.currentVideoId]
      ? this.currentWorkspace.videos[this.currentVideoId].folders || []
      : [];

    container.innerHTML = this.folders.map(folder => {
      const isSelected = currentFolders.includes(folder);
      return `
        <div class="folder-checkbox ${isSelected ? 'selected' : ''}" data-folder="${this.escapeHtml(folder)}">
          <div class="folder-checkbox-icon">${isSelected ? '✓' : ''}</div>
          <span>${this.escapeHtml(folder)}</span>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.folder-checkbox').forEach(checkbox => {
      checkbox.addEventListener('click', () => {
        this.toggleFolder(checkbox.dataset.folder);
      });
    });
  }

  toggleFolder(folderName) {
    if (!this.currentVideoId || !this.currentWorkspace) return;

    if (!this.currentWorkspace.videos) this.currentWorkspace.videos = {};
    if (!this.currentWorkspace.videos[this.currentVideoId]) {
      this.currentWorkspace.videos[this.currentVideoId] = {
        videoId: this.currentVideoId,
        videoTitle: this.currentVideoTitle,
        videoUrl: this.currentVideoUrl,
        notes: this.notes,
        folders: [],
        lastModified: new Date().toISOString()
      };
    }

    const videoData = this.currentWorkspace.videos[this.currentVideoId];
    const folders = videoData.folders || [];
    const index = folders.indexOf(folderName);

    if (index > -1) folders.splice(index, 1);
    else folders.push(folderName);

    videoData.folders = folders;
    videoData.lastModified = new Date().toISOString();
    this.renderFolderCheckboxes();
    this.renderVideoLibrary();
    this.persistWorkspace();
  }

  // ─── JSON Open / Import / Save / Export (Exact STUDY-APP Format) ────────────

  async openWorkspace() {
    await this.flushWorkspaceSave();

    if ('showOpenFilePicker' in window) {
      try {
        const [fileHandle] = await window.showOpenFilePicker({
          types: [{
            description: 'JSON files',
            accept: { 'application/json': ['.json'] }
          }]
        });
        const file = await fileHandle.getFile();
        await this.handleWorkspaceFile(file, fileHandle);
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    document.getElementById('workspaceFileInput').click();
  }

  async handleWorkspaceFile(file, fileHandle) {
    if (!file.name.endsWith('.json')) {
      this.showToast('Please select a .json file', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const data = JSON.parse(e.target.result);
        const workspaceData = this.convertToNewFormat(data, file.name);
        const name = workspaceData.metadata?.name || file.name.replace('.json', '');

        let saved = null;
        if (this.dbAvailable) {
          saved = await this.createWorkspaceOnServer({
            name,
            folders: workspaceData.metadata?.folders || [],
            videos: workspaceData.videos || {},
            createdAt: workspaceData.metadata?.createdAt || new Date().toISOString()
          });
          if (saved) this.workspaces.unshift(saved);
        }

        const ws = saved || {
          name,
          folders: workspaceData.metadata?.folders || [],
          videos: workspaceData.videos || {},
          createdAt: workspaceData.metadata?.createdAt || new Date().toISOString()
        };
        ws.fileHandle = fileHandle;
        ws.filePath = file.name;

        this.activateWorkspace(ws);
        this.saveToLocalStorage();
        this.showToast(`Imported "${name}"`);
      } catch (error) {
        console.error('Error loading file:', error);
        this.showToast('Invalid JSON file format', 'error');
      }
    };
    reader.readAsText(file);
  }

  convertToNewFormat(data, fileName = null) {
    // 1. Standard STUDY-APP workspace format
    if (data.metadata && data.videos) {
      if (!Array.isArray(data.metadata.folders)) data.metadata.folders = [];
      return data;
    }

    // 2. Single-video notes export format ({ videoId, videoTitle, videoUrl, notes, folders })
    if (data.videoId && Array.isArray(data.notes)) {
      const folders = Array.isArray(data.folders) ? data.folders : [];
      return {
        metadata: {
          name: fileName ? fileName.replace('.json', '') : (data.videoTitle || 'Imported Video Notes'),
          folders,
          createdAt: data.savedAt || new Date().toISOString()
        },
        videos: {
          [data.videoId]: {
            videoId: data.videoId,
            videoTitle: data.videoTitle || 'Imported Video',
            videoUrl: data.videoUrl || '',
            notes: data.notes,
            folders,
            lastModified: data.savedAt || new Date().toISOString()
          }
        }
      };
    }

    // 3. Legacy STUDY-APP format ({ [videoId]: { videoTitle, videoUrl, notes, tags } })
    const folders = new Set();
    const videos = {};
    Object.entries(data).forEach(([videoId, videoData]) => {
      if (!videoData || typeof videoData !== 'object') return;
      if (videoData.tags) videoData.tags.forEach(tag => folders.add(tag));
      videos[videoId] = {
        videoId,
        videoTitle: videoData.videoTitle || 'Unknown Video',
        videoUrl: videoData.videoUrl || '',
        notes: videoData.notes || [],
        folders: videoData.tags || videoData.folders || [],
        lastModified: videoData.lastModified || new Date().toISOString()
      };
    });

    return {
      metadata: {
        name: fileName ? fileName.replace('.json', '') : 'Imported Workspace',
        folders: Array.from(folders),
        createdAt: new Date().toISOString()
      },
      videos
    };
  }

  // ─── Default Save & Load (PrepDashboard study-workspaces/ + Atlas Sync) ────

  saveFromModalDefault() {
    this.hideSaveOptionsModal();
    this.defaultSaveWorkspace();
  }

  async defaultSaveWorkspace() {
    if (!this.currentWorkspace) {
      this.showToast('No workspace loaded to save', 'error');
      return;
    }

    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }

    // Ensure latest current video notes are synced into workspace.videos
    const exportData = this.buildExportPayload();
    this.saveToLocalStorage();
    this.setSyncStatus('saving', 'Saving & Syncing...');

    try {
      const res = await fetch('/api/study/default-files/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          _id: this.currentWorkspace._id || null,
          name: this.currentWorkspace.name,
          fileName: this.currentWorkspace.fileName || null,
          folders: exportData.metadata.folders,
          videos: exportData.videos,
          lastVideoId: this.currentVideoId || null,
          createdAt: exportData.metadata.createdAt,
          syncAtlas: true
        })
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Default save failed');
      }

      if (data.workspace) {
        this.currentWorkspace._id = data.workspace._id || this.currentWorkspace._id;
        this.currentWorkspace.fileName = data.fileName || data.workspace.fileName;
        if (this.currentWorkspace._id) {
          localStorage.setItem('studyApp_activeWorkspaceId', this.currentWorkspace._id);
          const idx = this.workspaces.findIndex(w => w._id === this.currentWorkspace._id);
          if (idx >= 0) this.workspaces[idx] = data.workspace;
          else this.workspaces.unshift(data.workspace);
        }
        this.renderWorkspaceSelector();
      }
      this.saveToLocalStorage();

      if (data.atlasSynced) {
        this.setSyncStatus('synced', 'Atlas Synced');
        this.showToast(`Saved to study-workspaces/${data.fileName} & synced to Atlas`);
      } else if (data.mode === 'LOCAL_ONLY') {
        this.setSyncStatus('synced', 'Saved Locally');
        this.showToast(`Saved to study-workspaces/${data.fileName} (Atlas offline — will sync later)`, 'info');
      } else {
        this.setSyncStatus('offline', 'Directory Saved');
        this.showToast(`Saved to study-workspaces/${data.fileName}`, 'info');
      }
    } catch (err) {
      this.setSyncStatus('error', 'Save Error');
      this.showToast(err.message || 'Failed to save to PrepDashboard directory', 'error');
    }
  }

  async showDefaultLoadModal() {
    const modal = document.getElementById('defaultLoadModal');
    if (modal) modal.classList.add('active');
    await this.refreshDefaultFilesList();
  }

  hideDefaultLoadModal() {
    document.getElementById('defaultLoadModal')?.classList.remove('active');
  }

  async refreshDefaultFilesList() {
    const container = document.getElementById('defaultFilesList');
    const badge = document.getElementById('defaultLoadAtlasBadge');
    if (!container) return;

    container.innerHTML = '<div class="empty-library">Loading workspaces from study-workspaces/...</div>';

    try {
      const res = await fetch('/api/study/default-files');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load files');

      if (badge) {
        if (data.atlasConnected) {
          badge.innerHTML = '<span class="sync-dot"></span><span>Atlas Connected</span>';
        } else if (data.dbConnected) {
          badge.innerHTML = '<span class="sync-dot saving"></span><span>Local DB Only</span>';
        } else {
          badge.innerHTML = '<span class="sync-dot offline"></span><span>Directory Only</span>';
        }
      }

      const files = data.files || [];
      if (files.length === 0) {
        container.innerHTML = `
          <div class="empty-library">
            <p>No workspace files found in <code>study-workspaces/</code> yet.</p>
            <p style="margin-top:6px;">Click <strong>Default Save &amp; Sync</strong> to save your current workspace here.</p>
          </div>
        `;
        return;
      }

      container.innerHTML = '';
      files.forEach(item => {
        const isActive =
          (this.currentWorkspace?._id && item.workspaceId && String(this.currentWorkspace._id) === String(item.workspaceId)) ||
          (this.currentWorkspace?.fileName && this.currentWorkspace.fileName === item.fileName);

        const updatedLabel = item.updatedAt ? new Date(item.updatedAt).toLocaleString() : 'Unknown';
        const card = document.createElement('div');
        card.className = `default-file-card ${isActive ? 'active' : ''}`;
        card.innerHTML = `
          <div class="default-file-info">
            <div class="default-file-title">${this.escapeHtml(item.name)} ${isActive ? '<span style="font-size:0.72rem;color:var(--accent);font-weight:600;">(Active)</span>' : ''}</div>
            <div class="default-file-sub">
              <span><i class="fas fa-file-code"></i> ${this.escapeHtml(item.fileName)}</span>
              <span>${item.videoCount} video${item.videoCount !== 1 ? 's' : ''}</span>
              <span>${item.noteCount} note${item.noteCount !== 1 ? 's' : ''}</span>
              <span>${item.folderCount} folder${item.folderCount !== 1 ? 's' : ''}</span>
            </div>
            <div class="default-file-sub" style="margin-top:2px;color:var(--text-muted);">
              <span>Updated: ${this.escapeHtml(updatedLabel)}</span>
            </div>
          </div>
          <div class="default-file-actions">
            <button class="btn btn-primary btn-sm load-default-btn">Load</button>
            <button class="btn btn-danger btn-sm delete-default-btn" title="Delete workspace file">
              <i class="fas fa-trash"></i>
            </button>
          </div>
        `;

        card.querySelector('.load-default-btn').addEventListener('click', () => {
          this.loadDefaultWorkspaceFile(item.fileName);
        });
        card.querySelector('.delete-default-btn').addEventListener('click', () => {
          this.deleteDefaultWorkspaceFile(item.fileName, item.name);
        });
        container.appendChild(card);
      });
    } catch (err) {
      container.innerHTML = `<div class="empty-library" style="color:var(--danger);">${this.escapeHtml(err.message || 'Failed to read study-workspaces/')}</div>`;
    }
  }

  async loadDefaultWorkspaceFile(fileName) {
    await this.flushWorkspaceSave();
    this.setSyncStatus('saving', 'Loading...');

    try {
      const res = await fetch('/api/study/default-files/load', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, syncAtlas: true })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load workspace');

      if (data.workspace) {
        if (data.workspace._id) {
          const idx = this.workspaces.findIndex(w => w._id === data.workspace._id);
          if (idx >= 0) this.workspaces[idx] = data.workspace;
          else this.workspaces.unshift(data.workspace);
        }
        this.activateWorkspace(data.workspace);
        this.saveToLocalStorage();
      }

      this.hideDefaultLoadModal();
      this.setSyncStatus(data.atlasSynced ? 'synced' : 'offline', data.atlasSynced ? 'Atlas Synced' : 'Loaded');
      this.showToast(`Loaded "${data.workspace?.name || fileName}"${data.atlasSynced ? ' (Synced with Atlas)' : ''}`);
    } catch (err) {
      this.setSyncStatus('error', 'Load Failed');
      this.showToast(err.message || 'Failed to load workspace', 'error');
    }
  }

  async deleteDefaultWorkspaceFile(fileName, displayName) {
    const ok = await this.confirmDialog(
      'Delete Saved Workspace',
      `Delete "${displayName}" (${fileName}) from study-workspaces/ and synced database?`,
      'Delete',
      'btn-danger'
    );
    if (!ok) return;

    try {
      const res = await fetch(`/api/study/default-files/${encodeURIComponent(fileName)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');

      const deletedActive = this.currentWorkspace?.fileName === fileName;
      this.workspaces = this.workspaces.filter(w => w.fileName !== fileName);

      if (deletedActive) {
        if (this.workspaces.length > 0) {
          this.activateWorkspace(this.workspaces[0]);
        } else if (this.dbAvailable) {
          const fresh = await this.createWorkspaceOnServer({ name: 'My Study Workspace', folders: [], videos: {} });
          if (fresh) {
            this.workspaces.push(fresh);
            this.activateWorkspace(fresh);
          }
        } else {
          this.activateWorkspace({ name: 'My Study Workspace', folders: [], videos: {} });
        }
        this.saveToLocalStorage();
      } else {
        this.renderWorkspaceSelector();
      }

      await this.refreshDefaultFilesList();
      this.showToast(`Deleted "${displayName}"`);
    } catch (err) {
      this.showToast(err.message || 'Failed to delete file', 'error');
    }
  }

  async syncWithAtlasNow() {
    const btn = document.getElementById('syncAtlasNowBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Syncing...';
    }
    this.setSyncStatus('saving', 'Syncing Atlas...');

    try {
      await this.flushWorkspaceSave();
      const res = await fetch('/api/study/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');

      if (Array.isArray(data.workspaces)) {
        this.workspaces = data.workspaces;
        if (this.currentWorkspace?._id) {
          const updatedCurrent = this.workspaces.find(w => w._id === this.currentWorkspace._id);
          if (updatedCurrent) {
            this.activateWorkspace(updatedCurrent, { restoreVideoId: this.currentVideoId });
          }
        }
        this.renderWorkspaceSelector();
      }

      await this.refreshDefaultFilesList();
      if (data.atlasSynced) {
        this.setSyncStatus('synced', 'Atlas Synced');
        this.showToast('Study workspaces synced with Atlas & study-workspaces/');
      } else {
        this.setSyncStatus('synced', 'Local Only');
        this.showToast('Atlas not connected — synced local files with local DB', 'info');
      }
    } catch (err) {
      this.setSyncStatus('error', 'Sync Failed');
      this.showToast(err.message || 'Failed to sync with Atlas', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="fas fa-sync-alt"></i> Sync with Atlas';
      }
    }
  }

  showSaveOptionsModal() {
    if (!this.currentWorkspace) {
      this.showToast('No workspace to save', 'error');
      return;
    }
    const defaultText = document.getElementById('defaultSavePathText');
    if (defaultText) {
      const fname = this.currentWorkspace.fileName || `${this.currentWorkspace.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.json`;
      defaultText.textContent = `Saves to study-workspaces/${fname} and syncs to MongoDB Atlas`;
    }
    const pathText = document.getElementById('originalPathText');
    if (pathText) {
      pathText.textContent = this.currentWorkspace.fileHandle
        ? `Overwrite "${this.currentWorkspace.filePath || 'opened file'}"`
        : 'Original file location not attached (use Save as New JSON File)';
    }
    document.getElementById('saveOptionsModal').classList.add('active');
  }

  hideSaveOptionsModal() {
    document.getElementById('saveOptionsModal').classList.remove('active');
  }

  buildExportPayload() {
    if (this.currentVideoId && this.currentWorkspace) {
      if (!this.currentWorkspace.videos) this.currentWorkspace.videos = {};
      this.currentWorkspace.videos[this.currentVideoId] = {
        videoId: this.currentVideoId,
        videoTitle: this.currentVideoTitle,
        videoUrl: this.currentVideoUrl,
        notes: this.notes,
        folders: this.getSelectedFolders(),
        lastModified: new Date().toISOString()
      };
    }

    return {
      metadata: {
        name: this.currentWorkspace.name,
        folders: this.folders,
        createdAt: this.currentWorkspace.createdAt || new Date().toISOString()
      },
      videos: this.currentWorkspace.videos || {}
    };
  }

  async saveToOriginalPath() {
    this.hideSaveOptionsModal();
    if (this.currentWorkspace?.fileHandle) {
      try {
        await this.saveWithFileHandle(this.currentWorkspace.fileHandle);
        this.showToast('Saved to original JSON file');
      } catch (err) {
        console.error('Save to original failed:', err);
        this.saveWorkspaceFallback();
      }
    } else {
      this.saveWorkspaceFallback();
      this.showToast('Exported workspace JSON');
    }
  }

  async saveToNewLocation() {
    this.hideSaveOptionsModal();
    if ('showSaveFilePicker' in window) {
      try {
        const fileHandle = await window.showSaveFilePicker({
          suggestedName: `${this.currentWorkspace?.name || 'workspace'}.json`,
          types: [{
            description: 'JSON files',
            accept: { 'application/json': ['.json'] }
          }]
        });
        await this.saveWithFileHandle(fileHandle);
        if (this.currentWorkspace) this.currentWorkspace.fileHandle = fileHandle;
        this.showToast('Workspace exported to JSON');
      } catch (err) {
        if (err.name !== 'AbortError') {
          this.saveWorkspaceFallback();
        }
      }
    } else {
      this.saveWorkspaceFallback();
      this.showToast('Workspace downloaded as JSON');
    }
  }

  async saveWithFileHandle(fileHandle) {
    const workspace = this.buildExportPayload();
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(workspace, null, 2));
    await writable.close();
  }

  saveWorkspaceFallback() {
    const workspace = this.buildExportPayload();
    this.downloadJSON(workspace, `${this.currentWorkspace.name}.json`);
  }

  saveVideoNotes() {
    if (!this.currentVideoId || this.notes.length === 0) {
      this.showToast('No notes to export for the current video', 'error');
      return;
    }

    const videoNotes = {
      videoId: this.currentVideoId,
      videoTitle: this.currentVideoTitle,
      videoUrl: this.currentVideoUrl,
      notes: this.notes,
      folders: this.getSelectedFolders(),
      savedAt: new Date().toISOString()
    };

    const filename = `${(this.currentVideoTitle || 'video').replace(/[^a-z0-9]/gi, '_')}-notes.json`;
    this.downloadJSON(videoNotes, filename);
    this.showToast('Video notes exported');
  }

  downloadJSON(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  getSelectedFolders() {
    const selected = [];
    document.querySelectorAll('.folder-checkbox.selected').forEach(checkbox => {
      selected.push(checkbox.dataset.folder);
    });
    return selected;
  }

  loadVideoNotes() {
    if (!this.currentVideoId || !this.currentWorkspace?.videos?.[this.currentVideoId]) {
      this.notes = [];
    } else {
      this.notes = this.currentWorkspace.videos[this.currentVideoId].notes || [];
    }
    this.renderNotes();
  }

  // ─── Video Library Rendering ────────────────────────────────────────────────

  renderVideoLibrary() {
    const library = document.getElementById('videoLibrary');
    this.renderVideoLibraryInContainer(library);
  }

  renderVideoLibraryInContainer(library) {
    if (!library || !this.currentWorkspace) {
      if (library) library.innerHTML = '<div class="empty-library"><p>No videos in workspace</p></div>';
      return;
    }

    const videos = this.currentWorkspace.videos || {};
    const folderGroups = {};
    const unfoldered = [];

    this.folders.forEach(folder => {
      folderGroups[folder] = [];
    });

    Object.values(videos).forEach(video => {
      if (this.videoSearchQuery && !(video.videoTitle || '').toLowerCase().includes(this.videoSearchQuery)) {
        return;
      }
      if (video.folders && video.folders.length > 0) {
        let placed = false;
        video.folders.forEach(folder => {
          if (folderGroups[folder]) {
            folderGroups[folder].push(video);
            placed = true;
          }
        });
        if (!placed) unfoldered.push(video);
      } else {
        unfoldered.push(video);
      }
    });

    const sortedFolders = [...this.folders].sort((a, b) => {
      const aCount = folderGroups[a].length;
      const bCount = folderGroups[b].length;
      if (aCount > 0 && bCount === 0) return -1;
      if (aCount === 0 && bCount > 0) return 1;
      return 0;
    });

    library.innerHTML = '';

    const createVideoItemEl = (video) => {
      const item = document.createElement('div');
      item.className = `video-item ${video.videoId === this.currentVideoId ? 'current-video' : ''}`;
      item.innerHTML = `
        <div class="video-item-content">
          <div class="video-item-title" data-video-id="${this.escapeHtml(video.videoId)}">${this.escapeHtml(video.videoTitle || 'Untitled Video')}</div>
          <div class="video-notes-count">${video.notes ? video.notes.length : 0} notes</div>
        </div>
        <button class="video-delete-btn" title="Remove video">
          <i class="fas fa-trash"></i>
        </button>
      `;
      item.addEventListener('click', () => this.loadVideoFromLibrary(video.videoId));
      item.querySelector('.video-delete-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteVideoFromLibrary(video.videoId);
      });
      return item;
    };

    sortedFolders.forEach(folder => {
      const folderVideos = folderGroups[folder];
      const isEmpty = folderVideos.length === 0;
      const isExpanded = this.expandedFolders.has(folder);

      const group = document.createElement('div');
      group.className = `tag-group ${isEmpty ? 'empty-folder-group' : ''}`;
      group.dataset.folder = folder;

      group.innerHTML = `
        <div class="tag-header">
          <div class="tag-header-left">
            <i class="fas fa-chevron-right tag-expand-icon ${isExpanded ? 'expanded' : ''}"></i>
            <span class="tag-name">${this.escapeHtml(folder)}</span>
            <span class="tag-count">${folderVideos.length}</span>
          </div>
          <button class="folder-delete-btn" title="Delete folder">
            <i class="fas fa-trash"></i>
          </button>
        </div>
        <div class="video-list ${isExpanded ? 'expanded' : ''}"></div>
      `;

      group.querySelector('.tag-header').addEventListener('click', (e) => {
        this.toggleFolderExpansion(folder, e.currentTarget);
      });
      group.querySelector('.folder-delete-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteFolderFromLibrary(folder);
      });

      const listEl = group.querySelector('.video-list');
      if (folderVideos.length > 0) {
        folderVideos.forEach(v => listEl.appendChild(createVideoItemEl(v)));
      } else {
        listEl.innerHTML = '<div class="empty-folder"><p>No videos in this folder</p></div>';
      }
      library.appendChild(group);
    });

    if (unfoldered.length > 0) {
      const isExpanded = this.expandedFolders.has('unfoldered') || sortedFolders.length === 0;
      const group = document.createElement('div');
      group.className = 'tag-group';
      group.dataset.folder = 'unfoldered';
      group.innerHTML = `
        <div class="tag-header">
          <div class="tag-header-left">
            <i class="fas fa-chevron-right tag-expand-icon ${isExpanded ? 'expanded' : ''}"></i>
            <span class="tag-name">Unfoldered</span>
            <span class="tag-count">${unfoldered.length}</span>
          </div>
        </div>
        <div class="video-list ${isExpanded ? 'expanded' : ''}"></div>
      `;
      group.querySelector('.tag-header').addEventListener('click', (e) => {
        this.toggleFolderExpansion('unfoldered', e.currentTarget);
      });
      const listEl = group.querySelector('.video-list');
      unfoldered.forEach(v => listEl.appendChild(createVideoItemEl(v)));
      library.appendChild(group);
    }

    if (sortedFolders.length === 0 && unfoldered.length === 0) {
      library.innerHTML = '<div class="empty-library"><p>No videos or folders yet. Load a video URL or create a folder.</p></div>';
    }
  }

  toggleFolderExpansion(folderName, clickedHeader) {
    if (this.expandedFolders.has(folderName)) {
      this.expandedFolders.delete(folderName);
    } else {
      this.expandedFolders.add(folderName);
    }
    const folderGroup = clickedHeader.closest('.tag-group');
    if (folderGroup) {
      folderGroup.querySelector('.tag-expand-icon')?.classList.toggle('expanded');
      folderGroup.querySelector('.video-list')?.classList.toggle('expanded');
    }
  }

  loadVideoFromLibrary(videoId) {
    if (!this.currentWorkspace?.videos?.[videoId]) return;
    const video = this.currentWorkspace.videos[videoId];

    this.restoreSavedVideo(video);

    if (video.videoUrl && this.isYouTubeUrl(video.videoUrl)) {
      const ytId = this.extractYouTubeId(video.videoUrl);
      if (ytId) {
        this.fetchVideoTitle(ytId).then(() => {
          if (this.currentVideoTitle && video.videoTitle !== this.currentVideoTitle) {
            video.videoTitle = this.currentVideoTitle;
            this.updateVideoTitlesInUI(videoId, this.currentVideoTitle);
            this.persistWorkspace();
          }
        });
      }
    }

    this.persistWorkspace();
  }

  async deleteVideoFromLibrary(videoId) {
    const ok = await this.confirmDialog('Delete Video', 'Remove this video and all its notes from the workspace?', 'Delete', 'btn-danger');
    if (!ok) return;

    delete this.currentWorkspace.videos[videoId];
    this.renderVideoLibrary();

    if (this.currentVideoId === videoId) {
      this.currentVideoId = null;
      this.currentVideoTitle = '';
      this.currentVideoUrl = '';
      this.notes = [];
      this.clearVideoPlayer();
      this.renderNotes();
    }

    this.persistWorkspace();
    this.showToast('Video removed from workspace');
  }

  async deleteFolderFromLibrary(folderName) {
    const videosInFolder = Object.values(this.currentWorkspace.videos || {}).filter(
      v => v.folders && v.folders.includes(folderName)
    );
    const ok = await this.confirmDialog(
      'Delete Folder',
      `Delete folder "${folderName}"?\n${videosInFolder.length} video(s) will move to Unfoldered — your videos and notes will remain intact.`,
      'Delete Folder',
      'btn-danger'
    );
    if (!ok) return;

    Object.values(this.currentWorkspace.videos || {}).forEach(video => {
      if (video.folders && video.folders.includes(folderName)) {
        video.folders = video.folders.filter(f => f !== folderName);
        video.lastModified = new Date().toISOString();
      }
    });

    this.folders = this.folders.filter(f => f !== folderName);
    this.currentWorkspace.folders = this.folders;

    this.renderVideoLibrary();
    this.renderFolderCheckboxes();
    this.persistWorkspace();
    this.showToast(`Folder "${folderName}" removed`);
  }

  // ─── LocalStorage Cache & AutoSave ──────────────────────────────────────────

  saveToLocalStorage() {
    const data = {
      currentWorkspace: this.currentWorkspace ? {
        _id: this.currentWorkspace._id || null,
        name: this.currentWorkspace.name,
        folders: this.folders,
        videos: this.currentWorkspace.videos || {},
        createdAt: this.currentWorkspace.createdAt
      } : null,
      currentVideoId: this.currentVideoId,
      currentVideoTitle: this.currentVideoTitle,
      currentVideoUrl: this.currentVideoUrl,
      notes: this.notes,
      folders: this.folders
    };
    localStorage.setItem('unifiedStudyApp_autosave', JSON.stringify(data));
  }

  loadFromLocalStorage(preParsed = null) {
    try {
      const data = preParsed || JSON.parse(localStorage.getItem('unifiedStudyApp_autosave') || 'null');
      if (!data || !data.currentWorkspace) {
        this.activateWorkspace({ name: 'My Study Workspace', folders: [], videos: {} });
        return;
      }

      this.activateWorkspace(data.currentWorkspace, {
        restoreVideoId: data.currentVideoId
      });
    } catch (e) {
      console.log('Failed to load autosave data:', e);
      this.activateWorkspace({ name: 'My Study Workspace', folders: [], videos: {} });
    }
  }

  startAutoSave() {
    setInterval(() => {
      if (this.currentVideoId || this.notes.length > 0 || this.currentWorkspace) {
        this.saveToLocalStorage();
      }
    }, 1000);

    window.addEventListener('beforeunload', () => {
      this.saveToLocalStorage();
      if (this.dbAvailable && this.currentWorkspace?._id && this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
        try {
          fetch(`/api/study/workspaces/${this.currentWorkspace._id}`, {
            method: 'PUT',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: this.currentWorkspace.name,
              folders: this.folders,
              videos: this.currentWorkspace.videos || {},
              lastVideoId: this.currentVideoId || null
            })
          });
        } catch {}
      }
    });
  }

  // ─── Utilities & Theme ──────────────────────────────────────────────────────

  isYouTubeUrl(url) {
    return /(?:youtube\.com\/(?:watch\?v=|live\/|shorts\/|embed\/)|youtu\.be\/)/.test(url);
  }

  extractYouTubeId(url) {
    const cleanUrl = url.replace(/&amp;/g, '&');
    const patterns = [
      /(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/,
      /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/
    ];
    for (const p of patterns) {
      const m = cleanUrl.match(p);
      if (m) return m[1];
    }
    return null;
  }

  isVideoFile(url) {
    return /\.(mp4|webm|ogg|avi|mov|wmv|flv|mkv)(\?.*)?$/i.test(url);
  }

  getFileNameFromUrl(url) {
    try {
      const urlObj = new URL(url, window.location.origin);
      const fileName = urlObj.pathname.split('/').pop();
      return fileName || 'Document';
    } catch {
      return 'Document';
    }
  }

  initTheme() {
    document.documentElement.setAttribute('data-theme', this.theme);
    this.updateThemeIcon();
  }

  toggleTheme() {
    this.theme = this.theme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', this.theme);
    localStorage.setItem('examprep-theme', this.theme);
    this.updateThemeIcon();
  }

  updateThemeIcon() {
    const themeIcon = document.querySelector('#themeToggle i');
    if (themeIcon) {
      themeIcon.className = this.theme === 'light' ? 'fas fa-moon' : 'fas fa-sun';
    }
  }

  initTabs() {
    this.switchTab('documents');
  }

  showInstructionsModal() {
    document.getElementById('instructionsModal').classList.add('active');
  }

  hideInstructionsModal() {
    document.getElementById('instructionsModal').classList.remove('active');
  }

  closeAllModals() {
    document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('active'));
    if (this._confirmResolve) {
      this._confirmResolve(false);
    }
  }

  formatTime(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
  }

  updateVideoTitlesInUI(videoId, newTitle) {
    document.querySelectorAll('.video-item-title').forEach(titleEl => {
      if (titleEl.dataset.videoId === videoId) {
        titleEl.textContent = newTitle;
      }
    });
    const videoTitleDisplay = document.getElementById('videoTitle');
    if (videoTitleDisplay) videoTitleDisplay.textContent = newTitle;
  }

  // ─── Fullscreen Modes ───────────────────────────────────────────────────────

  fullscreenVideo() {
    if (!document.getElementById('videoFrame')) return;

    const overlay = this.createFullscreenOverlay();
    const content = overlay.querySelector('.fullscreen-content');

    const videoSection = document.querySelector('.video-section');
    const placeholder = document.createElement('div');
    placeholder.id = 'videoSectionPlaceholder';
    placeholder.style.display = 'none';
    videoSection.parentNode.insertBefore(placeholder, videoSection);

    videoSection.style.width = '100%';
    videoSection.style.height = '100%';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'fullscreen-close';
    closeBtn.innerHTML = '<i class="fas fa-times"></i>';
    closeBtn.onclick = () => this.closeFullscreen(overlay, 'video');

    content.appendChild(closeBtn);
    content.appendChild(videoSection);
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';
  }

  fullscreenDocs() {
    const overlay = this.createFullscreenOverlay();
    const content = overlay.querySelector('.fullscreen-content');

    const docsSection = document.getElementById('documentsSection');
    const placeholder = document.createElement('div');
    placeholder.id = 'docsSectionPlaceholder';
    placeholder.style.display = 'none';
    docsSection.parentNode.insertBefore(placeholder, docsSection);

    docsSection.style.height = '100vh';
    docsSection.style.width = '100vw';
    docsSection.style.borderRadius = '0';
    docsSection.style.margin = '0';
    docsSection.style.padding = '20px';

    const sectionTabs = docsSection.querySelector('.section-tabs');
    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-btn fullscreen-close-tab';
    closeBtn.style.backgroundColor = 'var(--danger)';
    closeBtn.style.color = '#fff';
    closeBtn.innerHTML = '<i class="fas fa-times"></i> Close';
    closeBtn.onclick = () => this.closeFullscreen(overlay, 'docs');
    sectionTabs.appendChild(closeBtn);

    content.appendChild(docsSection);
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';
  }

  fullscreenAll() {
    const overlay = this.createFullscreenOverlay();
    const content = overlay.querySelector('.fullscreen-content');

    const studyMode = document.createElement('div');
    studyMode.className = 'fullscreen-study-mode';

    const videoSection = document.querySelector('.video-section');
    const docsSection = document.getElementById('documentsSection');

    const videoPlaceholder = document.createElement('div');
    videoPlaceholder.id = 'videoSectionPlaceholder';
    videoPlaceholder.style.display = 'none';
    videoSection.parentNode.insertBefore(videoPlaceholder, videoSection);

    const docsPlaceholder = document.createElement('div');
    docsPlaceholder.id = 'docsSectionPlaceholder';
    docsPlaceholder.style.display = 'none';
    docsSection.parentNode.insertBefore(docsPlaceholder, docsSection);

    const sectionTabs = docsSection.querySelector('.section-tabs');
    const studyCloseBtn = document.createElement('button');
    studyCloseBtn.className = 'tab-btn fullscreen-close-tab';
    studyCloseBtn.style.backgroundColor = 'var(--danger)';
    studyCloseBtn.style.color = '#fff';
    studyCloseBtn.innerHTML = '<i class="fas fa-times"></i> Close';
    studyCloseBtn.onclick = () => this.closeFullscreen(overlay, 'study');
    sectionTabs.appendChild(studyCloseBtn);

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'resize-handle';
    let isFsResizing = false;

    const onMove = (e) => {
      if (!isFsResizing) return;
      const rect = studyMode.getBoundingClientRect();
      const percentage = ((e.clientX - rect.left) / rect.width) * 100;
      if (percentage > 20 && percentage < 80) {
        studyMode.style.setProperty('--fs-video-col', `minmax(240px, ${percentage}fr)`);
        studyMode.style.setProperty('--fs-docs-col', `minmax(240px, ${100 - percentage}fr)`);
      }
    };
    const onUp = () => {
      isFsResizing = false;
      resizeHandle.classList.remove('dragging');
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    resizeHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      isFsResizing = true;
      resizeHandle.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    studyMode.appendChild(videoSection);
    studyMode.appendChild(resizeHandle);
    studyMode.appendChild(docsSection);
    content.appendChild(studyMode);
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';
  }

  createFullscreenOverlay() {
    const overlay = document.createElement('div');
    overlay.className = 'fullscreen-overlay';
    overlay.innerHTML = '<div class="fullscreen-content"></div>';
    return overlay;
  }

  closeFullscreen(overlay, mode) {
    if (mode === 'video' || mode === 'study') {
      const videoSection = overlay.querySelector('.video-section');
      const videoPlaceholder = document.getElementById('videoSectionPlaceholder');
      if (videoSection && videoPlaceholder) {
        videoSection.style.removeProperty('width');
        videoSection.style.removeProperty('height');
        videoPlaceholder.parentNode.insertBefore(videoSection, videoPlaceholder);
        videoPlaceholder.remove();
      }
    }

    if (mode === 'docs' || mode === 'study') {
      const docsSection = overlay.querySelector('.documents-section');
      const docsPlaceholder = document.getElementById('docsSectionPlaceholder');
      if (docsSection && docsPlaceholder) {
        docsSection.style.removeProperty('height');
        docsSection.style.removeProperty('width');
        docsSection.style.removeProperty('border-radius');
        docsSection.style.removeProperty('margin');
        docsSection.style.removeProperty('padding');

        const closeBtn = docsSection.querySelector('.fullscreen-close-tab');
        if (closeBtn) closeBtn.remove();

        docsPlaceholder.parentNode.insertBefore(docsSection, docsPlaceholder);
        docsPlaceholder.remove();
      }
    }

    overlay.remove();
  }

  clearVideoPlayer() {
    this.destroyYouTubePlayer();
    const videoContainer = document.getElementById('videoPlayer');
    const videoInfo = document.getElementById('videoInfo');
    const videoUrl = document.getElementById('videoUrl');
    const openExternalBtn = document.getElementById('openExternalBtn');
    const fullscreenVideoBtn = document.getElementById('fullscreenVideoBtn');

    if (videoContainer) {
      videoContainer.innerHTML = `
        <div class="video-placeholder">
          <i class="fas fa-play-circle"></i>
          <div class="video-placeholder-text">
            <p>Ready for Focused Study</p>
            <small>Paste a YouTube link or video URL above, or pick a saved lecture from Workspace.</small>
          </div>
        </div>
      `;
    }
    if (videoInfo) videoInfo.style.display = 'none';
    if (videoUrl) videoUrl.value = '';
    if (openExternalBtn) openExternalBtn.disabled = true;
    if (fullscreenVideoBtn) fullscreenVideoBtn.disabled = true;
    this.currentVideoTime = 0;
  }

  autoSaveVideoToWorkspace() {
    if (!this.currentVideoId || !this.currentWorkspace) return;
    if (!this.currentWorkspace.videos) this.currentWorkspace.videos = {};

    if (!this.currentWorkspace.videos[this.currentVideoId]) {
      this.currentWorkspace.videos[this.currentVideoId] = {
        videoId: this.currentVideoId,
        videoTitle: this.currentVideoTitle,
        videoUrl: this.currentVideoUrl,
        notes: this.notes || [],
        folders: [],
        lastModified: new Date().toISOString()
      };
    } else if (this.currentVideoTitle) {
      this.currentWorkspace.videos[this.currentVideoId].videoTitle = this.currentVideoTitle;
    }
    this.currentWorkspace.lastVideoId = this.currentVideoId;

    this.renderVideoLibrary();
    this.renderFolderCheckboxes();
    this.persistWorkspace();
  }

  // ─── Music Player ───────────────────────────────────────────────────────────

  bindMusicEvents() {
    document.getElementById('addMusicBtn').addEventListener('click', () => {
      document.getElementById('musicFileInput').click();
    });

    document.getElementById('musicFileInput').addEventListener('change', (e) => {
      this.addMusicFiles(e.target.files);
      e.target.value = '';
    });

    document.getElementById('loadEvidiotMusicBtn').addEventListener('click', () => {
      this.loadEvidiotMusic();
    });

    document.getElementById('addMusicUrlBtn').addEventListener('click', () => {
      this.addMusicFromUrl();
    });

    document.getElementById('musicUrlInput').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.addMusicFromUrl();
    });

    document.getElementById('playPauseBtn').addEventListener('click', () => this.togglePlayPause());
    document.getElementById('prevBtn').addEventListener('click', () => this.previousTrack());
    document.getElementById('nextBtn').addEventListener('click', () => this.nextTrack());

    document.getElementById('loopDropdownBtn').addEventListener('click', () => this.toggleLoopDropdown());
    document.querySelectorAll('.loop-option').forEach(option => {
      option.addEventListener('click', (e) => {
        this.setLoopMode(e.target.dataset.mode);
      });
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.loop-dropdown')) {
        this.closeLoopDropdown();
      }
    });

    this.initProgressBarEvents();

    document.getElementById('volumeSlider').addEventListener('input', (e) => {
      this.setVolume(e.target.value);
    });

    document.getElementById('clearPlaylistBtn').addEventListener('click', () => {
      this.clearPlaylist();
    });

    this.audioPlayer = document.getElementById('audioPlayer');
    this.audioPlayer.volume = 0.5;
    this.audioPlayer.addEventListener('loadedmetadata', () => this.updateTrackInfo());
    this.audioPlayer.addEventListener('timeupdate', () => this.updateProgress());
    this.audioPlayer.addEventListener('ended', () => this.handleTrackEnd());
  }

  initProgressBarEvents() {
    const progressBar = document.getElementById('progressBar');
    if (!progressBar) return;
    this.isDragging = false;

    if (this.handleProgressMouseDown) {
      progressBar.removeEventListener('mousedown', this.handleProgressMouseDown);
      progressBar.removeEventListener('mouseup', this.handleProgressMouseUp);
      progressBar.removeEventListener('input', this.handleProgressInput);
      progressBar.removeEventListener('change', this.handleProgressChange);
      progressBar.removeEventListener('touchstart', this.handleProgressTouchStart);
      progressBar.removeEventListener('touchend', this.handleProgressTouchEnd);
    }

    this.handleProgressMouseDown = () => { this.isDragging = true; };
    this.handleProgressMouseUp = () => { this.isDragging = false; };
    this.handleProgressInput = (e) => { this.seekTo(e.target.value); };
    this.handleProgressChange = (e) => { this.seekTo(e.target.value); };
    this.handleProgressTouchStart = () => { this.isDragging = true; };
    this.handleProgressTouchEnd = () => { this.isDragging = false; };

    progressBar.addEventListener('mousedown', this.handleProgressMouseDown);
    progressBar.addEventListener('mouseup', this.handleProgressMouseUp);
    progressBar.addEventListener('input', this.handleProgressInput);
    progressBar.addEventListener('change', this.handleProgressChange);
    progressBar.addEventListener('touchstart', this.handleProgressTouchStart);
    progressBar.addEventListener('touchend', this.handleProgressTouchEnd);
  }

  addMusicFiles(files) {
    Array.from(files).forEach(file => {
      if (file.type.startsWith('audio/')) {
        this.playlist.push({
          id: Date.now() + Math.random(),
          name: file.name.replace(/\.[^/.]+$/, ''),
          url: URL.createObjectURL(file),
          duration: 0
        });
      }
    });
    this.renderPlaylist();
    this.updatePlayerControls();
    this.initProgressBarEvents();
  }

  async loadEvidiotMusic() {
    try {
      let response = await fetch('/api/study/music');
      if (!response.ok) response = await fetch('/study/music-files.json');
      if (!response.ok) {
        this.showToast('Unable to scan study music files', 'error');
        return;
      }

      const musicData = await response.json();
      let loaded = 0;
      let alreadyLoaded = 0;

      for (const file of musicData.files || []) {
        const track = {
          id: `evidiot_${file}`,
          name: file.replace(/\.[^/.]+$/, ''),
          url: `/study/music/${encodeURIComponent(file)}`,
          duration: 0
        };
        if (!this.playlist.find(t => t.id === track.id)) {
          this.playlist.push(track);
          loaded++;
        } else {
          alreadyLoaded++;
        }
      }

      if (loaded > 0) {
        this.renderPlaylist();
        this.updatePlayerControls();
        this.initProgressBarEvents();
        this.showToast(`Loaded ${loaded} study music track${loaded !== 1 ? 's' : ''}`);
      } else if (alreadyLoaded > 0) {
        this.showToast('Study music tracks are already in your playlist', 'info');
      } else {
        this.showToast('No audio files found in STUDY-APP/music', 'info');
      }
    } catch {
      this.showToast('Failed to load study music', 'error');
    }
  }

  async addMusicFromUrl() {
    const input = document.getElementById('musicUrlInput');
    const url = input.value.trim();
    if (!url) return;

    if (this.isYouTubeUrl(url)) {
      this.showToast('YouTube audio extraction is not supported — use a direct MP3/audio URL or local file', 'error');
      return;
    }

    const audioExtensions = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'];
    const hasAudioExtension = audioExtensions.some(ext => url.toLowerCase().includes(ext));
    if (!hasAudioExtension) {
      const proceed = await this.confirmDialog(
        'Unrecognized Audio URL',
        'This URL does not look like a direct audio file (MP3, WAV, OGG, M4A, FLAC, AAC). Add it anyway?',
        'Add Track'
      );
      if (!proceed) return;
    }

    let trackName = 'Online Track';
    try {
      const urlObj = new URL(url);
      const filename = urlObj.pathname.split('/').pop();
      if (filename && filename.includes('.')) {
        trackName = filename.replace(/\.[^/.]+$/, '');
      }
    } catch {}

    this.playlist.push({
      id: Date.now() + Math.random(),
      name: trackName,
      url,
      duration: 0
    });
    this.renderPlaylist();
    this.updatePlayerControls();
    this.initProgressBarEvents();
    input.value = '';
    this.showToast(`Added "${trackName}" to playlist`);
  }

  renderPlaylist() {
    const container = document.getElementById('playlistContainer');
    if (!container) return;

    if (this.playlist.length === 0) {
      container.innerHTML = `
        <div class="empty-playlist">
          <i class="fas fa-music"></i>
          <p>Playlist Empty</p>
          <small>Add local audio files or load built-in study ambience tracks.</small>
        </div>
      `;
      return;
    }

    container.innerHTML = this.playlist.map((track, index) => `
      <div class="playlist-item ${index === this.currentTrackIndex ? 'active' : ''}" onclick="app.playTrack(${index})">
        <div class="track-number">${index + 1}</div>
        <div class="track-details">
          <div class="track-name">${this.escapeHtml(track.name)}</div>
        </div>
        <button class="remove-track" onclick="event.stopPropagation(); app.removeTrack(${index})" title="Remove track">
          <i class="fas fa-times"></i>
        </button>
      </div>
    `).join('');
  }

  playTrack(index) {
    if (index < 0 || index >= this.playlist.length) return;
    this.currentTrackIndex = index;
    const track = this.playlist[index];

    this.audioPlayer.src = track.url;
    this.audioPlayer.load();
    this.audioPlayer.play().catch(() => {});
    this.isPlaying = true;

    this.updatePlayerUI();
    this.renderPlaylist();
  }

  togglePlayPause() {
    if (this.currentTrackIndex === -1) {
      if (this.playlist.length > 0) this.playTrack(0);
      return;
    }
    if (this.isPlaying) {
      this.audioPlayer.pause();
      this.isPlaying = false;
    } else {
      this.audioPlayer.play().catch(() => {});
      this.isPlaying = true;
    }
    this.updatePlayerUI();
  }

  previousTrack() {
    if (this.currentTrackIndex > 0) {
      this.playTrack(this.currentTrackIndex - 1);
    }
  }

  nextTrack() {
    if (this.currentTrackIndex < this.playlist.length - 1) {
      this.playTrack(this.currentTrackIndex + 1);
    } else {
      this.isPlaying = false;
      this.updatePlayerUI();
    }
  }

  toggleLoopDropdown() {
    document.getElementById('loopDropdown').classList.toggle('open');
  }

  closeLoopDropdown() {
    document.getElementById('loopDropdown')?.classList.remove('open');
  }

  setLoopMode(mode) {
    this.loopMode = mode;
    this.updateLoopDisplay();
    this.closeLoopDropdown();
  }

  handleTrackEnd() {
    if (this.loopMode === 'song') {
      this.audioPlayer.currentTime = 0;
      this.audioPlayer.play().catch(() => {});
    } else if (this.loopMode === 'playlist') {
      if (this.currentTrackIndex < this.playlist.length - 1) {
        this.playTrack(this.currentTrackIndex + 1);
      } else {
        this.playTrack(0);
      }
    } else {
      this.nextTrack();
    }
  }

  updateLoopDisplay() {
    const currentText = document.querySelector('.loop-current');
    const options = document.querySelectorAll('.loop-option');
    const dropdownBtn = document.getElementById('loopDropdownBtn');

    options.forEach(option => option.classList.remove('active'));
    if (this.loopMode === 'off') {
      currentText.textContent = 'Loop Off';
      document.querySelector('[data-mode="off"]')?.classList.add('active');
      dropdownBtn.classList.remove('active');
    } else if (this.loopMode === 'song') {
      currentText.textContent = 'Loop Song';
      document.querySelector('[data-mode="song"]')?.classList.add('active');
      dropdownBtn.classList.add('active');
    } else if (this.loopMode === 'playlist') {
      currentText.textContent = 'Loop Playlist';
      document.querySelector('[data-mode="playlist"]')?.classList.add('active');
      dropdownBtn.classList.add('active');
    }
  }

  removeTrack(index) {
    if (index === this.currentTrackIndex) {
      this.audioPlayer.pause();
      this.isPlaying = false;
      this.currentTrackIndex = -1;
    } else if (index < this.currentTrackIndex) {
      this.currentTrackIndex--;
    }
    this.playlist.splice(index, 1);
    this.renderPlaylist();
    this.updatePlayerControls();
    this.updatePlayerUI();
  }

  async clearPlaylist() {
    if (this.playlist.length === 0) return;
    const ok = await this.confirmDialog('Clear Playlist', 'Clear all tracks from the music playlist?', 'Clear', 'btn-danger');
    if (!ok) return;

    this.audioPlayer.pause();
    this.playlist = [];
    this.currentTrackIndex = -1;
    this.isPlaying = false;
    this.loopMode = 'off';
    this.renderPlaylist();
    this.updatePlayerControls();
    this.updatePlayerUI();
    this.updateLoopDisplay();
  }

  seekTo(percentage) {
    if (this.audioPlayer && this.audioPlayer.duration && !isNaN(this.audioPlayer.duration)) {
      const newTime = (percentage / 100) * this.audioPlayer.duration;
      this.audioPlayer.currentTime = newTime;
      document.getElementById('currentTime').textContent = this.formatMusicTime(newTime);
    }
  }

  setVolume(volume) {
    if (this.audioPlayer) this.audioPlayer.volume = volume / 100;
  }

  updatePlayerUI() {
    const playPauseBtn = document.getElementById('playPauseBtn');
    const trackTitle = document.querySelector('.track-title');
    const trackArtist = document.querySelector('.track-artist');

    if (this.currentTrackIndex >= 0 && this.playlist[this.currentTrackIndex]) {
      const track = this.playlist[this.currentTrackIndex];
      trackTitle.textContent = track.name;
      trackArtist.textContent = `Track ${this.currentTrackIndex + 1} of ${this.playlist.length}`;
    } else {
      trackTitle.textContent = 'No track selected';
      trackArtist.textContent = 'Load study music or add local audio files';
    }

    playPauseBtn.innerHTML = this.isPlaying
      ? '<i class="fas fa-pause"></i>'
      : '<i class="fas fa-play"></i>';
  }

  updatePlayerControls() {
    const hasPlaylist = this.playlist.length > 0;
    document.getElementById('playPauseBtn').disabled = !hasPlaylist;
    document.getElementById('prevBtn').disabled = !hasPlaylist;
    document.getElementById('nextBtn').disabled = !hasPlaylist;
    document.getElementById('loopDropdownBtn').disabled = !hasPlaylist;
    document.getElementById('progressBar').disabled = !hasPlaylist;
  }

  updateTrackInfo() {
    const totalTime = document.getElementById('totalTime');
    if (this.audioPlayer.duration) {
      totalTime.textContent = this.formatMusicTime(this.audioPlayer.duration);
    }
  }

  updateProgress() {
    if (this.audioPlayer && this.audioPlayer.duration && !isNaN(this.audioPlayer.duration)) {
      const progress = (this.audioPlayer.currentTime / this.audioPlayer.duration) * 100;
      const progressBar = document.getElementById('progressBar');
      if (progressBar && !this.isDragging) {
        progressBar.value = progress;
      }
      document.getElementById('currentTime').textContent = this.formatMusicTime(this.audioPlayer.currentTime || 0);
    }
  }

  formatMusicTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }

  async clearLocalStorageCache() {
    const ok = await this.confirmDialog(
      'Reset Local Study Cache',
      'This clears only the browser local cache for Study App (your database-synced workspaces stay intact unless deleted separately). Continue?',
      'Reset Cache',
      'btn-danger'
    );
    if (!ok) return;

    // Safely remove ONLY Study App keys (preserve PrepDashboard theme/sidebar keys!)
    localStorage.removeItem('unifiedStudyApp_autosave');
    localStorage.removeItem('studyApp_activeWorkspaceId');
    localStorage.removeItem('studyApp_legacyMigrated');
    this.hideInstructionsModal();
    this.showToast('Local Study cache cleared');
  }
}

const app = new UnifiedStudyApp();
window.app = app;
