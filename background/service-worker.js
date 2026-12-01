import {
  DEFAULT_SETTINGS,
  RESTRICTED_URL_PREFIXES,
  STORAGE_KEYS
} from '../shared/constants.js';
import { parseDashManifest, parseHlsManifest } from '../shared/manifest-parser.js';
import { buildDownloadFilename, normalizeMimeType } from '../shared/url-utils.js';

let queueProcessing = false;
let webRequestRegistered = false;
const tabNetworkCache = new Map();

const NET_STORAGE_PREFIX = 'mediascope_net_';

function isCapturableNetworkMedia(url, contentType) {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return false;
  const lower = url.toLowerCase();
  // Skip tiny HLS/DASH media segment spam; the manifest URL itself handles them
  if (/\.(ts|m4s)(\?|#|$)/i.test(lower)) return false;

  const ct = normalizeMimeType(contentType || '');
  if (
    ct.startsWith('video/') ||
    ct.startsWith('audio/') ||
    ct === 'application/pdf' ||
    ct === 'application/vnd.apple.mpegurl' ||
    ct === 'application/x-mpegurl' ||
    ct === 'audio/mpegurl' ||
    ct === 'audio/x-mpegurl' ||
    ct === 'application/dash+xml'
  ) {
    return true;
  }

  return /\.(mp4|m4v|webm|mov|mkv|ogv|mp3|m4a|aac|ogg|wav|flac|m3u8|mpd|pdf)(\?|#|$)/i.test(lower);
}

async function getTabNetworkEntries(tabId) {
  if (tabNetworkCache.has(tabId)) {
    return Array.from(tabNetworkCache.get(tabId).values());
  }
  try {
    if (chrome.storage.session) {
      const res = await chrome.storage.session.get(`${NET_STORAGE_PREFIX}${tabId}`);
      const list = res[`${NET_STORAGE_PREFIX}${tabId}`] || [];
      const map = new Map();
      for (const item of list) map.set(item.url, item);
      tabNetworkCache.set(tabId, map);
      return list;
    }
  } catch {
    // Ignore session storage errors
  }
  return [];
}

async function recordTabNetworkEntry(tabId, entry) {
  let map = tabNetworkCache.get(tabId);
  if (!map) {
    map = new Map();
    tabNetworkCache.set(tabId, map);
  }
  if (map.size >= 250 && !map.has(entry.url)) return;
  map.set(entry.url, entry);

  try {
    if (chrome.storage.session) {
      await chrome.storage.session.set({
        [`${NET_STORAGE_PREFIX}${tabId}`]: Array.from(map.values())
      });
    }
  } catch {
    // Non-fatal
  }
}

async function clearTabNetworkEntries(tabId) {
  tabNetworkCache.delete(tabId);
  try {
    if (chrome.storage.session) {
      await chrome.storage.session.remove(`${NET_STORAGE_PREFIX}${tabId}`);
    }
  } catch {
    // Ignore
  }
}

function handleWebRequestHeaders(details) {
  if (!details || details.tabId < 0 || details.statusCode >= 400) return;
  const headers = details.responseHeaders || [];
  let contentType = '';
  let contentLength = null;

  for (const h of headers) {
    const name = (h.name || '').toLowerCase();
    if (name === 'content-type' && h.value) {
      contentType = normalizeMimeType(h.value);
    } else if (name === 'content-length' && h.value) {
      const len = parseInt(h.value, 10);
      if (Number.isFinite(len) && len > 0) contentLength = len;
    }
  }

  if (!isCapturableNetworkMedia(details.url, contentType)) return;

  recordTabNetworkEntry(details.tabId, {
    url: details.url,
    sourceType: 'network',
    sourceDetail: `Network (${details.type || 'request'})`,
    mimeType: contentType,
    sizeBytes: contentLength,
    sizeSource: contentLength ? 'content-length' : 'unknown',
    frameUrl: details.initiator || details.documentUrl || '',
    isIframe: details.frameId > 0
  });
}

async function ensureWebRequestListener() {
  if (webRequestRegistered || !chrome.webRequest?.onHeadersReceived) return;
  const broad = await hasBroadHostPermission();
  if (!broad) return;
  try {
    if (!chrome.webRequest.onHeadersReceived.hasListener(handleWebRequestHeaders)) {
      chrome.webRequest.onHeadersReceived.addListener(
        handleWebRequestHeaders,
        {
          urls: ['<all_urls>'],
          types: ['media', 'xmlhttprequest', 'other', 'object', 'sub_frame', 'main_frame']
        },
        ['responseHeaders']
      );
    }
    webRequestRegistered = true;
  } catch {
    webRequestRegistered = false;
  }
}

async function getSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

async function getDownloadState() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.DOWNLOAD_STATE);
  return res[STORAGE_KEYS.DOWNLOAD_STATE] || { jobs: [] };
}

async function saveDownloadState(state) {
  // Keep latest 120 jobs to stay well within storage limits
  const trimmed = {
    jobs: (state.jobs || []).slice(-120)
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.DOWNLOAD_STATE]: trimmed });
  broadcastMessage({ type: 'DOWNLOAD_STATE_UPDATED', state: trimmed });
  return trimmed;
}

function broadcastMessage(payload) {
  try {
    chrome.runtime.sendMessage(payload).catch(() => {});
  } catch {
    // Popup closed; ignore
  }
}

function isRestrictedUrl(url) {
  if (!url || typeof url !== 'string') return true;
  const lower = url.toLowerCase();
  return RESTRICTED_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

async function hasBroadHostPermission() {
  try {
    return await chrome.permissions.contains({ origins: ['<all_urls>'] });
  } catch {
    return false;
  }
}

async function scanTab(tabId, options = {}) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab || !tab.url) {
    return { ok: false, errorCode: 'NO_ACTIVE_TAB', message: 'No active tab could be inspected.' };
  }

  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      errorCode: 'RESTRICTED_PAGE',
      tabUrl: tab.url,
      tabTitle: tab.title || '',
      message: 'Chrome blocks extensions from inspecting internal browser pages and the Chrome Web Store.'
    };
  }

  const isFileUrl = tab.url.toLowerCase().startsWith('file://');
  const broadPermission = await hasBroadHostPermission();
  await ensureWebRequestListener();

  let injectedAllFrames = true;
  let partialFrameRestriction = false;

  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content/scanner.js']
    });
  } catch (err) {
    injectedAllFrames = false;
    partialFrameRestriction = true;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/scanner.js']
      });
    } catch (mainErr) {
      const msg = mainErr?.message || String(mainErr);
      if (isFileUrl) {
        return {
          ok: false,
          errorCode: 'FILE_ACCESS_DISABLED',
          tabUrl: tab.url,
          tabTitle: tab.title || '',
          message: 'Enable "Allow access to file URLs" in chrome://extensions for MediaScope to inspect local files.'
        };
      }
      return {
        ok: false,
        errorCode: 'INJECTION_FAILED',
        tabUrl: tab.url,
        tabTitle: tab.title || '',
        message: `Could not inject scanner into this page: ${msg}`
      };
    }
  }

  let frameResults = [];
  try {
    frameResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: injectedAllFrames },
      func: (scanOpts) => {
        if (!globalThis.__MEDIA_SCOPE_SCANNER__) return null;
        return globalThis.__MEDIA_SCOPE_SCANNER__.scan(scanOpts);
      },
      args: [{ scanSameOriginIframes: !injectedAllFrames }]
    });
  } catch (err) {
    // Fallback to main frame if any cross-origin frame threw during execution
    partialFrameRestriction = true;
    frameResults = await chrome.scripting.executeScript({
      target: { tabId },
      func: (scanOpts) => {
        if (!globalThis.__MEDIA_SCOPE_SCANNER__) return null;
        return globalThis.__MEDIA_SCOPE_SCANNER__.scan(scanOpts);
      },
      args: [{ scanSameOriginIframes: true }]
    });
  }

  const allItems = [];
  const allIframes = [];
  let accessibleFrameCount = 0;

  for (const res of frameResults || []) {
    if (!res || !res.result) continue;
    accessibleFrameCount++;
    const frameData = res.result;
    if (Array.isArray(frameData.items)) {
      allItems.push(...frameData.items);
    }
    if (Array.isArray(frameData.iframes)) {
      for (const iframe of frameData.iframes) {
        allIframes.push({
          ...iframe,
          parentFrameUrl: frameData.frameUrl
        });
      }
    }
  }

  const restrictedIframes = allIframes.filter((f) => !f.sameOrigin && f.src && !f.src.startsWith('about:'));
  if (restrictedIframes.length > 0 && !broadPermission) {
    partialFrameRestriction = true;
  }

  // Merge passively captured network streams & PDFs for this tab
  const netItems = await getTabNetworkEntries(tabId);
  if (netItems.length > 0) {
    allItems.push(...netItems);
  }

  // Detect standalone PDF document tabs directly
  if (/\.pdf(\?|#|$)/i.test(tab.url)) {
    allItems.push({
      url: tab.url,
      sourceType: 'dom-object',
      sourceDetail: 'Active tab PDF document',
      mimeType: 'application/pdf',
      hintCategory: 'other',
      title: tab.title || 'PDF Document'
    });
  }

  const payload = {
    ok: true,
    tabId,
    tabUrl: tab.url,
    tabTitle: tab.title || '',
    favIconUrl: tab.favIconUrl || '',
    broadPermission,
    partialFrameRestriction,
    accessibleFrameCount,
    iframes: allIframes,
    rawItems: allItems,
    scannedAt: Date.now()
  };

  // Persist snapshot in session storage for Full-Tab Inspector expansion
  try {
    if (chrome.storage.session) {
      // Avoid storing multi-megabyte data URIs in session storage quota
      const safeRaw = allItems.map((it) => (
        it.url && it.url.startsWith('data:') && it.url.length > 100000
          ? null
          : it
      )).filter(Boolean);
      await chrome.storage.session.set({
        [`${STORAGE_KEYS.SESSION_SCAN_PREFIX}${tabId}`]: {
          ...payload,
          rawItems: safeRaw
        }
      });
    }
  } catch {
    // Session storage quota exceeded; non-fatal
  }

  return payload;
}

async function probeSingleUrl(url, timeoutMs = 4500) {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
    return { url, ok: false, error: 'Unsupported scheme for HTTP HEAD probe' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'HEAD',
      credentials: 'omit',
      signal: controller.signal
    });
    clearTimeout(timer);

    const contentType = normalizeMimeType(resp.headers.get('content-type') || '');
    const rawLen = resp.headers.get('content-length');
    const contentLength = rawLen ? parseInt(rawLen, 10) : null;

    return {
      url,
      ok: resp.ok,
      status: resp.status,
      contentType,
      contentLength: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null,
      acceptRanges: resp.headers.get('accept-ranges') || '',
      lastModified: resp.headers.get('last-modified') || '',
      cacheControl: resp.headers.get('cache-control') || '',
      corsBlocked: false
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      url,
      ok: false,
      corsBlocked: true,
      error: err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Blocked by CORS or network error')
    };
  }
}

async function probeHeadersBatch(urls = []) {
  const uniqueUrls = Array.from(new Set(urls)).filter(Boolean).slice(0, 60);
  const results = [];
  const concurrency = 5;
  let index = 0;

  async function worker() {
    while (index < uniqueUrls.length) {
      const u = uniqueUrls[index++];
      results.push(await probeSingleUrl(u));
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueUrls.length) }, worker));
  return results;
}

async function runInAccessibleFrames(tabId, func, args = []) {
  if (!tabId) return [];
  try {
    return await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
  } catch {
    try {
      return await chrome.scripting.executeScript({ target: { tabId }, func, args });
    } catch {
      return [];
    }
  }
}

async function fetchAndParseManifest(url, tabId) {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
    return { ok: false, error: 'Only HTTP/HTTPS manifest URLs can be fetched.' };
  }

  let text = '';
  let contentType = '';
  let fetchError = '';

  // 1. Try service worker fetch (works whenever host permission granted or CORS allows)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, { credentials: 'omit', signal: controller.signal });
    clearTimeout(timer);
    if (resp.ok) {
      contentType = resp.headers.get('content-type') || '';
      text = (await resp.text()).slice(0, 1024 * 1024);
    } else {
      fetchError = `HTTP ${resp.status}`;
    }
  } catch (err) {
    fetchError = err?.message || 'CORS or network error in service worker';
  }

  // 2. Fallback: fetch across all accessible frames (works inside iframe players & cookie/Referer-checked origins)
  if (!text && tabId) {
    const results = await runInAccessibleFrames(
      tabId,
      async (targetUrl) => {
        if (!globalThis.__MEDIA_SCOPE_SCANNER__) return null;
        return globalThis.__MEDIA_SCOPE_SCANNER__.fetchTextInPage(targetUrl);
      },
      [url]
    );
    for (const res of results) {
      const pageFetch = res?.result;
      if (pageFetch?.ok && pageFetch.text) {
        text = pageFetch.text;
        contentType = pageFetch.contentType || contentType;
        break;
      } else if (pageFetch?.error) {
        fetchError = pageFetch.error;
      }
    }
  }

  if (!text) {
    return {
      ok: false,
      corsBlocked: true,
      error: fetchError || 'Manifest could not be fetched due to CORS or host permission restrictions.'
    };
  }

  const parsed = parseHlsManifest(text, url) || parseDashManifest(text, url);
  if (!parsed) {
    return {
      ok: false,
      error: 'Response was fetched but is not a recognized HLS (.m3u8) or DASH (.mpd) manifest.',
      contentType,
      rawPreview: text.slice(0, 800)
    };
  }

  return {
    ok: true,
    contentType,
    manifest: parsed,
    rawPreview: text.slice(0, 2000)
  };
}

async function resolveBlobFromTab(tabId, blobUrl, filename) {
  if (!tabId) return { ok: false, reason: 'NO_TAB_ID' };
  const results = await runInAccessibleFrames(
    tabId,
    async (url, name) => {
      if (!globalThis.__MEDIA_SCOPE_SCANNER__) return null;
      return globalThis.__MEDIA_SCOPE_SCANNER__.resolveBlobForDownload(url, name);
    },
    [blobUrl, filename]
  );

  for (const r of results) {
    if (r?.result?.ok) return r.result;
  }
  const firstErr = results.find((r) => r?.result && !r.result.ok)?.result;
  return firstErr || {
    ok: false,
    reason: 'EMPTY_RESULT',
    message: 'This video uses MediaSource (MSE) streaming chunks, which browsers do not expose as a single downloadable blob.'
  };
}

async function fetchBinaryWithFallback(url, tabId) {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
    return { ok: false, error: 'Unsupported URL scheme' };
  }
  // 1. Try service worker fetch (works with <all_urls> or CORS)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const resp = await fetch(url, { credentials: 'omit', signal: controller.signal });
    clearTimeout(timer);
    if (resp.ok) {
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return { ok: true, status: resp.status, base64: btoa(binary), byteLength: bytes.length };
    }
  } catch {
    // Fallback to tab/iframe context
  }

  // 2. Fallback inside all accessible frames (passes iframe Referer/Origin/cookies if CORS permits)
  if (tabId) {
    const results = await runInAccessibleFrames(
      tabId,
      async (targetUrl) => {
        if (!globalThis.__MEDIA_SCOPE_SCANNER__) return null;
        return globalThis.__MEDIA_SCOPE_SCANNER__.fetchBinaryInPage(targetUrl);
      },
      [url]
    );
    let lastErr = '';
    for (const res of results) {
      if (res?.result?.ok) return res.result;
      if (res?.result?.error) lastErr = res.result.error;
    }
    if (lastErr) return { ok: false, corsBlocked: true, error: lastErr };
  }
  return { ok: false, corsBlocked: true, error: 'Segment blocked by CORS/permissions. Grant Full Access in Settings.' };
}

async function downloadViaPageContext(tabId, url, filename) {
  if (!tabId) return { ok: false, error: 'No active tab context' };
  const results = await runInAccessibleFrames(
    tabId,
    async (targetUrl, name) => {
      if (!globalThis.__MEDIA_SCOPE_SCANNER__) return { ok: false, error: 'Scanner not loaded' };
      return globalThis.__MEDIA_SCOPE_SCANNER__.downloadViaPageAnchor(targetUrl, name);
    },
    [url, filename]
  );
  for (const r of results) {
    if (r?.result?.ok) return r.result;
  }
  const firstErr = results.find((r) => r?.result?.error)?.result;
  return firstErr || { ok: false, error: 'In-page download blocked by CORS or server policy' };
}

async function processDownloadQueue() {
  if (queueProcessing) return;
  queueProcessing = true;

  try {
    const settings = await getSettings();
    const maxConcurrent = Math.max(1, Math.min(6, Number(settings.maxConcurrentDownloads) || 3));
    const state = await getDownloadState();
    let changed = false;

    const activeCount = state.jobs.filter((j) => j.status === 'in_progress').length;
    let slots = Math.max(0, maxConcurrent - activeCount);

    for (const job of state.jobs) {
      if (slots <= 0) break;
      if (job.status !== 'queued') continue;

      slots--;
      changed = true;
      job.status = 'starting';

      try {
        let downloadUrl = job.url;

        if (downloadUrl.startsWith('blob:')) {
          const blobResult = await resolveBlobFromTab(job.tabId, downloadUrl, job.baseFilename);
          if (!blobResult.ok) {
            job.status = 'interrupted';
            job.error = blobResult.message || 'Blob/MediaSource stream cannot be downloaded directly as a single file.';
            continue;
          }
          if (blobResult.mode === 'anchor') {
            job.status = 'complete';
            job.bytesReceived = blobResult.size || 0;
            job.totalBytes = blobResult.size || 0;
            job.completedAt = Date.now();
            continue;
          }
          downloadUrl = blobResult.dataUrl;
        }

        const downloadId = await chrome.downloads.download({
          url: downloadUrl,
          filename: job.targetPath,
          conflictAction: settings.conflictAction || 'uniquify',
          saveAs: false
        });

        job.downloadId = downloadId;
        job.status = 'in_progress';
        job.startedAt = Date.now();

        // Handle ultra-fast downloads that complete/fail before saveDownloadState runs
        try {
          const [dl] = await chrome.downloads.search({ id: downloadId });
          if (dl) {
            job.bytesReceived = dl.bytesReceived || 0;
            job.totalBytes = dl.totalBytes > 0 ? dl.totalBytes : job.totalBytes;
            if (dl.state === 'complete') {
              job.status = 'complete';
              job.completedAt = Date.now();
            } else if (dl.state === 'interrupted') {
              job.status = 'interrupted';
              job.error = dl.error || 'Interrupted';
            }
          }
        } catch {
          // Non-fatal
        }
      } catch (err) {
        job.status = 'interrupted';
        job.error = err?.message || 'Chrome refused to start this download.';
      }
    }

    if (changed) {
      await saveDownloadState(state);
    }
  } finally {
    queueProcessing = false;
  }
}

async function enqueueDownloads(items, tabId, pageHost) {
  const settings = await getSettings();
  const state = await getDownloadState();

  const newJobs = items.map((item, idx) => {
    const targetPath = buildDownloadFilename(item, settings, item.customFilename, pageHost);
    const baseFilename = targetPath.split('/').pop() || 'media_file';
    return {
      jobId: `dl_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      itemId: item.id,
      url: item.url,
      targetPath,
      baseFilename,
      category: item.category || 'other',
      tabId,
      downloadId: null,
      status: 'queued',
      bytesReceived: 0,
      totalBytes: item.sizeBytes || 0,
      error: '',
      createdAt: Date.now()
    };
  });

  state.jobs.push(...newJobs);
  await saveDownloadState(state);
  await processDownloadQueue();
  return getDownloadState();
}

async function refreshActiveDownloadsProgress() {
  const state = await getDownloadState();
  if (state.jobs.some((j) => j.status === 'queued')) {
    await processDownloadQueue();
  }
  const latest = await getDownloadState();
  const activeJobs = latest.jobs.filter((j) => j.status === 'in_progress' && j.downloadId !== null);
  if (!activeJobs.length) return latest;

  let changed = false;
  for (const job of activeJobs) {
    try {
      const [dl] = await chrome.downloads.search({ id: job.downloadId });
      if (!dl) continue;
      if (dl.bytesReceived !== job.bytesReceived || dl.totalBytes !== job.totalBytes || dl.state !== job.status) {
        job.bytesReceived = dl.bytesReceived || 0;
        job.totalBytes = dl.totalBytes > 0 ? dl.totalBytes : job.totalBytes;
        if (dl.state === 'complete') {
          job.status = 'complete';
          job.completedAt = Date.now();
        } else if (dl.state === 'interrupted') {
          job.status = 'interrupted';
          job.error = dl.error || 'Download interrupted';
        }
        changed = true;
      }
    } catch {
      // Ignore query errors
    }
  }

  if (changed) {
    await saveDownloadState(latest);
    await processDownloadQueue();
  }
  return getDownloadState();
}

// --- Top-level MV3 Event Listeners ---

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  if (!current[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS });
  }
  await ensureWebRequestListener();
});

chrome.runtime.onStartup?.addListener(() => {
  ensureWebRequestListener();
});

chrome.permissions.onAdded?.addListener(() => {
  ensureWebRequestListener();
});

chrome.permissions.onRemoved?.addListener(async () => {
  const broad = await hasBroadHostPermission();
  if (!broad && webRequestRegistered && chrome.webRequest?.onHeadersReceived?.hasListener(handleWebRequestHeaders)) {
    chrome.webRequest.onHeadersReceived.removeListener(handleWebRequestHeaders);
    webRequestRegistered = false;
  }
});

chrome.tabs.onRemoved?.addListener((tabId) => {
  clearTabNetworkEntries(tabId);
});

chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    clearTabNetworkEntries(tabId);
  }
});

ensureWebRequestListener();

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta || typeof delta.id !== 'number') return;
  const state = await getDownloadState();
  const job = state.jobs.find((j) => j.downloadId === delta.id);
  if (!job) return;

  let changed = false;
  if (delta.state?.current) {
    if (delta.state.current === 'complete') {
      job.status = 'complete';
      job.completedAt = Date.now();
      try {
        const [dl] = await chrome.downloads.search({ id: delta.id });
        if (dl) {
          job.bytesReceived = dl.bytesReceived || dl.totalBytes || job.bytesReceived;
          job.totalBytes = dl.totalBytes > 0 ? dl.totalBytes : job.totalBytes;
        }
      } catch {
        // Ignore
      }
      changed = true;
    } else if (delta.state.current === 'interrupted') {
      job.status = 'interrupted';
      job.error = delta.error?.current || 'Interrupted';
      changed = true;
    }
  }
  if (delta.error?.current && job.error !== delta.error.current) {
    job.error = delta.error.current;
    changed = true;
  }

  if (changed) {
    await saveDownloadState(state);
    await processDownloadQueue();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case 'SCAN_TAB': {
        const result = await scanTab(message.tabId, message.options);
        sendResponse(result);
        break;
      }
      case 'PROBE_HEADERS': {
        const results = await probeHeadersBatch(message.urls);
        sendResponse({ ok: true, results });
        break;
      }
      case 'FETCH_MANIFEST': {
        const result = await fetchAndParseManifest(message.url, message.tabId);
        sendResponse(result);
        break;
      }
      case 'FETCH_BINARY': {
        const result = await fetchBinaryWithFallback(message.url, message.tabId);
        sendResponse(result);
        break;
      }
      case 'DOWNLOAD_VIA_PAGE': {
        const state = await getDownloadState();
        const job = state.jobs.find((j) => j.jobId === message.jobId);
        const targetUrl = job ? job.url : message.url;
        const tabId = job ? job.tabId : message.tabId;
        const baseName = job ? job.baseFilename : (message.filename || 'video_download');
        const res = await downloadViaPageContext(tabId, targetUrl, baseName);
        if (job) {
          if (res.ok) {
            job.status = 'complete';
            job.error = '';
            job.bytesReceived = res.size || 0;
            job.totalBytes = res.size || 0;
            job.completedAt = Date.now();
          } else {
            job.status = 'interrupted';
            job.error = res.error || 'In-page download failed';
          }
          await saveDownloadState(state);
        }
        sendResponse({ ...res, state: await getDownloadState() });
        break;
      }
      case 'START_DOWNLOADS': {
        const state = await enqueueDownloads(message.items || [], message.tabId, message.pageHost || '');
        sendResponse({ ok: true, state });
        break;
      }
      case 'GET_DOWNLOAD_STATE': {
        const state = await refreshActiveDownloadsProgress();
        sendResponse({ ok: true, state });
        break;
      }
      case 'CANCEL_DOWNLOAD': {
        const state = await getDownloadState();
        const job = state.jobs.find((j) => j.jobId === message.jobId);
        if (job) {
          if (job.downloadId !== null && job.status === 'in_progress') {
            try {
              await chrome.downloads.cancel(job.downloadId);
            } catch {
              // Ignore
            }
          }
          job.status = 'interrupted';
          job.error = 'USER_CANCELED';
          await saveDownloadState(state);
          await processDownloadQueue();
        }
        sendResponse({ ok: true, state: await getDownloadState() });
        break;
      }
      case 'RETRY_DOWNLOAD': {
        const state = await getDownloadState();
        const job = state.jobs.find((j) => j.jobId === message.jobId);
        if (job) {
          job.status = 'queued';
          job.error = '';
          job.downloadId = null;
          job.bytesReceived = 0;
          await saveDownloadState(state);
          await processDownloadQueue();
        }
        sendResponse({ ok: true, state: await getDownloadState() });
        break;
      }
      case 'SHOW_IN_FOLDER': {
        if (typeof message.downloadId === 'number') {
          try {
            chrome.downloads.show(message.downloadId);
            sendResponse({ ok: true });
          } catch (err) {
            sendResponse({ ok: false, error: err?.message });
          }
        } else {
          sendResponse({ ok: false, error: 'Missing download ID' });
        }
        break;
      }
      case 'CLEAR_COMPLETED_DOWNLOADS': {
        const state = await getDownloadState();
        state.jobs = state.jobs.filter((j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'starting');
        const next = await saveDownloadState(state);
        sendResponse({ ok: true, state: next });
        break;
      }
      case 'GET_SETTINGS': {
        sendResponse({ ok: true, settings: await getSettings() });
        break;
      }
      case 'SAVE_SETTINGS': {
        const settings = await saveSettings(message.settings || {});
        sendResponse({ ok: true, settings });
        break;
      }
      case 'GET_PERMISSION_STATUS': {
        sendResponse({ ok: true, broadHostAccess: await hasBroadHostPermission() });
        break;
      }
      case 'REVOKE_BROAD_PERMISSION': {
        let removed = false;
        try {
          removed = await chrome.permissions.remove({ origins: ['<all_urls>'] });
        } catch {
          removed = false;
        }
        sendResponse({ ok: true, removed, broadHostAccess: await hasBroadHostPermission() });
        break;
      }
      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || 'Internal service worker error' });
  });
  return true;
});
