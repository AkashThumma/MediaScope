import { resolveUrl } from './url-utils.js';

/**
 * Parses an HLS attribute list like:
 * BANDWIDTH=2400000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
 */
export function parseHlsAttributes(attrString) {
  const attrs = {};
  if (!attrString || typeof attrString !== 'string') return attrs;

  let i = 0;
  const len = attrString.length;
  while (i < len) {
    while (i < len && (attrString[i] === ' ' || attrString[i] === ',')) i++;
    if (i >= len) break;

    const eqIdx = attrString.indexOf('=', i);
    if (eqIdx === -1) break;

    const key = attrString.slice(i, eqIdx).trim().toUpperCase();
    i = eqIdx + 1;

    let value = '';
    if (attrString[i] === '"') {
      i++;
      const start = i;
      while (i < len && attrString[i] !== '"') i++;
      value = attrString.slice(start, i);
      if (attrString[i] === '"') i++;
    } else {
      const start = i;
      while (i < len && attrString[i] !== ',') i++;
      value = attrString.slice(start, i).trim();
    }

    attrs[key] = value;
  }
  return attrs;
}

export function parseHlsManifest(text, manifestUrl) {
  if (!text || typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) {
    return null;
  }

  const variants = [];
  const renditions = [];
  const segments = [];
  const keys = [];
  let targetDuration = null;
  let playlistType = null;
  let totalDuration = 0;
  let initMapUrl = null;
  let pendingStreamInf = null;
  let pendingSegmentDuration = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      const resParts = attrs.RESOLUTION ? attrs.RESOLUTION.split('x') : [];
      pendingStreamInf = {
        bandwidth: attrs.BANDWIDTH ? parseInt(attrs.BANDWIDTH, 10) : null,
        averageBandwidth: attrs['AVERAGE-BANDWIDTH'] ? parseInt(attrs['AVERAGE-BANDWIDTH'], 10) : null,
        width: resParts.length === 2 ? parseInt(resParts[0], 10) : null,
        height: resParts.length === 2 ? parseInt(resParts[1], 10) : null,
        frameRate: attrs['FRAME-RATE'] ? parseFloat(attrs['FRAME-RATE']) : null,
        codecs: attrs.CODECS || '',
        audioGroup: attrs.AUDIO || '',
        subtitlesGroup: attrs.SUBTITLES || '',
        name: attrs.NAME || ''
      };
      continue;
    }

    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-I-FRAME-STREAM-INF:'.length));
      const resParts = attrs.RESOLUTION ? attrs.RESOLUTION.split('x') : [];
      const uri = attrs.URI ? resolveUrl(attrs.URI, manifestUrl) : null;
      if (uri) {
        variants.push({
          type: 'i-frame',
          url: uri,
          bandwidth: attrs.BANDWIDTH ? parseInt(attrs.BANDWIDTH, 10) : null,
          width: resParts.length === 2 ? parseInt(resParts[0], 10) : null,
          height: resParts.length === 2 ? parseInt(resParts[1], 10) : null,
          codecs: attrs.CODECS || ''
        });
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-MEDIA:'.length));
      renditions.push({
        mediaType: attrs.TYPE || '',
        groupId: attrs['GROUP-ID'] || '',
        name: attrs.NAME || '',
        language: attrs.LANGUAGE || '',
        isDefault: attrs.DEFAULT === 'YES',
        url: attrs.URI ? resolveUrl(attrs.URI, manifestUrl) : null
      });
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-KEY:'.length));
      if (attrs.METHOD && attrs.METHOD !== 'NONE') {
        keys.push({
          method: attrs.METHOD,
          keyFormat: attrs.KEYFORMAT || 'identity',
          uri: attrs.URI ? resolveUrl(attrs.URI, manifestUrl) : null
        });
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        initMapUrl = resolveUrl(attrs.URI, manifestUrl);
      }
      continue;
    }

    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const val = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(val)) targetDuration = val;
      continue;
    }

    if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      playlistType = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim();
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const durText = line.slice('#EXTINF:'.length).split(',')[0];
      const dur = parseFloat(durText);
      if (Number.isFinite(dur)) {
        pendingSegmentDuration = dur;
        totalDuration += dur;
      }
      continue;
    }

    if (!line.startsWith('#')) {
      const resolved = resolveUrl(line, manifestUrl);
      if (pendingStreamInf) {
        if (resolved) {
          variants.push({
            type: 'stream',
            url: resolved,
            ...pendingStreamInf
          });
        }
        pendingStreamInf = null;
      } else if (resolved) {
        segments.push({
          url: resolved,
          duration: pendingSegmentDuration
        });
        pendingSegmentDuration = null;
      }
    }
  }

  const isMaster = variants.length > 0;
  return {
    protocol: 'HLS',
    manifestUrl,
    isMaster,
    playlistType: playlistType || (isMaster ? 'MASTER' : 'MEDIA'),
    targetDuration,
    totalDuration: totalDuration > 0 ? Math.round(totalDuration * 100) / 100 : null,
    variantCount: variants.length,
    segmentCount: segments.length,
    initMapUrl,
    hasEncryption: keys.length > 0,
    encryptionKeys: keys,
    variants: variants.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0)),
    renditions,
    segments,
    sampleSegments: segments.slice(0, 10)
  };
}

function parseXmlAttributes(attrText) {
  const attrs = {};
  if (!attrText) return attrs;
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

export function parseIso8601Duration(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(iso.trim());
  if (!match) return null;
  const days = parseFloat(match[1] || '0');
  const hours = parseFloat(match[2] || '0');
  const mins = parseFloat(match[3] || '0');
  const secs = parseFloat(match[4] || '0');
  const total = days * 86400 + hours * 3600 + mins * 60 + secs;
  return total > 0 ? Math.round(total * 100) / 100 : null;
}

const DRM_UUID_MAP = Object.freeze({
  'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed': 'Widevine',
  'urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95': 'PlayReady',
  'urn:uuid:94ce86fb-07ff-4f43-adb8-93d2fa968ca2': 'FairPlay',
  'urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e': 'ClearKey',
  'urn:mpeg:dash:mp4protection:2011': 'CENC (MP4Protection)'
});

/**
 * Lightweight, DOMParser-free DASH MPD parser safe in MV3 service workers & Node.
 */
export function parseDashManifest(xmlText, manifestUrl) {
  if (!xmlText || typeof xmlText !== 'string' || !/<MPD[\s>]/i.test(xmlText)) {
    return null;
  }

  const mpdOpen = /<MPD\b([^>]*)>/i.exec(xmlText);
  const mpdAttrs = parseXmlAttributes(mpdOpen ? mpdOpen[1] : '');

  const duration = parseIso8601Duration(mpdAttrs.mediaPresentationDuration);
  const streamType = mpdAttrs.type || 'static';

  // Extract BaseURL tags
  const baseUrls = [];
  const baseRe = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/gi;
  let bm;
  while ((bm = baseRe.exec(xmlText)) !== null) {
    const resolved = resolveUrl(bm[1].trim(), manifestUrl);
    if (resolved && !baseUrls.includes(resolved)) {
      baseUrls.push(resolved);
    }
  }

  // Extract ContentProtection schemes
  const drmSystems = new Set();
  const cpRe = /<ContentProtection\b([^>]*)\/?>/gi;
  let cpm;
  while ((cpm = cpRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttributes(cpm[1]);
    const scheme = (attrs.schemeIdUri || '').toLowerCase();
    const label = DRM_UUID_MAP[scheme] || attrs.value || attrs.schemeIdUri;
    if (label) drmSystems.add(label);
  }

  // Extract AdaptationSets and Representations
  const variants = [];
  const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let am;
  while ((am = adaptRe.exec(xmlText)) !== null) {
    const adaptAttrs = parseXmlAttributes(am[1]);
    const adaptBody = am[2];
    const adaptBaseMatch = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i.exec(adaptBody);
    const adaptBase = adaptBaseMatch ? resolveUrl(adaptBaseMatch[1].trim(), manifestUrl) : null;

    const repRe = /<Representation\b([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let rm;
    while ((rm = repRe.exec(adaptBody)) !== null) {
      const repAttrs = parseXmlAttributes(rm[1]);
      const repBody = rm[2] || '';
      const repBaseMatch = /<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i.exec(repBody);
      const repBase = repBaseMatch
        ? resolveUrl(repBaseMatch[1].trim(), adaptBase || manifestUrl)
        : adaptBase;

      const bandwidth = repAttrs.bandwidth ? parseInt(repAttrs.bandwidth, 10) : null;
      const width = repAttrs.width ? parseInt(repAttrs.width, 10) : null;
      const height = repAttrs.height ? parseInt(repAttrs.height, 10) : null;
      const mimeType = repAttrs.mimeType || adaptAttrs.mimeType || '';
      const codecs = repAttrs.codecs || adaptAttrs.codecs || '';
      const contentType = adaptAttrs.contentType || (mimeType ? mimeType.split('/')[0] : '');

      variants.push({
        type: contentType || 'representation',
        id: repAttrs.id || '',
        url: repBase || null,
        bandwidth,
        width,
        height,
        frameRate: repAttrs.frameRate || adaptAttrs.frameRate || '',
        mimeType,
        codecs,
        lang: adaptAttrs.lang || ''
      });
    }
  }

  return {
    protocol: 'DASH',
    manifestUrl,
    playlistType: streamType.toUpperCase(),
    totalDuration: duration,
    variantCount: variants.length,
    baseUrls,
    hasEncryption: drmSystems.size > 0,
    drmSystems: Array.from(drmSystems),
    variants: variants.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))
  };
}

export function extractJsonLdMedia(jsonText, baseUrl) {
  if (!jsonText || typeof jsonText !== 'string') return [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const found = [];
  const seen = new WeakSet();

  function walk(node, contextLabel = '') {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, contextLabel);
      return;
    }

    const typeRaw = node['@type'];
    const typeStr = Array.isArray(typeRaw) ? typeRaw.join(',') : String(typeRaw || '');
    const label = node.name || node.caption || node.description || contextLabel || '';

    const pushUrl = (raw, hintCategory, extra = {}) => {
      const resolved = resolveUrl(raw, baseUrl);
      if (!resolved) return;
      found.push({
        url: resolved,
        sourceType: 'json-ld',
        sourceDetail: typeStr ? `JSON-LD ${typeStr}` : 'JSON-LD',
        hintCategory,
        alt: typeof label === 'string' ? label.slice(0, 200) : '',
        width: parseInt(extra.width || node.width, 10) || null,
        height: parseInt(extra.height || node.height, 10) || null,
        mimeType: typeof (extra.mimeType || node.encodingFormat) === 'string'
          ? (extra.mimeType || node.encodingFormat)
          : '',
        duration: parseIso8601Duration(node.duration)
      });
    };

    if (/ImageObject/i.test(typeStr)) {
      if (typeof node.contentUrl === 'string') pushUrl(node.contentUrl, 'image');
      if (typeof node.url === 'string') pushUrl(node.url, 'image');
    } else if (/VideoObject/i.test(typeStr)) {
      if (typeof node.contentUrl === 'string') pushUrl(node.contentUrl, 'video');
      if (typeof node.embedUrl === 'string' && /\.(mp4|webm|m3u8|mpd)(\?|$)/i.test(node.embedUrl)) {
        pushUrl(node.embedUrl, 'video');
      }
    } else if (/AudioObject/i.test(typeStr)) {
      if (typeof node.contentUrl === 'string') pushUrl(node.contentUrl, 'audio');
    } else if (/MediaObject/i.test(typeStr) && typeof node.contentUrl === 'string') {
      pushUrl(node.contentUrl, '');
    }

    const fieldHints = [
      ['contentUrl', ''],
      ['thumbnailUrl', 'image'],
      ['image', 'image'],
      ['thumbnail', 'image'],
      ['video', 'video'],
      ['audio', 'audio'],
      ['associatedMedia', ''],
      ['encoding', '']
    ];

    for (const [key, hint] of fieldHints) {
      const val = node[key];
      if (!val) continue;
      if (typeof val === 'string') {
        if (key === 'contentUrl' && /ImageObject|VideoObject|AudioObject|MediaObject/i.test(typeStr)) {
          continue; // already added above
        }
        pushUrl(val, hint);
      } else if (Array.isArray(val)) {
        for (const el of val) {
          if (typeof el === 'string') pushUrl(el, hint);
          else walk(el, label);
        }
      } else if (typeof val === 'object') {
        walk(val, label);
      }
    }

    if (node['@graph']) walk(node['@graph'], label);
  }

  walk(parsed);
  return found;
}
