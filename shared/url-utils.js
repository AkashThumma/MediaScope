import {
  AUDIO_EXTENSIONS,
  CAPTION_EXTENSIONS,
  CATEGORIES,
  EXTENSION_TO_MIME,
  IMAGE_EXTENSIONS,
  MANIFEST_EXTENSIONS,
  MIME_TO_EXTENSION,
  VIDEO_EXTENSIONS,
  WINDOWS_RESERVED_NAMES
} from './constants.js';

const ASCII_WHITESPACE_RE = /^[\t\n\f\r ]$/;

export function resolveUrl(rawUrl, baseUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === '#' || trimmed.startsWith('#')) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('vbscript:')
  ) {
    return null;
  }

  if (lower.startsWith('data:') || lower.startsWith('blob:')) {
    return trimmed;
  }

  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:' && resolved.protocol !== 'file:') {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

export function normalizeUrlForDedup(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }
    u.hash = '';
    return u.href;
  } catch {
    return trimmed;
  }
}

/**
 * Spec-resilient srcset parser that avoids breaking on commas inside
 * Cloudflare/Cloudinary transform URLs (e.g. w=800,q=85) and data: URIs.
 */
export function parseSrcset(srcsetValue, baseUrl) {
  if (!srcsetValue || typeof srcsetValue !== 'string') return [];
  const input = srcsetValue.trim();
  if (!input) return [];

  const results = [];
  const len = input.length;
  let i = 0;

  const isSpace = (ch) => ASCII_WHITESPACE_RE.test(ch);

  while (i < len) {
    // 1. Skip leading whitespace and commas
    while (i < len && (isSpace(input[i]) || input[i] === ',')) {
      i++;
    }
    if (i >= len) break;

    // 2. Read URL token until ASCII whitespace
    const urlStart = i;
    while (i < len && !isSpace(input[i])) {
      // Handle poorly authored `a.jpg,b.jpg` where there is no space after comma,
      // unless inside a data: URI or CDN transform parameter.
      if (input[i] === ',' && !input.slice(urlStart, i + 1).toLowerCase().startsWith('data:')) {
        const rest = input.slice(i + 1);
        if (/^(https?:\/\/|\/\/|data:|blob:|\/)/i.test(rest)) {
          break;
        }
      }
      i++;
    }

    let rawCandidateUrl = input.slice(urlStart, i);
    let terminatedByComma = false;

    // Trailing commas immediately before whitespace/EOF belong to candidate separator
    while (rawCandidateUrl.endsWith(',')) {
      rawCandidateUrl = rawCandidateUrl.slice(0, -1);
      terminatedByComma = true;
    }

    // Also consume comma if we broke on `,https://...` without space
    if (i < len && input[i] === ',') {
      terminatedByComma = true;
      i++;
    }

    let descriptorToken = '';
    let widthDescriptor = null;
    let densityDescriptor = null;

    if (!terminatedByComma) {
      // Skip whitespace before descriptors
      while (i < len && isSpace(input[i])) i++;

      // Read descriptors until un-parenthesized comma or EOF
      const descStart = i;
      let descEnd = i;
      let parenDepth = 0;
      while (i < len) {
        const ch = input[i];
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === ',' && parenDepth === 0) {
          descEnd = i;
          i++; // consume separator comma
          break;
        }
        i++;
        descEnd = i;
      }
      descriptorToken = input.slice(descStart, descEnd).trim();
      if (descriptorToken) {
        const parts = descriptorToken.split(/\s+/);
        for (const part of parts) {
          const wMatch = /^(\d+)w$/i.exec(part);
          if (wMatch) {
            widthDescriptor = parseInt(wMatch[1], 10);
            continue;
          }
          const xMatch = /^(\d+(?:\.\d+)?)x$/i.exec(part);
          if (xMatch) {
            densityDescriptor = parseFloat(xMatch[1]);
          }
        }
      }
    }

    const resolved = resolveUrl(rawCandidateUrl, baseUrl);
    if (resolved) {
      results.push({
        url: resolved,
        descriptor: descriptorToken || '1x',
        widthDescriptor,
        densityDescriptor
      });
    }
  }

  return results;
}

/**
 * Extracts URLs from CSS values like background-image, mask-image, image-set(), etc.
 */
export function extractCssUrls(cssValue, baseUrl) {
  if (!cssValue || typeof cssValue !== 'string' || cssValue === 'none') return [];
  const urls = [];
  const lower = cssValue.toLowerCase();
  let idx = 0;

  while (idx < cssValue.length) {
    const matchIdx = lower.indexOf('url(', idx);
    if (matchIdx === -1) break;

    let pos = matchIdx + 4;
    while (pos < cssValue.length && /\s/.test(cssValue[pos])) pos++;
    if (pos >= cssValue.length) break;

    const quote = cssValue[pos] === '"' || cssValue[pos] === "'" ? cssValue[pos] : null;
    let raw = '';

    if (quote) {
      pos++;
      const start = pos;
      while (pos < cssValue.length) {
        if (cssValue[pos] === '\\' && pos + 1 < cssValue.length) {
          pos += 2;
          continue;
        }
        if (cssValue[pos] === quote) break;
        pos++;
      }
      raw = cssValue.slice(start, pos).replace(/\\(.)/g, '$1');
      // Advance past closing quote and closing paren
      const closeParen = cssValue.indexOf(')', pos);
      idx = closeParen === -1 ? cssValue.length : closeParen + 1;
    } else {
      const start = pos;
      let depth = 1;
      while (pos < cssValue.length && depth > 0) {
        if (cssValue[pos] === '\\' && pos + 1 < cssValue.length) {
          pos += 2;
          continue;
        }
        if (cssValue[pos] === '(') depth++;
        else if (cssValue[pos] === ')') {
          depth--;
          if (depth === 0) break;
        }
        pos++;
      }
      raw = cssValue.slice(start, pos).trim();
      idx = pos + 1;
    }

    const resolved = resolveUrl(raw, baseUrl);
    if (resolved) urls.push(resolved);
  }

  return urls;
}

export function parseDataUriMeta(dataUri) {
  if (!dataUri || typeof dataUri !== 'string' || !dataUri.startsWith('data:')) {
    return null;
  }
  const commaIdx = dataUri.indexOf(',');
  if (commaIdx === -1) return null;

  const header = dataUri.slice(5, commaIdx);
  const payload = dataUri.slice(commaIdx + 1);
  const parts = header.split(';').map((s) => s.trim()).filter(Boolean);

  let mimeType = 'text/plain';
  let isBase64 = false;

  for (const part of parts) {
    if (part.toLowerCase() === 'base64') {
      isBase64 = true;
    } else if (part.includes('/')) {
      mimeType = part.toLowerCase();
    }
  }

  let byteSize = null;
  if (isBase64) {
    const clean = payload.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    byteSize = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  } else {
    try {
      const decoded = decodeURIComponent(payload);
      byteSize = new TextEncoder().encode(decoded).length;
    } catch {
      byteSize = payload.length;
    }
  }

  return {
    mimeType,
    isBase64,
    byteSize
  };
}

export function normalizeMimeType(rawMime) {
  if (!rawMime || typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function getExtensionFromUrl(url) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('data:')) {
    const meta = parseDataUriMeta(url);
    return meta ? (MIME_TO_EXTENSION[meta.mimeType] || '') : '';
  }
  if (url.startsWith('blob:')) return '';

  try {
    const u = new URL(url);
    const pathname = u.pathname || '';
    const lastSegment = pathname.split('/').filter(Boolean).pop() || '';
    const dotIdx = lastSegment.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < lastSegment.length - 1) {
      const ext = lastSegment.slice(dotIdx + 1).toLowerCase();
      if (/^[a-z0-9]{1,8}$/.test(ext)) {
        return ext;
      }
    }

    // Check common CDN query format parameters
    const formatKeys = ['format', 'fm', 'ext', 'f', 'type'];
    for (const key of formatKeys) {
      const val = u.searchParams.get(key);
      if (val) {
        const cleanVal = val.toLowerCase().replace(/^\./, '');
        if (EXTENSION_TO_MIME[cleanVal]) {
          return cleanVal;
        }
        if (MIME_TO_EXTENSION[cleanVal]) {
          return MIME_TO_EXTENSION[cleanVal];
        }
      }
    }

    const mimeParam = u.searchParams.get('mime') || u.searchParams.get('content_type');
    if (mimeParam) {
      const normalized = normalizeMimeType(mimeParam);
      if (MIME_TO_EXTENSION[normalized]) {
        return MIME_TO_EXTENSION[normalized];
      }
    }
  } catch {
    return '';
  }

  return '';
}

export function inferMediaInfo({
  url,
  mimeType = '',
  tagName = '',
  initiatorType = '',
  hintCategory = ''
}) {
  const isDataUri = typeof url === 'string' && url.startsWith('data:');
  const isBlob = typeof url === 'string' && url.startsWith('blob:');

  let resolvedMime = normalizeMimeType(mimeType);
  let dataMeta = null;
  if (isDataUri) {
    dataMeta = parseDataUriMeta(url);
    if (dataMeta && dataMeta.mimeType && !resolvedMime) {
      resolvedMime = dataMeta.mimeType;
    }
  }

  let extension = getExtensionFromUrl(url);
  if (!extension && resolvedMime && MIME_TO_EXTENSION[resolvedMime]) {
    extension = MIME_TO_EXTENSION[resolvedMime];
  }
  if (!resolvedMime && extension && EXTENSION_TO_MIME[extension]) {
    resolvedMime = EXTENSION_TO_MIME[extension];
  }

  // Classify category
  let category = CATEGORIES.OTHER;
  const tag = (tagName || '').toLowerCase();
  const init = (initiatorType || '').toLowerCase();

  if (MANIFEST_EXTENSIONS.has(extension) ||
    resolvedMime === 'application/vnd.apple.mpegurl' ||
    resolvedMime === 'application/x-mpegurl' ||
    resolvedMime === 'application/dash+xml' ||
    resolvedMime === 'audio/mpegurl' ||
    resolvedMime === 'audio/x-mpegurl'
  ) {
    category = CATEGORIES.OTHER;
  } else if (CAPTION_EXTENSIONS.has(extension) || resolvedMime === 'text/vtt') {
    category = CATEGORIES.OTHER;
  } else if (extension === 'pdf' || resolvedMime === 'application/pdf') {
    category = CATEGORIES.OTHER;
  } else if (resolvedMime.startsWith('image/') || IMAGE_EXTENSIONS.has(extension)) {
    category = CATEGORIES.IMAGE;
  } else if (resolvedMime.startsWith('video/') || VIDEO_EXTENSIONS.has(extension)) {
    category = CATEGORIES.VIDEO;
  } else if (resolvedMime.startsWith('audio/') || AUDIO_EXTENSIONS.has(extension)) {
    category = CATEGORIES.AUDIO;
  } else if (hintCategory && Object.values(CATEGORIES).includes(hintCategory) && hintCategory !== CATEGORIES.ALL) {
    category = hintCategory;
  } else if (tag === 'img' || tag === 'picture' || init === 'img') {
    category = CATEGORIES.IMAGE;
  } else if (tag === 'video' || init === 'video') {
    category = CATEGORIES.VIDEO;
  } else if (tag === 'audio' || init === 'audio') {
    category = CATEGORIES.AUDIO;
  }

  const isGif = extension === 'gif' || resolvedMime === 'image/gif';
  const isManifest = MANIFEST_EXTENSIONS.has(extension) ||
    resolvedMime === 'application/vnd.apple.mpegurl' ||
    resolvedMime === 'application/x-mpegurl' ||
    resolvedMime === 'application/dash+xml';

  let formatLabel = 'MEDIA';
  if (extension === 'm3u8' || resolvedMime.includes('mpegurl')) formatLabel = 'HLS';
  else if (extension === 'mpd' || resolvedMime.includes('dash')) formatLabel = 'DASH';
  else if (extension) formatLabel = extension.toUpperCase();
  else if (resolvedMime) formatLabel = resolvedMime.split('/')[1]?.split('+')[0]?.toUpperCase() || 'MEDIA';
  else if (isBlob) formatLabel = 'BLOB';
  else if (category === CATEGORIES.IMAGE) formatLabel = 'IMG';
  else if (category === CATEGORIES.VIDEO) formatLabel = 'VIDEO';
  else if (category === CATEGORIES.AUDIO) formatLabel = 'AUDIO';

  return {
    category,
    mimeType: resolvedMime,
    extension,
    formatLabel,
    isGif,
    isManifest,
    isBlob,
    isDataUri,
    dataByteSize: dataMeta ? dataMeta.byteSize : null
  };
}

export function sanitizeFilename(name, fallback = 'media_file') {
  if (!name || typeof name !== 'string') return fallback;
  let clean = name
    // Strip ASCII control chars & Windows reserved filename characters
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/^\.+/g, '')
    .trim();

  if (!clean) clean = fallback;

  // Check Windows reserved device names (with or without extension)
  const dotIdx = clean.lastIndexOf('.');
  const stem = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
  const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';

  if (WINDOWS_RESERVED_NAMES.has(stem.toUpperCase())) {
    clean = `_${stem}${ext}`;
  }

  // Clamp filename length preserving extension
  if (clean.length > 120) {
    const safeExt = ext.length <= 12 ? ext : '';
    const maxStem = 120 - safeExt.length;
    clean = `${stem.slice(0, Math.max(1, maxStem))}${safeExt}`;
  }

  return clean;
}

export function extractFilename(url, extension = '', fallbackPrefix = 'media') {
  if (!url || typeof url !== 'string') {
    return sanitizeFilename(`${fallbackPrefix}${extension ? `.${extension}` : ''}`);
  }

  if (url.startsWith('data:')) {
    const ext = extension || getExtensionFromUrl(url) || 'bin';
    return sanitizeFilename(`${fallbackPrefix}_inline.${ext}`);
  }

  if (url.startsWith('blob:')) {
    try {
      const parts = url.split('/');
      const tail = parts[parts.length - 1] || 'stream';
      const ext = extension ? `.${extension}` : '';
      return sanitizeFilename(`${fallbackPrefix}_${tail.slice(0, 24)}${ext}`);
    } catch {
      return sanitizeFilename(`${fallbackPrefix}_blob${extension ? `.${extension}` : ''}`);
    }
  }

  try {
    const u = new URL(url);
    const segments = u.pathname.split('/').filter(Boolean);
    let last = segments.length ? segments[segments.length - 1] : '';
    try {
      last = decodeURIComponent(last);
    } catch {
      // Keep raw segment if malformed percent-encoding
    }

    if (!last || last === '/' || last.length < 2) {
      const hostSlug = u.hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
      last = `${fallbackPrefix}_${hostSlug}`;
    }

    const sanitized = sanitizeFilename(last, fallbackPrefix);
    const hasExt = /\.[a-z0-9]{1,8}$/i.test(sanitized);
    if (!hasExt && extension) {
      return sanitizeFilename(`${sanitized}.${extension}`);
    }
    return sanitized;
  } catch {
    return sanitizeFilename(`${fallbackPrefix}${extension ? `.${extension}` : ''}`);
  }
}

export function sanitizePathSegment(segment) {
  if (!segment || typeof segment !== 'string') return '';
  return segment
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 64);
}

export function buildDownloadFilename(item, settings, customFilename = '', pageHost = '') {
  const baseFilename = sanitizeFilename(
    customFilename || item?.filename || extractFilename(item?.url, item?.extension || ''),
    'media_file'
  );

  const folderParts = [];
  const rootFolder = sanitizePathSegment(settings?.saveSubfolder || '');
  if (rootFolder) {
    folderParts.push(rootFolder);
  }

  if (settings?.groupByDomain) {
    let domain = pageHost;
    if (!domain && item?.url) {
      try {
        domain = new URL(item.url).hostname;
      } catch {
        domain = '';
      }
    }
    const cleanDomain = sanitizePathSegment(domain);
    if (cleanDomain) {
      folderParts.push(cleanDomain);
    }
  }

  folderParts.push(baseFilename);
  return folderParts.join('/');
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes) || bytes <= 0) {
    return '—';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatDimensions(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > 0 && h > 0) return `${w} × ${h}`;
  if (w > 0) return `${w}w`;
  return '—';
}

export function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return '—';
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${mins}:${pad(secs)}`;
}
