import { CATEGORIES, DEFAULT_SETTINGS, MIME_TO_EXTENSION, STORAGE_KEYS } from '../shared/constants.js';
import {
  computeCategoryCounts,
  filterMediaItems,
  mergeAndDeduplicate,
  sortMediaItems
} from '../shared/media-model.js';
import {
  buildDownloadFilename,
  extractFilename,
  formatBytes,
  formatDimensions,
  formatDuration,
  inferMediaInfo,
  sanitizeFilename
} from '../shared/url-utils.js';

const RENDER_CHUNK_SIZE = 60;

const state = {
  tabId: null,
  tabUrl: '',
  tabTitle: '',
  isFullTabMode: false,
  broadHostAccess: false,
  settings: { ...DEFAULT_SETTINGS },
  rawScanResult: null,
  items: [],
  filteredItems: [],
  renderedCount: 0,
  selectedIds: new Set(),
  inspectedItemId: null,
  filters: {
    category: CATEGORIES.ALL,
    search: '',
    format: 'all',
    source: 'all',
    minDimension: 'all',
    minSizeBytes: 0,
    hideTinyIcons: false
  },
  sortBy: 'order',
  downloadJobs: [],
  pollTimer: null
};

const els = {
  scopeBadge: document.getElementById('scopeBadge'),
  frameBadge: document.getElementById('frameBadge'),
  pageOriginText: document.getElementById('pageOriginText'),
  rescanBtn: document.getElementById('rescanBtn'),
  downloadsBtn: document.getElementById('downloadsBtn'),
  downloadsCountBadge: document.getElementById('downloadsCountBadge'),
  expandTabBtn: document.getElementById('expandTabBtn'),
  settingsBtn: document.getElementById('settingsBtn'),

  infoBanner: document.getElementById('infoBanner'),
  infoBannerText: document.getElementById('infoBannerText'),
  grantAccessBannerBtn: document.getElementById('grantAccessBannerBtn'),
  dismissBannerBtn: document.getElementById('dismissBannerBtn'),

  tabButtons: Array.from(document.querySelectorAll('.tab-btn')),
  gifQuickBtn: document.getElementById('gifQuickBtn'),
  dedupToggleBtn: document.getElementById('dedupToggleBtn'),
  searchInput: document.getElementById('searchInput'),
  formatFilter: document.getElementById('formatFilter'),
  sourceFilter: document.getElementById('sourceFilter'),
  sizeFilter: document.getElementById('sizeFilter'),
  sortSelect: document.getElementById('sortSelect'),

  selectAllBtn: document.getElementById('selectAllBtn'),
  deselectAllBtn: document.getElementById('deselectAllBtn'),
  invertSelectionBtn: document.getElementById('invertSelectionBtn'),
  resultsSummary: document.getElementById('resultsSummary'),
  copySelectedBtn: document.getElementById('copySelectedBtn'),
  copySelCount: document.getElementById('copySelCount'),
  downloadSelectedBtn: document.getElementById('downloadSelectedBtn'),
  dlSelCount: document.getElementById('dlSelCount'),

  galleryContainer: document.getElementById('galleryContainer'),
  loadingState: document.getElementById('loadingState'),
  emptyState: document.getElementById('emptyState'),
  emptyTitle: document.getElementById('emptyTitle'),
  emptyMessage: document.getElementById('emptyMessage'),
  emptyResetBtn: document.getElementById('emptyResetBtn'),
  emptyRescanBtn: document.getElementById('emptyRescanBtn'),
  mediaGrid: document.getElementById('mediaGrid'),
  loadMoreWrap: document.getElementById('loadMoreWrap'),
  loadMoreBtn: document.getElementById('loadMoreBtn'),

  inspectorDrawer: document.getElementById('inspectorDrawer'),
  inspectorContent: document.getElementById('inspectorContent'),
  closeInspectorBtn: document.getElementById('closeInspectorBtn'),

  downloadsDrawer: document.getElementById('downloadsDrawer'),
  downloadsSubtitle: document.getElementById('downloadsSubtitle'),
  downloadsList: document.getElementById('downloadsList'),
  clearFinishedBtn: document.getElementById('clearFinishedBtn'),
  closeDownloadsBtn: document.getElementById('closeDownloadsBtn'),

  settingsDrawer: document.getElementById('settingsDrawer'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  settingSubfolder: document.getElementById('settingSubfolder'),
  settingGroupByDomain: document.getElementById('settingGroupByDomain'),
  settingConflictAction: document.getElementById('settingConflictAction'),
  settingConcurrency: document.getElementById('settingConcurrency'),
  settingAutoProbe: document.getElementById('settingAutoProbe'),
  settingAutoManifest: document.getElementById('settingAutoManifest'),
  settingIncludeData: document.getElementById('settingIncludeData'),
  settingIncludeBlob: document.getElementById('settingIncludeBlob'),
  settingHideTiny: document.getElementById('settingHideTiny'),
  permStatusLabel: document.getElementById('permStatusLabel'),
  permStatusSub: document.getElementById('permStatusSub'),
  togglePermissionBtn: document.getElementById('togglePermissionBtn'),

  toast: document.getElementById('toast')
};

let toastTimer = null;

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2400);
}

async function sendMessage(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (err) {
    return { ok: false, error: err?.message || 'Extension background worker unreachable' };
  }
}

function isSafePreviewUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  return (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('file://')
  );
}

function getPageHost() {
  try {
    return new URL(state.tabUrl).hostname;
  } catch {
    return '';
  }
}

async function copyText(text, label = 'URL copied') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    showToast('Clipboard permission denied');
  }
}

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createSvgIcon(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('aria-hidden', 'true');

  if (type === 'video') {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '5');
    rect.setAttribute('width', '15');
    rect.setAttribute('height', '14');
    rect.setAttribute('rx', '2');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', '17 9 22 6 22 18 17 15 17 9');
    svg.append(rect, poly);
  } else if (type === 'audio') {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M9 18V5l12-2v13');
    const c1 = document.createElementNS(ns, 'circle');
    c1.setAttribute('cx', '6');
    c1.setAttribute('cy', '18');
    c1.setAttribute('r', '3');
    const c2 = document.createElementNS(ns, 'circle');
    c2.setAttribute('cx', '18');
    c2.setAttribute('cy', '16');
    c2.setAttribute('r', '3');
    svg.append(path, c1, c2);
  } else if (type === 'manifest') {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4 6h16M4 12h16M4 18h10');
    svg.append(path);
  } else {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '18');
    rect.setAttribute('rx', '2');
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '8.5');
    c.setAttribute('cy', '8.5');
    c.setAttribute('r', '1.5');
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', '21 15 16 10 5 21');
    svg.append(rect, c, poly);
  }
  return svg;
}

function buildFallbackNode(label, iconType) {
  const wrap = createEl('div', 'card-fallback');
  wrap.appendChild(createSvgIcon(iconType));
  wrap.appendChild(createEl('span', 'card-fallback-label', label));
  return wrap;
}

function updatePermissionUi() {
  if (state.broadHostAccess) {
    els.scopeBadge.textContent = 'Full Access';
    els.scopeBadge.classList.add('extended');
    els.permStatusLabel.textContent = 'Extended (<all_urls>)';
    els.permStatusSub.textContent = 'Cross-origin frames, HEAD probes, and external manifests enabled';
    els.togglePermissionBtn.textContent = 'Revoke Access';
    els.togglePermissionBtn.className = 'btn btn-danger-soft btn-sm';
  } else {
    els.scopeBadge.textContent = 'Active Tab';
    els.scopeBadge.classList.remove('extended');
    els.permStatusLabel.textContent = 'Minimal (Active Tab)';
    els.permStatusSub.textContent = 'Cross-origin frames & non-CORS headers restricted';
    els.togglePermissionBtn.textContent = 'Grant Full Access';
    els.togglePermissionBtn.className = 'btn btn-primary btn-sm';
  }
}

async function requestExtendedHostPermission() {
  try {
    const granted = await chrome.permissions.request({ origins: ['<all_urls>'] });
    state.broadHostAccess = granted;
    updatePermissionUi();
    if (granted) {
      showToast('Extended host access granted');
      await runScan();
    } else {
      showToast('Extended host access declined');
    }
  } catch (err) {
    showToast(err?.message || 'Permission request could not be completed');
  }
}

function populateSettingsForm() {
  const s = state.settings;
  els.settingSubfolder.value = s.saveSubfolder || '';
  els.settingGroupByDomain.checked = Boolean(s.groupByDomain);
  els.settingConflictAction.value = s.conflictAction || 'uniquify';
  els.settingConcurrency.value = String(s.maxConcurrentDownloads || 3);
  els.settingAutoProbe.checked = Boolean(s.autoProbeHeaders);
  els.settingAutoManifest.checked = Boolean(s.autoParseManifests);
  els.settingIncludeData.checked = Boolean(s.includeDataUris);
  els.settingIncludeBlob.checked = Boolean(s.includeBlobUris);
  els.settingHideTiny.checked = Boolean(s.hideTinyIcons);
  els.dedupToggleBtn.classList.toggle('active', Boolean(s.deduplicateExact));
  els.dedupToggleBtn.setAttribute('aria-pressed', String(Boolean(s.deduplicateExact)));
}

async function persistSettingsChange(partial) {
  const resp = await sendMessage({ type: 'SAVE_SETTINGS', settings: partial });
  if (resp?.ok) {
    state.settings = resp.settings;
    state.filters.hideTinyIcons = Boolean(state.settings.hideTinyIcons);
    if (state.rawScanResult) {
      rebuildMediaModel();
    }
  }
}

function setLoading(isLoading) {
  els.loadingState.classList.toggle('hidden', !isLoading);
  if (isLoading) {
    els.emptyState.classList.add('hidden');
    els.mediaGrid.classList.add('hidden');
    els.loadMoreWrap.classList.add('hidden');
  }
}

function showEmptyState(title, message, showReset = false) {
  els.mediaGrid.classList.add('hidden');
  els.loadMoreWrap.classList.add('hidden');
  els.loadingState.classList.add('hidden');
  els.emptyState.classList.remove('hidden');
  els.emptyTitle.textContent = title;
  els.emptyMessage.textContent = message;
  els.emptyResetBtn.classList.toggle('hidden', !showReset);
}

function rebuildMediaModel() {
  if (!state.rawScanResult?.ok) return;
  const preservedIds = new Set(state.selectedIds);
  state.items = mergeAndDeduplicate(state.rawScanResult.rawItems, {
    deduplicateExact: state.settings.deduplicateExact,
    includeDataUris: state.settings.includeDataUris,
    includeBlobUris: state.settings.includeBlobUris
  });

  // Preserve selection by URL/id across deduplication toggles or rescans
  const validIds = new Set(state.items.map((it) => it.id));
  state.selectedIds = new Set(Array.from(preservedIds).filter((id) => validIds.has(id)));
  if (state.inspectedItemId && !validIds.has(state.inspectedItemId)) {
    closeInspector();
  }

  applyFiltersAndRender();
}

function applyFiltersAndRender() {
  const counts = computeCategoryCounts(state.items, state.filters);
  for (const btn of els.tabButtons) {
    const cat = btn.dataset.category;
    const badge = btn.querySelector('.tab-count');
    if (badge) badge.textContent = String(counts[cat] ?? 0);
    const active = state.filters.category === cat;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const filtered = filterMediaItems(state.items, state.filters);
  state.filteredItems = sortMediaItems(filtered, state.sortBy);
  state.renderedCount = 0;
  els.mediaGrid.innerHTML = '';

  updateBatchBar();

  if (state.items.length === 0) {
    showEmptyState(
      'No accessible media found',
      'This page has no accessible image, video, audio, or manifest resources yet. Try scrolling or starting playback, then click Rescan.',
      false
    );
    return;
  }

  if (state.filteredItems.length === 0) {
    if (state.filters.category !== CATEGORIES.ALL && counts.all > 0) {
      const catNames = { image: 'images', video: 'videos', audio: 'audio files', other: 'other items' };
      showEmptyState(
        `No ${catNames[state.filters.category] || 'items'} on this page`,
        `${counts.all} item${counts.all === 1 ? '' : 's'} available in other tabs.`,
        true
      );
      els.emptyResetBtn.textContent = `Show All (${counts.all})`;
    } else {
      showEmptyState(
        'No matching media',
        'Current search or filter criteria excluded all detected items.',
        true
      );
      els.emptyResetBtn.textContent = 'Reset Filters';
    }
    return;
  }

  els.emptyState.classList.add('hidden');
  els.mediaGrid.classList.remove('hidden');
  renderMoreCards();
}

function updateBatchBar() {
  const total = state.items.length;
  const shown = state.filteredItems.length;
  const selCount = state.selectedIds.size;

  els.resultsSummary.textContent = shown === total
    ? `${total} item${total === 1 ? '' : 's'}`
    : `${shown} of ${total} items`;

  els.deselectAllBtn.classList.toggle('hidden', selCount === 0);
  els.copySelectedBtn.classList.toggle('hidden', selCount === 0);
  els.downloadSelectedBtn.classList.toggle('hidden', selCount === 0);
  els.copySelCount.textContent = String(selCount);
  els.dlSelCount.textContent = String(selCount);
}

function createMediaCard(item) {
  const card = createEl('article', 'media-card');
  card.dataset.id = item.id;
  if (state.selectedIds.has(item.id)) card.classList.add('selected');
  if (state.inspectedItemId === item.id) card.classList.add('inspected');

  const preview = createEl('div', 'card-preview');
  if (item.category !== CATEGORIES.IMAGE) {
    preview.classList.add('non-checker');
  }
  preview.setAttribute('role', 'button');
  preview.setAttribute('tabindex', '0');
  preview.setAttribute('aria-label', `Inspect ${item.filename}`);

  // Checkbox
  const checkWrap = createEl('div', 'card-check-wrap');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'card-checkbox';
  checkbox.checked = state.selectedIds.has(item.id);
  checkbox.setAttribute('aria-label', `Select ${item.filename}`);
  checkbox.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSelection(item.id, checkbox.checked, card);
  });
  checkWrap.appendChild(checkbox);
  preview.appendChild(checkWrap);

  // Badges
  const badgeRow = createEl('div', 'card-badges-top');
  if (item.occurrenceCount > 1) {
    badgeRow.appendChild(createEl('span', 'occ-pill', `×${item.occurrenceCount}`));
  }
  const fmtLabel = item.isMseLikely ? 'MSE BLOB' : item.formatLabel;
  const fmtPill = createEl('span', 'format-pill', fmtLabel);
  if (item.isGif) fmtPill.classList.add('gif');
  else if (item.category === CATEGORIES.VIDEO) fmtPill.classList.add('video');
  else if (item.category === CATEGORIES.AUDIO) fmtPill.classList.add('audio');
  else if (item.isManifest) fmtPill.classList.add('manifest');
  badgeRow.appendChild(fmtPill);
  preview.appendChild(badgeRow);

  // Thumbnail or fallback icon
  const previewSrc = item.category === CATEGORIES.IMAGE
    ? item.url
    : (item.posterUrl || '');

  if (previewSrc && isSafePreviewUrl(previewSrc)) {
    const img = document.createElement('img');
    img.className = 'card-thumb';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = item.alt || item.filename;
    img.src = previewSrc;
    img.addEventListener('load', () => {
      if (item.category === CATEGORIES.IMAGE && !item.width && img.naturalWidth > 0) {
        item.width = img.naturalWidth;
        item.height = img.naturalHeight;
        const dimEl = card.querySelector('.card-dim');
        if (dimEl) dimEl.textContent = formatDimensions(item.width, item.height);
      }
    });
    img.addEventListener('error', () => {
      img.remove();
      preview.appendChild(
        buildFallbackNode(
          item.formatLabel,
          item.category === CATEGORIES.VIDEO ? 'video' : 'image'
        )
      );
    });
    preview.appendChild(img);
  } else {
    const iconType = item.category === CATEGORIES.VIDEO
      ? 'video'
      : item.category === CATEGORIES.AUDIO
        ? 'audio'
        : item.isManifest
          ? 'manifest'
          : 'image';
    preview.appendChild(buildFallbackNode(item.formatLabel, iconType));
  }

  preview.addEventListener('click', () => openInspector(item.id));
  preview.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openInspector(item.id);
    }
  });

  // Body & actions
  const body = createEl('div', 'card-body');
  const title = createEl('div', 'card-filename', item.filename);
  title.title = item.url;

  const metaRow = createEl('div', 'card-meta-row');
  const dimText = item.category === CATEGORIES.AUDIO && item.duration
    ? formatDuration(item.duration)
    : formatDimensions(item.width, item.height);
  const dimEl = createEl('span', 'card-dim', dimText);
  const sizeEl = createEl('span', 'card-size', formatBytes(item.sizeBytes));
  metaRow.append(dimEl, sizeEl);

  const actions = createEl('div', 'card-actions');
  const inspectBtn = createEl('button', 'btn btn-secondary', 'Inspect');
  inspectBtn.type = 'button';
  inspectBtn.addEventListener('click', () => openInspector(item.id));

  const copyBtn = createEl('button', 'btn btn-secondary', 'Copy');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => copyText(item.url, 'URL copied'));

  const dlBtn = createEl(
    'button',
    item.isMseLikely ? 'btn btn-secondary' : 'btn btn-primary',
    item.isManifest ? 'Stream' : item.isMseLikely ? 'MSE Info' : 'Save'
  );
  dlBtn.type = 'button';
  dlBtn.disabled = item.isRestrictedIframe;
  if (item.isRestrictedIframe) {
    dlBtn.title = 'Restricted cross-origin iframe reference';
  } else if (item.isMseLikely) {
    dlBtn.title = 'MediaSource (MSE) stream — browsers cannot export MSE blobs directly; inspect Other/Network for stream URLs';
  }
  dlBtn.addEventListener('click', () => {
    if (item.isManifest || item.isMseLikely) {
      const manifests = state.items.filter((it) => it.isManifest || it.sourceGroupsList?.includes('network'));
      if (item.isMseLikely && manifests.length > 0) {
        showToast('MSE blob cannot save directly — inspect detected stream URL instead');
        openInspector(manifests[0].id);
      } else {
        openInspector(item.id);
      }
    } else {
      startDownloadsForItems([item]);
    }
  });

  actions.append(inspectBtn, copyBtn, dlBtn);
  body.append(title, metaRow, actions);
  card.append(preview, body);
  return card;
}

function renderMoreCards() {
  const nextEnd = Math.min(state.renderedCount + RENDER_CHUNK_SIZE, state.filteredItems.length);
  const frag = document.createDocumentFragment();
  for (let i = state.renderedCount; i < nextEnd; i++) {
    frag.appendChild(createMediaCard(state.filteredItems[i]));
  }
  els.mediaGrid.appendChild(frag);
  state.renderedCount = nextEnd;

  const remaining = state.filteredItems.length - state.renderedCount;
  els.loadMoreWrap.classList.toggle('hidden', remaining <= 0);
  if (remaining > 0) {
    els.loadMoreBtn.textContent = `Show ${Math.min(RENDER_CHUNK_SIZE, remaining)} more (${remaining} remaining)`;
  }
}

function toggleSelection(itemId, isSelected, cardNode) {
  if (isSelected) state.selectedIds.add(itemId);
  else state.selectedIds.delete(itemId);

  const card = cardNode || els.mediaGrid.querySelector(`.media-card[data-id="${CSS.escape(itemId)}"]`);
  if (card) {
    card.classList.toggle('selected', isSelected);
    const cb = card.querySelector('.card-checkbox');
    if (cb) cb.checked = isSelected;
  }
  updateBatchBar();
}

function openInspector(itemId) {
  const item = state.items.find((it) => it.id === itemId);
  if (!item) return;

  state.inspectedItemId = itemId;
  for (const card of els.mediaGrid.querySelectorAll('.media-card.inspected')) {
    card.classList.remove('inspected');
  }
  const activeCard = els.mediaGrid.querySelector(`.media-card[data-id="${CSS.escape(itemId)}"]`);
  if (activeCard) activeCard.classList.add('inspected');

  els.inspectorDrawer.classList.remove('hidden');
  renderInspectorContent(item);

  // Trigger on-demand metadata enrichment if needed
  if (item.url.startsWith('http') && item.headerProbeStatus === 'idle' && state.settings.autoProbeHeaders) {
    probeSingleInspectorItem(item);
  }
  if (item.isManifest && !item.manifestData && state.settings.autoParseManifests) {
    parseManifestForItem(item);
  }
}

function closeInspector() {
  state.inspectedItemId = null;
  els.inspectorDrawer.classList.add('hidden');
  for (const card of els.mediaGrid.querySelectorAll('.media-card.inspected')) {
    card.classList.remove('inspected');
  }
}

function renderInspectorContent(item) {
  const container = els.inspectorContent;
  container.innerHTML = '';

  // 1. Live Media Stage
  const stage = createEl('div', 'inspector-stage');
  if (item.category === CATEGORIES.IMAGE && isSafePreviewUrl(item.url)) {
    const img = document.createElement('img');
    img.src = item.url;
    img.alt = item.alt || item.filename;
    img.addEventListener('error', () => {
      img.remove();
      stage.appendChild(buildFallbackNode('Image preview blocked by host/CORS', 'image'));
    });
    stage.appendChild(img);
  } else if (item.category === CATEGORIES.VIDEO && isSafePreviewUrl(item.url) && !item.isMseLikely) {
    const video = document.createElement('video');
    video.controls = true;
    video.preload = 'metadata';
    if (item.posterUrl && isSafePreviewUrl(item.posterUrl)) video.poster = item.posterUrl;
    video.src = item.url;
    video.addEventListener('loadedmetadata', () => {
      let updated = false;
      if (video.videoWidth > 0 && !item.width) {
        item.width = video.videoWidth;
        item.height = video.videoHeight;
        updated = true;
      }
      if (Number.isFinite(video.duration) && video.duration > 0 && !item.duration) {
        item.duration = video.duration;
        updated = true;
      }
      if (updated) {
        const dimEl = els.mediaGrid.querySelector(`.media-card[data-id="${CSS.escape(item.id)}"] .card-dim`);
        if (dimEl) dimEl.textContent = formatDimensions(item.width, item.height);
        const natEl = container.querySelector('[data-prop="Natural Size"]');
        if (natEl) natEl.textContent = formatDimensions(item.width, item.height);
        const durEl = container.querySelector('[data-prop="Duration"]');
        if (durEl) durEl.textContent = formatDuration(item.duration);
      }
    });
    video.addEventListener('error', () => {
      video.remove();
      stage.appendChild(buildFallbackNode('Video preview unavailable in extension context', 'video'));
    });
    stage.appendChild(video);
  } else if (item.category === CATEGORIES.AUDIO && isSafePreviewUrl(item.url)) {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = item.url;
    stage.appendChild(audio);
  } else {
    stage.appendChild(buildFallbackNode(
      item.isMseLikely ? 'MediaSource (MSE) Stream' : item.formatLabel,
      item.isManifest ? 'manifest' : item.category === CATEGORIES.VIDEO ? 'video' : 'image'
    ));
  }
  container.appendChild(stage);

  // 2. Rename & Primary Actions
  const renameRow = createEl('div', 'rename-row');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'text-input';
  nameInput.value = item.filename;
  nameInput.setAttribute('aria-label', 'Download filename');

  const dlBtn = createEl('button', 'btn btn-primary btn-sm', 'Download');
  dlBtn.type = 'button';
  dlBtn.disabled = item.isRestrictedIframe;
  dlBtn.addEventListener('click', () => {
    const customName = sanitizeFilename(nameInput.value.trim(), item.filename);
    startDownloadsForItems([{ ...item, customFilename: customName }]);
  });
  renameRow.append(nameInput, dlBtn);
  container.appendChild(renameRow);

  const actionRow = createEl('div', 'inspector-action-row');
  const copyBtn = createEl('button', 'btn btn-secondary btn-xs', 'Copy URL');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => copyText(item.url, 'URL copied'));
  actionRow.appendChild(copyBtn);

  if (item.url.startsWith('http://') || item.url.startsWith('https://')) {
    const openBtn = createEl('button', 'btn btn-secondary btn-xs', 'Open Tab');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => chrome.tabs.create({ url: item.url }));
    actionRow.appendChild(openBtn);

    const probeBtn = createEl(
      'button',
      'btn btn-secondary btn-xs',
      item.headerProbeStatus === 'loading' ? 'Probing…' : 'Probe Headers'
    );
    probeBtn.type = 'button';
    probeBtn.disabled = item.headerProbeStatus === 'loading';
    probeBtn.addEventListener('click', () => probeSingleInspectorItem(item));
    actionRow.appendChild(probeBtn);
  }

  if (item.isManifest) {
    const parseBtn = createEl('button', 'btn btn-secondary btn-xs', 'Parse Manifest');
    parseBtn.type = 'button';
    parseBtn.addEventListener('click', () => parseManifestForItem(item));
    actionRow.appendChild(parseBtn);

    if (item.formatLabel === 'HLS' || /\.m3u8(\?|$)/i.test(item.url)) {
      const streamDlBtn = createEl('button', 'btn btn-primary btn-xs', 'Download Stream');
      streamDlBtn.type = 'button';
      streamDlBtn.addEventListener('click', () => {
        const customName = sanitizeFilename(nameInput.value.trim(), item.filename);
        downloadHlsStream(item.url, customName, item, streamDlBtn);
      });
      actionRow.appendChild(streamDlBtn);
    }
  }
  container.appendChild(actionRow);

  // 3. URL Box
  container.appendChild(createEl('div', 'url-box', item.url));

  // 4. Properties Grid
  const propsSec = createEl('div', 'inspector-section');
  propsSec.appendChild(createEl('h3', 'inspector-section-title', 'Resource Details'));
  const grid = createEl('div', 'props-grid');

  const sizeLabel = item.sizeBytes
    ? `${formatBytes(item.sizeBytes)} (${item.sizeSource})`
    : 'Unknown / Restricted';

  const propEntries = [
    ['Category', `${item.category.toUpperCase()}${item.isGif ? ' (GIF)' : ''}`],
    ['MIME / Format', item.mimeType || item.formatLabel],
    ['File Size', sizeLabel],
    ['Natural Size', formatDimensions(item.width, item.height)],
    ['Rendered Size', formatDimensions(item.renderedWidth, item.renderedHeight)],
    ['Duration', formatDuration(item.duration)],
    ['Frame Context', item.isIframe ? 'Embedded Iframe' : 'Top Document'],
    ['Occurrences', String(item.occurrenceCount)]
  ];

  for (const [k, v] of propEntries) {
    const card = createEl('div', 'prop-card');
    const valNode = createEl('div', 'prop-val', v);
    valNode.dataset.prop = k;
    card.append(createEl('div', 'prop-label', k), valNode);
    grid.appendChild(card);
  }
  propsSec.appendChild(grid);

  if (item.alt || item.title) {
    const altCard = createEl('div', 'prop-card');
    altCard.append(
      createEl('div', 'prop-label', 'Alt / Title'),
      createEl('div', 'prop-val', item.alt || item.title)
    );
    propsSec.appendChild(altCard);
  }

  if (item.isBlob) {
    const note = createEl(
      'div',
      'provenance-item',
      item.isMseLikely
        ? 'Note: MediaSource (MSE) blob URLs represent chunked in-memory playback buffers and cannot be downloaded directly as a single file.'
        : 'Note: Same-origin blob URLs are resolved in the page frame during download.'
    );
    propsSec.appendChild(note);
  }
  container.appendChild(propsSec);

  // 5. HTTP Headers section (if probed)
  if (item.httpHeaders) {
    const hdrSec = createEl('div', 'inspector-section');
    hdrSec.appendChild(createEl('h3', 'inspector-section-title', 'HTTP Metadata'));
    if (item.httpHeaders.corsBlocked || !item.httpHeaders.ok) {
      hdrSec.appendChild(createEl(
        'div',
        'provenance-item',
        item.httpHeaders.error || 'HEAD request blocked by CORS or server policy. Grant Extended Access in Settings for CORS-free inspection.'
      ));
    } else {
      const hGrid = createEl('div', 'props-grid');
      const hProps = [
        ['Status', String(item.httpHeaders.status || '200')],
        ['Content-Type', item.httpHeaders.contentType || '—'],
        ['Content-Length', formatBytes(item.httpHeaders.contentLength)],
        ['Accept-Ranges', item.httpHeaders.acceptRanges || '—']
      ];
      for (const [k, v] of hProps) {
        const c = createEl('div', 'prop-card');
        c.append(createEl('div', 'prop-label', k), createEl('div', 'prop-val', v));
        hGrid.appendChild(c);
      }
      hdrSec.appendChild(hGrid);
    }
    container.appendChild(hdrSec);
  }

  // 6. Manifest Variants (HLS / DASH)
  if (item.manifestData) {
    const manSec = createEl('div', 'inspector-section');
    const md = item.manifestData;
    const statusText = md.ok && md.manifest
      ? `${md.manifest.protocol} (${md.manifest.playlistType})`
      : 'Manifest Inspection';
    manSec.appendChild(createEl('h3', 'inspector-section-title', statusText));

    if (!md.ok || !md.manifest) {
      manSec.appendChild(createEl('div', 'provenance-item', md.error || 'Could not parse manifest.'));
    } else {
      const m = md.manifest;
      const summary = [
        m.variantCount ? `${m.variantCount} variants` : null,
        m.segmentCount ? `${m.segmentCount} segments` : null,
        m.totalDuration ? `Duration: ${formatDuration(m.totalDuration)}` : null,
        m.hasEncryption ? `Protected / Encrypted` : 'Unencrypted'
      ].filter(Boolean).join(' · ');
      manSec.appendChild(createEl('div', 'provenance-item', summary));

      if (m.variants && m.variants.length) {
        const vList = createEl('div', 'variant-list');
        for (const v of m.variants.slice(0, 15)) {
          const vCard = createEl('div', 'variant-item');
          const vTop = createEl('div', 'variant-top');
          const labelParts = [
            v.width && v.height ? `${v.width}×${v.height}` : (v.type || 'Stream'),
            v.bandwidth ? `${Math.round(v.bandwidth / 1000)} kbps` : '',
            v.codecs ? v.codecs : ''
          ].filter(Boolean);
          vTop.appendChild(createEl('strong', '', labelParts.join(' · ')));

          if (v.url) {
            const vBtns = createEl('div', 'variant-actions');
            const cBtn = createEl('button', 'btn btn-secondary btn-xs', 'Copy');
            cBtn.type = 'button';
            cBtn.addEventListener('click', () => copyText(v.url, 'Variant URL copied'));
            vBtns.appendChild(cBtn);

            const isHlsVar = /\.m3u8(\?|$)/i.test(v.url);
            const isProgressiveVar = /\.(mp4|m4v|webm|mov|m4a|mp3|aac|ts|m4s)(\?|$)/i.test(v.url) || v.mimeType?.startsWith('video/') || v.mimeType?.startsWith('audio/');
            if (isHlsVar) {
              const dBtn = createEl('button', 'btn btn-primary btn-xs', 'Download');
              dBtn.type = 'button';
              const resTag = v.width && v.height ? `_${v.width}x${v.height}` : '';
              const baseStem = item.filename.replace(/\.[^.]+$/, '');
              dBtn.addEventListener('click', () => downloadHlsStream(v.url, `${baseStem}${resTag}`, item, dBtn));
              vBtns.appendChild(dBtn);
            } else if (isProgressiveVar) {
              const dBtn = createEl('button', 'btn btn-primary btn-xs', 'Download');
              dBtn.type = 'button';
              dBtn.addEventListener('click', () => {
                const ext = v.mimeType && MIME_TO_EXTENSION[v.mimeType.split(';')[0]] ? MIME_TO_EXTENSION[v.mimeType.split(';')[0]] : 'mp4';
                startDownloadsForItems([{
                  id: `${item.id}_var`,
                  url: v.url,
                  filename: extractFilename(v.url, ext),
                  extension: ext,
                  category: 'video',
                  sizeBytes: 0
                }]);
              });
              vBtns.appendChild(dBtn);
            }
            vTop.appendChild(vBtns);
          }
          vCard.appendChild(vTop);
          if (v.url) {
            vCard.appendChild(createEl('div', 'perm-sub', v.url));
          }
          vList.appendChild(vCard);
        }
        manSec.appendChild(vList);
      }
    }
    container.appendChild(manSec);
  }

  // 7. Discovery Provenance
  const provSec = createEl('div', 'inspector-section');
  provSec.appendChild(createEl('h3', 'inspector-section-title', `Discovery Sources (${item.sources.length})`));
  const provList = createEl('div', 'provenance-list');
  for (const src of item.sources) {
    const pItem = createEl('div', 'provenance-item');
    const titleText = src.selector ? `${src.detail} — ${src.selector}` : src.detail;
    pItem.appendChild(createEl('div', '', titleText));
    if (src.frameUrl) {
      pItem.appendChild(createEl('div', 'perm-sub', src.frameUrl));
    }
    provList.appendChild(pItem);
  }
  provSec.appendChild(provList);
  container.appendChild(provSec);
}

function applyHeaderToItem(item, header) {
  if (!header?.ok) return false;
  let updated = false;
  if (header.contentLength && (!item.sizeBytes || item.sizeSource !== 'content-length')) {
    item.sizeBytes = header.contentLength;
    item.sizeSource = 'content-length';
    updated = true;
  }
  if (header.contentType) {
    if (!item.mimeType) item.mimeType = header.contentType;
    const ext = MIME_TO_EXTENSION[header.contentType] || '';
    if (ext && !item.extension) {
      item.extension = ext;
      item.filename = extractFilename(item.url, ext);
      const info = inferMediaInfo({ url: item.url, mimeType: header.contentType });
      item.formatLabel = info.formatLabel;
      if (item.category === CATEGORIES.OTHER && info.category !== CATEGORIES.OTHER) {
        item.category = info.category;
      }
      updated = true;
    }
  }
  return updated;
}

async function probeSingleInspectorItem(item) {
  item.headerProbeStatus = 'loading';
  if (state.inspectedItemId === item.id) renderInspectorContent(item);

  const resp = await sendMessage({ type: 'PROBE_HEADERS', urls: [item.url] });
  const header = resp?.results?.[0];
  item.headerProbeStatus = 'done';
  if (header) {
    item.httpHeaders = header;
    applyHeaderToItem(item, header);
  }

  if (state.inspectedItemId === item.id) {
    renderInspectorContent(item);
  }
  const card = els.mediaGrid.querySelector(`.media-card[data-id="${CSS.escape(item.id)}"]`);
  if (card) {
    const sizeEl = card.querySelector('.card-size');
    if (sizeEl && item.sizeBytes) sizeEl.textContent = formatBytes(item.sizeBytes);
    const nameEl = card.querySelector('.card-filename');
    if (nameEl) nameEl.textContent = item.filename;
  }
}

async function parseManifestForItem(item) {
  const resp = await sendMessage({ type: 'FETCH_MANIFEST', url: item.url, tabId: state.tabId });
  item.manifestData = resp;
  if (state.inspectedItemId === item.id) {
    renderInspectorContent(item);
  }
}

function base64ToUint8Array(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchBinaryChunk(url) {
  // 1. Try direct fetch in popup if CORS/host permission allows (fastest, no base64 IPC)
  try {
    const resp = await fetch(url, { credentials: 'omit' });
    if (resp.ok) {
      return { ok: true, bytes: new Uint8Array(await resp.arrayBuffer()) };
    }
  } catch {
    // Fallback to service worker / page-context fetcher
  }

  const swResp = await sendMessage({ type: 'FETCH_BINARY', url, tabId: state.tabId });
  if (swResp?.ok && swResp.base64) {
    return { ok: true, bytes: base64ToUint8Array(swResp.base64) };
  }
  return { ok: false, error: swResp?.error || 'Could not fetch media segment' };
}

async function downloadHlsStream(manifestUrl, suggestedBaseName, item, triggerBtn) {
  const origText = triggerBtn ? triggerBtn.textContent : '';
  const setStatus = (txt, disabled = true) => {
    if (triggerBtn) {
      triggerBtn.textContent = txt;
      triggerBtn.disabled = disabled;
    }
  };

  try {
    setStatus('Parsing playlist…');
    let parsedRes = await sendMessage({ type: 'FETCH_MANIFEST', url: manifestUrl, tabId: state.tabId });
    if (!parsedRes?.ok || !parsedRes.manifest) {
      showToast(parsedRes?.error || 'Could not load HLS manifest');
      return;
    }

    let manifest = parsedRes.manifest;
    // If master playlist, pick highest-bandwidth stream variant
    if (manifest.isMaster) {
      const firstStream = manifest.variants.find((v) => v.type === 'stream' && v.url);
      if (!firstStream) {
        showToast('No downloadable video variants found in master playlist');
        return;
      }
      setStatus('Loading variant…');
      parsedRes = await sendMessage({ type: 'FETCH_MANIFEST', url: firstStream.url, tabId: state.tabId });
      if (!parsedRes?.ok || !parsedRes.manifest) {
        showToast(parsedRes?.error || 'Could not load variant playlist');
        return;
      }
      manifest = parsedRes.manifest;
    }

    if (manifest.hasEncryption) {
      showToast('Encrypted/DRM HLS stream — MediaScope does not decrypt protected streams');
      return;
    }

    const segs = manifest.segments || [];
    if (!segs.length) {
      showToast('No media segments found in HLS playlist');
      return;
    }

    const parts = [];
    if (manifest.initMapUrl) {
      setStatus('Fetching init segment…');
      const initRes = await fetchBinaryChunk(manifest.initMapUrl);
      if (!initRes.ok) {
        showToast(initRes.error);
        return;
      }
      parts.push(initRes.bytes);
    }

    for (let i = 0; i < segs.length; i++) {
      setStatus(`Segment ${i + 1}/${segs.length}`);
      const segRes = await fetchBinaryChunk(segs[i].url);
      if (!segRes.ok) {
        showToast(`Failed at segment ${i + 1}: ${segRes.error}`);
        return;
      }
      parts.push(segRes.bytes);
    }

    const firstSegUrl = segs[0].url;
    const isAac = /\.aac(\?|$)/i.test(firstSegUrl);
    const isMp3 = /\.mp3(\?|$)/i.test(firstSegUrl);
    const isM4a = /\.m4a(\?|$)/i.test(firstSegUrl);
    const isFmp4 = Boolean(manifest.initMapUrl) || /\.m4s(\?|$)/i.test(firstSegUrl);
    const ext = isAac ? 'aac' : isMp3 ? 'mp3' : isM4a ? 'm4a' : isFmp4 ? 'mp4' : 'ts';
    const mime = isAac
      ? 'audio/aac'
      : isMp3
        ? 'audio/mpeg'
        : isM4a
          ? 'audio/mp4'
          : isFmp4
            ? 'video/mp4'
            : 'video/mp2t';
    const blob = new Blob(parts, { type: mime });
    const cleanStem = (suggestedBaseName || 'stream_video').replace(/\.(m3u8|m3u)$/i, '');
    const targetName = buildDownloadFilename(
      { url: manifestUrl, filename: sanitizeFilename(`${cleanStem}.${ext}`), extension: ext },
      state.settings,
      sanitizeFilename(`${cleanStem}.${ext}`),
      getPageHost()
    );

    const blobUrl = URL.createObjectURL(blob);
    setStatus('Saving file…');
    await chrome.downloads.download({
      url: blobUrl,
      filename: targetName,
      conflictAction: state.settings.conflictAction || 'uniquify',
      saveAs: false
    });
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    showToast(`Saved ${segs.length} segments (${formatBytes(blob.size)})`);
  } catch (err) {
    showToast(err?.message || 'HLS stream download failed');
  } finally {
    setStatus(origText || 'Download', false);
  }
}

async function autoEnrichManifests(items) {
  if (!state.settings.autoParseManifests) return;
  const manifests = items.filter((it) => it.isManifest && !it.manifestData).slice(0, 5);
  for (const m of manifests) {
    await parseManifestForItem(m);
  }
}

async function autoEnrichHeaders(items) {
  if (!state.settings.autoProbeHeaders) return;
  const candidates = items
    .filter((it) => it.url.startsWith('http') && !it.sizeBytes && !it.isRestrictedIframe)
    .slice(0, 18);
  if (!candidates.length) return;

  const resp = await sendMessage({ type: 'PROBE_HEADERS', urls: candidates.map((c) => c.url) });
  if (!resp?.ok || !Array.isArray(resp.results)) return;

  const byUrl = new Map(resp.results.map((r) => [r.url, r]));
  let updatedAny = false;
  for (const item of candidates) {
    const h = byUrl.get(item.url);
    if (!h) continue;
    item.httpHeaders = h;
    item.headerProbeStatus = 'done';
    if (applyHeaderToItem(item, h)) {
      updatedAny = true;
      const card = els.mediaGrid.querySelector(`.media-card[data-id="${CSS.escape(item.id)}"]`);
      if (card) {
        const sizeEl = card.querySelector('.card-size');
        if (sizeEl && item.sizeBytes) sizeEl.textContent = formatBytes(item.sizeBytes);
        const nameEl = card.querySelector('.card-filename');
        if (nameEl) nameEl.textContent = item.filename;
      }
    }
  }

  if (updatedAny && state.inspectedItemId) {
    const cur = state.items.find((i) => i.id === state.inspectedItemId);
    if (cur) renderInspectorContent(cur);
  }
}

async function startDownloadsForItems(items) {
  const nonIframe = items.filter((it) => !it.isRestrictedIframe);
  if (!nonIframe.length) {
    showToast('No downloadable items selected');
    return;
  }

  // Warn immediately if user clicks Save on a single MSE blob while manifests exist on the page
  if (nonIframe.length === 1 && nonIframe[0].isMseLikely) {
    const hlsOrDash = state.items.filter((it) => it.isManifest || it.sourceGroupsList?.includes('network'));
    if (hlsOrDash.length > 0) {
      showToast('MSE blob stream cannot save directly — opening detected stream manifest instead');
      openInspector(hlsOrDash[0].id);
      return;
    }
    showToast('MediaSource (MSE) blob streams cannot be exported directly by Chrome');
    return;
  }

  const valid = nonIframe.filter((it) => !it.isMseLikely);
  const skippedMse = nonIframe.length - valid.length;
  if (!valid.length) {
    showToast(`Skipped ${skippedMse} MSE blob stream(s) — inspect Other/Network tabs for stream URLs`);
    return;
  }

  const prevJobIds = new Set(state.downloadJobs.map((j) => j.jobId));
  const payloadItems = valid.map((it) => ({
    id: it.id,
    url: it.url,
    filename: it.filename,
    customFilename: it.customFilename || '',
    extension: it.extension,
    category: it.category,
    sizeBytes: it.sizeBytes || 0
  }));

  const resp = await sendMessage({
    type: 'START_DOWNLOADS',
    items: payloadItems,
    tabId: state.tabId,
    pageHost: getPageHost()
  });

  if (resp?.ok) {
    state.downloadJobs = resp.state?.jobs || [];
    renderDownloadsDrawer();
    startDownloadPollingIfNeeded();

    const newJobs = state.downloadJobs.filter((j) => !prevJobIds.has(j.jobId));
    const failedJob = newJobs.find((j) => j.status === 'interrupted');
    if (failedJob && newJobs.length === 1) {
      showToast(`Download failed: ${failedJob.error || 'Blocked by site/stream type'}`);
      els.downloadsDrawer.classList.remove('hidden');
      els.downloadsBtn.setAttribute('aria-expanded', 'true');
    } else if (failedJob) {
      showToast(`${newJobs.length - 1} queued, ${newJobs.filter((j) => j.status === 'interrupted').length} failed (see Downloads)`);
    } else {
      showToast(
        valid.length === 1
          ? `Downloading: ${valid[0].customFilename || valid[0].filename}`
          : `Queued ${valid.length} downloads`
      );
    }
  } else {
    showToast(resp?.error || 'Could not queue download');
  }
}

function renderDownloadsDrawer() {
  const jobs = [...state.downloadJobs].reverse();
  const activeCount = jobs.filter((j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'starting').length;

  els.downloadsCountBadge.textContent = String(activeCount || jobs.length);
  els.downloadsCountBadge.classList.toggle('hidden', jobs.length === 0);
  els.downloadsSubtitle.textContent = `${jobs.length} total · ${activeCount} active`;

  els.downloadsList.innerHTML = '';
  if (!jobs.length) {
    els.downloadsList.appendChild(createEl('div', 'provenance-item', 'No downloads queued yet. Click Save on any item or batch-select media.'));
    return;
  }

  for (const job of jobs) {
    const card = createEl('div', 'download-job');
    const top = createEl('div', 'dl-top');
    const nameEl = createEl('div', 'dl-name', job.targetPath);
    nameEl.title = job.targetPath;

    let pct = 0;
    if (job.status === 'complete') pct = 100;
    else if (job.totalBytes > 0 && job.bytesReceived > 0) {
      pct = Math.min(100, Math.round((job.bytesReceived / job.totalBytes) * 100));
    }

    const statusLabel = job.status === 'in_progress' && pct > 0
      ? `${pct}%`
      : job.status.replace('_', ' ');
    const statusEl = createEl('span', `dl-status ${job.status}`, statusLabel);
    top.append(nameEl, statusEl);
    card.appendChild(top);

    const track = createEl('div', 'progress-track');
    const fill = createEl('div', 'progress-fill');
    fill.style.width = job.status === 'in_progress' && pct === 0 ? '35%' : `${pct}%`;
    track.appendChild(fill);
    card.appendChild(track);

    const meta = createEl('div', 'dl-meta');
    const bytesText = job.totalBytes > 0
      ? `${formatBytes(job.bytesReceived)} / ${formatBytes(job.totalBytes)}`
      : (job.bytesReceived > 0
          ? formatBytes(job.bytesReceived)
          : (job.status === 'interrupted' ? 'Failed' : job.status === 'complete' ? 'Done' : 'Preparing…'));
    meta.appendChild(createEl('span', '', bytesText));

    const btns = createEl('div', 'variant-actions');
    if (job.status === 'in_progress' || job.status === 'queued') {
      const cancelBtn = createEl('button', 'btn btn-ghost btn-xs', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', async () => {
        const res = await sendMessage({ type: 'CANCEL_DOWNLOAD', jobId: job.jobId });
        if (res?.ok) {
          state.downloadJobs = res.state.jobs;
          renderDownloadsDrawer();
        }
      });
      btns.appendChild(cancelBtn);
    } else if (job.status === 'interrupted') {
      const retryBtn = createEl('button', 'btn btn-secondary btn-xs', 'Retry');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', async () => {
        const res = await sendMessage({ type: 'RETRY_DOWNLOAD', jobId: job.jobId });
        if (res?.ok) {
          state.downloadJobs = res.state.jobs;
          renderDownloadsDrawer();
          startDownloadPollingIfNeeded();
        }
      });
      btns.appendChild(retryBtn);

      if (job.url.startsWith('http')) {
        const pageRetryBtn = createEl('button', 'btn btn-secondary btn-xs', 'Retry in Page');
        pageRetryBtn.type = 'button';
        pageRetryBtn.title = 'Fetch using the webpage cookies/Referer when direct download returns 403';
        pageRetryBtn.addEventListener('click', async () => {
          pageRetryBtn.disabled = true;
          pageRetryBtn.textContent = 'Fetching…';
          const res = await sendMessage({ type: 'DOWNLOAD_VIA_PAGE', jobId: job.jobId });
          if (res?.state) {
            state.downloadJobs = res.state.jobs;
            renderDownloadsDrawer();
          }
          if (!res?.ok) {
            showToast(res?.error || 'Page-context download blocked by CORS');
          }
        });
        btns.appendChild(pageRetryBtn);
      }
    } else if (job.status === 'complete' && typeof job.downloadId === 'number') {
      const showBtn = createEl('button', 'btn btn-secondary btn-xs', 'Show in Folder');
      showBtn.type = 'button';
      showBtn.addEventListener('click', () => {
        sendMessage({ type: 'SHOW_IN_FOLDER', downloadId: job.downloadId });
      });
      btns.appendChild(showBtn);
    }
    meta.appendChild(btns);
    card.appendChild(meta);

    if (job.status === 'interrupted' && job.error) {
      card.appendChild(createEl('div', 'dl-error', `Error: ${job.error}`));
    }

    els.downloadsList.appendChild(card);
  }
}

function startDownloadPollingIfNeeded() {
  const hasActive = state.downloadJobs.some(
    (j) => j.status === 'queued' || j.status === 'starting' || j.status === 'in_progress'
  );
  if (hasActive && !state.pollTimer) {
    state.pollTimer = setInterval(async () => {
      const res = await sendMessage({ type: 'GET_DOWNLOAD_STATE' });
      if (res?.ok) {
        state.downloadJobs = res.state?.jobs || [];
        renderDownloadsDrawer();
        const stillActive = state.downloadJobs.some(
          (j) => j.status === 'queued' || j.status === 'starting' || j.status === 'in_progress'
        );
        if (!stillActive) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
        }
      }
    }, 500);
  }
}

async function runScan(allowSessionFallback = false) {
  if (!state.tabId) return;
  setLoading(true);
  els.infoBanner.classList.add('hidden');

  let res = await sendMessage({ type: 'SCAN_TAB', tabId: state.tabId });

  // If opened in Full-Tab mode and activeTab expired, restore session snapshot
  if ((!res || !res.ok) && allowSessionFallback && chrome.storage.session) {
    const snap = await chrome.storage.session.get(`${STORAGE_KEYS.SESSION_SCAN_PREFIX}${state.tabId}`);
    const saved = snap?.[`${STORAGE_KEYS.SESSION_SCAN_PREFIX}${state.tabId}`];
    if (saved) {
      res = saved;
      els.infoBanner.classList.remove('hidden');
      els.infoBannerText.textContent = 'Loaded cached scan snapshot. Grant Full Access in Settings to rescan this tab directly from Full-Tab view.';
      els.grantAccessBannerBtn.classList.remove('hidden');
    }
  }

  setLoading(false);

  if (!res || !res.ok) {
    state.rawScanResult = null;
    state.items = [];
    applyFiltersAndRender();
    showEmptyState(
      res?.errorCode === 'RESTRICTED_PAGE' ? 'Restricted browser page' : 'Unable to scan tab',
      res?.message || 'Chrome did not allow scanning this page.',
      false
    );
    return;
  }

  state.rawScanResult = res;
  state.tabUrl = res.tabUrl || state.tabUrl;
  state.tabTitle = res.tabTitle || state.tabTitle;
  state.broadHostAccess = Boolean(res.broadPermission);
  updatePermissionUi();

  try {
    const u = new URL(state.tabUrl);
    els.pageOriginText.textContent = `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
    els.pageOriginText.title = state.tabUrl;
  } catch {
    els.pageOriginText.textContent = state.tabUrl || 'Current Page';
  }

  if (res.accessibleFrameCount > 1 || (res.iframes && res.iframes.length > 0)) {
    els.frameBadge.classList.remove('hidden');
    const iframeTotal = res.iframes?.length || 0;
    els.frameBadge.textContent = `${res.accessibleFrameCount} frame${res.accessibleFrameCount === 1 ? '' : 's'}${iframeTotal ? ` · ${iframeTotal} iframe${iframeTotal === 1 ? '' : 's'}` : ''}`;
  } else {
    els.frameBadge.classList.add('hidden');
  }

  if (res.partialFrameRestriction && !state.broadHostAccess) {
    els.infoBanner.classList.remove('hidden');
    els.infoBannerText.textContent = 'Cross-origin iframes detected. Under minimal Active Tab permissions, iframe URLs are listed without reading inside cross-origin frames.';
    els.grantAccessBannerBtn.classList.remove('hidden');
  }

  rebuildMediaModel();
  autoEnrichHeaders(state.items);
  autoEnrichManifests(state.items);
}

function bindEvents() {
  // Tabs
  for (const btn of els.tabButtons) {
    btn.addEventListener('click', () => {
      state.filters.category = btn.dataset.category;
      applyFiltersAndRender();
    });
  }

  // Quick chips
  els.gifQuickBtn.addEventListener('click', () => {
    const next = state.filters.format === 'gif' ? 'all' : 'gif';
    state.filters.format = next;
    els.formatFilter.value = next;
    els.gifQuickBtn.classList.toggle('active', next === 'gif');
    els.gifQuickBtn.setAttribute('aria-pressed', String(next === 'gif'));
    applyFiltersAndRender();
  });

  els.dedupToggleBtn.addEventListener('click', async () => {
    const next = !state.settings.deduplicateExact;
    els.dedupToggleBtn.classList.toggle('active', next);
    els.dedupToggleBtn.setAttribute('aria-pressed', String(next));
    await persistSettingsChange({ deduplicateExact: next });
  });

  // Filter inputs
  els.searchInput.addEventListener('input', () => {
    state.filters.search = els.searchInput.value;
    applyFiltersAndRender();
  });

  els.formatFilter.addEventListener('change', () => {
    state.filters.format = els.formatFilter.value;
    const isGif = state.filters.format === 'gif';
    els.gifQuickBtn.classList.toggle('active', isGif);
    els.gifQuickBtn.setAttribute('aria-pressed', String(isGif));
    applyFiltersAndRender();
  });

  els.sourceFilter.addEventListener('change', () => {
    state.filters.source = els.sourceFilter.value;
    applyFiltersAndRender();
  });

  els.sizeFilter.addEventListener('change', () => {
    const val = els.sizeFilter.value;
    state.filters.minDimension = 'all';
    state.filters.minSizeBytes = 0;
    if (val.startsWith('dim:')) state.filters.minDimension = val.slice(4);
    else if (val.startsWith('bytes:')) state.filters.minSizeBytes = parseInt(val.slice(6), 10) || 0;
    applyFiltersAndRender();
  });

  els.sortSelect.addEventListener('change', () => {
    state.sortBy = els.sortSelect.value;
    applyFiltersAndRender();
  });

  // Selection controls
  els.selectAllBtn.addEventListener('click', () => {
    for (const item of state.filteredItems) state.selectedIds.add(item.id);
    for (const card of els.mediaGrid.querySelectorAll('.media-card')) {
      card.classList.add('selected');
      const cb = card.querySelector('.card-checkbox');
      if (cb) cb.checked = true;
    }
    updateBatchBar();
  });

  els.deselectAllBtn.addEventListener('click', () => {
    state.selectedIds.clear();
    for (const card of els.mediaGrid.querySelectorAll('.media-card')) {
      card.classList.remove('selected');
      const cb = card.querySelector('.card-checkbox');
      if (cb) cb.checked = false;
    }
    updateBatchBar();
  });

  els.invertSelectionBtn.addEventListener('click', () => {
    for (const item of state.filteredItems) {
      if (state.selectedIds.has(item.id)) state.selectedIds.delete(item.id);
      else state.selectedIds.add(item.id);
    }
    for (const card of els.mediaGrid.querySelectorAll('.media-card')) {
      const isSel = state.selectedIds.has(card.dataset.id);
      card.classList.toggle('selected', isSel);
      const cb = card.querySelector('.card-checkbox');
      if (cb) cb.checked = isSel;
    }
    updateBatchBar();
  });

  els.copySelectedBtn.addEventListener('click', () => {
    const urls = state.items
      .filter((it) => state.selectedIds.has(it.id))
      .map((it) => it.url);
    if (urls.length) {
      copyText(urls.join('\n'), `Copied ${urls.length} URL${urls.length === 1 ? '' : 's'}`);
    }
  });

  els.downloadSelectedBtn.addEventListener('click', () => {
    const selected = state.items.filter((it) => state.selectedIds.has(it.id));
    startDownloadsForItems(selected);
  });

  // Load more
  els.loadMoreBtn.addEventListener('click', renderMoreCards);

  // Empty & Rescan
  els.rescanBtn.addEventListener('click', () => runScan(false));
  els.emptyRescanBtn.addEventListener('click', () => runScan(false));
  els.emptyResetBtn.addEventListener('click', () => {
    state.filters = {
      ...state.filters,
      category: CATEGORIES.ALL,
      search: '',
      format: 'all',
      source: 'all',
      minDimension: 'all',
      minSizeBytes: 0,
      hideTinyIcons: false
    };
    els.searchInput.value = '';
    els.formatFilter.value = 'all';
    els.sourceFilter.value = 'all';
    els.sizeFilter.value = 'all';
    els.gifQuickBtn.classList.remove('active');
    els.gifQuickBtn.setAttribute('aria-pressed', 'false');
    applyFiltersAndRender();
  });

  // Drawers
  els.closeInspectorBtn.addEventListener('click', closeInspector);

  const toggleOverlayDrawer = (drawer, btn, otherDrawer, otherBtn) => {
    const willOpen = drawer.classList.contains('hidden');
    otherDrawer.classList.add('hidden');
    otherBtn.setAttribute('aria-expanded', 'false');
    drawer.classList.toggle('hidden', !willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  };

  els.downloadsBtn.addEventListener('click', () => {
    toggleOverlayDrawer(els.downloadsDrawer, els.downloadsBtn, els.settingsDrawer, els.settingsBtn);
  });
  els.closeDownloadsBtn.addEventListener('click', () => {
    els.downloadsDrawer.classList.add('hidden');
    els.downloadsBtn.setAttribute('aria-expanded', 'false');
  });

  els.settingsBtn.addEventListener('click', () => {
    toggleOverlayDrawer(els.settingsDrawer, els.settingsBtn, els.downloadsDrawer, els.downloadsBtn);
  });
  els.closeSettingsBtn.addEventListener('click', () => {
    els.settingsDrawer.classList.add('hidden');
    els.settingsBtn.setAttribute('aria-expanded', 'false');
  });

  els.clearFinishedBtn.addEventListener('click', async () => {
    const res = await sendMessage({ type: 'CLEAR_COMPLETED_DOWNLOADS' });
    if (res?.ok) {
      state.downloadJobs = res.state?.jobs || [];
      renderDownloadsDrawer();
    }
  });

  // Expand to full tab
  els.expandTabBtn.addEventListener('click', () => {
    const url = chrome.runtime.getURL(`popup/popup.html?tabId=${state.tabId}&view=tab`);
    chrome.tabs.create({ url });
  });

  // Banner actions
  els.grantAccessBannerBtn.addEventListener('click', requestExtendedHostPermission);
  els.dismissBannerBtn.addEventListener('click', () => els.infoBanner.classList.add('hidden'));

  // Settings handlers
  els.settingSubfolder.addEventListener('change', () => {
    persistSettingsChange({ saveSubfolder: els.settingSubfolder.value.trim() });
  });
  els.settingGroupByDomain.addEventListener('change', () => {
    persistSettingsChange({ groupByDomain: els.settingGroupByDomain.checked });
  });
  els.settingConflictAction.addEventListener('change', () => {
    persistSettingsChange({ conflictAction: els.settingConflictAction.value });
  });
  els.settingConcurrency.addEventListener('change', () => {
    const n = Math.max(1, Math.min(6, parseInt(els.settingConcurrency.value, 10) || 3));
    els.settingConcurrency.value = String(n);
    persistSettingsChange({ maxConcurrentDownloads: n });
  });
  els.settingAutoProbe.addEventListener('change', () => {
    persistSettingsChange({ autoProbeHeaders: els.settingAutoProbe.checked });
  });
  els.settingAutoManifest.addEventListener('change', () => {
    persistSettingsChange({ autoParseManifests: els.settingAutoManifest.checked });
  });
  els.settingIncludeData.addEventListener('change', () => {
    persistSettingsChange({ includeDataUris: els.settingIncludeData.checked });
  });
  els.settingIncludeBlob.addEventListener('change', () => {
    persistSettingsChange({ includeBlobUris: els.settingIncludeBlob.checked });
  });
  els.settingHideTiny.addEventListener('change', () => {
    persistSettingsChange({ hideTinyIcons: els.settingHideTiny.checked });
  });

  els.togglePermissionBtn.addEventListener('click', async () => {
    if (state.broadHostAccess) {
      const res = await sendMessage({ type: 'REVOKE_BROAD_PERMISSION' });
      state.broadHostAccess = Boolean(res?.broadHostAccess);
      updatePermissionUi();
      showToast('Extended host access revoked');
    } else {
      await requestExtendedHostPermission();
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

    if (e.key === 'Escape') {
      if (!els.settingsDrawer.classList.contains('hidden')) {
        els.settingsDrawer.classList.add('hidden');
        els.settingsBtn.setAttribute('aria-expanded', 'false');
      } else if (!els.downloadsDrawer.classList.contains('hidden')) {
        els.downloadsDrawer.classList.add('hidden');
        els.downloadsBtn.setAttribute('aria-expanded', 'false');
      } else if (!els.inspectorDrawer.classList.contains('hidden')) {
        closeInspector();
      }
      return;
    }

    if (!isTyping && e.key === '/') {
      e.preventDefault();
      els.searchInput.focus();
    } else if (!isTyping && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      runScan(false);
    }
  });

  // Listen to live download updates pushed by service worker
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'DOWNLOAD_STATE_UPDATED' && msg.state) {
      state.downloadJobs = msg.state.jobs || [];
      renderDownloadsDrawer();
    }
  });
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const paramTabId = params.get('tabId');
  state.isFullTabMode = params.get('view') === 'tab';
  if (state.isFullTabMode) {
    document.body.classList.add('full-tab');
    els.expandTabBtn.classList.add('hidden');
  }

  bindEvents();

  const [settingsResp, permResp, dlResp] = await Promise.all([
    sendMessage({ type: 'GET_SETTINGS' }),
    sendMessage({ type: 'GET_PERMISSION_STATUS' }),
    sendMessage({ type: 'GET_DOWNLOAD_STATE' })
  ]);

  if (settingsResp?.ok && settingsResp.settings) {
    state.settings = settingsResp.settings;
    state.filters.hideTinyIcons = Boolean(state.settings.hideTinyIcons);
  }
  state.broadHostAccess = Boolean(permResp?.broadHostAccess);
  state.downloadJobs = dlResp?.state?.jobs || [];

  populateSettingsForm();
  updatePermissionUi();
  renderDownloadsDrawer();
  startDownloadPollingIfNeeded();

  if (paramTabId && /^\d+$/.test(paramTabId)) {
    state.tabId = parseInt(paramTabId, 10);
    await runScan(true);
  } else {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) {
      state.tabId = activeTab.id;
      state.tabUrl = activeTab.url || '';
      state.tabTitle = activeTab.title || '';
      await runScan(false);
    } else {
      showEmptyState('No active tab', 'Switch to a browser tab to inspect its media.', false);
    }
  }
}

init();
