import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('manifest.json is valid MV3 with minimal permissions and valid asset references', () => {
  const manifestPath = path.join(ROOT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'MediaScope');
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'downloads', 'scripting', 'storage', 'webRequest']);
  assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>']);
  assert.equal(manifest.background.type, 'module');

  // Verify referenced files & PNG signatures
  const filesToCheck = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ];

  for (const rel of filesToCheck) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing referenced file: ${rel}`);
    if (rel.endsWith('.png')) {
      const buf = fs.readFileSync(abs);
      assert.deepEqual(Array.from(buf.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10], `Invalid PNG: ${rel}`);
    }
  }
});

test('popup.html obeys MV3 CSP (no inline scripts or inline event handlers)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
  assert.doesNotMatch(html, /\son(click|load|error|change|input|keydown)=/i);
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi);
  assert.equal(inlineScripts, null);
  assert.match(html, /<script type="module" src="popup\.js"><\/script>/);
});

test('content/scanner.js is valid classic IIFE without ES module syntax and runs cleanly in isolated context', () => {
  const src = fs.readFileSync(path.join(ROOT, 'content', 'scanner.js'), 'utf8');
  assert.doesNotMatch(src, /^\s*(import|export)\s/m);

  // Execute scanner in a mocked minimal browser sandbox to verify zero ReferenceErrors during init
  const fakeDoc = {
    baseURI: 'https://example.com/',
    title: 'Test',
    documentElement: null,
    body: { getElementsByTagName: () => [] },
    querySelectorAll: () => []
  };
  const sandbox = {
    globalThis: null,
    window: { top: null },
    location: { href: 'https://example.com/' },
    document: fakeDoc,
    performance: {
      now: () => 0,
      getEntriesByType: () => []
    },
    getComputedStyle: () => ({ backgroundImage: 'none', maskImage: 'none', content: 'none' }),
    URL
  };
  sandbox.globalThis = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(src, sandbox);
  assert.ok(sandbox.__MEDIA_SCOPE_SCANNER__);
  const result = sandbox.__MEDIA_SCOPE_SCANNER__.scan({});
  assert.equal(result.frameUrl, 'https://example.com/');
  assert.equal(result.isTopFrame, true);
  assert.ok(Array.isArray(result.items));
  assert.ok(Array.isArray(result.iframes));

  // Verify idempotency on second injection
  vm.runInNewContext(src, sandbox);
  assert.ok(sandbox.__MEDIA_SCOPE_SCANNER__);
});

test('content/scanner.js extracts img, picture, video, audio, meta, json-ld, iframe, and performance entries', () => {
  const src = fs.readFileSync(path.join(ROOT, 'content', 'scanner.js'), 'utf8');

  const makeEl = (tag, attrs = {}, props = {}, children = []) => ({
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    className: attrs.class || '',
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    getAttributeNS: () => null,
    querySelector: (sel) => children.find((c) => c.tagName.toLowerCase() === sel) || null,
    querySelectorAll: (sel) => {
      const names = sel.split(',').map((s) => s.trim().toLowerCase());
      return children.filter((c) => names.includes(c.tagName.toLowerCase()));
    },
    ...props
  });

  const imgEl = makeEl('img', {
    src: '/hero.jpg',
    srcset: 'https://cdn.example.com/w=800,q=85/hero.jpg 800w, https://cdn.example.com/w=1200,q=85/hero.jpg 1200w',
    alt: 'Sample'
  }, {
    currentSrc: 'https://cdn.example.com/w=800,q=85/hero.jpg',
    naturalWidth: 800,
    naturalHeight: 600,
    clientWidth: 400,
    clientHeight: 300
  });

  const videoSource = makeEl('source', { src: '/clip.mp4', type: 'video/mp4' });
  const videoEl = makeEl('video', { poster: '/poster.webp' }, {
    currentSrc: 'https://example.com/clip.mp4',
    videoWidth: 1920,
    videoHeight: 1080,
    duration: 42
  }, [videoSource]);

  const audioEl = makeEl('audio', { src: '/song.mp3' }, { currentSrc: 'https://example.com/song.mp3', duration: 120 }, []);
  const ldScript = makeEl('script', { type: 'application/ld+json' }, {
    textContent: JSON.stringify({ '@type': 'ImageObject', contentUrl: 'https://example.com/ld.png' })
  });
  const inlineVideoScript = makeEl('script', {}, {
    textContent: '{"videoUrl":"https:\\/\\/cdn.example.com\\/media\\/demo.mp4?token=1\\u0026q=hd","hls":"https:\\u002F\\u002Fcdn.example.com\\u002Flive\\u002Findex.m3u8"}'
  });
  const anchorMedia = makeEl('a', { href: '/downloads/sample.webm' }, { textContent: 'Download WebM' });
  const shadowVideo = makeEl('video', { src: 'https://cdn.example.com/shadow.mp4' }, { currentSrc: 'https://cdn.example.com/shadow.mp4' });
  const shadowHost = {
    shadowRoot: {
      querySelectorAll: (sel) => (sel === 'video' ? [shadowVideo] : [])
    }
  };
  const xOriginIframe = makeEl('iframe', { src: 'https://player.vimeo.com/video/123', title: 'Player' }, {
    clientWidth: 640,
    clientHeight: 360,
    contentDocument: null
  });

  const selectorMap = {
    'img': [imgEl],
    'picture': [],
    'video': [videoEl],
    'audio': [audioEl],
    'a[href]': [anchorMedia],
    'svg image': [],
    'input[type="image"][src]': [],
    'object[data], embed[src]': [],
    'link[href]': [],
    'script[type="application/ld+json"]': [ldScript],
    '[data-hls], [data-dash], [data-manifest], [data-stream], [data-video-url], [data-mp4], [data-webm]': [],
    'script:not([src])': [inlineVideoScript],
    'iframe': [xOriginIframe]
  };

  const fakeDoc = {
    baseURI: 'https://example.com/page',
    title: 'Demo Page',
    location: { href: 'https://example.com/page' },
    documentElement: null,
    body: { getElementsByTagName: () => [shadowHost] },
    querySelectorAll: (sel) => selectorMap[sel] || []
  };

  const sandbox = {
    globalThis: null,
    window: { top: null },
    location: { href: 'https://example.com/page' },
    document: fakeDoc,
    performance: {
      now: () => 0,
      getEntriesByType: () => [
        { name: 'https://example.com/stream/master.m3u8', initiatorType: 'fetch', encodedBodySize: 1024 }
      ]
    },
    getComputedStyle: () => ({ backgroundImage: 'none', maskImage: 'none', content: 'none' }),
    URL
  };
  sandbox.globalThis = sandbox;
  sandbox.window.top = sandbox.window;

  vm.runInNewContext(src, sandbox);
  const res = sandbox.__MEDIA_SCOPE_SCANNER__.scan({});
  const urls = res.items.map((i) => i.url);

  assert.ok(urls.includes('https://example.com/hero.jpg'));
  assert.ok(urls.includes('https://cdn.example.com/w=800,q=85/hero.jpg'));
  assert.ok(urls.includes('https://cdn.example.com/w=1200,q=85/hero.jpg'));
  assert.ok(urls.includes('https://example.com/clip.mp4'));
  assert.ok(urls.includes('https://example.com/poster.webp'));
  assert.ok(urls.includes('https://example.com/song.mp3'));
  assert.ok(urls.includes('https://example.com/ld.png'));
  assert.ok(urls.includes('https://example.com/stream/master.m3u8'));
  assert.ok(urls.includes('https://player.vimeo.com/video/123'));
  assert.ok(urls.includes('https://cdn.example.com/shadow.mp4'));
  assert.ok(urls.includes('https://example.com/downloads/sample.webm'));
  assert.ok(urls.includes('https://cdn.example.com/media/demo.mp4?token=1&q=hd'));
  assert.ok(urls.includes('https://cdn.example.com/live/index.m3u8'));
  assert.equal(res.iframes.length, 1);
  assert.equal(res.iframes[0].sameOrigin, false);
});
