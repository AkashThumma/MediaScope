(() => {
  if (globalThis.__MEDIA_SCOPE_SCANNER__) {
    return;
  }

  const MAX_STYLE_NODES = 4000;
  const MAX_STYLE_MS = 120;
  const MAX_INLINE_SCRIPT_CHARS = 180000;
  const MAX_OBSERVER_ENTRIES = 4000;

  const observedResourceEntries = [];
  const observedResourceUrls = new Set();
  const observedDomUrls = new Set();
  const observedDomRecords = [];
  let observersInitialized = false;

  const ASCII_SPACE_RE = /^[\t\n\f\r ]$/;

  function resolveUrl(rawUrl, baseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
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
      const u = new URL(trimmed, baseUrl || document.baseURI);
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'file:') {
        return null;
      }
      return u.href;
    } catch {
      return null;
    }
  }

  function parseSrcset(srcsetValue, baseUrl) {
    if (!srcsetValue || typeof srcsetValue !== 'string') return [];
    const input = srcsetValue.trim();
    if (!input) return [];
    const results = [];
    const len = input.length;
    let i = 0;

    while (i < len) {
      while (i < len && (ASCII_SPACE_RE.test(input[i]) || input[i] === ',')) i++;
      if (i >= len) break;

      const urlStart = i;
      while (i < len && !ASCII_SPACE_RE.test(input[i])) {
        if (input[i] === ',' && !input.slice(urlStart, i + 1).toLowerCase().startsWith('data:')) {
          const rest = input.slice(i + 1);
          if (/^(https?:\/\/|\/\/|data:|blob:|\/)/i.test(rest)) break;
        }
        i++;
      }

      let rawUrl = input.slice(urlStart, i);
      let endedByComma = false;
      while (rawUrl.endsWith(',')) {
        rawUrl = rawUrl.slice(0, -1);
        endedByComma = true;
      }
      if (i < len && input[i] === ',') {
        endedByComma = true;
        i++;
      }

      let descriptor = '';
      let widthDescriptor = null;
      if (!endedByComma) {
        while (i < len && ASCII_SPACE_RE.test(input[i])) i++;
        const descStart = i;
        let descEnd = i;
        let depth = 0;
        while (i < len) {
          const ch = input[i];
          if (ch === '(') depth++;
          else if (ch === ')' && depth > 0) depth--;
          else if (ch === ',' && depth === 0) {
            descEnd = i;
            i++;
            break;
          }
          i++;
          descEnd = i;
        }
        descriptor = input.slice(descStart, descEnd).trim();
        if (descriptor) {
          for (const part of descriptor.split(/\s+/)) {
            const wm = /^(\d+)w$/i.exec(part);
            if (wm) {
              widthDescriptor = parseInt(wm[1], 10);
              break;
            }
          }
        }
      }

      const resolved = resolveUrl(rawUrl, baseUrl);
      if (resolved) {
        results.push({
          url: resolved,
          descriptor: descriptor || '1x',
          widthDescriptor
        });
      }
    }
    return results;
  }

  function extractCssUrls(cssValue, baseUrl) {
    if (!cssValue || typeof cssValue !== 'string' || cssValue === 'none') return [];
    const urls = [];
    const lower = cssValue.toLowerCase();
    let idx = 0;

    while (idx < cssValue.length) {
      const mIdx = lower.indexOf('url(', idx);
      if (mIdx === -1) break;
      let pos = mIdx + 4;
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
        const closeIdx = cssValue.indexOf(')', pos);
        idx = closeIdx === -1 ? cssValue.length : closeIdx + 1;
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

  function getSelector(el) {
    if (!el || !el.tagName) return '';
    let sel = el.tagName.toLowerCase();
    if (el.id && typeof el.id === 'string') {
      sel += `#${el.id.slice(0, 40)}`;
    }
    if (el.className && typeof el.className === 'string') {
      const classes = el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (classes.length) {
        sel += `.${classes.map((c) => c.slice(0, 24)).join('.')}`;
      }
    }
    return sel;
  }

  function looksLikeMediaUrl(url, initiatorType) {
    if (!url) return false;
    const init = (initiatorType || '').toLowerCase();
    if (init === 'img' || init === 'video' || init === 'audio' || init === 'image') return true;
    const lower = url.toLowerCase();
    if (lower.startsWith('data:image/') || lower.startsWith('data:video/') || lower.startsWith('data:audio/')) {
      return true;
    }
    return /\.(jpg|jpeg|jpe|jfif|png|apng|gif|webp|avif|svg|ico|bmp|tiff?|heic|jxl|mp4|m4v|webm|ogv|mov|mkv|avi|flv|ts|m4s|mp3|wav|ogg|oga|opus|aac|m4a|flac|weba|m3u8|mpd|vtt|srt|pdf)(\?|#|$)/i.test(lower) ||
      /[?&](format|fm|ext|mime|type)=(jpg|jpeg|png|gif|webp|avif|mp4|webm|mov|mp3|m4a|m3u8|mpd|pdf|image|video|audio)/i.test(lower) ||
      /[?&]mime=(video|audio|image)(?:%2f|\/)[a-z0-9.+-]+/i.test(lower);
  }

  function parseIsoDuration(iso) {
    if (!iso || typeof iso !== 'string') return null;
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(iso.trim());
    if (!m) return null;
    const total =
      parseFloat(m[1] || '0') * 86400 +
      parseFloat(m[2] || '0') * 3600 +
      parseFloat(m[3] || '0') * 60 +
      parseFloat(m[4] || '0');
    return total > 0 ? Math.round(total * 100) / 100 : null;
  }

  function extractJsonLd(jsonText, baseUrl, frameUrl, isIframe) {
    const items = [];
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return items;
    }
    const seen = new WeakSet();
    function walk(node, contextLabel) {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const el of node) walk(el, contextLabel);
        return;
      }
      const rawType = node['@type'];
      const typeStr = Array.isArray(rawType) ? rawType.join(',') : String(rawType || '');
      const label = typeof (node.name || node.caption) === 'string'
        ? (node.name || node.caption).slice(0, 180)
        : contextLabel;

      const add = (raw, hintCategory) => {
        const resolved = resolveUrl(raw, baseUrl);
        if (!resolved) return;
        items.push({
          url: resolved,
          sourceType: 'json-ld',
          sourceDetail: typeStr ? `JSON-LD ${typeStr}` : 'JSON-LD',
          hintCategory,
          alt: label || '',
          width: parseInt(node.width, 10) || null,
          height: parseInt(node.height, 10) || null,
          mimeType: typeof node.encodingFormat === 'string' ? node.encodingFormat : '',
          duration: parseIsoDuration(node.duration),
          frameUrl,
          isIframe
        });
      };

      if (/ImageObject/i.test(typeStr)) {
        if (typeof node.contentUrl === 'string') add(node.contentUrl, 'image');
        if (typeof node.url === 'string') add(node.url, 'image');
      } else if (/VideoObject/i.test(typeStr)) {
        if (typeof node.contentUrl === 'string') add(node.contentUrl, 'video');
        if (typeof node.embedUrl === 'string' && /\.(mp4|webm|m3u8|mpd)(\?|$)/i.test(node.embedUrl)) {
          add(node.embedUrl, 'video');
        }
      } else if (/AudioObject/i.test(typeStr)) {
        if (typeof node.contentUrl === 'string') add(node.contentUrl, 'audio');
      }

      const fields = [
        ['thumbnailUrl', 'image'],
        ['image', 'image'],
        ['thumbnail', 'image'],
        ['video', 'video'],
        ['audio', 'audio'],
        ['associatedMedia', ''],
        ['encoding', '']
      ];
      for (const [key, hint] of fields) {
        const val = node[key];
        if (!val) continue;
        if (typeof val === 'string') add(val, hint);
        else if (Array.isArray(val)) {
          for (const entry of val) {
            if (typeof entry === 'string') add(entry, hint);
            else walk(entry, label);
          }
        } else if (typeof val === 'object') {
          walk(val, label);
        }
      }
      if (node['@graph']) walk(node['@graph'], label);
    }
    walk(parsed, '');
    return items;
  }

  function recordDynamicElement(el) {
    if (!el || el.nodeType !== 1) return;
    const tag = el.tagName?.toLowerCase();
    const baseUri = el.ownerDocument?.baseURI || document.baseURI;
    const frameUrl = location.href;
    const isIframe = window !== window.top;

    const addDynamic = (rawUrl, sourceType, sourceDetail, hintCategory, extra = {}) => {
      const resolved = resolveUrl(rawUrl, baseUri);
      if (!resolved || observedDomUrls.has(`${sourceType}::${resolved}`)) return;
      observedDomUrls.add(`${sourceType}::${resolved}`);
      if (observedDomRecords.length < MAX_OBSERVER_ENTRIES) {
        observedDomRecords.push({
          url: resolved,
          sourceType,
          sourceDetail,
          hintCategory,
          selector: getSelector(el),
          frameUrl,
          isIframe,
          ...extra
        });
      }
    };

    if (tag === 'img') {
      if (el.currentSrc) addDynamic(el.currentSrc, 'dom-img', 'Mutation <img> currentSrc', 'image');
      if (el.getAttribute('src')) addDynamic(el.getAttribute('src'), 'dom-img', 'Mutation <img> src', 'image');
    } else if (tag === 'video') {
      const hasSources = typeof el.querySelectorAll === 'function' && el.querySelectorAll('source').length > 0;
      if (el.currentSrc) {
        addDynamic(el.currentSrc, 'dom-video', 'Mutation <video> currentSrc', 'video', {
          isMseLikely: el.currentSrc.startsWith('blob:') && !hasSources
        });
      }
      const rawVidSrc = el.getAttribute('src');
      if (rawVidSrc) {
        addDynamic(rawVidSrc, 'dom-video', 'Mutation <video> src', 'video', {
          isMseLikely: rawVidSrc.startsWith('blob:') && !hasSources
        });
      }
      if (el.getAttribute('poster')) addDynamic(el.getAttribute('poster'), 'dom-poster', 'Mutation <video> poster', 'image');
    } else if (tag === 'audio') {
      if (el.currentSrc) addDynamic(el.currentSrc, 'dom-audio', 'Mutation <audio> currentSrc', 'audio');
      if (el.getAttribute('src')) addDynamic(el.getAttribute('src'), 'dom-audio', 'Mutation <audio> src', 'audio');
    } else if (tag === 'source') {
      const parentTag = el.parentElement?.tagName?.toLowerCase() || '';
      const hint = parentTag === 'video' ? 'video' : parentTag === 'audio' ? 'audio' : 'image';
      if (el.getAttribute('src')) addDynamic(el.getAttribute('src'), 'dom-picture', `Mutation <source> (${parentTag})`, hint);
    }
  }

  function startObserver() {
    if (observersInitialized) return;
    observersInitialized = true;

    try {
      if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
        performance.setResourceTimingBufferSize(5000);
      }
    } catch {
      // Ignore if unsupported
    }

    try {
      if (typeof PerformanceObserver !== 'undefined') {
        const po = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry?.name || observedResourceUrls.has(entry.name)) continue;
            if (!looksLikeMediaUrl(entry.name, entry.initiatorType)) continue;
            observedResourceUrls.add(entry.name);
            if (observedResourceEntries.length < MAX_OBSERVER_ENTRIES) {
              const byteSize = entry.encodedBodySize > 0
                ? entry.encodedBodySize
                : entry.decodedBodySize > 0
                  ? entry.decodedBodySize
                  : entry.transferSize > 0
                    ? entry.transferSize
                    : null;
              observedResourceEntries.push({
                url: entry.name,
                initiatorType: entry.initiatorType || 'other',
                sizeBytes: byteSize,
                sizeSource: byteSize ? 'performance' : 'unknown'
              });
            }
          }
        });
        po.observe({ type: 'resource', buffered: true });
      }
    } catch {
      // PerformanceObserver with buffered: true unsupported in restricted context
    }

    try {
      if (typeof MutationObserver !== 'undefined' && document.documentElement) {
        const mo = new MutationObserver((mutations) => {
          for (const m of mutations) {
            if (m.type === 'attributes' && m.target) {
              recordDynamicElement(m.target);
            } else if (m.type === 'childList') {
              for (const node of m.addedNodes) {
                if (node.nodeType === 1) {
                  recordDynamicElement(node);
                  if (node.querySelectorAll) {
                    const nested = node.querySelectorAll('img, video, audio, source');
                    for (let k = 0; k < Math.min(nested.length, 40); k++) {
                      recordDynamicElement(nested[k]);
                    }
                  }
                }
              }
            }
          }
        });
        mo.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['src', 'srcset', 'poster', 'data-src']
        });
      }
    } catch {
      // Ignore observer restrictions
    }
  }

  function collectSearchRoots(doc) {
    const roots = [doc];
    const startTime = typeof performance !== 'undefined' ? performance.now() : 0;
    const queue = [];

    try {
      const topEls = doc.body ? doc.body.getElementsByTagName('*') : [];
      const limit = Math.min(topEls.length, 4000);
      for (let i = 0; i < limit; i++) {
        if ((i & 127) === 0 && typeof performance !== 'undefined' && performance.now() - startTime > 80) break;
        if (topEls[i].shadowRoot) {
          queue.push(topEls[i].shadowRoot);
        }
      }
      while (queue.length && roots.length < 200) {
        if (typeof performance !== 'undefined' && performance.now() - startTime > 100) break;
        const sr = queue.shift();
        roots.push(sr);
        const inner = sr.querySelectorAll ? sr.querySelectorAll('*') : [];
        const innerLimit = Math.min(inner.length, 500);
        for (let j = 0; j < innerLimit; j++) {
          if (inner[j].shadowRoot) queue.push(inner[j].shadowRoot);
        }
      }
    } catch {
      // Ignore shadowRoot traversal failures
    }
    return roots;
  }

  function queryAllInRoots(roots, selector) {
    const out = [];
    for (const r of roots) {
      if (!r || typeof r.querySelectorAll !== 'function') continue;
      try {
        const list = r.querySelectorAll(selector);
        for (const el of list) out.push(el);
      } catch {
        // Ignore invalid selector in root
      }
    }
    return out;
  }

  function scanDocument(doc, options, visitedDocs, collector) {
    if (!doc || visitedDocs.has(doc)) return;
    visitedDocs.add(doc);

    const frameUrl = doc.location ? doc.location.href : location.href;
    const baseUrl = doc.baseURI || frameUrl;
    const isIframe = doc !== document || window !== window.top;
    const items = collector.items;
    const iframes = collector.iframes;
    const roots = collectSearchRoots(doc);

    const pushItem = (item) => {
      if (!item || !item.url) return;
      items.push({
        ...item,
        frameUrl: item.frameUrl || frameUrl,
        isIframe: item.isIframe ?? isIframe
      });
    };

    // 1. <img> elements (src, currentSrc, srcset, lazy attributes)
    const lazyUrlAttrs = ['data-src', 'data-original', 'data-lazy-src', 'data-hi-res-src', 'data-url', 'data-image'];
    const lazySrcsetAttrs = ['data-srcset', 'data-lazy-srcset'];

    const imgs = queryAllInRoots(roots, 'img');
    for (const img of imgs) {
      const selector = getSelector(img);
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      const cw = img.clientWidth || 0;
      const ch = img.clientHeight || 0;
      const alt = (img.alt || '').trim();
      const title = (img.title || '').trim();

      const curr = resolveUrl(img.currentSrc, baseUrl);
      if (curr) {
        pushItem({
          url: curr,
          sourceType: 'dom-img',
          sourceDetail: '<img> currentSrc',
          tagName: 'img',
          hintCategory: 'image',
          width: nw || null,
          height: nh || null,
          renderedWidth: cw || null,
          renderedHeight: ch || null,
          alt,
          title,
          selector,
          isCurrentSrc: true
        });
      }

      const rawSrc = img.getAttribute('src');
      const resolvedSrc = resolveUrl(rawSrc, baseUrl);
      if (resolvedSrc) {
        pushItem({
          url: resolvedSrc,
          sourceType: 'dom-img',
          sourceDetail: '<img> src',
          tagName: 'img',
          hintCategory: 'image',
          width: resolvedSrc === curr ? nw || null : null,
          height: resolvedSrc === curr ? nh || null : null,
          renderedWidth: cw || null,
          renderedHeight: ch || null,
          alt,
          title,
          selector,
          isCurrentSrc: resolvedSrc === curr
        });
      }

      for (const attr of lazyUrlAttrs) {
        const val = img.getAttribute(attr);
        const resolved = resolveUrl(val, baseUrl);
        if (resolved) {
          pushItem({
            url: resolved,
            sourceType: 'dom-img',
            sourceDetail: `<img> ${attr}`,
            tagName: 'img',
            hintCategory: 'image',
            renderedWidth: cw || null,
            renderedHeight: ch || null,
            alt,
            title,
            selector
          });
        }
      }

      const srcsetVal = img.getAttribute('srcset');
      if (srcsetVal) {
        for (const cand of parseSrcset(srcsetVal, baseUrl)) {
          pushItem({
            url: cand.url,
            sourceType: 'dom-srcset',
            sourceDetail: `<img> srcset (${cand.descriptor})`,
            srcsetDescriptor: cand.descriptor,
            tagName: 'img',
            hintCategory: 'image',
            width: cand.widthDescriptor || (cand.url === curr ? nw || null : null),
            height: cand.url === curr ? nh || null : null,
            alt,
            title,
            selector,
            isCurrentSrc: cand.url === curr
          });
        }
      }

      for (const attr of lazySrcsetAttrs) {
        const val = img.getAttribute(attr);
        if (val) {
          for (const cand of parseSrcset(val, baseUrl)) {
            pushItem({
              url: cand.url,
              sourceType: 'dom-srcset',
              sourceDetail: `<img> ${attr} (${cand.descriptor})`,
              srcsetDescriptor: cand.descriptor,
              tagName: 'img',
              hintCategory: 'image',
              width: cand.widthDescriptor || null,
              alt,
              title,
              selector
            });
          }
        }
      }
    }

    // 2. <picture> and <source>
    const pictures = queryAllInRoots(roots, 'picture');
    for (const pic of pictures) {
      const picImg = pic.querySelector('img');
      const alt = picImg ? (picImg.alt || '').trim() : '';
      const sources = pic.querySelectorAll('source');
      for (const source of sources) {
        const selector = getSelector(source);
        const mimeType = source.getAttribute('type') || '';
        const srcset = source.getAttribute('srcset') || source.getAttribute('data-srcset') || '';
        const src = source.getAttribute('src');

        if (srcset) {
          for (const cand of parseSrcset(srcset, baseUrl)) {
            pushItem({
              url: cand.url,
              sourceType: 'dom-picture',
              sourceDetail: `<picture><source> (${cand.descriptor})`,
              srcsetDescriptor: cand.descriptor,
              tagName: 'picture',
              hintCategory: 'image',
              mimeType,
              width: cand.widthDescriptor || null,
              alt,
              selector,
              isCurrentSrc: picImg && picImg.currentSrc === cand.url
            });
          }
        }
        const resolved = resolveUrl(src, baseUrl);
        if (resolved) {
          pushItem({
            url: resolved,
            sourceType: 'dom-picture',
            sourceDetail: '<picture><source> src',
            tagName: 'picture',
            hintCategory: 'image',
            mimeType,
            alt,
            selector
          });
        }
      }
    }

    // 3. <video> elements + child <source>/<track>
    const videos = queryAllInRoots(roots, 'video');
    for (const video of videos) {
      const selector = getSelector(video);
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      const cw = video.clientWidth || 0;
      const ch = video.clientHeight || 0;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const title = (video.getAttribute('title') || video.getAttribute('aria-label') || '').trim();
      const poster = resolveUrl(video.getAttribute('poster'), baseUrl);

      if (poster) {
        pushItem({
          url: poster,
          sourceType: 'dom-poster',
          sourceDetail: '<video> poster',
          tagName: 'img',
          hintCategory: 'image',
          renderedWidth: cw || null,
          renderedHeight: ch || null,
          title: title ? `${title} (Poster)` : 'Video Poster',
          selector
        });
      }

      const curr = resolveUrl(video.currentSrc, baseUrl);
      if (curr) {
        pushItem({
          url: curr,
          sourceType: 'dom-video',
          sourceDetail: '<video> currentSrc',
          tagName: 'video',
          hintCategory: 'video',
          width: vw || null,
          height: vh || null,
          renderedWidth: cw || null,
          renderedHeight: ch || null,
          duration,
          posterUrl: poster || '',
          title,
          selector,
          isCurrentSrc: true,
          isMseLikely: curr.startsWith('blob:') && video.querySelectorAll('source').length === 0
        });
      }

      const rawSrc = resolveUrl(video.getAttribute('src'), baseUrl);
      if (rawSrc) {
        pushItem({
          url: rawSrc,
          sourceType: 'dom-video',
          sourceDetail: '<video> src',
          tagName: 'video',
          hintCategory: 'video',
          width: rawSrc === curr ? vw || null : null,
          height: rawSrc === curr ? vh || null : null,
          duration,
          posterUrl: poster || '',
          title,
          selector,
          isCurrentSrc: rawSrc === curr,
          isMseLikely: rawSrc.startsWith('blob:') && video.querySelectorAll('source').length === 0
        });
      }

      for (const attr of ['data-src', 'data-video-src', 'data-hls', 'data-mp4']) {
        const val = resolveUrl(video.getAttribute(attr), baseUrl);
        if (val) {
          pushItem({
            url: val,
            sourceType: 'dom-video',
            sourceDetail: `<video> ${attr}`,
            tagName: 'video',
            hintCategory: 'video',
            posterUrl: poster || '',
            title,
            selector
          });
        }
      }

      for (const srcEl of video.querySelectorAll('source')) {
        const sUrl = resolveUrl(srcEl.getAttribute('src'), baseUrl);
        if (sUrl) {
          pushItem({
            url: sUrl,
            sourceType: 'dom-video',
            sourceDetail: '<video><source>',
            tagName: 'video',
            hintCategory: 'video',
            mimeType: srcEl.getAttribute('type') || '',
            width: sUrl === curr ? vw || null : null,
            height: sUrl === curr ? vh || null : null,
            duration,
            posterUrl: poster || '',
            title,
            selector: getSelector(srcEl),
            isCurrentSrc: sUrl === curr
          });
        }
      }

      for (const trackEl of video.querySelectorAll('track')) {
        const tUrl = resolveUrl(trackEl.getAttribute('src'), baseUrl);
        if (tUrl) {
          pushItem({
            url: tUrl,
            sourceType: 'dom-track',
            sourceDetail: `<track> (${trackEl.getAttribute('kind') || 'subtitles'}${trackEl.srclang ? `:${trackEl.srclang}` : ''})`,
            hintCategory: 'other',
            title: trackEl.getAttribute('label') || trackEl.srclang || 'Caption Track',
            selector: getSelector(trackEl)
          });
        }
      }
    }

    // 4. <audio> elements + child <source>
    const audios = queryAllInRoots(roots, 'audio');
    for (const audio of audios) {
      const selector = getSelector(audio);
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
      const title = (audio.getAttribute('title') || audio.getAttribute('aria-label') || '').trim();

      const curr = resolveUrl(audio.currentSrc, baseUrl);
      if (curr) {
        pushItem({
          url: curr,
          sourceType: 'dom-audio',
          sourceDetail: '<audio> currentSrc',
          tagName: 'audio',
          hintCategory: 'audio',
          duration,
          title,
          selector,
          isCurrentSrc: true
        });
      }

      const rawSrc = resolveUrl(audio.getAttribute('src'), baseUrl);
      if (rawSrc) {
        pushItem({
          url: rawSrc,
          sourceType: 'dom-audio',
          sourceDetail: '<audio> src',
          tagName: 'audio',
          hintCategory: 'audio',
          duration,
          title,
          selector,
          isCurrentSrc: rawSrc === curr
        });
      }

      for (const srcEl of audio.querySelectorAll('source')) {
        const sUrl = resolveUrl(srcEl.getAttribute('src'), baseUrl);
        if (sUrl) {
          pushItem({
            url: sUrl,
            sourceType: 'dom-audio',
            sourceDetail: '<audio><source>',
            tagName: 'audio',
            hintCategory: 'audio',
            mimeType: srcEl.getAttribute('type') || '',
            duration,
            title,
            selector: getSelector(srcEl),
            isCurrentSrc: sUrl === curr
          });
        }
      }
    }

    // 5. SVG <image>, <input type="image">, <object>, <embed>, <link>
    for (const svgImg of doc.querySelectorAll('svg image')) {
      const href = svgImg.getAttribute('href') || svgImg.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      const resolved = resolveUrl(href, baseUrl);
      if (resolved) {
        pushItem({
          url: resolved,
          sourceType: 'dom-svg-image',
          sourceDetail: '<svg><image>',
          tagName: 'img',
          hintCategory: 'image',
          selector: getSelector(svgImg)
        });
      }
    }

    for (const inp of doc.querySelectorAll('input[type="image"][src]')) {
      const resolved = resolveUrl(inp.getAttribute('src'), baseUrl);
      if (resolved) {
        pushItem({
          url: resolved,
          sourceType: 'dom-img',
          sourceDetail: '<input type="image">',
          tagName: 'img',
          hintCategory: 'image',
          alt: inp.getAttribute('alt') || '',
          selector: getSelector(inp)
        });
      }
    }

    for (const obj of queryAllInRoots(roots, 'object[data], embed[src]')) {
      const raw = obj.getAttribute('data') || obj.getAttribute('src');
      const mimeType = obj.getAttribute('type') || '';
      const resolved = resolveUrl(raw, baseUrl);
      if (resolved && (mimeType.startsWith('image/') || mimeType.startsWith('video/') || mimeType.startsWith('audio/') || mimeType === 'application/pdf' || looksLikeMediaUrl(resolved, ''))) {
        pushItem({
          url: resolved,
          sourceType: 'dom-object',
          sourceDetail: `<${obj.tagName.toLowerCase()}>`,
          mimeType,
          selector: getSelector(obj)
        });
      }
    }

    for (const linkEl of doc.querySelectorAll('link[href]')) {
      const rel = (linkEl.getAttribute('rel') || '').toLowerCase();
      const asAttr = (linkEl.getAttribute('as') || '').toLowerCase();
      const resolved = resolveUrl(linkEl.getAttribute('href'), baseUrl);
      if (!resolved) continue;

      if (rel.includes('icon') || rel === 'image_src') {
        pushItem({
          url: resolved,
          sourceType: 'dom-link-icon',
          sourceDetail: `<link rel="${rel}">`,
          tagName: 'img',
          hintCategory: 'image',
          mimeType: linkEl.getAttribute('type') || '',
          selector: getSelector(linkEl)
        });
      } else if (rel === 'preload' && (asAttr === 'image' || asAttr === 'video' || asAttr === 'audio' || looksLikeMediaUrl(resolved, asAttr))) {
        pushItem({
          url: resolved,
          sourceType: 'dom-link-preload',
          sourceDetail: `<link rel="preload" as="${asAttr || 'media'}">`,
          hintCategory: asAttr === 'image' || asAttr === 'video' || asAttr === 'audio' ? asAttr : '',
          mimeType: linkEl.getAttribute('type') || '',
          selector: getSelector(linkEl)
        });
      }
    }

    // 6. OpenGraph, Twitter & Meta media tags
    const metaSelectors = [
      ['meta[property="og:image"], meta[property="og:image:url"], meta[property="og:image:secure_url"]', 'meta-og', 'image'],
      ['meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]', 'meta-og', 'video'],
      ['meta[property="og:audio"], meta[property="og:audio:url"], meta[property="og:audio:secure_url"]', 'meta-og', 'audio'],
      ['meta[name="twitter:image"], meta[name="twitter:image:src"], meta[property="twitter:image"]', 'meta-twitter', 'image'],
      ['meta[name="twitter:player:stream"]', 'meta-twitter', 'video'],
      ['meta[itemprop="contentUrl"], meta[itemprop="thumbnailUrl"]', 'meta-og', '']
    ];
    for (const [sel, sourceType, hintCat] of metaSelectors) {
      for (const meta of doc.querySelectorAll(sel)) {
        const content = meta.getAttribute('content');
        const resolved = resolveUrl(content, baseUrl);
        if (resolved) {
          const prop = meta.getAttribute('property') || meta.getAttribute('name') || meta.getAttribute('itemprop') || 'meta';
          pushItem({
            url: resolved,
            sourceType,
            sourceDetail: `<meta ${prop}>`,
            hintCategory: hintCat,
            selector: getSelector(meta)
          });
        }
      }
    }

    // 7. JSON-LD structured media
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      const text = script.textContent;
      if (text && text.length <= MAX_INLINE_SCRIPT_CHARS) {
        const ldItems = extractJsonLd(text, baseUrl, frameUrl, isIframe);
        for (const ld of ldItems) {
          pushItem(ld);
        }
      }
    }

    // 8. CSS background-image, mask-image, pseudo-elements (time-bounded)
    const startMs = performance.now();
    const allElements = doc.body ? doc.body.getElementsByTagName('*') : [];
    const nodeLimit = Math.min(allElements.length, MAX_STYLE_NODES);
    for (let i = 0; i < nodeLimit; i++) {
      if ((i & 63) === 0 && performance.now() - startMs > MAX_STYLE_MS) break;
      const el = allElements[i];
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;

      let style;
      try {
        style = getComputedStyle(el);
      } catch {
        continue;
      }

      const bg = style.backgroundImage;
      if (bg && bg !== 'none' && bg.includes('url(')) {
        for (const cssUrl of extractCssUrls(bg, baseUrl)) {
          pushItem({
            url: cssUrl,
            sourceType: 'css-bg',
            sourceDetail: 'CSS background-image',
            tagName: 'img',
            hintCategory: 'image',
            renderedWidth: el.clientWidth || null,
            renderedHeight: el.clientHeight || null,
            selector: getSelector(el)
          });
        }
      }

      const mask = style.maskImage || style.webkitMaskImage;
      if (mask && mask !== 'none' && mask.includes('url(')) {
        for (const cssUrl of extractCssUrls(mask, baseUrl)) {
          pushItem({
            url: cssUrl,
            sourceType: 'css-mask',
            sourceDetail: 'CSS mask-image',
            tagName: 'img',
            hintCategory: 'image',
            selector: getSelector(el)
          });
        }
      }

      for (const pseudo of ['::before', '::after']) {
        try {
          const ps = getComputedStyle(el, pseudo);
          if (ps.backgroundImage && ps.backgroundImage !== 'none' && ps.backgroundImage.includes('url(')) {
            for (const cssUrl of extractCssUrls(ps.backgroundImage, baseUrl)) {
              pushItem({
                url: cssUrl,
                sourceType: 'css-pseudo',
                sourceDetail: `CSS ${pseudo} background`,
                tagName: 'img',
                hintCategory: 'image',
                selector: `${getSelector(el)}${pseudo}`
              });
            }
          }
          if (ps.content && ps.content.includes('url(')) {
            for (const cssUrl of extractCssUrls(ps.content, baseUrl)) {
              pushItem({
                url: cssUrl,
                sourceType: 'css-pseudo',
                sourceDetail: `CSS ${pseudo} content`,
                tagName: 'img',
                hintCategory: 'image',
                selector: `${getSelector(el)}${pseudo}`
              });
            }
          }
        } catch {
          // Ignore pseudo style access failures
        }
      }
    }

    // 5b. Direct media & PDF download links <a href="*.mp4|*.webm|*.mp3|*.m3u8|*.pdf|...">
    for (const anchor of queryAllInRoots(roots, 'a[href]')) {
      const href = anchor.getAttribute('href');
      const resolved = resolveUrl(href, baseUrl);
      if (!resolved) continue;
      const lower = resolved.toLowerCase();
      if (/\.(mp4|m4v|webm|ogv|mov|mkv|avi|mp3|wav|ogg|m4a|flac|aac|opus|m3u8|mpd|gif|pdf)(\?|#|$)/i.test(lower)) {
        const isAud = /\.(mp3|wav|ogg|m4a|flac|aac|opus)(\?|#|$)/i.test(lower);
        const isImg = /\.gif(\?|#|$)/i.test(lower);
        const isManOrDoc = /\.(m3u8|mpd|pdf)(\?|#|$)/i.test(lower);
        const isPdf = /\.pdf(\?|#|$)/i.test(lower);
        pushItem({
          url: resolved,
          sourceType: isPdf ? 'dom-object' : 'dom-video',
          sourceDetail: isPdf ? '<a href> PDF link' : '<a href> direct media link',
          mimeType: isPdf ? 'application/pdf' : '',
          hintCategory: isManOrDoc ? 'other' : isAud ? 'audio' : isImg ? 'image' : 'video',
          title: (anchor.textContent || anchor.getAttribute('title') || '').trim().slice(0, 120),
          selector: getSelector(anchor)
        });
      }
    }

    // 9. Inline script & data-attribute video/audio/manifest URLs
    for (const el of queryAllInRoots(roots, '[data-hls], [data-dash], [data-manifest], [data-stream], [data-video-url], [data-mp4], [data-webm]')) {
      for (const attr of ['data-hls', 'data-dash', 'data-manifest', 'data-stream', 'data-video-url', 'data-mp4', 'data-webm']) {
        const val = resolveUrl(el.getAttribute(attr), baseUrl);
        if (val) {
          const isVideoFile = attr === 'data-video-url' || attr === 'data-mp4' || attr === 'data-webm';
          pushItem({
            url: val,
            sourceType: isVideoFile ? 'dom-video' : 'manifest-hls',
            sourceDetail: `DOM attribute ${attr}`,
            hintCategory: isVideoFile ? 'video' : 'other',
            selector: getSelector(el)
          });
        }
      }
    }

    const scriptMediaRegex = /https?:(?:\\\/\\\/|\\u002F\\u002F|\/\/)(?:[^\s"'<>`\\]|\\\/|\\u002[fF]|\\u0026)+?(?:\.(?:m3u8|mpd|mp4|m4v|webm|mov|mp3|m4a)(?:(?:[^\s"'<>`\\]|\\u0026)*)|[?&]mime=(?:video|audio)(?:%2F|\/)(?:[^\s"'<>`\\]|\\u0026)*)/gi;
    for (const script of doc.querySelectorAll('script:not([src])')) {
      const txt = script.textContent;
      if (!txt || txt.length > MAX_INLINE_SCRIPT_CHARS) continue;
      if (!/\.(m3u8|mpd|mp4|m4v|webm|mov|mp3|m4a)|mime=(video|audio)/i.test(txt)) continue;
      scriptMediaRegex.lastIndex = 0;
      let m;
      let count = 0;
      while ((m = scriptMediaRegex.exec(txt)) !== null && count < 40) {
        count++;
        const clean = m[0]
          .replace(/\\u002F/gi, '/')
          .replace(/\\u0026/gi, '&')
          .replace(/\\\//g, '/')
          .replace(/&amp;/g, '&');
        const resolved = resolveUrl(clean, baseUrl);
        if (resolved) {
          const isMan = /\.(m3u8|mpd)(\?|#|$)/i.test(resolved);
          const isAud = /\.(mp3|m4a)(\?|#|$)|mime=audio/i.test(resolved);
          pushItem({
            url: resolved,
            sourceType: isMan ? 'inline-script' : 'dom-video',
            sourceDetail: isMan ? 'Inline script manifest URL' : 'Inline script media URL',
            hintCategory: isMan ? 'other' : isAud ? 'audio' : 'video'
          });
        }
      }
    }

    // 10. Iframes (accessible same-origin DOM recursion + cross-origin metadata reporting)
    const iframeEls = queryAllInRoots(roots, 'iframe');
    for (const frame of iframeEls) {
      const rawSrc = frame.getAttribute('src') || '';
      const resolvedSrc = resolveUrl(rawSrc, baseUrl);
      let childDoc = null;
      let sameOrigin = false;
      try {
        childDoc = frame.contentDocument;
        sameOrigin = Boolean(childDoc && childDoc.location);
      } catch {
        sameOrigin = false;
      }

      const meta = {
        src: resolvedSrc || rawSrc || 'about:blank',
        title: (frame.getAttribute('title') || frame.getAttribute('name') || '').trim(),
        width: frame.clientWidth || parseInt(frame.getAttribute('width'), 10) || null,
        height: frame.clientHeight || parseInt(frame.getAttribute('height'), 10) || null,
        sameOrigin,
        sandbox: frame.getAttribute('sandbox') || '',
        allow: frame.getAttribute('allow') || ''
      };
      iframes.push(meta);

      if (sameOrigin && childDoc && options?.scanSameOriginIframes !== false) {
        scanDocument(childDoc, options, visitedDocs, collector);
      } else if (!sameOrigin && resolvedSrc && !resolvedSrc.startsWith('about:') && !resolvedSrc.startsWith('javascript:')) {
        const isDirectMedia = /\.(pdf|mp4|m4v|webm|mov|mp3|m4a|m3u8|mpd)(\?|#|$)/i.test(resolvedSrc);
        const isPdf = /\.pdf(\?|#|$)/i.test(resolvedSrc);
        const isVid = /\.(mp4|m4v|webm|mov)(\?|#|$)/i.test(resolvedSrc);
        pushItem({
          url: resolvedSrc,
          sourceType: isDirectMedia ? 'iframe-meta' : 'iframe-meta',
          sourceDetail: isDirectMedia ? '<iframe> embedded media/PDF URL' : 'Cross-origin <iframe> (permissions restrict DOM)',
          mimeType: isPdf ? 'application/pdf' : '',
          hintCategory: isVid ? 'video' : 'other',
          width: meta.width,
          height: meta.height,
          title: meta.title || 'Embedded Frame',
          selector: getSelector(frame),
          isRestrictedIframe: !isDirectMedia
        });
      }
    }
  }

  function scanPerformanceEntries(collector) {
    const entries = performance.getEntriesByType('resource') || [];
    const frameUrl = location.href;
    const isIframe = window !== window.top;

    for (const entry of entries) {
      if (!entry || !entry.name) continue;
      if (!looksLikeMediaUrl(entry.name, entry.initiatorType)) continue;
      const byteSize = entry.encodedBodySize > 0
        ? entry.encodedBodySize
        : entry.decodedBodySize > 0
          ? entry.decodedBodySize
          : entry.transferSize > 0
            ? entry.transferSize
            : null;

      collector.items.push({
        url: entry.name,
        sourceType: 'performance',
        sourceDetail: `Performance (${entry.initiatorType || 'resource'})`,
        initiatorType: entry.initiatorType || '',
        sizeBytes: byteSize,
        sizeSource: byteSize ? 'performance' : 'unknown',
        frameUrl,
        isIframe
      });
    }

    for (const obs of observedResourceEntries) {
      collector.items.push({
        url: obs.url,
        sourceType: 'performance',
        sourceDetail: `Observer (${obs.initiatorType || 'resource'})`,
        initiatorType: obs.initiatorType || '',
        sizeBytes: obs.sizeBytes,
        sizeSource: obs.sizeSource,
        frameUrl,
        isIframe
      });
    }

    for (const dyn of observedDomRecords) {
      collector.items.push(dyn);
    }
  }

  function scan(options = {}) {
    startObserver();
    const visitedDocs = new Set();
    const collector = {
      items: [],
      iframes: []
    };

    scanDocument(document, options, visitedDocs, collector);
    scanPerformanceEntries(collector);

    return {
      frameUrl: location.href,
      frameTitle: document.title || '',
      isTopFrame: window === window.top,
      items: collector.items,
      iframes: collector.iframes,
      scannedAt: Date.now()
    };
  }

  async function resolveBlobForDownload(blobUrl, filename) {
    if (!blobUrl || !blobUrl.startsWith('blob:')) {
      return { ok: false, reason: 'NOT_BLOB_URL' };
    }
    try {
      const resp = await fetch(blobUrl);
      if (!resp.ok) {
        return { ok: false, reason: `HTTP_${resp.status}` };
      }
      const blob = await resp.blob();
      // For blobs > 512KB (including video blobs), trigger direct in-frame anchor download
      // to avoid IPC size limits and base64 memory spikes.
      if (blob.size > 512 * 1024) {
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = filename || 'media_blob';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          URL.revokeObjectURL(objUrl);
          a.remove();
        }, 15000);
        return { ok: true, mode: 'anchor', size: blob.size, mimeType: blob.type };
      }

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('FileReader failed'));
        reader.readAsDataURL(blob);
      });

      return { ok: true, mode: 'dataUrl', dataUrl, size: blob.size, mimeType: blob.type };
    } catch (err) {
      return {
        ok: false,
        reason: 'MSE_OR_INACCESSIBLE_BLOB',
        message: 'This video uses MediaSource (MSE) streaming chunks, which browsers do not expose as a single downloadable blob.'
      };
    }
  }

  async function downloadViaPageAnchor(url, filename) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      const resp = await fetch(url, { credentials: 'include', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}` };
      }
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename || 'video_download';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(objUrl);
        a.remove();
      }, 20000);
      return { ok: true, size: blob.size, mimeType: blob.type };
    } catch (err) {
      return { ok: false, error: err?.message || 'In-page fetch blocked by CORS or network' };
    }
  }

  async function fetchBinaryInPage(url) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const resp = await fetch(url, { credentials: 'include', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
      }
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return {
        ok: true,
        status: resp.status,
        base64: btoa(binary),
        byteLength: bytes.length
      };
    } catch (err) {
      return { ok: false, corsBlocked: true, error: err?.message || 'Fetch blocked by CORS' };
    }
  }

  async function fetchTextInPage(url) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(url, { credentials: 'include', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
      }
      const text = await resp.text();
      return {
        ok: true,
        status: resp.status,
        contentType: resp.headers.get('content-type') || '',
        text: text.slice(0, 1024 * 1024)
      };
    } catch (err) {
      return { ok: false, corsBlocked: true, error: err?.message || 'Fetch blocked by CORS/network' };
    }
  }

  startObserver();

  globalThis.__MEDIA_SCOPE_SCANNER__ = {
    scan,
    resolveBlobForDownload,
    downloadViaPageAnchor,
    fetchBinaryInPage,
    fetchTextInPage
  };
})();
