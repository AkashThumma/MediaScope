import { CATEGORIES, SOURCE_GROUP_MAP } from './constants.js';
import {
  extractFilename,
  inferMediaInfo,
  normalizeMimeType,
  normalizeUrlForDedup
} from './url-utils.js';

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function getSizeLabelPriority(sizeSource) {
  switch (sizeSource) {
    case 'content-length': return 4;
    case 'data-uri': return 3;
    case 'performance': return 2;
    default: return 0;
  }
}

export function mergeAndDeduplicate(rawItems, options = {}) {
  const { deduplicateExact = true, includeDataUris = true, includeBlobUris = true } = options;
  const map = new Map();
  const keyOccurrences = new Map();
  const output = [];

  for (let i = 0; i < (rawItems?.length || 0); i++) {
    const raw = rawItems[i];
    if (!raw || !raw.url) continue;

    if (!includeDataUris && raw.url.startsWith('data:')) continue;
    if (!includeBlobUris && raw.url.startsWith('blob:')) continue;

    const baseNorm = normalizeUrlForDedup(raw.url);
    const occCount = (keyOccurrences.get(baseNorm) || 0) + 1;
    keyOccurrences.set(baseNorm, occCount);

    const dedupKey = deduplicateExact
      ? baseNorm
      : `${baseNorm}::${occCount}`;

    const inferred = inferMediaInfo({
      url: raw.url,
      mimeType: raw.mimeType,
      tagName: raw.tagName,
      initiatorType: raw.initiatorType,
      hintCategory: raw.hintCategory
    });

    const rawSize = Number(raw.sizeBytes);
    let sizeBytes = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : null;
    let sizeSource = sizeBytes ? (raw.sizeSource || 'performance') : 'unknown';

    if (inferred.isDataUri && inferred.dataByteSize !== null && inferred.dataByteSize > 0) {
      sizeBytes = inferred.dataByteSize;
      sizeSource = 'data-uri';
    }

    const sourceEntry = {
      type: raw.sourceType || 'dom',
      group: SOURCE_GROUP_MAP[raw.sourceType] || 'dom',
      detail: raw.sourceDetail || raw.sourceType || 'DOM',
      selector: raw.selector || '',
      frameUrl: raw.frameUrl || '',
      isIframe: Boolean(raw.isIframe),
      srcsetDescriptor: raw.srcsetDescriptor || ''
    };

    const existing = map.get(dedupKey);
    if (!existing) {
      const width = Number(raw.width) > 0 ? Number(raw.width) : null;
      const height = Number(raw.height) > 0 ? Number(raw.height) : null;
      const renderedWidth = Number(raw.renderedWidth) > 0 ? Number(raw.renderedWidth) : null;
      const renderedHeight = Number(raw.renderedHeight) > 0 ? Number(raw.renderedHeight) : null;

      const deterministicId = deduplicateExact
        ? `ms_${hashString(dedupKey)}`
        : `ms_${hashString(baseNorm)}_${occCount}`;

      const item = {
        id: deterministicId,
        orderIndex: output.length,
        url: raw.url,
        normalizedUrl: normalizeUrlForDedup(raw.url),
        filename: extractFilename(raw.url, inferred.extension),
        category: inferred.category,
        mimeType: inferred.mimeType,
        extension: inferred.extension,
        formatLabel: inferred.formatLabel,
        isGif: inferred.isGif,
        isManifest: inferred.isManifest,
        isBlob: inferred.isBlob,
        isDataUri: inferred.isDataUri,
        isRestrictedIframe: Boolean(raw.isRestrictedIframe),
        isMseLikely: Boolean(raw.isMseLikely),
        width,
        height,
        renderedWidth,
        renderedHeight,
        duration: Number(raw.duration) > 0 ? Number(raw.duration) : null,
        sizeBytes,
        sizeSource,
        alt: raw.alt || '',
        title: raw.title || '',
        posterUrl: raw.posterUrl || '',
        frameUrl: raw.frameUrl || '',
        isIframe: Boolean(raw.isIframe),
        isCurrentSrc: Boolean(raw.isCurrentSrc),
        manifestData: raw.manifestData || null,
        httpHeaders: raw.httpHeaders || null,
        headerProbeStatus: raw.headerProbeStatus || 'idle',
        sources: [sourceEntry],
        sourceGroups: new Set([sourceEntry.group]),
        occurrenceCount: 1
      };

      map.set(dedupKey, item);
      output.push(item);
    } else {
      existing.occurrenceCount += 1;
      existing.sourceGroups.add(sourceEntry.group);

      const hasDuplicateSource = existing.sources.some(
        (s) => s.type === sourceEntry.type &&
          s.detail === sourceEntry.detail &&
          s.frameUrl === sourceEntry.frameUrl &&
          s.srcsetDescriptor === sourceEntry.srcsetDescriptor
      );
      if (!hasDuplicateSource) {
        existing.sources.push(sourceEntry);
      }

      // Upgrade category/mime/extension if existing was generic
      if (existing.category === CATEGORIES.OTHER && inferred.category !== CATEGORIES.OTHER) {
        existing.category = inferred.category;
      }
      if (!existing.mimeType && inferred.mimeType) {
        existing.mimeType = normalizeMimeType(inferred.mimeType);
      }
      if (!existing.extension && inferred.extension) {
        existing.extension = inferred.extension;
        existing.filename = extractFilename(existing.url, existing.extension);
      }
      if (inferred.isGif) existing.isGif = true;
      if (inferred.isManifest) existing.isManifest = true;
      if (existing.formatLabel === 'MEDIA' && inferred.formatLabel !== 'MEDIA') {
        existing.formatLabel = inferred.formatLabel;
      }

      // Upgrade dimensions
      const w = Number(raw.width) > 0 ? Number(raw.width) : null;
      const h = Number(raw.height) > 0 ? Number(raw.height) : null;
      if (w && (!existing.width || w > existing.width)) existing.width = w;
      if (h && (!existing.height || h > existing.height)) existing.height = h;

      const rw = Number(raw.renderedWidth) > 0 ? Number(raw.renderedWidth) : null;
      const rh = Number(raw.renderedHeight) > 0 ? Number(raw.renderedHeight) : null;
      if (rw && !existing.renderedWidth) existing.renderedWidth = rw;
      if (rh && !existing.renderedHeight) existing.renderedHeight = rh;

      if (!existing.duration && Number(raw.duration) > 0) {
        existing.duration = Number(raw.duration);
      }

      // Upgrade size if better source
      if (sizeBytes && getSizeLabelPriority(sizeSource) >= getSizeLabelPriority(existing.sizeSource)) {
        if (!existing.sizeBytes || getSizeLabelPriority(sizeSource) > getSizeLabelPriority(existing.sizeSource)) {
          existing.sizeBytes = sizeBytes;
          existing.sizeSource = sizeSource;
        }
      }

      if (!existing.alt && raw.alt) existing.alt = raw.alt;
      if (!existing.title && raw.title) existing.title = raw.title;
      if (!existing.posterUrl && raw.posterUrl) existing.posterUrl = raw.posterUrl;
      if (raw.isCurrentSrc) existing.isCurrentSrc = true;
      if (raw.isMseLikely) existing.isMseLikely = true;
      if (!existing.manifestData && raw.manifestData) existing.manifestData = raw.manifestData;
    }
  }

  for (const item of output) {
    item.sourceGroupsList = Array.from(item.sourceGroups);
    delete item.sourceGroups;
  }

  return output;
}

export function matchesFormatFilter(item, formatFilter) {
  if (!formatFilter || formatFilter === 'all') return true;
  const ext = (item.extension || '').toLowerCase();
  const mime = (item.mimeType || '').toLowerCase();

  switch (formatFilter) {
    case 'gif': return item.isGif || ext === 'gif';
    case 'svg': return ext === 'svg' || ext === 'svgz' || mime === 'image/svg+xml';
    case 'png': return ext === 'png' || ext === 'apng' || mime === 'image/png';
    case 'jpg': return ext === 'jpg' || ext === 'jpeg' || ext === 'jpe' || mime === 'image/jpeg';
    case 'webp': return ext === 'webp' || mime === 'image/webp';
    case 'avif': return ext === 'avif' || mime === 'image/avif';
    case 'mp4': return ext === 'mp4' || ext === 'm4v' || mime === 'video/mp4';
    case 'webm': return ext === 'webm' || mime === 'video/webm';
    case 'hls': return ext === 'm3u8' || mime.includes('mpegurl');
    case 'dash': return ext === 'mpd' || mime.includes('dash');
    case 'mp3': return ext === 'mp3' || mime === 'audio/mpeg';
    case 'audio-other': return item.category === CATEGORIES.AUDIO && ext !== 'mp3';
    case 'pdf': return ext === 'pdf' || mime === 'application/pdf';
    case 'data-blob': return item.isDataUri || item.isBlob;
    default: return ext === formatFilter;
  }
}

export function filterMediaItems(items, filters = {}) {
  const {
    category = CATEGORIES.ALL,
    search = '',
    format = 'all',
    source = 'all',
    minDimension = 'all',
    minSizeBytes = 0,
    hideTinyIcons = false
  } = filters;

  const query = search.trim().toLowerCase();

  return items.filter((item) => {
    if (category !== CATEGORIES.ALL && item.category !== category) {
      return false;
    }

    if (format !== 'all' && !matchesFormatFilter(item, format)) {
      return false;
    }

    if (source !== 'all') {
      const groups = item.sourceGroupsList || [];
      if (!groups.includes(source)) return false;
    }

    const maxDim = Math.max(item.width || 0, item.height || 0);
    if (hideTinyIcons && item.category === CATEGORIES.IMAGE && maxDim > 0 && maxDim < 32) {
      return false;
    }

    if (minDimension === 'hide-tiny' && maxDim > 0 && maxDim < 48) return false;
    if (minDimension === 'medium' && maxDim < 200) return false;
    if (minDimension === 'hd' && maxDim < 720) return false;

    if (minSizeBytes > 0 && (!item.sizeBytes || item.sizeBytes < minSizeBytes)) {
      return false;
    }

    if (query) {
      const haystack = [
        item.url,
        item.filename,
        item.alt,
        item.title,
        item.mimeType,
        item.formatLabel,
        ...(item.sources || []).map((s) => `${s.detail} ${s.selector}`)
      ].join(' ').toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });
}

export function sortMediaItems(items, sortBy = 'order') {
  const copy = [...items];
  const area = (item) => (item.width || 0) * (item.height || 0);

  copy.sort((a, b) => {
    switch (sortBy) {
      case 'size-desc':
        return (b.sizeBytes || -1) - (a.sizeBytes || -1) || a.orderIndex - b.orderIndex;
      case 'size-asc': {
        const sa = a.sizeBytes ?? Number.MAX_SAFE_INTEGER;
        const sb = b.sizeBytes ?? Number.MAX_SAFE_INTEGER;
        return sa - sb || a.orderIndex - b.orderIndex;
      }
      case 'resolution-desc':
        return area(b) - area(a) || (b.width || 0) - (a.width || 0) || a.orderIndex - b.orderIndex;
      case 'resolution-asc': {
        const aa = area(a) || Number.MAX_SAFE_INTEGER;
        const ab = area(b) || Number.MAX_SAFE_INTEGER;
        return aa - ab || a.orderIndex - b.orderIndex;
      }
      case 'name-asc':
        return a.filename.localeCompare(b.filename) || a.orderIndex - b.orderIndex;
      case 'name-desc':
        return b.filename.localeCompare(a.filename) || a.orderIndex - b.orderIndex;
      case 'type-asc':
        return a.formatLabel.localeCompare(b.formatLabel) || a.filename.localeCompare(b.filename);
      case 'order':
      default:
        return a.orderIndex - b.orderIndex;
    }
  });

  return copy;
}

export function computeCategoryCounts(items, filters = {}) {
  const baseFiltered = filterMediaItems(items, { ...filters, category: CATEGORIES.ALL });
  const counts = {
    all: baseFiltered.length,
    image: 0,
    video: 0,
    audio: 0,
    other: 0
  };
  for (const item of baseFiltered) {
    if (counts[item.category] !== undefined) {
      counts[item.category] += 1;
    } else {
      counts.other += 1;
    }
  }
  return counts;
}
