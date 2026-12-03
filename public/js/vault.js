let masterKey = sessionStorage.getItem('vaultMasterKey');
let vaultData = [];
let currentEditingId = null;
let selectedImportFile = null;
let selectedDuplicateMode = 'skip';
let importNeedsEncryptionKey = false;

function initVaultTheme() {
  const saved = localStorage.getItem('examprep-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  updateVaultThemeIcons(saved);
}

function toggleVaultTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = current === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('examprep-theme', next);
  updateVaultThemeIcons(next);
}

function updateVaultThemeIcons(theme) {
  document.querySelectorAll('.vault-theme-icon').forEach(icon => {
    icon.className = `fas ${theme === 'light' ? 'fa-moon' : 'fa-sun'} vault-theme-icon`;
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

document.addEventListener('DOMContentLoaded', () => {
  initVaultTheme();

  const initialView = ['passwords', 'generator', 'backup'].includes(window.location.hash.replace('#', ''))
    ? window.location.hash.replace('#', '')
    : 'passwords';
  window.history.replaceState({ view: initialView }, '', `#${initialView}`);
  switchView(initialView, true, true);

  if (masterKey) {
    document.getElementById('keyGateOverlay').style.display = 'none';
    document.getElementById('vaultContent').style.display = 'flex';
    loadVault();
  }

  const keyInput = document.getElementById('masterKeyInput');
  if (keyInput) {
    keyInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') verifyKey();
    });
  }

  initImportDropzone();
});

window.addEventListener('popstate', (e) => {
  const view = e.state?.view || 'passwords';
  switchView(view, true, true);
  const editModal = document.getElementById('editModal');
  if (editModal) editModal.classList.remove('active');
});

function goBack() {
  let sameOriginReferrer = '';
  if (document.referrer) {
    try {
      const refUrl = new URL(document.referrer);
      if (refUrl.origin === window.location.origin && refUrl.pathname !== window.location.pathname) {
        sameOriginReferrer = document.referrer;
      }
    } catch {}
  }

  if (window.history.length > 1) {
    window.history.back();
  } else if (sameOriginReferrer) {
    window.location.href = sameOriginReferrer;
  } else {
    window.location.href = '/';
  }
}

function lockVault() {
  sessionStorage.removeItem('vaultMasterKey');
  masterKey = null;
  vaultData = [];
  const input = document.getElementById('masterKeyInput');
  if (input) input.value = '';
  document.getElementById('vaultContent').style.display = 'none';
  document.getElementById('keyGateOverlay').style.display = 'flex';
}

function showToast(msg, type = 'success') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `toast ${type} show`;
  setTimeout(() => t.classList.remove('show'), 3200);
}

// ─── VIEW SWITCHING ─────────────────────────────────────────
function switchView(view, fromLoad = false, isPopState = false) {
  document.querySelectorAll('.view-container').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.vault-tab').forEach(el => el.classList.remove('active'));

  const viewEl = document.getElementById(`view-${view}`);
  if (viewEl) viewEl.classList.add('active');

  const navItem = document.getElementById(`nav-${view}`);
  if (navItem) navItem.classList.add('active');

  if (view === 'generator' && !fromLoad) {
    resetGeneratorForm(false);
  }

  if (!isPopState) {
    window.history.pushState({ view }, '', `#${view}`);
  }
}

function openNewPasswordGenerator() {
  resetGeneratorForm(true);
  switchView('generator', true);
}

// ─── KEY VERIFICATION ───────────────────────────────────────
async function verifyKey() {
  const key = document.getElementById('masterKeyInput').value;
  const btn = document.getElementById('verifyKeyBtn');
  const err = document.getElementById('keyError');

  if (!key) return;

  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Verifying...';
  err.style.display = 'none';

  try {
    const res = await fetch('/api/vault/verify-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key })
    });

    if (res.ok) {
      masterKey = key;
      sessionStorage.setItem('vaultMasterKey', key);
      document.getElementById('keyGateOverlay').style.display = 'none';
      document.getElementById('vaultContent').style.display = 'flex';
      loadVault();
    } else {
      err.style.display = 'block';
    }
  } catch (e) {
    showToast('Error verifying key', 'error');
  }

  btn.disabled = false;
  btn.innerHTML = '<i class="fas fa-unlock"></i> Unlock';
}

function toggleAppName() {
  const type = document.getElementById('accountType').value;
  const appGroup = document.getElementById('appNameGroup');
  const appLabel = document.getElementById('appNameLabel');

  if (type === 'email') {
    appGroup.style.display = 'none';
  } else {
    appGroup.style.display = 'block';
    appLabel.textContent = type === 'custom' ? 'Custom Account Name' : 'App Name';
  }
}

function toggleExtraInputs() {
  const extra = document.getElementById('extraInputs');
  const icon = document.getElementById('extraToggleIcon');
  if (extra.style.display === 'none' || !extra.style.display) {
    extra.style.display = 'block';
    icon.textContent = '▲';
  } else {
    extra.style.display = 'none';
    icon.textContent = '▼';
  }
}

function toggleVis(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.type = el.type === 'password' ? 'text' : 'password';
}

function resetGeneratorForm(clearFields = true) {
  currentEditingId = null;
  const titleEl = document.getElementById('generatorTitle');
  if (titleEl) titleEl.textContent = 'Password Generator';
  const btn = document.getElementById('generateBtn');
  if (btn) btn.innerHTML = '<i class="fas fa-magic"></i> Generate &amp; Save';
  document.getElementById('resultCard').style.display = 'none';

  if (clearFields) {
    document.getElementById('accountType').value = 'email';
    toggleAppName();
    ['appName', 'email', 'userQuote', 'preferredNumbers', 'preferredSymbols', 'extraFull', 'extraShort', 'extraShortest']
      .forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
  }
}

// ─── GENERATOR LOGIC ───────────────────────────────────────
function extractNumbersFromEmail(email) {
  if (!email) return '';
  const numbers = email.match(/\d/g);
  return numbers ? numbers.join('') : '';
}

function calculateStrength(password) {
  let score = 0;
  if (password.length > 8) score += 1;
  if (password.length > 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^a-zA-Z0-9]/.test(password)) score += 1;

  if (score < 3) return 'Weak';
  if (score < 5) return 'Medium';
  return 'Strong';
}

function doGenerate() {
  const data = {
    accountType: document.getElementById('accountType').value,
    appName: document.getElementById('appName').value,
    email: document.getElementById('email').value,
    userQuote: document.getElementById('userQuote').value,
    preferredNumbers: document.getElementById('preferredNumbers').value,
    preferredSymbols: document.getElementById('preferredSymbols').value,
    extraFull: document.getElementById('extraFull').value,
    extraShort: document.getElementById('extraShort').value,
    extraShortest: document.getElementById('extraShortest').value
  };

  const words = data.userQuote.trim().split(/\s+/).filter(w => w.length > 0);
  const firstLetters = words.map(w => w.charAt(0)).join('').replace(/[^a-zA-Z]/g, '');
  const quoteAbbreviation = firstLetters ? firstLetters.charAt(0).toUpperCase() + firstLetters.slice(1).toLowerCase() : '';

  let fullAppName = '';
  if ((data.accountType === 'app' || data.accountType === 'custom') && data.appName) {
    const appNameTrimmed = data.appName.trim();
    const appFirstWord = appNameTrimmed.split(/\s+/)[0] || '';
    if (appFirstWord.length >= 4) {
      fullAppName = appFirstWord.substring(0, 2) + appFirstWord.substring(appFirstWord.length - 2);
    } else {
      fullAppName = appNameTrimmed;
    }
  }

  const emailName = data.email ? (data.email.split('@')[0] || '') : '';
  const domainFull = data.email && data.email.includes('@') ? data.email.split('@')[1] : '';
  const emailNumbersFull = extractNumbersFromEmail(data.email);
  const fullPwd = (data.preferredNumbers || '') + quoteAbbreviation + (data.preferredSymbols || '') +
    domainFull + fullAppName + emailName.replace(/\d/g, '').substring(0, 3) + emailNumbersFull + (data.extraFull || '');

  const firstPrefNum = (data.preferredNumbers || '').replace(/\D/g, '').charAt(0) || '';
  const shortQuoteLetter = words[0] ? words[0].charAt(0).toLowerCase() : '';
  const domain = data.email && data.email.includes('@') ? data.email.split('@')[1] : 'email.com';
  const firstDomainLetter = domain.charAt(0).toLowerCase();

  let shortAppName = '';
  if (fullAppName) shortAppName = fullAppName.toLowerCase();

  const shortEmailName = emailName.replace(/\d/g, '').substring(0, 3).toLowerCase();
  const firstEmailNum = extractNumbersFromEmail(data.email).charAt(0) || '';
  const shortPwd = 'SP' + firstPrefNum + shortQuoteLetter + (data.preferredSymbols || '').toLowerCase() +
    firstDomainLetter + shortAppName + shortEmailName + firstEmailNum + (data.extraShort || '').toLowerCase();

  const firstSymbol = (data.preferredSymbols || '').charAt(0) || '';
  let shortestAppName = '';
  if ((data.accountType === 'app' || data.accountType === 'custom') && data.appName) {
    const appFirstWord = data.appName.trim().split(/\s+/)[0] || '';
    shortestAppName = appFirstWord.charAt(0).toLowerCase();
  }
  const nameLetter = emailName.replace(/\d/g, '').charAt(0) ? emailName.replace(/\d/g, '').charAt(0).toLowerCase() : '';
  const shortestPwd = firstPrefNum + shortQuoteLetter + firstSymbol + firstDomainLetter +
    shortestAppName + nameLetter + firstEmailNum + (data.extraShortest || '');

  return { fullPwd, shortPwd, shortestPwd, data };
}

async function generatePassword() {
  const res = doGenerate();

  document.getElementById('resFull').value = res.fullPwd;
  document.getElementById('resShort').value = res.shortPwd;
  document.getElementById('resShortest').value = res.shortestPwd;

  document.getElementById('fullLen').textContent = `(${res.fullPwd.length})`;
  document.getElementById('shortLen').textContent = `(${res.shortPwd.length})`;
  document.getElementById('shortestLen').textContent = `(${res.shortestPwd.length})`;

  const strength = calculateStrength(res.fullPwd);
  const ind = document.getElementById('strengthIndicator');
  ind.textContent = `Strength: ${strength}`;
  ind.className = 'strength-indicator';
  if (strength === 'Weak') ind.classList.add('strength-weak');
  if (strength === 'Medium') ind.classList.add('strength-medium');
  if (strength === 'Strong') ind.classList.add('strength-strong');

  document.getElementById('resultCard').style.display = 'block';

  try {
    const payload = {
      ...res.data,
      password: res.fullPwd,
      shortPassword: res.shortPwd,
      shortestPassword: res.shortestPwd
    };

    setSyncState('syncing');

    let url = '/api/vault/passwords';
    let method = 'POST';

    if (currentEditingId) {
      url += `/${currentEditingId}`;
      method = 'PUT';
    } else {
      const existing = vaultData.find(e =>
        e.accountType === payload.accountType &&
        e.email === payload.email &&
        e.appName === payload.appName
      );
      if (existing && existing._id) {
        url += `/${existing._id}`;
        method = 'PUT';
      }
    }

    const apiRes = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-vault-key': masterKey
      },
      body: JSON.stringify(payload)
    });

    if (apiRes.ok) {
      showToast('Saved to vault');
      await loadVault();
      setSyncState('synced');
    } else {
      setSyncState('error');
    }
  } catch (err) {
    showToast('Failed to save to vault', 'error');
    setSyncState('error');
  }
}

function copyPwd(type) {
  let val = '';
  if (type === 'full') val = document.getElementById('resFull').value;
  if (type === 'short') val = document.getElementById('resShort').value;
  if (type === 'shortest') val = document.getElementById('resShortest').value;

  if (val) {
    navigator.clipboard.writeText(val).then(() => {
      showToast('Copied to clipboard');
    });
  }
}

// ─── VAULT LIST ─────────────────────────────────────────────
function setSyncState(state) {
  const dot = document.getElementById('syncDot');
  const text = document.getElementById('syncText');
  if (!dot || !text) return;

  if (state === 'syncing') {
    dot.style.background = 'var(--warning)';
    dot.style.boxShadow = '0 0 6px var(--warning)';
    text.textContent = 'Syncing...';
  } else if (state === 'synced') {
    dot.style.background = 'var(--accent)';
    dot.style.boxShadow = '0 0 6px var(--accent)';
    text.textContent = 'Atlas Synced';
  } else {
    dot.style.background = 'var(--danger)';
    dot.style.boxShadow = '0 0 6px var(--danger)';
    text.textContent = 'Offline / Error';
  }
}

async function loadVault() {
  setSyncState('syncing');
  try {
    const res = await fetch('/api/vault/passwords', {
      headers: { 'x-vault-key': masterKey }
    });

    if (res.status === 401) {
      lockVault();
      return;
    }

    vaultData = await res.json();
    const countBadge = document.getElementById('vaultCountBadge');
    if (countBadge) countBadge.textContent = String(vaultData.length);
    filterList();
    setSyncState('synced');
  } catch (e) {
    showToast('Failed to load vault', 'error');
    setSyncState('error');
  }
}

function setTypeFilter(type, btn) {
  document.getElementById('filterType').value = type;
  document.querySelectorAll('#filterTypePills .filter-pill').forEach(el => el.classList.remove('active'));
  if (btn) btn.classList.add('active');
  filterList();
}

function filterList() {
  const search = (document.getElementById('searchInput')?.value || '').toLowerCase();
  const type = document.getElementById('filterType')?.value || 'all';

  let filtered = vaultData.filter(p => {
    if (type !== 'all' && p.accountType !== type) return false;
    const matchStr = `${p.appName || ''} ${p.email || ''} ${p.url || ''} ${p.notes || ''}`.toLowerCase();
    if (search && !matchStr.includes(search)) return false;
    return true;
  });

  filtered.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  renderVaultList(filtered);
}

function renderVaultList(list) {
  const container = document.getElementById('savedList');
  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <i class="fas fa-shield-alt"></i>
        <p style="font-weight: 600; color: var(--text-secondary);">No saved passwords found</p>
        <p style="font-size: 0.8rem; margin-top: 4px;">Create one with the Generator or import a backup under Import &amp; Export.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(p => {
    let icon = 'fa-key';
    if (p.accountType === 'email') icon = 'fa-envelope';
    if (p.accountType === 'app') icon = 'fa-mobile-alt';

    const title = p.accountType !== 'email'
      ? (p.appName || p.email || 'Untitled Entry')
      : (p.email || p.appName || 'No Email');
    const subtitle = p.accountType !== 'email'
      ? (p.email || p.url || 'No email associated')
      : 'Email Account';
    const dateStr = p.updatedAt || p.createdAt
      ? new Date(p.updatedAt || p.createdAt).toLocaleString()
      : 'Legacy Entry';

    return `
      <div class="pwd-card" onclick="openEditModal('${escapeHtml(p._id)}')">
        <div class="pwd-card-top">
          <div class="pwd-icon"><i class="fas ${icon}"></i></div>
          <span class="pwd-type-pill">${escapeHtml(p.accountType || 'custom')}</span>
        </div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(subtitle)}</p>
        <div class="pwd-date">${escapeHtml(dateStr)}</div>
      </div>
    `;
  }).join('');
}

function openEditModal(id) {
  const p = vaultData.find(e => e._id === id);
  if (!p) return;

  const title = p.accountType !== 'email' ? (p.appName || p.email || 'Entry') : (p.email || 'Email');
  const modalBody = document.getElementById('modalBody');
  modalBody.innerHTML = `
    <div style="margin-bottom: 18px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <div>
          <h4 style="color: var(--text-primary); font-size: 1.15rem; margin-bottom: 4px;">${escapeHtml(title)}</h4>
          <p style="color: var(--text-secondary); font-size: 0.86rem;">${escapeHtml(p.email || '')}</p>
        </div>
        <span class="pwd-type-pill">${escapeHtml(p.accountType || 'custom')}</span>
      </div>
      ${p.url ? `<p style="color: var(--accent); font-size: 0.78rem; margin-top: 6px; word-break: break-all;">${escapeHtml(p.url)}</p>` : ''}
      ${p.notes ? `<p style="color: var(--text-muted); font-size: 0.8rem; margin-top: 6px;">${escapeHtml(p.notes)}</p>` : ''}
    </div>

    <div class="pwd-result">
      <div class="pwd-header">
        <span>Full Password</span>
        <button type="button" class="btn btn-accent btn-sm" onclick="copyFromModal('mFull')"><i class="fas fa-copy"></i> Copy</button>
      </div>
      <div style="display:flex; gap:8px;">
        <input type="password" id="mFull" class="dp-input" readonly value="${escapeHtml(p.password || '')}">
        <button type="button" class="btn btn-secondary" onclick="toggleVis('mFull')"><i class="fas fa-eye"></i></button>
      </div>
    </div>

    ${p.shortPassword ? `
    <div class="pwd-result">
      <div class="pwd-header">
        <span>Short Password</span>
        <button type="button" class="btn btn-accent btn-sm" onclick="copyFromModal('mShort')"><i class="fas fa-copy"></i> Copy</button>
      </div>
      <div style="display:flex; gap:8px;">
        <input type="password" id="mShort" class="dp-input" readonly value="${escapeHtml(p.shortPassword)}">
        <button type="button" class="btn btn-secondary" onclick="toggleVis('mShort')"><i class="fas fa-eye"></i></button>
      </div>
    </div>` : ''}

    ${p.shortestPassword ? `
    <div class="pwd-result">
      <div class="pwd-header">
        <span>Shortest Password</span>
        <button type="button" class="btn btn-accent btn-sm" onclick="copyFromModal('mShortest')"><i class="fas fa-copy"></i> Copy</button>
      </div>
      <div style="display:flex; gap:8px;">
        <input type="password" id="mShortest" class="dp-input" readonly value="${escapeHtml(p.shortestPassword)}">
        <button type="button" class="btn btn-secondary" onclick="toggleVis('mShortest')"><i class="fas fa-eye"></i></button>
      </div>
    </div>` : ''}

    <div style="display: flex; gap: 10px; margin-top: 22px;">
      <button type="button" class="btn btn-secondary" onclick="loadIntoGenerator('${escapeHtml(p._id)}')" style="flex:1;">
        <i class="fas fa-sliders-h"></i> Edit in Generator
      </button>
      <button type="button" class="btn btn-danger" onclick="deleteEntry('${escapeHtml(p._id)}')" style="flex:1;">
        <i class="fas fa-trash-alt"></i> Delete
      </button>
    </div>
  `;

  document.getElementById('editModal').classList.add('active');
}

function closeEditModal() {
  document.getElementById('editModal').classList.remove('active');
}

function copyFromModal(id) {
  const el = document.getElementById(id);
  if (el && el.value) {
    navigator.clipboard.writeText(el.value).then(() => {
      showToast('Copied to clipboard');
    });
  }
}

function loadIntoGenerator(id) {
  closeEditModal();
  switchView('generator', true);
  currentEditingId = id;
  const titleEl = document.getElementById('generatorTitle');
  if (titleEl) titleEl.textContent = 'Update Saved Password';
  const btn = document.getElementById('generateBtn');
  if (btn) btn.innerHTML = '<i class="fas fa-save"></i> Update Password';

  const p = vaultData.find(e => e._id === id);
  if (!p) return;

  document.getElementById('accountType').value = p.accountType || 'email';
  toggleAppName();
  document.getElementById('appName').value = p.appName || '';
  document.getElementById('email').value = p.email || '';
  document.getElementById('userQuote').value = p.userQuote || '';
  document.getElementById('preferredNumbers').value = p.preferredNumbers || '';
  document.getElementById('preferredSymbols').value = p.preferredSymbols || '';
  document.getElementById('extraFull').value = p.extraFull || '';
  document.getElementById('extraShort').value = p.extraShort || '';
  document.getElementById('extraShortest').value = p.extraShortest || '';

  document.getElementById('resFull').value = p.password || '';
  document.getElementById('resShort').value = p.shortPassword || '';
  document.getElementById('resShortest').value = p.shortestPassword || '';

  document.getElementById('fullLen').textContent = `(${p.password?.length || 0})`;
  document.getElementById('shortLen').textContent = `(${p.shortPassword?.length || 0})`;
  document.getElementById('shortestLen').textContent = `(${p.shortestPassword?.length || 0})`;

  document.getElementById('resultCard').style.display = 'block';
}

async function deleteEntry(id) {
  if (!confirm('Are you sure you want to delete this password?')) return;
  try {
    setSyncState('syncing');
    const res = await fetch(`/api/vault/passwords/${id}`, {
      method: 'DELETE',
      headers: { 'x-vault-key': masterKey }
    });
    if (res.ok) {
      showToast('Password deleted');
      closeEditModal();
      await loadVault();
      setSyncState('synced');
    } else {
      setSyncState('error');
    }
  } catch (e) {
    showToast('Failed to delete', 'error');
    setSyncState('error');
  }
}

// ─── IMPORT / EXPORT ────────────────────────────────────────
function setDuplicateMode(mode) {
  selectedDuplicateMode = mode === 'update' ? 'update' : 'skip';
  document.getElementById('dupSkipBtn')?.classList.toggle('active', selectedDuplicateMode === 'skip');
  document.getElementById('dupUpdateBtn')?.classList.toggle('active', selectedDuplicateMode === 'update');
}

function initImportDropzone() {
  const fileInput = document.getElementById('importFile');
  const dropzone = document.getElementById('importDropzone');
  if (!fileInput || !dropzone) return;

  fileInput.addEventListener('change', () => {
    handleImportFileSelected(fileInput.files?.[0] || null);
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0] || null;
    if (file) handleImportFileSelected(file);
  });
}

function setImportPreview(text, tone = 'info') {
  const pill = document.getElementById('importPreviewPill');
  if (!pill) return;
  if (!text) {
    pill.style.display = 'none';
    pill.textContent = '';
    pill.className = 'import-preview-pill';
    return;
  }
  pill.style.display = 'block';
  pill.textContent = text;
  pill.className = `import-preview-pill ${tone}`;
}

function handleImportFileSelected(file) {
  selectedImportFile = file;
  const label = document.getElementById('fileLabel');
  const importBtn = document.getElementById('importBtn');
  const oldKeyGroup = document.getElementById('oldKeyGroup');
  const summaryBox = document.getElementById('importSummaryBox');
  if (summaryBox) summaryBox.style.display = 'none';

  if (!file) {
    if (label) label.textContent = 'Click or drop a .json or .csv file';
    if (importBtn) importBtn.disabled = true;
    if (oldKeyGroup) oldKeyGroup.style.display = 'none';
    setImportPreview('');
    return;
  }

  if (label) label.textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
  if (importBtn) importBtn.disabled = false;
  importNeedsEncryptionKey = false;

  const reader = new FileReader();
  reader.onload = () => {
    const content = String(reader.result || '');
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.csv')) {
      const lineCount = content.split(/\r?\n/).filter(l => l.trim()).length;
      const rowCount = Math.max(0, lineCount - 1);
      if (oldKeyGroup) oldKeyGroup.style.display = 'none';
      setImportPreview(`Detected CSV file (${rowCount} entries) — ready to import directly.`, 'info');
      return;
    }

    try {
      const parsed = JSON.parse(content);
      const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.passwords) ? parsed.passwords : (Array.isArray(parsed?.items) ? parsed.items : null));
      if (!list) {
        setImportPreview('Unsupported JSON layout (expected { passwords: [...] } or an array).', 'error');
        if (importBtn) importBtn.disabled = true;
        return;
      }

      const explicitPlain = parsed?.encrypted === false || parsed?.version === '2.0' || Array.isArray(parsed) || Array.isArray(parsed?.items);
      const explicitEncrypted = parsed?.encrypted === true ||
        (!explicitPlain && list.some(it => typeof it?.password === 'string' && it.password.length >= 36 && /^[A-Za-z0-9+/]+={0,2}$/.test(it.password)));

      importNeedsEncryptionKey = !!explicitEncrypted;
      if (oldKeyGroup) oldKeyGroup.style.display = explicitEncrypted ? 'block' : 'none';
      setImportPreview(
        explicitEncrypted
          ? `Detected Encrypted JSON (${list.length} entries) — will try current key or Backup Master Password.`
          : `Detected Plaintext JSON (${list.length} entries) — ready to import directly.`,
        explicitEncrypted ? 'warn' : 'info'
      );
    } catch {
      setImportPreview('Invalid JSON file. Please pick a valid .json or .csv export.', 'error');
      if (importBtn) importBtn.disabled = true;
    }
  };
  reader.readAsText(file);
}

async function exportVault(format = 'json') {
  try {
    setSyncState('syncing');
    const res = await fetch(`/api/vault/export?format=${encodeURIComponent(format)}`, {
      headers: { 'x-vault-key': masterKey }
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Export failed');
    }

    const dateStamp = new Date().toISOString().split('T')[0];
    let blob;
    let filename;

    if (format === 'csv') {
      const csvText = await res.text();
      blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      filename = `kaizen-vault-${dateStamp}.csv`;
    } else {
      const data = await res.json();
      blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      filename = format === 'encrypted'
        ? `kaizen-vault-encrypted-${dateStamp}.json`
        : `kaizen-vault-${dateStamp}.json`;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setSyncState('synced');
    showToast(`Exported ${filename}`);
  } catch (e) {
    setSyncState('error');
    showToast(e.message || 'Export failed', 'error');
  }
}

async function importVault() {
  const file = selectedImportFile || document.getElementById('importFile')?.files?.[0];
  const oldKeyInput = document.getElementById('oldMasterKey');
  const oldKeyGroup = document.getElementById('oldKeyGroup');
  const btn = document.getElementById('importBtn');
  const summaryBox = document.getElementById('importSummaryBox');

  if (!file) {
    showToast('Please select a .json or .csv file', 'error');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Importing...';
  setSyncState('syncing');

  const formData = new FormData();
  formData.append('file', file);
  formData.append('oldMasterPassword', oldKeyInput?.value || '');
  formData.append('newMasterPassword', masterKey);
  formData.append('duplicateMode', selectedDuplicateMode);

  try {
    const res = await fetch('/api/vault/import', {
      method: 'POST',
      headers: { 'x-vault-key': masterKey },
      body: formData
    });

    const data = await res.json();
    if (res.ok) {
      const msg = `Imported ${data.importedCount}, updated ${data.updatedCount || 0}, skipped ${data.skippedCount || 0} (of ${data.totalProcessed}).`;
      showToast(msg);
      if (summaryBox) {
        summaryBox.textContent = msg;
        summaryBox.style.display = 'block';
      }
      if (oldKeyInput) oldKeyInput.value = '';
      await loadVault();
      setSyncState('synced');
    } else {
      if (data.needsOldKey && oldKeyGroup) {
        oldKeyGroup.style.display = 'block';
        setImportPreview(data.error, 'warn');
      }
      showToast(data.error || 'Import failed', 'error');
      setSyncState('error');
    }
  } catch (e) {
    showToast('Network error during import', 'error');
    setSyncState('error');
  }

  btn.disabled = false;
  btn.innerHTML = '<i class="fas fa-file-import"></i> Import Passwords';
}
